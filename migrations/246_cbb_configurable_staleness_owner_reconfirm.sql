BEGIN;

-- Per-node-type evidence freshness policies. A missing row uses the
-- documented 90-day factory default; explicit configuration is audited
-- through the CBB audit timeline and versioned here.
CREATE TABLE IF NOT EXISTS business_cbb_staleness_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  factory_id UUID NOT NULL REFERENCES factories(id) ON DELETE CASCADE,
  target_type VARCHAR(30) NOT NULL,
  stale_after_days INTEGER NOT NULL DEFAULT 90,
  policy_version INTEGER NOT NULL DEFAULT 1,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT uq_business_cbb_staleness_policy_scope UNIQUE (tenant_id,factory_id,target_type),
  CONSTRAINT chk_business_cbb_staleness_policy_target CHECK (
    target_type IN ('ENTITY','RELATION','PROCESS','PROCESS_STEP','RULE','TERM','EXCEPTION')
  ),
  CONSTRAINT chk_business_cbb_staleness_policy_days CHECK (stale_after_days BETWEEN 1 AND 3650),
  CONSTRAINT chk_business_cbb_staleness_policy_version CHECK (policy_version >= 1)
);

ALTER TABLE business_cbb_staleness_reviews
  ADD COLUMN IF NOT EXISTS last_reconfirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_policy_version INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='business_cbb_staleness_reviews'::regclass
      AND conname='chk_business_cbb_staleness_review_policy_version'
  ) THEN
    ALTER TABLE business_cbb_staleness_reviews
      ADD CONSTRAINT chk_business_cbb_staleness_review_policy_version CHECK (last_policy_version >= 0);
  END IF;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='business_cbb_staleness_reviews'::regclass
      AND conname='uq_business_cbb_staleness_review_scope_ref'
  ) THEN
    ALTER TABLE business_cbb_staleness_reviews
      ADD CONSTRAINT uq_business_cbb_staleness_review_scope_ref
      UNIQUE (id,tenant_id,factory_id);
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS business_cbb_owner_reconfirmation_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  factory_id UUID NOT NULL,
  blueprint_id UUID NOT NULL,
  blueprint_version_id UUID NOT NULL,
  staleness_review_id UUID NOT NULL,
  target_type VARCHAR(30) NOT NULL,
  target_id UUID NOT NULL,
  owner_role_id UUID,
  status VARCHAR(20) NOT NULL,
  request_version INTEGER NOT NULL DEFAULT 1,
  request_reason TEXT NOT NULL,
  last_evidence_at TIMESTAMPTZ,
  stale_after_days INTEGER NOT NULL,
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  decided_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  decided_at TIMESTAMPTZ,
  decision_reason TEXT,
  CONSTRAINT uq_business_cbb_owner_reconfirmation_scope UNIQUE (id,tenant_id,factory_id),
  CONSTRAINT fk_business_cbb_owner_reconfirmation_blueprint
    FOREIGN KEY (blueprint_id,tenant_id,factory_id)
    REFERENCES business_blueprints(id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_business_cbb_owner_reconfirmation_version
    FOREIGN KEY (blueprint_version_id,tenant_id,factory_id)
    REFERENCES business_blueprint_versions(id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_business_cbb_owner_reconfirmation_review
    FOREIGN KEY (staleness_review_id,tenant_id,factory_id)
    REFERENCES business_cbb_staleness_reviews(id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT chk_business_cbb_owner_reconfirmation_target CHECK (
    target_type IN ('ENTITY','RELATION','PROCESS','PROCESS_STEP','RULE','TERM','EXCEPTION')
  ),
  CONSTRAINT chk_business_cbb_owner_reconfirmation_status CHECK (
    status IN ('PENDING','UNASSIGNED','RECONFIRMED','MARKED_STALE','SUPERSEDED')
  ),
  CONSTRAINT chk_business_cbb_owner_reconfirmation_assignment CHECK (
    (status='UNASSIGNED' AND owner_role_id IS NULL)
    OR (status IN ('PENDING','RECONFIRMED','MARKED_STALE') AND owner_role_id IS NOT NULL)
    OR status='SUPERSEDED'
  ),
  CONSTRAINT chk_business_cbb_owner_reconfirmation_version CHECK (request_version IN (1,2)),
  CONSTRAINT chk_business_cbb_owner_reconfirmation_days CHECK (stale_after_days BETWEEN 1 AND 3650),
  CONSTRAINT chk_business_cbb_owner_reconfirmation_request_reason CHECK (length(btrim(request_reason)) BETWEEN 10 AND 2000),
  CONSTRAINT chk_business_cbb_owner_reconfirmation_decision_shape CHECK (
    (status IN ('PENDING','UNASSIGNED') AND request_version=1
      AND decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL)
    OR
    (status IN ('RECONFIRMED','MARKED_STALE','SUPERSEDED') AND request_version=2
      AND decided_by IS NOT NULL AND decided_at IS NOT NULL
      AND decision_reason IS NOT NULL AND length(btrim(decision_reason)) BETWEEN 10 AND 2000)
  ),
  CONSTRAINT chk_business_cbb_owner_reconfirmation_maker_checker CHECK (
    status='SUPERSEDED' OR decided_by IS NULL OR decided_by<>requested_by
  )
);

-- A single currently actionable request per target/role. Terminal decisions
-- remain immutable history; a later stale cycle may create a new request.
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_cbb_owner_reconfirmation_pending
  ON business_cbb_owner_reconfirmation_requests
    (tenant_id,factory_id,staleness_review_id,COALESCE(owner_role_id,'00000000-0000-0000-0000-000000000000'::uuid))
  WHERE status IN ('PENDING','UNASSIGNED');
CREATE INDEX IF NOT EXISTS idx_business_cbb_owner_reconfirmation_inbox
  ON business_cbb_owner_reconfirmation_requests
    (tenant_id,factory_id,owner_role_id,status,requested_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_business_cbb_staleness_policy_scope
  ON business_cbb_staleness_policies (tenant_id,factory_id,target_type);

CREATE TABLE IF NOT EXISTS business_cbb_owner_reconfirmation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  factory_id UUID NOT NULL,
  request_id UUID NOT NULL,
  event_type VARCHAR(20) NOT NULL,
  request_version INTEGER NOT NULL,
  actor_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_business_cbb_owner_reconfirmation_event_request
    FOREIGN KEY (request_id,tenant_id,factory_id)
    REFERENCES business_cbb_owner_reconfirmation_requests(id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT chk_business_cbb_owner_reconfirmation_event_type CHECK (
    event_type IN ('REQUESTED','UNASSIGNED','RECONFIRMED','MARKED_STALE','SUPERSEDED')
  ),
  CONSTRAINT chk_business_cbb_owner_reconfirmation_event_version CHECK (request_version IN (1,2)),
  CONSTRAINT chk_business_cbb_owner_reconfirmation_event_reason CHECK (length(btrim(reason)) BETWEEN 10 AND 2000),
  CONSTRAINT chk_business_cbb_owner_reconfirmation_event_metadata CHECK (jsonb_typeof(metadata)='object'),
  CONSTRAINT uq_business_cbb_owner_reconfirmation_event_once
    UNIQUE (tenant_id,factory_id,request_id,event_type,request_version)
);
CREATE INDEX IF NOT EXISTS idx_business_cbb_owner_reconfirmation_events
  ON business_cbb_owner_reconfirmation_events (tenant_id,factory_id,request_id,created_at,id);

CREATE OR REPLACE FUNCTION factoryos_cbb_guard_staleness_policy_write()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $cbb_staleness_policy_guard$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM factoryos_current_tenant_id()
     OR NEW.updated_by IS DISTINCT FROM factoryos_current_user_id() THEN
    RAISE EXCEPTION 'CBB_STALENESS_POLICY_ACTOR_OR_TENANT_MISMATCH' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM factories f
    WHERE f.id=NEW.factory_id AND f.tenant_id=NEW.tenant_id
  ) THEN
    RAISE EXCEPTION 'CBB_STALENESS_POLICY_FACTORY_SCOPE_MISMATCH' USING ERRCODE='42501';
  END IF;
  PERFORM 1
  FROM business_blueprints bp
  JOIN business_acl acl ON acl.tenant_id=bp.tenant_id AND acl.factory_id=bp.factory_id
    AND acl.target_type='BLUEPRINT' AND acl.target_id=bp.id
    AND acl.field_name IS NULL AND acl.access_level='OWNER'
  JOIN roles r ON r.id=acl.role_id AND r.tenant_id=acl.tenant_id
  JOIN user_roles ur ON ur.role_id=r.id
  JOIN tenant_memberships tm ON tm.id=ur.membership_id AND tm.tenant_id=bp.tenant_id
  WHERE bp.tenant_id=NEW.tenant_id AND bp.factory_id=NEW.factory_id AND bp.status='ACTIVE'
    AND tm.user_id=NEW.updated_by AND tm.status='ACTIVE'
    AND (ur.factory_id IS NULL OR ur.factory_id=NEW.factory_id)
  LIMIT 1 FOR SHARE OF bp,acl,r,ur,tm;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CBB_STALENESS_POLICY_REQUIRES_ACTIVE_BLUEPRINT_OWNER' USING ERRCODE='42501';
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.policy_version IS DISTINCT FROM 1
       OR NEW.created_by IS DISTINCT FROM NEW.updated_by THEN
      RAISE EXCEPTION 'CBB_STALENESS_POLICY_MUST_START_AT_VERSION_ONE' USING ERRCODE='23514';
    END IF;
  ELSE
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.factory_id IS DISTINCT FROM OLD.factory_id
       OR NEW.target_type IS DISTINCT FROM OLD.target_type
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.policy_version IS DISTINCT FROM OLD.policy_version+1 THEN
      RAISE EXCEPTION 'CBB_STALENESS_POLICY_SCOPE_AND_VERSION_ARE_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$cbb_staleness_policy_guard$;

CREATE OR REPLACE FUNCTION factoryos_cbb_guard_owner_reconfirmation_request_write()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $cbb_owner_reconfirmation_guard$
DECLARE
  v_owner_grant BOOLEAN;
  v_active_owner BOOLEAN;
  v_target_exists BOOLEAN;
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_REQUESTS_CANNOT_BE_DELETED' USING ERRCODE='55000';
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM factoryos_current_tenant_id() THEN
    RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_TENANT_MISMATCH' USING ERRCODE='42501';
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.requested_by IS DISTINCT FROM factoryos_current_user_id()
       OR NEW.request_version IS DISTINCT FROM 1
       OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL
       OR NEW.decision_reason IS NOT NULL
       OR (NEW.owner_role_id IS NULL AND NEW.status IS DISTINCT FROM 'UNASSIGNED')
       OR (NEW.owner_role_id IS NOT NULL AND NEW.status IS DISTINCT FROM 'PENDING')
       OR NOT EXISTS (
         SELECT 1 FROM business_cbb_staleness_reviews sr
         WHERE sr.id=NEW.staleness_review_id AND sr.tenant_id=NEW.tenant_id
           AND sr.factory_id=NEW.factory_id AND sr.blueprint_id=NEW.blueprint_id
           AND sr.blueprint_version_id=NEW.blueprint_version_id
           AND sr.target_type=NEW.target_type AND sr.target_id=NEW.target_id
           AND sr.review_status='OPEN'
       )
       OR NOT EXISTS (
         SELECT 1 FROM business_blueprints b
         WHERE b.id=NEW.blueprint_id AND b.tenant_id=NEW.tenant_id
           AND b.factory_id=NEW.factory_id AND b.current_version_id=NEW.blueprint_version_id
           AND b.status='ACTIVE'
       ) THEN
      RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_REQUEST_MUST_START_PENDING_AS_SCANNER' USING ERRCODE='42501';
    END IF;
    IF NEW.owner_role_id IS NOT NULL THEN
      PERFORM 1
      FROM tenant_memberships tm
      JOIN user_roles ur ON ur.membership_id=tm.id
      JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
      JOIN business_acl acl ON acl.role_id=ur.role_id AND acl.tenant_id=tm.tenant_id
        AND acl.factory_id=NEW.factory_id AND acl.target_type=NEW.target_type
        AND acl.target_id=NEW.target_id AND acl.field_name IS NULL AND acl.access_level='OWNER'
      WHERE tm.tenant_id=NEW.tenant_id AND tm.status='ACTIVE'
        AND ur.role_id=NEW.owner_role_id AND (ur.factory_id IS NULL OR ur.factory_id=NEW.factory_id)
      LIMIT 1 FOR SHARE OF tm,ur,r,acl;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_ROLE_IS_NOT_CURRENT_ACTIVE_OWNER' USING ERRCODE='42501';
      END IF;
    END IF;

    CASE NEW.target_type
      WHEN 'ENTITY' THEN
        PERFORM 1 FROM business_entities t WHERE t.id=NEW.target_id
          AND t.tenant_id=NEW.tenant_id AND t.factory_id=NEW.factory_id
          AND t.blueprint_version_id=NEW.blueprint_version_id FOR SHARE;
      WHEN 'RELATION' THEN
        PERFORM 1 FROM business_relations t WHERE t.id=NEW.target_id
          AND t.tenant_id=NEW.tenant_id AND t.factory_id=NEW.factory_id
          AND t.blueprint_version_id=NEW.blueprint_version_id FOR SHARE;
      WHEN 'PROCESS' THEN
        PERFORM 1 FROM business_processes t WHERE t.id=NEW.target_id
          AND t.tenant_id=NEW.tenant_id AND t.factory_id=NEW.factory_id
          AND t.blueprint_version_id=NEW.blueprint_version_id FOR SHARE;
      WHEN 'PROCESS_STEP' THEN
        PERFORM 1 FROM business_process_steps t WHERE t.id=NEW.target_id
          AND t.tenant_id=NEW.tenant_id AND t.factory_id=NEW.factory_id
          AND t.blueprint_version_id=NEW.blueprint_version_id FOR SHARE;
      WHEN 'RULE' THEN
        PERFORM 1 FROM business_rules t WHERE t.id=NEW.target_id
          AND t.tenant_id=NEW.tenant_id AND t.factory_id=NEW.factory_id
          AND t.blueprint_version_id=NEW.blueprint_version_id FOR SHARE;
      WHEN 'TERM' THEN
        PERFORM 1 FROM business_terms t WHERE t.id=NEW.target_id
          AND t.tenant_id=NEW.tenant_id AND t.factory_id=NEW.factory_id
          AND t.blueprint_version_id=NEW.blueprint_version_id FOR SHARE;
      WHEN 'EXCEPTION' THEN
        PERFORM 1 FROM business_exceptions t WHERE t.id=NEW.target_id
          AND t.tenant_id=NEW.tenant_id AND t.factory_id=NEW.factory_id
          AND t.blueprint_version_id=NEW.blueprint_version_id FOR SHARE;
      ELSE
        RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_TARGET_TYPE_INVALID' USING ERRCODE='23514';
    END CASE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_TARGET_VERSION_MISMATCH' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.factory_id IS DISTINCT FROM OLD.factory_id
     OR NEW.blueprint_id IS DISTINCT FROM OLD.blueprint_id
     OR NEW.blueprint_version_id IS DISTINCT FROM OLD.blueprint_version_id
     OR NEW.staleness_review_id IS DISTINCT FROM OLD.staleness_review_id
     OR NEW.target_type IS DISTINCT FROM OLD.target_type
     OR NEW.target_id IS DISTINCT FROM OLD.target_id
     OR NEW.owner_role_id IS DISTINCT FROM OLD.owner_role_id
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
     OR NEW.request_reason IS DISTINCT FROM OLD.request_reason
     OR NEW.last_evidence_at IS DISTINCT FROM OLD.last_evidence_at
     OR NEW.stale_after_days IS DISTINCT FROM OLD.stale_after_days
     OR OLD.status NOT IN ('PENDING','UNASSIGNED')
     OR NEW.status NOT IN ('RECONFIRMED','MARKED_STALE','SUPERSEDED')
     OR NEW.request_version IS DISTINCT FROM OLD.request_version+1
     OR NEW.decided_by IS DISTINCT FROM factoryos_current_user_id()
     OR NEW.decided_by IS NULL OR NEW.decided_at IS NULL
     OR NEW.decision_reason IS NULL THEN
    RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_REQUEST_TRANSITION_INVALID' USING ERRCODE='23514';
  END IF;
  IF NEW.status IN ('RECONFIRMED','MARKED_STALE') THEN
    IF NEW.owner_role_id IS NULL OR NEW.decided_by IS NOT DISTINCT FROM NEW.requested_by THEN
      RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_REQUIRES_INDEPENDENT_OWNER' USING ERRCODE='42501';
    END IF;
    PERFORM 1
    FROM tenant_memberships tm
    JOIN user_roles ur ON ur.membership_id=tm.id
    JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
    JOIN business_acl acl ON acl.role_id=ur.role_id AND acl.tenant_id=tm.tenant_id
      AND acl.factory_id=NEW.factory_id AND acl.target_type=NEW.target_type
      AND acl.target_id=NEW.target_id AND acl.field_name IS NULL AND acl.access_level='OWNER'
    WHERE tm.tenant_id=NEW.tenant_id AND tm.user_id=NEW.decided_by AND tm.status='ACTIVE'
      AND ur.role_id=NEW.owner_role_id AND (ur.factory_id IS NULL OR ur.factory_id=NEW.factory_id)
    LIMIT 1 FOR SHARE OF tm,ur,r,acl;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_ACTOR_NO_LONGER_OWNER' USING ERRCODE='42501';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM business_cbb_staleness_reviews sr
      WHERE sr.id=NEW.staleness_review_id AND sr.tenant_id=NEW.tenant_id
        AND sr.factory_id=NEW.factory_id AND sr.review_status=NEW.status
    ) THEN
      RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_REVIEW_DECISION_MISMATCH' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM business_blueprints bp
      WHERE bp.id=NEW.blueprint_id AND bp.tenant_id=NEW.tenant_id
        AND bp.factory_id=NEW.factory_id AND bp.current_version_id=NEW.blueprint_version_id
        AND bp.status='ACTIVE'
    ) THEN
      RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_BLUEPRINT_VERSION_ADVANCED' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$cbb_owner_reconfirmation_guard$;

CREATE OR REPLACE FUNCTION factoryos_cbb_guard_owner_reconfirmation_event_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $cbb_owner_reconfirmation_event_guard$
DECLARE
  v_status TEXT;
  v_version INTEGER;
  v_requester UUID;
  v_decider UUID;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM factoryos_current_tenant_id()
     OR NEW.actor_user_id IS DISTINCT FROM factoryos_current_user_id() THEN
    RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_EVENT_ACTOR_OR_TENANT_MISMATCH' USING ERRCODE='42501';
  END IF;
  SELECT status,request_version,requested_by,decided_by
    INTO v_status,v_version,v_requester,v_decider
  FROM business_cbb_owner_reconfirmation_requests
  WHERE id=NEW.request_id AND tenant_id=NEW.tenant_id AND factory_id=NEW.factory_id;
  IF NOT FOUND OR NEW.request_version IS DISTINCT FROM v_version THEN
    RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_EVENT_VERSION_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF NEW.event_type='REQUESTED' THEN
    IF v_status IS DISTINCT FROM 'PENDING' OR v_version IS DISTINCT FROM 1
       OR NEW.actor_user_id IS DISTINCT FROM v_requester THEN
      RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_EVENT_INVALID_REQUESTED' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.event_type='UNASSIGNED' THEN
    IF v_status IS DISTINCT FROM 'UNASSIGNED' OR v_version IS DISTINCT FROM 1
       OR NEW.actor_user_id IS DISTINCT FROM v_requester THEN
      RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_EVENT_INVALID_UNASSIGNED' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.event_type IN ('RECONFIRMED','MARKED_STALE','SUPERSEDED') THEN
    IF v_status IS DISTINCT FROM NEW.event_type
       OR v_version IS DISTINCT FROM 2 OR NEW.actor_user_id IS DISTINCT FROM v_decider THEN
      RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_EVENT_INVALID_DECISION' USING ERRCODE='23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_EVENT_TYPE_INVALID' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$cbb_owner_reconfirmation_event_guard$;

CREATE OR REPLACE FUNCTION factoryos_cbb_reject_owner_reconfirmation_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $cbb_owner_reconfirmation_immutable$
BEGIN
  RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_EVENTS_ARE_APPEND_ONLY' USING ERRCODE='55000';
END;
$cbb_owner_reconfirmation_immutable$;

CREATE OR REPLACE FUNCTION factoryos_cbb_require_owner_reconfirmation_event()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $cbb_owner_reconfirmation_required$
DECLARE
  v_event_type TEXT;
  v_actor UUID;
BEGIN
  IF NEW.status='PENDING' THEN
    v_event_type := 'REQUESTED'; v_actor := NEW.requested_by;
  ELSIF NEW.status='UNASSIGNED' THEN
    v_event_type := 'UNASSIGNED'; v_actor := NEW.requested_by;
  ELSE
    v_event_type := NEW.status; v_actor := NEW.decided_by;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM business_cbb_owner_reconfirmation_events e
    WHERE e.request_id=NEW.id AND e.tenant_id=NEW.tenant_id AND e.factory_id=NEW.factory_id
      AND e.event_type=v_event_type AND e.request_version=NEW.request_version
      AND e.actor_user_id=v_actor
  ) THEN
    RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_EVENT_REQUIRED_AT_COMMIT' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$cbb_owner_reconfirmation_required$;

DROP TRIGGER IF EXISTS business_cbb_staleness_policies_guard ON business_cbb_staleness_policies;
CREATE TRIGGER business_cbb_staleness_policies_guard
BEFORE INSERT OR UPDATE ON business_cbb_staleness_policies
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_guard_staleness_policy_write();

DROP TRIGGER IF EXISTS business_cbb_owner_reconfirmation_requests_guard ON business_cbb_owner_reconfirmation_requests;
CREATE TRIGGER business_cbb_owner_reconfirmation_requests_guard
BEFORE INSERT OR UPDATE OR DELETE ON business_cbb_owner_reconfirmation_requests
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_guard_owner_reconfirmation_request_write();

DROP TRIGGER IF EXISTS business_cbb_owner_reconfirmation_events_guard_insert ON business_cbb_owner_reconfirmation_events;
CREATE TRIGGER business_cbb_owner_reconfirmation_events_guard_insert
BEFORE INSERT ON business_cbb_owner_reconfirmation_events
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_guard_owner_reconfirmation_event_insert();
DROP TRIGGER IF EXISTS business_cbb_owner_reconfirmation_events_immutable ON business_cbb_owner_reconfirmation_events;
CREATE TRIGGER business_cbb_owner_reconfirmation_events_immutable
BEFORE UPDATE OR DELETE ON business_cbb_owner_reconfirmation_events
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_reject_owner_reconfirmation_event_mutation();

DROP TRIGGER IF EXISTS business_cbb_owner_reconfirmation_event_required ON business_cbb_owner_reconfirmation_requests;
CREATE CONSTRAINT TRIGGER business_cbb_owner_reconfirmation_event_required
AFTER INSERT OR UPDATE ON business_cbb_owner_reconfirmation_requests
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_require_owner_reconfirmation_event();

ALTER TABLE business_cbb_staleness_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_cbb_staleness_policies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS business_cbb_staleness_policies_tenant_isolation ON business_cbb_staleness_policies;
CREATE POLICY business_cbb_staleness_policies_tenant_isolation
ON business_cbb_staleness_policies USING (tenant_id=factoryos_current_tenant_id())
WITH CHECK (tenant_id=factoryos_current_tenant_id());

ALTER TABLE business_cbb_owner_reconfirmation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_cbb_owner_reconfirmation_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS business_cbb_owner_reconfirmation_requests_tenant_isolation ON business_cbb_owner_reconfirmation_requests;
CREATE POLICY business_cbb_owner_reconfirmation_requests_tenant_isolation
ON business_cbb_owner_reconfirmation_requests USING (tenant_id=factoryos_current_tenant_id())
WITH CHECK (tenant_id=factoryos_current_tenant_id());

ALTER TABLE business_cbb_owner_reconfirmation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_cbb_owner_reconfirmation_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS business_cbb_owner_reconfirmation_events_tenant_isolation ON business_cbb_owner_reconfirmation_events;
CREATE POLICY business_cbb_owner_reconfirmation_events_tenant_isolation
ON business_cbb_owner_reconfirmation_events USING (tenant_id=factoryos_current_tenant_id())
WITH CHECK (tenant_id=factoryos_current_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='factoryos_app') THEN
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_staleness_policies FROM factoryos_app';
    EXECUTE 'GRANT SELECT,INSERT,UPDATE ON TABLE public.business_cbb_staleness_policies TO factoryos_app';
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_owner_reconfirmation_requests FROM factoryos_app';
    EXECUTE 'GRANT SELECT,INSERT,UPDATE ON TABLE public.business_cbb_owner_reconfirmation_requests TO factoryos_app';
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_owner_reconfirmation_events FROM factoryos_app';
    EXECUTE 'GRANT SELECT,INSERT ON TABLE public.business_cbb_owner_reconfirmation_events TO factoryos_app';
  END IF;
END;
$$;

INSERT INTO factoryos_governance.tenant_relation_inventory (
  schema_name,relation_name,scope_model,data_category,export_disposition,
  erasure_disposition,audit_requirement,rationale
) VALUES
('public','business_cbb_staleness_policies','DIRECT_TENANT_ID','UNREVIEWED',
 'EXCLUDED','BLOCKED_UNREVIEWED','REVIEW_REQUIRED',
 'Factory-specific freshness policies affect whether business facts are retained in AI retrieval; changes are versioned and audit attributed.'),
('public','business_cbb_owner_reconfirmation_requests','DIRECT_TENANT_ID','UNREVIEWED',
 'EXCLUDED','BLOCKED_UNREVIEWED','REVIEW_REQUIRED',
 'Owner reconfirmation tasks preserve accountable decisions about business facts and remain outside generic export/erasure pending category review.'),
('public','business_cbb_owner_reconfirmation_events','DIRECT_TENANT_ID','UNREVIEWED',
 'EXCLUDED','BLOCKED_UNREVIEWED','REVIEW_REQUIRED',
 'Append-only owner reconfirmation decision history preserves who confirmed or marked a fact stale.')
ON CONFLICT (schema_name,relation_name) DO NOTHING;

INSERT INTO factoryos_governance.tenant_relation_ownership_reviews (
  schema_name,relation_name,ownership_class,evidence_type,evidence_detail,
  scope_predicate,export_disposition,erasure_disposition,review_status
) VALUES
('public','business_cbb_staleness_policies','DIRECT_TENANT','DIRECT_TENANT_COLUMN_AND_RLS',
 'Migration 246 installs direct tenant RLS, factory-scoped policy keys, a bounded 1-3650 day window and version/actor guard.',
 'tenant_id=public.factoryos_current_tenant_id()','EXCLUDED','BLOCKED_UNREVIEWED','VERIFIED'),
('public','business_cbb_owner_reconfirmation_requests','DIRECT_TENANT','DIRECT_TENANT_COLUMN_AND_RLS',
 'Migration 246 installs direct tenant RLS, same-scope Blueprint/version/review references and a guarded single decision transition.',
 'tenant_id=public.factoryos_current_tenant_id()','EXCLUDED','BLOCKED_UNREVIEWED','VERIFIED'),
('public','business_cbb_owner_reconfirmation_events','DIRECT_TENANT','DIRECT_TENANT_COLUMN_AND_RLS',
 'Migration 246 installs tenant RLS and a trigger-protected append-only event ledger tied to the same-scope owner request.',
 'tenant_id=public.factoryos_current_tenant_id()','EXCLUDED','BLOCKED_UNREVIEWED','VERIFIED')
ON CONFLICT DO NOTHING;

INSERT INTO schema_migrations(version,checksum)
VALUES ('246_cbb_configurable_staleness_owner_reconfirm',NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
