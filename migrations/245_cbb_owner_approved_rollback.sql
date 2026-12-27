BEGIN;

-- CBB FR-CBB-22: process-owner approval is a prerequisite to restoring a
-- historical blueprint snapshot. The request captures the exact owner-role
-- assignments for every process in both the active and restore versions.

-- Structural same-blueprint binding for every rollback version reference.
CREATE UNIQUE INDEX IF NOT EXISTS uq_cbb_blueprint_version_identity_scope
  ON business_blueprint_versions (id,blueprint_id,tenant_id,factory_id);

CREATE TABLE IF NOT EXISTS business_cbb_rollback_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  factory_id UUID NOT NULL,
  blueprint_id UUID NOT NULL,
  from_version_id UUID NOT NULL,
  restore_version_id UUID NOT NULL,
  reason TEXT NOT NULL,
  correlation_id UUID,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  version INTEGER NOT NULL DEFAULT 1,
  requested_by UUID NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  executed_by UUID,
  executed_at TIMESTAMPTZ,
  to_version_id UUID,
  CONSTRAINT uq_cbb_rollback_request_scope UNIQUE (id,tenant_id,factory_id),
  CONSTRAINT fk_cbb_rollback_request_blueprint
    FOREIGN KEY (blueprint_id,tenant_id,factory_id)
    REFERENCES business_blueprints (id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_request_from_version
    FOREIGN KEY (from_version_id,blueprint_id,tenant_id,factory_id)
    REFERENCES business_blueprint_versions (id,blueprint_id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_request_restore_version
    FOREIGN KEY (restore_version_id,blueprint_id,tenant_id,factory_id)
    REFERENCES business_blueprint_versions (id,blueprint_id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_request_to_version
    FOREIGN KEY (to_version_id,blueprint_id,tenant_id,factory_id)
    REFERENCES business_blueprint_versions (id,blueprint_id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_requester FOREIGN KEY (requested_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_executor FOREIGN KEY (executed_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT chk_cbb_rollback_request_reason
    CHECK (length(btrim(reason)) BETWEEN 10 AND 2000),
  CONSTRAINT chk_cbb_rollback_request_status
    CHECK (status IN ('PENDING','APPROVED','REJECTED','STALE','EXECUTED')),
  CONSTRAINT chk_cbb_rollback_request_version CHECK (version >= 1),
  CONSTRAINT chk_cbb_rollback_request_execution
    CHECK (
      (status = 'EXECUTED' AND executed_by IS NOT NULL AND executed_at IS NOT NULL AND to_version_id IS NOT NULL)
      OR (status <> 'EXECUTED' AND executed_by IS NULL AND executed_at IS NULL AND to_version_id IS NULL)
    ),
  CONSTRAINT chk_cbb_rollback_request_distinct_versions CHECK (from_version_id <> restore_version_id)
);

CREATE INDEX IF NOT EXISTS idx_cbb_rollback_requests_scope_status
  ON business_cbb_rollback_requests (tenant_id,factory_id,status,requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_cbb_rollback_requests_requester
  ON business_cbb_rollback_requests (tenant_id,factory_id,requested_by,requested_at DESC);

CREATE TABLE IF NOT EXISTS business_cbb_rollback_owner_requirements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  factory_id UUID NOT NULL,
  request_id UUID NOT NULL,
  process_id UUID NOT NULL,
  process_version_id UUID NOT NULL,
  process_name VARCHAR(300) NOT NULL,
  role_id UUID NOT NULL,
  role_code VARCHAR(100) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_cbb_rollback_owner_requirement UNIQUE (request_id,process_id,process_version_id,role_id),
  CONSTRAINT uq_cbb_rollback_owner_requirement_scope UNIQUE (id,request_id,tenant_id,factory_id),
  CONSTRAINT fk_cbb_rollback_owner_requirement_request
    FOREIGN KEY (request_id,tenant_id,factory_id)
    REFERENCES business_cbb_rollback_requests (id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_owner_requirement_process
    FOREIGN KEY (process_id,tenant_id,factory_id,process_version_id)
    REFERENCES business_processes (id,tenant_id,factory_id,blueprint_version_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_owner_requirement_role
    FOREIGN KEY (role_id,tenant_id)
    REFERENCES roles (id,tenant_id) ON DELETE RESTRICT,
  CONSTRAINT chk_cbb_rollback_owner_process_name CHECK (length(btrim(process_name)) BETWEEN 1 AND 300),
  CONSTRAINT chk_cbb_rollback_owner_role_code CHECK (length(btrim(role_code)) BETWEEN 1 AND 100)
);

CREATE INDEX IF NOT EXISTS idx_cbb_rollback_owner_requirements_request
  ON business_cbb_rollback_owner_requirements (tenant_id,factory_id,request_id,process_version_id,process_id);

CREATE TABLE IF NOT EXISTS business_cbb_rollback_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  factory_id UUID NOT NULL,
  request_id UUID NOT NULL,
  requirement_id UUID NOT NULL,
  decision VARCHAR(10) NOT NULL,
  reason TEXT NOT NULL,
  approver_user_id UUID NOT NULL,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_cbb_rollback_owner_decision UNIQUE (request_id,requirement_id),
  CONSTRAINT fk_cbb_rollback_approval_requirement
    FOREIGN KEY (requirement_id,request_id,tenant_id,factory_id)
    REFERENCES business_cbb_rollback_owner_requirements (id,request_id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_approval_request
    FOREIGN KEY (request_id,tenant_id,factory_id)
    REFERENCES business_cbb_rollback_requests (id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_rollback_approval_actor
    FOREIGN KEY (approver_user_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT chk_cbb_rollback_approval_decision CHECK (decision IN ('APPROVE','REJECT')),
  CONSTRAINT chk_cbb_rollback_approval_reason CHECK (length(btrim(reason)) BETWEEN 10 AND 2000)
);

CREATE INDEX IF NOT EXISTS idx_cbb_rollback_approvals_request
  ON business_cbb_rollback_approvals (tenant_id,factory_id,request_id,decided_at);

CREATE OR REPLACE FUNCTION factoryos_cbb_guard_rollback_approval_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $cbb_rollback_approval_guard$
DECLARE
  v_actor UUID;
  v_requester UUID;
  v_role_id UUID;
  v_process_id UUID;
  v_request_status VARCHAR(20);
BEGIN
  v_actor := factoryos_current_user_id();
  IF v_actor IS NULL OR NEW.approver_user_id IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_APPROVAL_ACTOR_MISMATCH'
      USING ERRCODE='42501';
  END IF;

  SELECT r.requested_by,r.status,q.role_id,q.process_id
    INTO v_requester,v_request_status,v_role_id,v_process_id
  FROM business_cbb_rollback_owner_requirements q
  JOIN business_cbb_rollback_requests r
    ON r.id=q.request_id AND r.tenant_id=q.tenant_id AND r.factory_id=q.factory_id
  WHERE q.id=NEW.requirement_id
    AND q.request_id=NEW.request_id
    AND q.tenant_id=NEW.tenant_id
    AND q.factory_id=NEW.factory_id
  FOR SHARE OF r,q;

  IF NOT FOUND OR v_request_status IS DISTINCT FROM 'PENDING' THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_APPROVAL_REQUEST_NOT_PENDING'
      USING ERRCODE='23514';
  END IF;

  IF v_requester IS NOT DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUESTER_CANNOT_APPROVE'
      USING ERRCODE='42501';
  END IF;

  -- Serialize direct SQL approvals with process ACL mutations, then hold
  -- the matching owner/membership rows stable through the approval insert.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'cbb-acl-target:' || NEW.tenant_id::text || ':' || NEW.factory_id::text ||
    ':PROCESS:' || v_process_id::text, 0
  ));

  PERFORM 1
  FROM business_acl a
  JOIN user_roles ur
    ON ur.role_id=a.role_id
   AND (ur.factory_id IS NULL OR ur.factory_id=NEW.factory_id)
  JOIN tenant_memberships tm
    ON tm.id=ur.membership_id
   AND tm.tenant_id=NEW.tenant_id
   AND tm.user_id=v_actor
   AND tm.status='ACTIVE'
  JOIN users u
    ON u.id=tm.user_id AND u.status='ACTIVE'
  WHERE a.tenant_id=NEW.tenant_id
    AND a.factory_id=NEW.factory_id
    AND a.role_id=v_role_id
    AND a.target_type='PROCESS'
    AND a.target_id=v_process_id
    AND a.field_name IS NULL
    AND a.access_level='OWNER'
  FOR SHARE OF a,ur,tm,u;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_APPROVER_NOT_ACTIVE_PROCESS_OWNER'
      USING ERRCODE='42501';
  END IF;

  RETURN NEW;
END;
$cbb_rollback_approval_guard$;

DROP TRIGGER IF EXISTS business_cbb_rollback_approvals_actor_guard
  ON business_cbb_rollback_approvals;
CREATE TRIGGER business_cbb_rollback_approvals_actor_guard
BEFORE INSERT ON business_cbb_rollback_approvals
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_guard_rollback_approval_insert();

CREATE OR REPLACE FUNCTION factoryos_cbb_guard_rollback_request_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW.tenant_id,NEW.factory_id,NEW.blueprint_id,NEW.from_version_id,NEW.restore_version_id,
    NEW.reason,NEW.correlation_id,NEW.requested_by,NEW.requested_at
  ) IS DISTINCT FROM ROW(
    OLD.tenant_id,OLD.factory_id,OLD.blueprint_id,OLD.from_version_id,OLD.restore_version_id,
    OLD.reason,OLD.correlation_id,OLD.requested_by,OLD.requested_at
  ) THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_IMMUTABLE_FIELDS';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_VERSION_MUST_ADVANCE';
  END IF;
  IF NOT (
    (OLD.status='PENDING' AND NEW.status IN ('PENDING','APPROVED','REJECTED','STALE'))
    OR (OLD.status='APPROVED' AND NEW.status IN ('EXECUTED','STALE'))
  ) THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_INVALID_TRANSITION';
  END IF;
  IF NEW.status='EXECUTED' AND (
    NEW.executed_by IS NULL OR NEW.executed_at IS NULL OR NEW.to_version_id IS NULL
  ) THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_EXECUTION_RECEIPT_REQUIRED';
  END IF;
  IF NEW.status<>'EXECUTED' AND (
    NEW.executed_by IS NOT NULL OR NEW.executed_at IS NOT NULL OR NEW.to_version_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_EXECUTION_FIELDS_FORBIDDEN';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS business_cbb_rollback_request_guard ON business_cbb_rollback_requests;
CREATE TRIGGER business_cbb_rollback_request_guard
BEFORE UPDATE ON business_cbb_rollback_requests
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_guard_rollback_request_update();

DROP TRIGGER IF EXISTS business_cbb_rollback_requests_no_delete ON business_cbb_rollback_requests;
CREATE TRIGGER business_cbb_rollback_requests_no_delete
BEFORE DELETE ON business_cbb_rollback_requests
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_reject_governance_history_mutation();

DROP TRIGGER IF EXISTS business_cbb_rollback_owner_requirements_immutable ON business_cbb_rollback_owner_requirements;
CREATE TRIGGER business_cbb_rollback_owner_requirements_immutable
BEFORE UPDATE OR DELETE ON business_cbb_rollback_owner_requirements
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_reject_governance_history_mutation();

DROP TRIGGER IF EXISTS business_cbb_rollback_approvals_immutable ON business_cbb_rollback_approvals;
CREATE TRIGGER business_cbb_rollback_approvals_immutable
BEFORE UPDATE OR DELETE ON business_cbb_rollback_approvals
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_reject_governance_history_mutation();

ALTER TABLE business_cbb_rollback_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_cbb_rollback_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS business_cbb_rollback_requests_tenant_isolation ON business_cbb_rollback_requests;
CREATE POLICY business_cbb_rollback_requests_tenant_isolation
ON business_cbb_rollback_requests
USING (tenant_id=factoryos_current_tenant_id())
WITH CHECK (tenant_id=factoryos_current_tenant_id());

ALTER TABLE business_cbb_rollback_owner_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_cbb_rollback_owner_requirements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS business_cbb_rollback_owner_requirements_tenant_isolation ON business_cbb_rollback_owner_requirements;
CREATE POLICY business_cbb_rollback_owner_requirements_tenant_isolation
ON business_cbb_rollback_owner_requirements
USING (tenant_id=factoryos_current_tenant_id())
WITH CHECK (tenant_id=factoryos_current_tenant_id());

ALTER TABLE business_cbb_rollback_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_cbb_rollback_approvals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS business_cbb_rollback_approvals_tenant_isolation ON business_cbb_rollback_approvals;
CREATE POLICY business_cbb_rollback_approvals_tenant_isolation
ON business_cbb_rollback_approvals
USING (tenant_id=factoryos_current_tenant_id())
WITH CHECK (tenant_id=factoryos_current_tenant_id());

DO $cbb_rollback_runtime_access$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='factoryos_app') THEN
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_rollback_requests FROM factoryos_app';
    EXECUTE 'GRANT SELECT,INSERT,UPDATE ON TABLE public.business_cbb_rollback_requests TO factoryos_app';

    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_rollback_owner_requirements FROM factoryos_app';
    EXECUTE 'GRANT SELECT,INSERT ON TABLE public.business_cbb_rollback_owner_requirements TO factoryos_app';

    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_rollback_approvals FROM factoryos_app';
    EXECUTE 'GRANT SELECT,INSERT ON TABLE public.business_cbb_rollback_approvals TO factoryos_app';
  END IF;
END;
$cbb_rollback_runtime_access$;

INSERT INTO schema_migrations (version,checksum)
VALUES ('245_cbb_owner_approved_rollback',NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
