BEGIN;

-- A cancelled, unpromoted feedback proposal may be replaced exactly once.
-- The predecessor remains immutable history; the replacement pins itself to
-- the currently active blueprint version through the existing origin guard.
ALTER TABLE public.business_change_proposals
  ADD COLUMN IF NOT EXISTS supersedes_proposal_id uuid;

DO $cbb_feedback_proposal_replacement_fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.business_change_proposals'::regclass
      AND conname='fk_business_change_proposals_supersedes_proposal'
  ) THEN
    ALTER TABLE public.business_change_proposals
      ADD CONSTRAINT fk_business_change_proposals_supersedes_proposal
      FOREIGN KEY (supersedes_proposal_id)
      REFERENCES public.business_change_proposals(id)
      ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;
  END IF;
END
$cbb_feedback_proposal_replacement_fk$;

-- Cancelled proposals release the active-source slot. REJECTED, PENDING and
-- APPROVED proposals continue to occupy it; a cancelled predecessor can have
-- only one successor, preventing forks under concurrent retries.
DROP INDEX IF EXISTS public.uq_business_change_proposals_source_feedback;
CREATE UNIQUE INDEX uq_business_change_proposals_source_feedback
  ON public.business_change_proposals (tenant_id,factory_id,source_feedback_id)
  WHERE source_feedback_id IS NOT NULL AND status <> 'CANCELLED';

CREATE UNIQUE INDEX IF NOT EXISTS uq_business_change_proposals_supersedes_proposal
  ON public.business_change_proposals (tenant_id,factory_id,supersedes_proposal_id)
  WHERE supersedes_proposal_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.factoryos_guard_cbb_feedback_proposal_replacement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path=pg_catalog,public
AS $cbb_feedback_proposal_replacement$
DECLARE
  predecessor public.business_change_proposals%ROWTYPE;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.supersedes_proposal_id IS DISTINCT FROM OLD.supersedes_proposal_id THEN
      RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_LINEAGE_IS_IMMUTABLE'
        USING ERRCODE='55000';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.source_feedback_id IS NULL THEN
    IF NEW.supersedes_proposal_id IS NOT NULL THEN
      RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_SOURCE_REQUIRED'
        USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status <> 'PENDING' OR NEW.promoted_version_id IS NOT NULL OR NEW.promoted_at IS NOT NULL THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_MUST_START_PENDING_UNPROMOTED'
      USING ERRCODE='23514';
  END IF;

  -- Proposal creation and feedback review decisions use this same lock key.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(NEW.tenant_id::text || ':' || NEW.factory_id::text || ':' || NEW.source_feedback_id::text,252)
  );

  SELECT cp.*
    INTO predecessor
    FROM public.business_change_proposals cp
   WHERE cp.tenant_id=NEW.tenant_id
     AND cp.factory_id=NEW.factory_id
     AND cp.source_feedback_id=NEW.source_feedback_id
     AND NOT EXISTS (
       SELECT 1 FROM public.business_change_proposals successor
       WHERE successor.tenant_id=cp.tenant_id AND successor.factory_id=cp.factory_id
         AND successor.supersedes_proposal_id=cp.id
     )
   ORDER BY cp.requested_at DESC,cp.id DESC
   LIMIT 1
   FOR UPDATE;

  IF NOT FOUND THEN
    IF NEW.supersedes_proposal_id IS NOT NULL THEN
      RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_PREDECESSOR_NOT_FOUND'
        USING ERRCODE='23503';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.supersedes_proposal_id IS NULL THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_REFERENCE_REQUIRED'
      USING ERRCODE='23514';
  END IF;

  IF NEW.supersedes_proposal_id IS DISTINCT FROM predecessor.id
     OR predecessor.status <> 'CANCELLED'
     OR predecessor.promoted_version_id IS NOT NULL
     OR predecessor.promoted_at IS NOT NULL
     OR predecessor.blueprint_id IS DISTINCT FROM NEW.blueprint_id
     OR predecessor.target_type IS DISTINCT FROM NEW.target_type
     OR predecessor.target_id IS DISTINCT FROM NEW.target_id THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_PREDECESSOR_INVALID'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END
$cbb_feedback_proposal_replacement$;

DROP TRIGGER IF EXISTS business_change_proposal_replacement_guard
  ON public.business_change_proposals;
CREATE TRIGGER business_change_proposal_replacement_guard
BEFORE INSERT OR UPDATE ON public.business_change_proposals
FOR EACH ROW
EXECUTE FUNCTION public.factoryos_guard_cbb_feedback_proposal_replacement();

-- Feedback can close only against the latest proposal in its lineage. Without
-- an explicit order, a cancelled predecessor could be chosen ahead of a newer
-- pending replacement and incorrectly permit closure.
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

  PERFORM pg_advisory_xact_lock(
    hashtextextended(NEW.tenant_id::text || ':' || NEW.factory_id::text || ':' || NEW.resource_id::text, 252)
  );

  SELECT cp.status, cp.promoted_version_id
    INTO v_proposal_status, v_promoted_version_id
    FROM public.business_change_proposals cp
   WHERE cp.tenant_id = NEW.tenant_id
     AND cp.factory_id = NEW.factory_id
     AND cp.source_feedback_id = NEW.resource_id
     AND NOT EXISTS (
       SELECT 1 FROM public.business_change_proposals successor
       WHERE successor.tenant_id=cp.tenant_id AND successor.factory_id=cp.factory_id
         AND successor.supersedes_proposal_id=cp.id
     )
   ORDER BY cp.requested_at DESC,cp.id DESC
   LIMIT 1;

  IF FOUND
     AND v_promoted_version_id IS NULL
     AND v_proposal_status NOT IN ('REJECTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CANNOT_CLOSE_BEFORE_LATEST_LINKED_PROPOSAL_IS_PROMOTED_REJECTED_OR_CANCELLED'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$cbb_feedback_proposal_close$;

COMMENT ON COLUMN public.business_change_proposals.supersedes_proposal_id IS
  'Immutable same-feedback lineage pointer to the latest cancelled, unpromoted proposal replaced by this current-version proposal.';
COMMENT ON INDEX public.uq_business_change_proposals_source_feedback IS
  'At most one non-cancelled proposal per feedback; cancelled immutable predecessors remain available as history.';
COMMENT ON INDEX public.uq_business_change_proposals_supersedes_proposal IS
  'A cancelled proposal can have at most one replacement successor in its tenant/factory lineage.';
COMMENT ON FUNCTION public.factoryos_guard_cbb_feedback_proposal_replacement() IS
  'Allows only an explicitly linked replacement of the latest cancelled, unpromoted proposal for the same feedback, blueprint and target; keeps lineage immutable and prevents forks.';
COMMENT ON FUNCTION public.factoryos_guard_cbb_feedback_proposal_close() IS
  'Prevents linked feedback closure while its latest proposal remains pending or approved and unpromoted.';

-- Keep the append-only tenant-export column catalog in step with the new
-- lineage field on the already allowlisted business_change_proposals relation.
DO $cbb_feedback_replacement_export_contract$
DECLARE
  v_category text;
  v_columns jsonb;
  v_manifest jsonb;
  v_latest_version integer;
  v_latest_manifest jsonb;
BEGIN
  SELECT inventory.data_category
    INTO v_category
    FROM factoryos_governance.tenant_relation_inventory inventory
   WHERE inventory.schema_name='public'
     AND inventory.relation_name='business_change_proposals'
     AND inventory.scope_model='DIRECT_TENANT_ID'
     AND inventory.export_disposition='ALLOWLISTED';

  IF v_category IS NULL THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REPLACEMENT_EXPORT_COLUMN_CONTRACT_SCOPE_MISSING';
  END IF;

  SELECT jsonb_agg(
    jsonb_build_object(
      'ordinal', column_meta.attnum,
      'name', column_meta.attname,
      'type', format_type(column_meta.atttypid, column_meta.atttypmod),
      'notNull', column_meta.attnotnull,
      'identity', column_meta.attidentity,
      'generated', column_meta.attgenerated,
      'default', pg_get_expr(default_value.adbin, default_value.adrelid),
      'collation', CASE
        WHEN column_meta.attcollation=0 THEN NULL
        ELSE collation_schema.nspname || '.' || collation_row.collname
      END
    ) ORDER BY column_meta.attnum
  )
    INTO v_columns
    FROM pg_catalog.pg_class relation
    JOIN pg_catalog.pg_namespace relation_schema ON relation_schema.oid=relation.relnamespace
    JOIN pg_catalog.pg_attribute column_meta
      ON column_meta.attrelid=relation.oid AND column_meta.attnum>0 AND NOT column_meta.attisdropped
    LEFT JOIN pg_catalog.pg_attrdef default_value
      ON default_value.adrelid=relation.oid AND default_value.adnum=column_meta.attnum
    LEFT JOIN pg_catalog.pg_collation collation_row
      ON collation_row.oid=column_meta.attcollation AND column_meta.attcollation<>0
    LEFT JOIN pg_catalog.pg_namespace collation_schema
      ON collation_schema.oid=collation_row.collnamespace
   WHERE relation_schema.nspname='public'
     AND relation.relname='business_change_proposals'
     AND relation.relkind IN ('r','p');

  IF v_columns IS NULL OR jsonb_array_length(v_columns)=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REPLACEMENT_EXPORT_COLUMN_CATALOG_EMPTY';
  END IF;

  v_manifest:=jsonb_build_object('category',v_category,'columns',v_columns);

  SELECT contract_version,column_manifest
    INTO v_latest_version,v_latest_manifest
    FROM factoryos_governance.tenant_export_column_contracts
   WHERE schema_name='public' AND relation_name='business_change_proposals'
   ORDER BY contract_version DESC LIMIT 1;

  IF v_latest_version IS NULL THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REPLACEMENT_EXPORT_COLUMN_BASELINE_MISSING';
  END IF;

  IF v_latest_manifest IS DISTINCT FROM v_manifest THEN
    INSERT INTO factoryos_governance.tenant_export_column_contracts
      (schema_name,relation_name,contract_version,data_category,column_manifest)
    VALUES ('public','business_change_proposals',v_latest_version+1,v_category,v_manifest);
  END IF;
END
$cbb_feedback_replacement_export_contract$;

INSERT INTO schema_migrations(version,checksum)
VALUES ('255_cbb_cancelled_feedback_proposal_replacement',NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
