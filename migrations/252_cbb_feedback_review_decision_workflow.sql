BEGIN;

-- Review feedback without mutating the append-only business_feedback ledger.
-- Every review status transition is an immutable INTERNAL audit event.
CREATE INDEX IF NOT EXISTS idx_audit_cbb_feedback_review_history
  ON public.audit_events (tenant_id, factory_id, resource_id, created_at DESC, id DESC)
  WHERE event_type = 'BUSINESS_MODEL_FEEDBACK'
    AND resource_type = 'BUSINESS_FEEDBACK'
    AND action IN ('ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED');

CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_cbb_feedback_review_idempotency
  ON public.audit_events (
    tenant_id,
    factory_id,
    resource_id,
    (payload->>'idempotencyKey')
  )
  WHERE event_type = 'BUSINESS_MODEL_FEEDBACK'
    AND resource_type = 'BUSINESS_FEEDBACK'
    AND action IN ('ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED');

CREATE OR REPLACE FUNCTION public.factoryos_guard_cbb_feedback_review_event_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_feedback public.business_feedback%ROWTYPE;
  v_current_status text := 'OPEN';
  v_current_version integer := 0;
  v_review_version integer;
  v_decision_reason text;
  v_submitter_response text;
  v_expected_idempotency_key text;
BEGIN
  IF NEW.event_type <> 'BUSINESS_MODEL_FEEDBACK'
     OR NEW.resource_type <> 'BUSINESS_FEEDBACK'
     OR NEW.action NOT IN ('ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED') THEN
    RETURN NEW;
  END IF;

  IF NEW.tenant_id IS NULL OR NEW.factory_id IS NULL
     OR NEW.resource_id IS NULL OR NEW.actor_user_id IS NULL
     OR NEW.data_class IS DISTINCT FROM 'INTERNAL'
     OR jsonb_typeof(NEW.payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_EVENT_SCOPE_OR_CLASSIFICATION_INVALID'
      USING ERRCODE = '23514';
  END IF;

  IF nullif(current_setting('app.tenant_id', true), '') IS DISTINCT FROM NEW.tenant_id::text
     OR nullif(current_setting('app.user_id', true), '') IS DISTINCT FROM NEW.actor_user_id::text THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_EVENT_MUST_MATCH_AUTHENTICATED_DATABASE_CONTEXT'
      USING ERRCODE = '42501';
  END IF;

  -- Serialize all review transitions for this feedback resource, including
  -- direct runtime-role inserts that do not pass through the application service.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    NEW.tenant_id::text || ':' || NEW.factory_id::text || ':' || NEW.resource_id::text,
    252
  ));

  SELECT * INTO v_feedback
  FROM public.business_feedback f
  WHERE f.tenant_id = NEW.tenant_id
    AND f.factory_id = NEW.factory_id
    AND f.id = NEW.resource_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_TARGET_NOT_FOUND_IN_FACTORY'
      USING ERRCODE = '23503';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.factories f
    WHERE f.id = NEW.factory_id AND f.tenant_id = NEW.tenant_id
  ) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_FACTORY_TENANT_MISMATCH'
      USING ERRCODE = '23503';
  END IF;

  IF v_feedback.created_by IS NOT NULL AND v_feedback.created_by = NEW.actor_user_id THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_SUBMITTER_CANNOT_REVIEW_OWN_FEEDBACK'
      USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.users u
    JOIN public.tenant_memberships tm
      ON tm.user_id = u.id
     AND tm.tenant_id = NEW.tenant_id
     AND tm.status = 'ACTIVE'
    JOIN public.user_roles ur
      ON ur.membership_id = tm.id
     AND (ur.factory_id IS NULL OR ur.factory_id = NEW.factory_id)
    JOIN public.roles r
      ON r.id = ur.role_id
     AND r.tenant_id = NEW.tenant_id
    JOIN public.role_permissions rp
      ON rp.role_id = r.id
    JOIN public.permissions p
      ON p.id = rp.permission_id
     AND p.code = 'ai.business.review'
    WHERE u.id = NEW.actor_user_id
      AND u.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEWER_REQUIRES_ACTIVE_FACTORY_REVIEW_PERMISSION'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.payload->>'factoryId' IS DISTINCT FROM NEW.factory_id::text
     OR NEW.payload->>'subjectType' IS DISTINCT FROM v_feedback.subject_type
     OR NEW.payload->>'subjectId' IS DISTINCT FROM v_feedback.subject_id::text
     OR NEW.payload->>'feedbackType' IS DISTINCT FROM v_feedback.feedback_type
     OR NEW.payload->>'status' IS DISTINCT FROM NEW.action
     OR NEW.payload->>'result' IS DISTINCT FROM 'REVIEWED' THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_EVENT_SOURCE_BINDING_MISMATCH'
      USING ERRCODE = '23514';
  END IF;

  v_decision_reason := btrim(COALESCE(NEW.payload->>'decisionReason', ''));
  v_submitter_response := NULLIF(btrim(COALESCE(NEW.payload->>'submitterResponse', '')), '');
  IF length(v_decision_reason) NOT BETWEEN 10 AND 2000 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_DECISION_REASON_INVALID'
      USING ERRCODE = '23514';
  END IF;
  IF v_submitter_response IS NOT NULL AND length(v_submitter_response) NOT BETWEEN 10 AND 2000 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_SUBMITTER_RESPONSE_INVALID'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.action IN ('RESOLVED', 'DISMISSED') AND v_submitter_response IS NULL THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_TERMINAL_DECISION_REQUIRES_SUBMITTER_RESPONSE'
      USING ERRCODE = '23514';
  END IF;

  IF COALESCE(NEW.payload->>'reviewVersion', '') !~ '^[1-9][0-9]{0,9}$'
     OR COALESCE(NEW.payload->>'requestHash', '') !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_VERSION_OR_REQUEST_HASH_INVALID'
      USING ERRCODE = '23514';
  END IF;
  v_review_version := (NEW.payload->>'reviewVersion')::integer;
  IF v_review_version < 1 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_VERSION_INVALID'
      USING ERRCODE = '23514';
  END IF;

  v_expected_idempotency_key := 'feedback-review:' || NEW.resource_id::text || ':'
    || NEW.actor_user_id::text || ':' || (v_review_version - 1)::text || ':' || NEW.action;
  IF NEW.payload->>'idempotencyKey' IS DISTINCT FROM v_expected_idempotency_key THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_IDEMPOTENCY_KEY_INVALID'
      USING ERRCODE = '23514';
  END IF;

  SELECT e.action, (e.payload->>'reviewVersion')::integer
    INTO v_current_status, v_current_version
  FROM public.audit_events e
  WHERE e.tenant_id = NEW.tenant_id
    AND e.factory_id = NEW.factory_id
    AND e.event_type = 'BUSINESS_MODEL_FEEDBACK'
    AND e.resource_type = 'BUSINESS_FEEDBACK'
    AND e.resource_id = NEW.resource_id
    AND e.action IN ('ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED')
  ORDER BY (e.payload->>'reviewVersion')::integer DESC, e.created_at DESC, e.id DESC
  LIMIT 1;

  IF NOT FOUND THEN
    v_current_status := 'OPEN';
    v_current_version := 0;
  END IF;

  IF v_review_version <> v_current_version + 1 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_VERSION_CONFLICT'
      USING ERRCODE = '40001';
  END IF;

  IF NOT (
    (v_current_status = 'OPEN' AND NEW.action IN ('ACKNOWLEDGED', 'DISMISSED'))
    OR (v_current_status = 'ACKNOWLEDGED' AND NEW.action IN ('IN_PROGRESS', 'RESOLVED', 'DISMISSED'))
    OR (v_current_status = 'IN_PROGRESS' AND NEW.action IN ('RESOLVED', 'DISMISSED'))
  ) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_INVALID_STATE_TRANSITION'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

-- Runtime audit_events access is append-only. The generic CI/database
-- provisioning baseline may grant broad table DML; explicitly remove mutation
-- privileges for the application role while retaining existing SELECT/INSERT.
DO $feedback_review_audit_runtime_privileges$
DECLARE
  v_app_role oid;
BEGIN
  SELECT oid INTO v_app_role FROM pg_roles WHERE rolname='factoryos_app';
  IF v_app_role IS NOT NULL THEN
    EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_events FROM factoryos_app';

    IF has_table_privilege('factoryos_app','public.audit_events','UPDATE')
       OR has_table_privilege('factoryos_app','public.audit_events','DELETE')
       OR has_table_privilege('factoryos_app','public.audit_events','TRUNCATE') THEN
      RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_AUDIT_RUNTIME_MUTATION_PRIVILEGE_PRESENT';
    END IF;
    IF NOT has_table_privilege('factoryos_app','public.audit_events','SELECT')
       OR NOT has_table_privilege('factoryos_app','public.audit_events','INSERT') THEN
      RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_AUDIT_RUNTIME_READ_INSERT_PRIVILEGE_MISSING';
    END IF;
  END IF;
END;
$feedback_review_audit_runtime_privileges$;

CREATE OR REPLACE FUNCTION public.factoryos_guard_cbb_feedback_review_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $cbb_feedback_review_mutation$
BEGIN
  IF (OLD.event_type = 'BUSINESS_MODEL_FEEDBACK'
      AND OLD.resource_type = 'BUSINESS_FEEDBACK'
      AND OLD.action IN ('ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED'))
     OR (TG_OP = 'UPDATE'
      AND NEW.event_type = 'BUSINESS_MODEL_FEEDBACK'
      AND NEW.resource_type = 'BUSINESS_FEEDBACK'
      AND NEW.action IN ('ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED')) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_EVENTS_ARE_APPEND_ONLY'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$cbb_feedback_review_mutation$;

DROP TRIGGER IF EXISTS cbb_feedback_review_event_insert_guard ON public.audit_events;
CREATE TRIGGER cbb_feedback_review_event_insert_guard
BEFORE INSERT ON public.audit_events
FOR EACH ROW EXECUTE FUNCTION public.factoryos_guard_cbb_feedback_review_event_insert();

DROP TRIGGER IF EXISTS cbb_feedback_review_event_append_only ON public.audit_events;
CREATE TRIGGER cbb_feedback_review_event_append_only
BEFORE UPDATE OR DELETE ON public.audit_events
FOR EACH ROW EXECUTE FUNCTION public.factoryos_guard_cbb_feedback_review_event_mutation();

COMMENT ON INDEX public.idx_audit_cbb_feedback_review_history IS
  'Supports tenant/factory-scoped CBB feedback review inbox and immutable decision history; status transitions remain in audit_events.';
COMMENT ON FUNCTION public.factoryos_guard_cbb_feedback_review_event_insert() IS
  'Enforces CBB feedback review scope, separation of duties, immutable status progression, positive version increments, idempotency binding and public response requirements.';
COMMENT ON FUNCTION public.factoryos_guard_cbb_feedback_review_event_mutation() IS
  'Prevents UPDATE or DELETE of CBB feedback review decision events.';

INSERT INTO schema_migrations(version, checksum)
VALUES ('252_cbb_feedback_review_decision_workflow', NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
