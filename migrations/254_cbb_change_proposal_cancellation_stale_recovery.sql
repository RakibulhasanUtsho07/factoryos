BEGIN;

CREATE OR REPLACE FUNCTION public.factoryos_guard_cbb_change_proposal_cancel()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $cbb_change_proposal_cancel$
DECLARE
  v_actor_id uuid;
  v_tenant_id uuid;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status OR NEW.status <> 'CANCELLED' THEN
    RETURN NEW;
  END IF;

  v_actor_id := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_tenant_id := NULLIF(current_setting('app.tenant_id', true), '')::uuid;

  IF OLD.status NOT IN ('PENDING', 'APPROVED')
     OR OLD.promoted_version_id IS NOT NULL
     OR OLD.promoted_at IS NOT NULL
     OR NEW.promoted_version_id IS NOT NULL
     OR NEW.promoted_at IS NOT NULL THEN
    RAISE EXCEPTION 'CBB_CHANGE_PROPOSAL_CANCEL_INVALID_STATE'
      USING ERRCODE = '23514';
  END IF;

  IF v_actor_id IS NULL
     OR v_tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.decided_by IS DISTINCT FROM v_actor_id
     OR NEW.decided_at IS NULL
     OR NEW.decision_reason IS NULL
     OR length(btrim(NEW.decision_reason)) < 10
     OR length(btrim(NEW.decision_reason)) > 2000 THEN
    RAISE EXCEPTION 'CBB_CHANGE_PROPOSAL_CANCEL_CONTEXT_OR_REASON_INVALID'
      USING ERRCODE = '42501';
  END IF;

  -- Cancellation must not rewrite proposal content, its target, source link,
  -- evidence payload, original rationale or promotion receipt.
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.factory_id IS DISTINCT FROM OLD.factory_id
     OR NEW.blueprint_id IS DISTINCT FROM OLD.blueprint_id
     OR NEW.source_version_id IS DISTINCT FROM OLD.source_version_id
     OR NEW.target_type IS DISTINCT FROM OLD.target_type
     OR NEW.target_id IS DISTINCT FROM OLD.target_id
     OR NEW.proposal_type IS DISTINCT FROM OLD.proposal_type
     OR NEW.proposed_state IS DISTINCT FROM OLD.proposed_state
     OR NEW.proposed_payload IS DISTINCT FROM OLD.proposed_payload
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
     OR NEW.promoted_version_id IS DISTINCT FROM OLD.promoted_version_id
     OR NEW.promoted_at IS DISTINCT FROM OLD.promoted_at
     OR NEW.source_feedback_id IS DISTINCT FROM OLD.source_feedback_id
     OR NEW.source_feedback_digest IS DISTINCT FROM OLD.source_feedback_digest
     OR NEW.source_feedback_erased_at IS DISTINCT FROM OLD.source_feedback_erased_at
     OR NEW.source_feedback_erasure_request_id IS DISTINCT FROM OLD.source_feedback_erasure_request_id THEN
    RAISE EXCEPTION 'CBB_CHANGE_PROPOSAL_CANCEL_IMMUTABLE_FIELDS'
      USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.users u
    JOIN public.tenant_memberships tm
      ON tm.user_id = u.id
     AND tm.tenant_id = OLD.tenant_id
     AND tm.status = 'ACTIVE'
    JOIN public.user_roles ur
      ON ur.membership_id = tm.id
     AND (ur.factory_id IS NULL OR ur.factory_id = OLD.factory_id)
    JOIN public.roles r
      ON r.id = ur.role_id
     AND r.tenant_id = OLD.tenant_id
    JOIN public.role_permissions rp
      ON rp.role_id = r.id
    JOIN public.permissions p
      ON p.id = rp.permission_id
     AND p.code = 'ai.business.review'
    WHERE u.id = v_actor_id
      AND u.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'CBB_CHANGE_PROPOSAL_CANCEL_REQUIRES_ACTIVE_FACTORY_REVIEW_PERMISSION'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$cbb_change_proposal_cancel$;

DROP TRIGGER IF EXISTS business_change_proposal_cancel_guard
  ON public.business_change_proposals;
CREATE TRIGGER business_change_proposal_cancel_guard
BEFORE UPDATE OF status ON public.business_change_proposals
FOR EACH ROW
EXECUTE FUNCTION public.factoryos_guard_cbb_change_proposal_cancel();

COMMENT ON FUNCTION public.factoryos_guard_cbb_change_proposal_cancel() IS
  'Allows only active ai.business.review members in the selected factory to cancel unpromoted PENDING or APPROVED proposals with a version-fenced reason; cancellation cannot rewrite proposal content or promotion/feedback provenance.';

INSERT INTO schema_migrations(version, checksum)
VALUES ('254_cbb_change_proposal_cancellation_stale_recovery', NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
