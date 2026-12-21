BEGIN;

CREATE TABLE IF NOT EXISTS business_cbb_rollback_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  factory_id UUID NOT NULL,
  blueprint_id UUID NOT NULL,
  from_version_id UUID NOT NULL,
  restored_from_version_id UUID NOT NULL,
  expected_current_version_id UUID NOT NULL,
  requested_by UUID NOT NULL,
  request_reason TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  request_version INTEGER NOT NULL DEFAULT 1,
  decided_by UUID,
  decided_at TIMESTAMPTZ,
  decision_reason TEXT,
  to_version_id UUID,
  correlation_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT uq_cbb_rollback_request_scope UNIQUE (id,tenant_id,factory_id),
  CONSTRAINT fk_cbb_rollback_request_blueprint
    FOREIGN KEY (blueprint_id,tenant_id,factory_id)
    REFERENCES business_blueprints (id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_request_from_version
    FOREIGN KEY (from_version_id,tenant_id,factory_id)
    REFERENCES business_blueprint_versions (id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_request_restored_version
    FOREIGN KEY (restored_from_version_id,tenant_id,factory_id)
    REFERENCES business_blueprint_versions (id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_request_expected_version
    FOREIGN KEY (expected_current_version_id,tenant_id,factory_id)
    REFERENCES business_blueprint_versions (id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_request_to_version
    FOREIGN KEY (to_version_id,tenant_id,factory_id)
    REFERENCES business_blueprint_versions (id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_request_requester
    FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_request_decider
    FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_cbb_rollback_request_reason CHECK (length(btrim(request_reason)) BETWEEN 10 AND 2000),
  CONSTRAINT chk_cbb_rollback_request_source_is_current
    CHECK (from_version_id=expected_current_version_id AND restored_from_version_id<>expected_current_version_id),
  CONSTRAINT chk_cbb_rollback_request_status CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  CONSTRAINT chk_cbb_rollback_request_version CHECK (request_version >= 1),
  CONSTRAINT chk_cbb_rollback_request_decision_reason
    CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 10 AND 2000),
  CONSTRAINT chk_cbb_rollback_request_maker_checker
    CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CONSTRAINT chk_cbb_rollback_request_decision_shape CHECK (
    (status='PENDING' AND decided_by IS NULL AND decided_at IS NULL
      AND decision_reason IS NULL AND to_version_id IS NULL AND request_version=1)
    OR
    (status='REJECTED' AND decided_by IS NOT NULL AND decided_at IS NOT NULL
      AND decision_reason IS NOT NULL AND to_version_id IS NULL AND request_version=2)
    OR
    (status='APPROVED' AND decided_by IS NOT NULL AND decided_at IS NOT NULL
      AND decision_reason IS NOT NULL AND to_version_id IS NOT NULL AND request_version=2)
  )
);

CREATE INDEX IF NOT EXISTS idx_cbb_rollback_request_queue
  ON business_cbb_rollback_requests (tenant_id,factory_id,status,created_at DESC,id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cbb_rollback_request_pending_version
  ON business_cbb_rollback_requests (tenant_id,factory_id,blueprint_id,expected_current_version_id)
  WHERE status='PENDING';

CREATE TABLE IF NOT EXISTS business_cbb_rollback_request_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  factory_id UUID NOT NULL,
  request_id UUID NOT NULL,
  event_type VARCHAR(20) NOT NULL,
  request_version INTEGER NOT NULL,
  actor_user_id UUID NOT NULL,
  reason TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_cbb_rollback_request_event_request
    FOREIGN KEY (request_id,tenant_id,factory_id)
    REFERENCES business_cbb_rollback_requests (id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_request_event_actor
    FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_cbb_rollback_request_event_type CHECK (event_type IN ('REQUESTED','APPROVED','REJECTED')),
  CONSTRAINT chk_cbb_rollback_request_event_version CHECK (request_version IN (1,2)),
  CONSTRAINT chk_cbb_rollback_request_event_reason CHECK (length(btrim(reason)) BETWEEN 10 AND 2000),
  CONSTRAINT uq_cbb_rollback_request_event_once
    UNIQUE (tenant_id,factory_id,request_id,event_type,request_version),
  CONSTRAINT chk_cbb_rollback_request_event_metadata CHECK (jsonb_typeof(metadata)='object')
);
CREATE INDEX IF NOT EXISTS idx_cbb_rollback_request_event_scope
  ON business_cbb_rollback_request_events (tenant_id,factory_id,request_id,created_at,id);

CREATE OR REPLACE FUNCTION factoryos_cbb_guard_rollback_request_write()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'PENDING'
       OR NEW.request_version IS DISTINCT FROM 1
       OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL
       OR NEW.decision_reason IS NOT NULL OR NEW.to_version_id IS NOT NULL
       OR NEW.requested_by IS DISTINCT FROM factoryos_current_user_id()
       OR NEW.tenant_id IS DISTINCT FROM factoryos_current_tenant_id()
       OR NEW.from_version_id IS DISTINCT FROM NEW.expected_current_version_id
       OR NEW.restored_from_version_id IS NOT DISTINCT FROM NEW.expected_current_version_id
       OR NOT EXISTS (
         SELECT 1 FROM business_blueprint_versions v
         WHERE v.id=NEW.from_version_id AND v.blueprint_id=NEW.blueprint_id
           AND v.tenant_id=NEW.tenant_id AND v.factory_id=NEW.factory_id
       )
       OR NOT EXISTS (
         SELECT 1 FROM business_blueprint_versions v
         WHERE v.id=NEW.restored_from_version_id AND v.blueprint_id=NEW.blueprint_id
           AND v.tenant_id=NEW.tenant_id AND v.factory_id=NEW.factory_id
       ) THEN
      RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_MUST_START_PENDING_AS_REQUESTER' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUESTS_CANNOT_BE_DELETED' USING ERRCODE='55000';
  END IF;
  IF TG_OP='UPDATE' AND NEW.status IN ('APPROVED','REJECTED') THEN
    PERFORM 1
    FROM tenant_memberships tm
    JOIN user_roles ur ON ur.membership_id=tm.id
    JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
    JOIN business_acl acl ON acl.role_id=ur.role_id
    WHERE tm.tenant_id=NEW.tenant_id AND tm.user_id=NEW.decided_by AND tm.status='ACTIVE'
      AND (ur.factory_id IS NULL OR ur.factory_id=NEW.factory_id)
      AND acl.tenant_id=NEW.tenant_id AND acl.factory_id=NEW.factory_id
      AND acl.target_type='BLUEPRINT' AND acl.target_id=NEW.blueprint_id
      AND acl.field_name IS NULL AND acl.access_level='OWNER'
    FOR SHARE OF tm,ur,r,acl;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CBB_ROLLBACK_DECISION_REQUIRES_ACTIVE_BLUEPRINT_OWNER'
        USING ERRCODE='42501';
    END IF;
  END IF;

  IF OLD.status IS DISTINCT FROM 'PENDING'
     OR NEW.status NOT IN ('APPROVED','REJECTED')
     OR NEW.request_version IS DISTINCT FROM OLD.request_version+1
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.factory_id IS DISTINCT FROM OLD.factory_id
     OR NEW.blueprint_id IS DISTINCT FROM OLD.blueprint_id
     OR NEW.from_version_id IS DISTINCT FROM OLD.from_version_id
     OR NEW.restored_from_version_id IS DISTINCT FROM OLD.restored_from_version_id
     OR NEW.expected_current_version_id IS DISTINCT FROM OLD.expected_current_version_id
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.request_reason IS DISTINCT FROM OLD.request_reason
     OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.decided_by IS DISTINCT FROM factoryos_current_user_id()
     OR NEW.decided_by IS DISTINCT FROM NULLIF(current_setting('app.user_id',true),'')::uuid
     OR NEW.decided_by IS NOT DISTINCT FROM NEW.requested_by
     OR NEW.decided_at IS NULL OR NEW.decision_reason IS NULL
     OR length(btrim(NEW.decision_reason)) NOT BETWEEN 10 AND 2000
     OR (NEW.status='APPROVED' AND NEW.to_version_id IS NULL)
     OR (NEW.status='REJECTED' AND NEW.to_version_id IS NOT NULL)
     OR NOT EXISTS (
       SELECT 1 FROM business_blueprint_versions v
       WHERE v.id=NEW.from_version_id AND v.blueprint_id=NEW.blueprint_id
         AND v.tenant_id=NEW.tenant_id AND v.factory_id=NEW.factory_id
     )
     OR NOT EXISTS (
       SELECT 1 FROM business_blueprint_versions v
       WHERE v.id=NEW.restored_from_version_id AND v.blueprint_id=NEW.blueprint_id
         AND v.tenant_id=NEW.tenant_id AND v.factory_id=NEW.factory_id
     )
     OR (NEW.status='APPROVED' AND NOT EXISTS (
       SELECT 1 FROM business_blueprint_versions v
       WHERE v.id=NEW.to_version_id AND v.blueprint_id=NEW.blueprint_id
         AND v.tenant_id=NEW.tenant_id AND v.factory_id=NEW.factory_id
     )) THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_INVALID_OR_IMMUTABLE_TRANSITION' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS business_cbb_rollback_requests_guard_insert ON business_cbb_rollback_requests;
CREATE TRIGGER business_cbb_rollback_requests_guard_insert
BEFORE INSERT ON business_cbb_rollback_requests
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_guard_rollback_request_write();
DROP TRIGGER IF EXISTS business_cbb_rollback_requests_guard_update ON business_cbb_rollback_requests;
CREATE TRIGGER business_cbb_rollback_requests_guard_update
BEFORE UPDATE OR DELETE ON business_cbb_rollback_requests
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_guard_rollback_request_write();

CREATE OR REPLACE FUNCTION factoryos_cbb_guard_rollback_request_event_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_status TEXT;
  v_version INTEGER;
  v_requester UUID;
  v_decider UUID;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM factoryos_current_tenant_id()
     OR NEW.actor_user_id IS DISTINCT FROM factoryos_current_user_id() THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_EVENT_ACTOR_OR_TENANT_MISMATCH' USING ERRCODE='42501';
  END IF;
  SELECT status,request_version,requested_by,decided_by
    INTO v_status,v_version,v_requester,v_decider
  FROM business_cbb_rollback_requests
  WHERE id=NEW.request_id AND tenant_id=NEW.tenant_id AND factory_id=NEW.factory_id;
  IF NOT FOUND OR NEW.request_version IS DISTINCT FROM v_version THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_EVENT_VERSION_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF NEW.event_type='REQUESTED' THEN
    IF v_status IS DISTINCT FROM 'PENDING' OR v_version IS DISTINCT FROM 1
       OR NEW.actor_user_id IS DISTINCT FROM v_requester THEN
      RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_EVENT_INVALID_REQUESTED' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.event_type='APPROVED' THEN
    IF v_status IS DISTINCT FROM 'APPROVED' OR v_version IS DISTINCT FROM 2
       OR NEW.actor_user_id IS DISTINCT FROM v_decider THEN
      RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_EVENT_INVALID_APPROVED' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.event_type='REJECTED' THEN
    IF v_status IS DISTINCT FROM 'REJECTED' OR v_version IS DISTINCT FROM 2
       OR NEW.actor_user_id IS DISTINCT FROM v_decider THEN
      RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_EVENT_INVALID_REJECTED' USING ERRCODE='23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_EVENT_TYPE_INVALID' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION factoryos_cbb_reject_rollback_request_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $cbb_rollback_event_mutation$
BEGIN
  RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_EVENTS_ARE_APPEND_ONLY' USING ERRCODE='55000';
END;
$cbb_rollback_event_mutation$;

-- A request and its matching immutable event must become visible together.
-- Deferred validation lets the application write the request transition,
-- then append its event, but prevents committing either side alone.
CREATE OR REPLACE FUNCTION factoryos_cbb_require_rollback_request_event()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_event_type TEXT;
  v_actor UUID;
  v_request_version INTEGER;
BEGIN
  IF NEW.status='PENDING' THEN
    v_event_type := 'REQUESTED';
    v_actor := NEW.requested_by;
    v_request_version := 1;
  ELSIF NEW.status='APPROVED' THEN
    v_event_type := 'APPROVED';
    v_actor := NEW.decided_by;
    v_request_version := 2;
  ELSIF NEW.status='REJECTED' THEN
    v_event_type := 'REJECTED';
    v_actor := NEW.decided_by;
    v_request_version := 2;
  ELSE
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_STATUS_UNSUPPORTED'
      USING ERRCODE='23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM business_cbb_rollback_request_events e
    WHERE e.request_id=NEW.id
      AND e.tenant_id=NEW.tenant_id AND e.factory_id=NEW.factory_id
      AND e.event_type=v_event_type AND e.request_version=v_request_version
      AND e.actor_user_id=v_actor
  ) THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_EVENT_REQUIRED_AT_COMMIT'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS business_cbb_rollback_request_events_guard_insert ON business_cbb_rollback_request_events;
CREATE TRIGGER business_cbb_rollback_request_events_guard_insert
BEFORE INSERT ON business_cbb_rollback_request_events
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_guard_rollback_request_event_insert();
DROP TRIGGER IF EXISTS business_cbb_rollback_request_events_immutable ON business_cbb_rollback_request_events;
CREATE TRIGGER business_cbb_rollback_request_events_immutable
BEFORE UPDATE OR DELETE ON business_cbb_rollback_request_events
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_reject_rollback_request_event_mutation();

DROP TRIGGER IF EXISTS business_cbb_rollback_requests_event_required ON business_cbb_rollback_requests;
CREATE CONSTRAINT TRIGGER business_cbb_rollback_requests_event_required
AFTER INSERT OR UPDATE ON business_cbb_rollback_requests
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_require_rollback_request_event();

ALTER TABLE business_cbb_rollback_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_cbb_rollback_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS business_cbb_rollback_requests_tenant_isolation ON business_cbb_rollback_requests;
CREATE POLICY business_cbb_rollback_requests_tenant_isolation
ON business_cbb_rollback_requests USING (tenant_id=factoryos_current_tenant_id())
WITH CHECK (tenant_id=factoryos_current_tenant_id());

ALTER TABLE business_cbb_rollback_request_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_cbb_rollback_request_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS business_cbb_rollback_request_events_tenant_isolation ON business_cbb_rollback_request_events;
CREATE POLICY business_cbb_rollback_request_events_tenant_isolation
ON business_cbb_rollback_request_events USING (tenant_id=factoryos_current_tenant_id())
WITH CHECK (tenant_id=factoryos_current_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='factoryos_app') THEN
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_rollback_requests FROM factoryos_app';
    EXECUTE 'GRANT SELECT,INSERT,UPDATE ON TABLE public.business_cbb_rollback_requests TO factoryos_app';
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_rollback_request_events FROM factoryos_app';
    EXECUTE 'GRANT SELECT,INSERT ON TABLE public.business_cbb_rollback_request_events TO factoryos_app';
  END IF;
END;
$$;

INSERT INTO factoryos_governance.tenant_relation_inventory (
  schema_name,relation_name,scope_model,data_category,export_disposition,
  erasure_disposition,audit_requirement,rationale
) VALUES
('public','business_cbb_rollback_requests','DIRECT_TENANT_ID','UNREVIEWED',
 'EXCLUDED','BLOCKED_UNREVIEWED','REVIEW_REQUIRED',
 'Rollback requests preserve owner accountability and version restoration lineage; generic export and erasure remain blocked pending category-specific policy.'),
('public','business_cbb_rollback_request_events','DIRECT_TENANT_ID','UNREVIEWED',
 'EXCLUDED','BLOCKED_UNREVIEWED','REVIEW_REQUIRED',
 'Append-only rollback approval/rejection history preserves maker-checker accountability; generic export and erasure remain blocked pending category-specific policy.')
ON CONFLICT (schema_name,relation_name) DO NOTHING;

INSERT INTO factoryos_governance.tenant_relation_ownership_reviews (
  schema_name,relation_name,ownership_class,evidence_type,evidence_detail,
  scope_predicate,export_disposition,erasure_disposition,review_status
) VALUES
('public','business_cbb_rollback_requests','DIRECT_TENANT','DIRECT_TENANT_COLUMN_AND_RLS',
 'Migration 245 installs direct tenant RLS, same-scope blueprint/version FKs, requester/decider accountability and a guarded one-time transition.',
 'tenant_id=public.factoryos_current_tenant_id()','EXCLUDED','BLOCKED_UNREVIEWED','VERIFIED'),
('public','business_cbb_rollback_request_events','DIRECT_TENANT','DIRECT_TENANT_COLUMN_AND_RLS',
 'Migration 245 installs tenant RLS and an immutable event ledger tied to the same-tenant/factory rollback request.',
 'tenant_id=public.factoryos_current_tenant_id()','EXCLUDED','BLOCKED_UNREVIEWED','VERIFIED')
ON CONFLICT DO NOTHING;

INSERT INTO schema_migrations(version,checksum)
VALUES ('245_cbb_owner_approved_rollback',NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
