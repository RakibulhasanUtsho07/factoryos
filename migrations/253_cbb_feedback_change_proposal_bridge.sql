BEGIN;

-- Preserve an exact, tenant-safe origin from an immutable feedback row to
-- at most one change proposal. The feedback row itself is never updated.
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_feedback_id_scope
  ON public.business_feedback (id, tenant_id, factory_id);

ALTER TABLE public.business_change_proposals
  ADD COLUMN IF NOT EXISTS source_feedback_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.business_change_proposals'::regclass
      AND conname = 'fk_business_change_proposals_source_feedback_scope'
  ) THEN
    ALTER TABLE public.business_change_proposals
      ADD CONSTRAINT fk_business_change_proposals_source_feedback_scope
      FOREIGN KEY (source_feedback_id, tenant_id, factory_id)
      REFERENCES public.business_feedback (id, tenant_id, factory_id)
      ON DELETE RESTRICT;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_business_change_proposals_source_feedback
  ON public.business_change_proposals (tenant_id, factory_id, source_feedback_id)
  WHERE source_feedback_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_business_change_proposals_source_feedback_scope
  ON public.business_change_proposals (tenant_id, factory_id, source_feedback_id, requested_at DESC)
  WHERE source_feedback_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.factoryos_guard_cbb_feedback_change_proposal_origin()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $cbb_feedback_change_proposal_origin$
DECLARE
  v_subject_type text;
  v_subject_id uuid;
  v_created_by uuid;
  v_review_status text := 'OPEN';
  v_current_version_id uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.source_feedback_id IS DISTINCT FROM OLD.source_feedback_id THEN
      RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_ORIGIN_IS_IMMUTABLE'
        USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.source_feedback_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.tenant_id IS NULL OR NEW.factory_id IS NULL
     OR NEW.requested_by IS NULL OR NEW.source_version_id IS NULL
     OR nullif(current_setting('app.tenant_id', true), '') IS DISTINCT FROM NEW.tenant_id::text
     OR nullif(current_setting('app.user_id', true), '') IS DISTINCT FROM NEW.requested_by::text THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_CONTEXT_INVALID'
      USING ERRCODE = '42501';
  END IF;

  -- Serialize with feedback review decisions using the same lock identity
  -- and seed as migration 252. A concurrent RESOLVE/DISMISS cannot race
  -- this source-link insertion.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(NEW.tenant_id::text || ':' || NEW.factory_id::text || ':' || NEW.source_feedback_id::text, 252)
  );

  SELECT
    f.subject_type,
    f.subject_id,
    f.created_by,
    COALESCE((
      SELECT e.action
      FROM public.audit_events e
      WHERE e.tenant_id = f.tenant_id
        AND e.factory_id = f.factory_id
        AND e.event_type = 'BUSINESS_MODEL_FEEDBACK'
        AND e.resource_type = 'BUSINESS_FEEDBACK'
        AND e.resource_id = f.id
        AND e.action IN ('ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED')
      ORDER BY COALESCE(NULLIF(e.payload->>'reviewVersion', '')::integer, 0) DESC,
               e.created_at DESC, e.id DESC
      LIMIT 1
    ), 'OPEN')
  INTO v_subject_type, v_subject_id, v_created_by, v_review_status
  FROM public.business_feedback f
  WHERE f.id = NEW.source_feedback_id
    AND f.tenant_id = NEW.tenant_id
    AND f.factory_id = NEW.factory_id
  FOR SHARE OF f;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_SOURCE_NOT_FOUND'
      USING ERRCODE = '23503';
  END IF;

  IF v_created_by IS NOT NULL AND v_created_by = NEW.requested_by THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_SELF_REVIEW_FORBIDDEN'
      USING ERRCODE = '42501';
  END IF;

  IF v_review_status NOT IN ('ACKNOWLEDGED', 'IN_PROGRESS') THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_REQUIRES_ACKNOWLEDGED_OR_IN_PROGRESS_FEEDBACK'
      USING ERRCODE = '23514';
  END IF;

  IF v_subject_type NOT IN (
    'BLUEPRINT', 'ENTITY', 'RELATION', 'PROCESS',
    'PROCESS_STEP', 'RULE', 'TERM', 'EXCEPTION'
  ) OR NEW.target_type IS DISTINCT FROM v_subject_type
    OR NEW.target_id IS DISTINCT FROM v_subject_id THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_TARGET_MUST_MATCH_FEEDBACK_SUBJECT'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.reason IS NULL
     OR length(btrim(NEW.reason)) < 10
     OR length(btrim(NEW.reason)) > 2000 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_REASON_INVALID'
      USING ERRCODE = '23514';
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
    WHERE u.id = NEW.requested_by
      AND u.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_REQUIRES_ACTIVE_FACTORY_REVIEW_PERMISSION'
      USING ERRCODE = '42501';
  END IF;

  SELECT b.current_version_id
  INTO v_current_version_id
  FROM public.business_blueprints b
  WHERE b.id = NEW.blueprint_id
    AND b.tenant_id = NEW.tenant_id
    AND b.factory_id = NEW.factory_id
    AND b.status = 'ACTIVE'
  FOR SHARE;

  IF NOT FOUND OR v_current_version_id IS DISTINCT FROM NEW.source_version_id THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_BLUEPRINT_VERSION_STALE'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$cbb_feedback_change_proposal_origin$;

DROP TRIGGER IF EXISTS business_change_proposal_feedback_origin_guard
  ON public.business_change_proposals;
CREATE TRIGGER business_change_proposal_feedback_origin_guard
BEFORE INSERT OR UPDATE ON public.business_change_proposals
FOR EACH ROW
EXECUTE FUNCTION public.factoryos_guard_cbb_feedback_change_proposal_origin();

CREATE OR REPLACE FUNCTION public.factoryos_guard_cbb_feedback_proposal_close()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $cbb_feedback_proposal_close$
DECLARE
  v_proposal_status text;
  v_promoted_version_id uuid;
BEGIN
  IF NEW.event_type <> 'BUSINESS_MODEL_FEEDBACK'
     OR NEW.resource_type <> 'BUSINESS_FEEDBACK'
     OR NEW.action NOT IN ('RESOLVED', 'DISMISSED') THEN
    RETURN NEW;
  END IF;

  -- This insert guard participates in the same lock as proposal creation
  -- and feedback review transitions, including direct SQL writes.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(NEW.tenant_id::text || ':' || NEW.factory_id::text || ':' || NEW.resource_id::text, 252)
  );

  SELECT cp.status, cp.promoted_version_id
  INTO v_proposal_status, v_promoted_version_id
  FROM public.business_change_proposals cp
  WHERE cp.tenant_id = NEW.tenant_id
    AND cp.factory_id = NEW.factory_id
    AND cp.source_feedback_id = NEW.resource_id
  LIMIT 1;

  IF FOUND
     AND v_promoted_version_id IS NULL
     AND v_proposal_status NOT IN ('REJECTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CANNOT_CLOSE_BEFORE_LINKED_PROPOSAL_IS_PROMOTED_OR_REJECTED'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$cbb_feedback_proposal_close$;

DROP TRIGGER IF EXISTS cbb_feedback_proposal_close_guard ON public.audit_events;
CREATE TRIGGER cbb_feedback_proposal_close_guard
BEFORE INSERT ON public.audit_events
FOR EACH ROW
EXECUTE FUNCTION public.factoryos_guard_cbb_feedback_proposal_close();

COMMENT ON COLUMN public.business_change_proposals.source_feedback_id IS
  'Immutable, tenant/factory-scoped source feedback identity; only ACKNOWLEDGED or IN_PROGRESS feedback may originate one proposal.';
COMMENT ON INDEX public.uq_business_change_proposals_source_feedback IS
  'Guarantees at most one change proposal for a source feedback record in its tenant/factory.';
COMMENT ON FUNCTION public.factoryos_guard_cbb_feedback_change_proposal_origin() IS
  'Enforces immutable source feedback linkage, feedback review state, self-review separation, exact target binding, reviewer permission and current blueprint version.';
COMMENT ON FUNCTION public.factoryos_guard_cbb_feedback_proposal_close() IS
  'Prevents linked feedback from being RESOLVED or DISMISSED while its change proposal is pending or approved but not yet promoted.';

INSERT INTO schema_migrations(version, checksum)
VALUES ('253_cbb_feedback_change_proposal_bridge', NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
