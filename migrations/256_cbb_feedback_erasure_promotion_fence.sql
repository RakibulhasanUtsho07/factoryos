BEGIN;

-- A reviewed erasure may detach source_feedback_id and retain only its
-- SHA-256 tombstone. An unpromoted proposal derived from that erased feedback
-- must never be approved or promoted after the source has been erased.
-- Previously completed promotions remain immutable historical outcomes and
-- continue to support idempotent receipt reads.
CREATE OR REPLACE FUNCTION public.factoryos_guard_cbb_feedback_erasure_proposal_workflow()
RETURNS trigger
LANGUAGE plpgsql
SET search_path=pg_catalog,public
AS $cbb_feedback_erasure_proposal_workflow$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RETURN NEW;
  END IF;

  IF COALESCE(OLD.source_feedback_erased_at,NEW.source_feedback_erased_at) IS NULL THEN
    RETURN NEW;
  END IF;

  IF OLD.status IS DISTINCT FROM NEW.status
     AND NEW.status='APPROVED'
     AND OLD.promoted_version_id IS NULL
     AND OLD.promoted_at IS NULL THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_ERASED_PROPOSAL_CANNOT_BE_APPROVED'
      USING ERRCODE='55000';
  END IF;

  IF (NEW.promoted_version_id IS DISTINCT FROM OLD.promoted_version_id
      OR NEW.promoted_at IS DISTINCT FROM OLD.promoted_at)
     AND (NEW.promoted_version_id IS NOT NULL OR NEW.promoted_at IS NOT NULL)
     AND OLD.promoted_version_id IS NULL
     AND OLD.promoted_at IS NULL THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_ERASED_PROPOSAL_CANNOT_BE_PROMOTED'
      USING ERRCODE='55000';
  END IF;

  RETURN NEW;
END
$cbb_feedback_erasure_proposal_workflow$;

DROP TRIGGER IF EXISTS business_change_proposal_feedback_erasure_workflow_guard
  ON public.business_change_proposals;
CREATE TRIGGER business_change_proposal_feedback_erasure_workflow_guard
BEFORE UPDATE OF status,promoted_version_id,promoted_at
ON public.business_change_proposals
FOR EACH ROW
EXECUTE FUNCTION public.factoryos_guard_cbb_feedback_erasure_proposal_workflow();

COMMENT ON FUNCTION public.factoryos_guard_cbb_feedback_erasure_proposal_workflow() IS
  'After reviewed feedback erasure, blocks approval/promotion of any still-unpromoted linked proposal. Preserves prior promoted receipts and permits REJECTED/CANCELLED closure.';
COMMENT ON TRIGGER business_change_proposal_feedback_erasure_workflow_guard
  ON public.business_change_proposals IS
  'Database backstop preventing an erased feedback source from authorizing new CBB blueprint changes.';

INSERT INTO schema_migrations(version,checksum)
VALUES ('256_cbb_feedback_erasure_promotion_fence',NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
