BEGIN;

-- Preserve an exact, tenant-safe origin from an immutable feedback row to
-- at most one change proposal. The feedback row itself is never updated.
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_feedback_id_scope
  ON public.business_feedback (id, tenant_id, factory_id);

ALTER TABLE public.business_change_proposals
  ADD COLUMN IF NOT EXISTS source_feedback_id UUID,
  ADD COLUMN IF NOT EXISTS source_feedback_digest CHAR(64),
  ADD COLUMN IF NOT EXISTS source_feedback_erased_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source_feedback_erasure_request_id UUID;

-- The feedback UUID is stored only as a live FK while the feedback exists.
-- Approved erasure detaches that FK and retains a SHA-256 tombstone instead
-- of preserving the deleted feedback identifier or its content.
ALTER TABLE public.business_change_proposals
  DROP CONSTRAINT IF EXISTS fk_business_change_proposals_source_feedback_scope;

DO $cbb_feedback_proposal_fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.business_change_proposals'::regclass
      AND conname = 'fk_business_change_proposals_source_feedback'
  ) THEN
    ALTER TABLE public.business_change_proposals
      ADD CONSTRAINT fk_business_change_proposals_source_feedback
      FOREIGN KEY (source_feedback_id)
      REFERENCES public.business_feedback (id)
      ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.business_change_proposals'::regclass
      AND conname = 'chk_business_change_proposals_feedback_source_tombstone'
  ) THEN
    ALTER TABLE public.business_change_proposals
      ADD CONSTRAINT chk_business_change_proposals_feedback_source_tombstone
      CHECK (
        (source_feedback_id IS NULL AND source_feedback_digest IS NULL
          AND source_feedback_erased_at IS NULL AND source_feedback_erasure_request_id IS NULL)
        OR
        (source_feedback_id IS NOT NULL AND source_feedback_digest IS NOT NULL
          AND source_feedback_erased_at IS NULL AND source_feedback_erasure_request_id IS NULL)
        OR
        (source_feedback_id IS NULL AND source_feedback_digest IS NOT NULL
          AND source_feedback_erased_at IS NOT NULL AND source_feedback_erasure_request_id IS NOT NULL)
      );
  END IF;
END
$cbb_feedback_proposal_fk$;

-- Migration 233 seals the exact public column catalog for every generic
-- tenant export relation. Publish a new append-only version for this approved
-- schema change; a replay is a no-op when the latest manifest already matches.
DO $cbb_feedback_export_column_contract$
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
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_EXPORT_COLUMN_CONTRACT_SCOPE_MISSING';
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
        WHEN column_meta.attcollation = 0 THEN NULL
        ELSE collation_schema.nspname || '.' || collation_row.collname
      END
    )
    ORDER BY column_meta.attnum
  )
  INTO v_columns
  FROM pg_catalog.pg_class relation
  JOIN pg_catalog.pg_namespace relation_schema
    ON relation_schema.oid=relation.relnamespace
  JOIN pg_catalog.pg_attribute column_meta
    ON column_meta.attrelid=relation.oid
   AND column_meta.attnum>0
   AND NOT column_meta.attisdropped
  LEFT JOIN pg_catalog.pg_attrdef default_value
    ON default_value.adrelid=relation.oid
   AND default_value.adnum=column_meta.attnum
  LEFT JOIN pg_catalog.pg_collation collation_row
    ON collation_row.oid=column_meta.attcollation
   AND column_meta.attcollation<>0
  LEFT JOIN pg_catalog.pg_namespace collation_schema
    ON collation_schema.oid=collation_row.collnamespace
  WHERE relation_schema.nspname='public'
    AND relation.relname='business_change_proposals'
    AND relation.relkind IN ('r','p');

  IF v_columns IS NULL OR jsonb_array_length(v_columns)=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_EXPORT_COLUMN_CATALOG_EMPTY';
  END IF;

  v_manifest := jsonb_build_object('category',v_category,'columns',v_columns);

  SELECT contract_version,column_manifest
  INTO v_latest_version,v_latest_manifest
  FROM factoryos_governance.tenant_export_column_contracts
  WHERE schema_name='public'
    AND relation_name='business_change_proposals'
  ORDER BY contract_version DESC
  LIMIT 1;

  IF v_latest_version IS NULL THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_EXPORT_COLUMN_BASELINE_MISSING';
  END IF;

  IF v_latest_manifest IS DISTINCT FROM v_manifest THEN
    INSERT INTO factoryos_governance.tenant_export_column_contracts (
      schema_name,relation_name,contract_version,data_category,column_manifest
    ) VALUES (
      'public','business_change_proposals',v_latest_version+1,v_category,v_manifest
    );
  END IF;
END;
$cbb_feedback_export_column_contract$;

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
  v_target_acl_grant_count integer := 0;
  v_request_id text;
  v_actor_user_id text;
  v_request_context_ok boolean := false;
  v_erasure_request_ok boolean := false;
  v_preserved_export_ok boolean := false;
  v_preservation_attestation_ok boolean := false;
  v_no_active_business_hold boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.source_feedback_id IS DISTINCT FROM OLD.source_feedback_id THEN
      IF OLD.source_feedback_id IS NOT NULL AND NEW.source_feedback_id IS NULL THEN
        v_request_id := nullif(current_setting('app.business_feedback_erasure_request_id', true), '');
        v_actor_user_id := nullif(current_setting('app.user_id', true), '');
        v_request_context_ok :=
          v_request_id IS NOT NULL
          AND v_actor_user_id IS NOT NULL
          AND nullif(current_setting('app.tenant_id', true), '') = OLD.tenant_id::text;

        IF v_request_context_ok THEN
          SELECT EXISTS (
            SELECT 1
            FROM public.saas_tenant_data_erasure_requests er
            WHERE er.tenant_id = OLD.tenant_id
              AND er.request_id::text = v_request_id
              AND er.status = 'EXECUTING'
              AND er.categories @> '["BUSINESS_DATA"]'::jsonb
              AND er.execution_started_by_user_id::text = v_actor_user_id
              AND er.requested_by_user_id <> er.execution_started_by_user_id
              AND er.reviewed_by_user_id IS NOT NULL
              AND er.reviewed_by_user_id <> er.requested_by_user_id
              AND er.reviewed_by_user_id <> er.execution_started_by_user_id
              AND er.reviewed_at IS NOT NULL
          ) INTO v_erasure_request_ok;

          IF v_erasure_request_ok THEN
            SELECT EXISTS (
              SELECT 1
              FROM public.saas_tenant_data_transfers t
              JOIN public.saas_tenant_data_erasure_requests er
                ON er.tenant_id = t.tenant_id
               AND er.export_transfer_id = t.transfer_id
               AND er.export_transfer_version = t.version
              WHERE er.tenant_id = OLD.tenant_id
                AND er.request_id::text = v_request_id
                AND t.operation_type = 'EXPORT'
                AND t.status = 'COMPLETED'
                AND t.source_bundle_reference IS NOT NULL
                AND t.source_bundle_digest = er.export_bundle_digest
            ) INTO v_preserved_export_ok;

            SELECT EXISTS (
              SELECT 1
              FROM public.saas_tenant_data_export_preservation_attestations pa
              JOIN public.saas_tenant_data_erasure_requests er
                ON er.tenant_id = pa.tenant_id
               AND er.export_transfer_id = pa.transfer_id
               AND er.export_transfer_version = pa.transfer_version
               AND er.export_bundle_digest = pa.bundle_digest
              WHERE er.tenant_id = OLD.tenant_id
                AND er.request_id::text = v_request_id
                AND pa.verified_by_user_id <> er.requested_by_user_id
                AND pa.verified_by_user_id <> er.reviewed_by_user_id
                AND pa.verified_by_user_id <> er.execution_started_by_user_id
            ) INTO v_preservation_attestation_ok;

            SELECT NOT EXISTS (
              SELECT 1
              FROM public.saas_tenant_data_legal_holds h
              WHERE h.tenant_id = OLD.tenant_id
                AND h.status = 'ACTIVE'
                AND h.categories @> '["BUSINESS_DATA"]'::jsonb
            ) INTO v_no_active_business_hold;
          END IF;
        END IF;

        -- A caller cannot borrow a valid EXECUTING request context to detach
        -- a live origin manually. The source row must already be disappearing
        -- through its authorized DELETE / FK action in the same transaction.
        IF EXISTS (
          SELECT 1
          FROM public.business_feedback f
          WHERE f.id = OLD.source_feedback_id
            AND f.tenant_id = OLD.tenant_id
            AND f.factory_id = OLD.factory_id
        ) THEN
          v_request_context_ok := false;
        END IF;

        IF NOT (v_request_context_ok AND v_erasure_request_ok
          AND v_preserved_export_ok AND v_preservation_attestation_ok
          AND v_no_active_business_hold) THEN
          RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_ERASURE_CONTEXT_INVALID'
            USING ERRCODE = '42501';
        END IF;

        IF OLD.source_feedback_digest IS NULL
           OR OLD.source_feedback_digest <> encode(sha256(convert_to(OLD.source_feedback_id::text, 'UTF8')), 'hex')
           OR OLD.source_feedback_erased_at IS NOT NULL
           OR OLD.source_feedback_erasure_request_id IS NOT NULL
           OR NEW.source_feedback_digest IS DISTINCT FROM OLD.source_feedback_digest
           OR NEW.source_feedback_erased_at IS DISTINCT FROM OLD.source_feedback_erased_at
           OR NEW.source_feedback_erasure_request_id IS DISTINCT FROM OLD.source_feedback_erasure_request_id THEN
          RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_ERASURE_TOMBSTONE_INVALID'
            USING ERRCODE = '55000';
        END IF;

        NEW.source_feedback_erased_at := clock_timestamp();
        NEW.source_feedback_erasure_request_id := v_request_id::uuid;
        RETURN NEW;
      END IF;

      RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_ORIGIN_IS_IMMUTABLE'
        USING ERRCODE = '55000';
    END IF;

    IF NEW.source_feedback_digest IS DISTINCT FROM OLD.source_feedback_digest
       OR NEW.source_feedback_erased_at IS DISTINCT FROM OLD.source_feedback_erased_at
       OR NEW.source_feedback_erasure_request_id IS DISTINCT FROM OLD.source_feedback_erasure_request_id THEN
      RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_ERASURE_TOMBSTONE_IS_IMMUTABLE'
        USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.source_feedback_id IS NULL THEN
    IF NEW.source_feedback_digest IS NOT NULL
       OR NEW.source_feedback_erased_at IS NOT NULL
       OR NEW.source_feedback_erasure_request_id IS NOT NULL THEN
      RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_ERASURE_TOMBSTONE_INVALID'
        USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.source_feedback_digest IS NOT NULL
     AND NEW.source_feedback_digest <> encode(sha256(convert_to(NEW.source_feedback_id::text, 'UTF8')), 'hex') THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_SOURCE_DIGEST_INVALID'
      USING ERRCODE = '23514';
  END IF;
  NEW.source_feedback_digest := encode(sha256(convert_to(NEW.source_feedback_id::text, 'UTF8')), 'hex');
  NEW.source_feedback_erased_at := NULL;
  NEW.source_feedback_erasure_request_id := NULL;

  IF NEW.tenant_id IS NULL OR NEW.factory_id IS NULL
     OR NEW.requested_by IS NULL OR NEW.source_version_id IS NULL
     OR nullif(current_setting('app.tenant_id', true), '') IS DISTINCT FROM NEW.tenant_id::text
     OR nullif(current_setting('app.user_id', true), '') IS DISTINCT FROM NEW.requested_by::text THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_CONTEXT_INVALID'
      USING ERRCODE = '42501';
  END IF;

  -- Match the proposal service lock order: pin the active blueprint version
  -- before the feedback lock and the target ACL lock.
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
  ;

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

  -- Serialize with ACL grant/revoke operations and independently enforce the
  -- same object-level EDIT/OWNER rule used by the CBB governance service.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'cbb-acl-target:' || NEW.tenant_id::text || ':' || NEW.factory_id::text || ':' ||
      NEW.target_type || ':' || NEW.target_id::text,
      0
    )
  );

  SELECT COUNT(*)::integer
  INTO v_target_acl_grant_count
  FROM public.business_acl a
  WHERE a.tenant_id = NEW.tenant_id
    AND a.factory_id = NEW.factory_id
    AND a.target_type = NEW.target_type
    AND a.target_id = NEW.target_id
    AND a.field_name IS NULL;

  IF v_target_acl_grant_count > 0 AND NOT EXISTS (
    SELECT 1
    FROM public.business_acl a
    JOIN public.user_roles ur
      ON ur.role_id = a.role_id
     AND (ur.factory_id IS NULL OR ur.factory_id = NEW.factory_id)
    JOIN public.tenant_memberships tm
      ON tm.id = ur.membership_id
     AND tm.tenant_id = NEW.tenant_id
     AND tm.user_id = NEW.requested_by
     AND tm.status = 'ACTIVE'
    JOIN public.users u
      ON u.id = tm.user_id
     AND u.status = 'ACTIVE'
    JOIN public.roles r
      ON r.id = ur.role_id
     AND r.tenant_id = NEW.tenant_id
    WHERE a.tenant_id = NEW.tenant_id
      AND a.factory_id = NEW.factory_id
      AND a.target_type = NEW.target_type
      AND a.target_id = NEW.target_id
      AND a.field_name IS NULL
      AND a.access_level IN ('EDIT', 'OWNER')
  ) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CHANGE_PROPOSAL_TARGET_WRITE_ACCESS_REQUIRED'
      USING ERRCODE = '42501';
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
  'Live tenant/factory-scoped feedback foreign key; it is cleared only by the reviewed BUSINESS_DATA erasure adapter.';
COMMENT ON COLUMN public.business_change_proposals.source_feedback_digest IS
  'SHA-256 tombstone of the originating feedback UUID, retained after approved feedback erasure without retaining the source UUID or content.';
COMMENT ON COLUMN public.business_change_proposals.source_feedback_erased_at IS
  'Timestamp when the reviewed tenant BUSINESS_DATA erasure adapter detached the live feedback link.';
COMMENT ON COLUMN public.business_change_proposals.source_feedback_erasure_request_id IS
  'Reviewed tenant erasure request that authorized feedback-link detachment.';
COMMENT ON INDEX public.uq_business_change_proposals_source_feedback IS
  'Guarantees at most one change proposal for a source feedback record in its tenant/factory.';
COMMENT ON FUNCTION public.factoryos_guard_cbb_feedback_change_proposal_origin() IS
  'Enforces write-once source feedback linkage, approved-erasure-only SHA-256 tombstoning, feedback review state, self-review separation, exact target binding, reviewer permission and current blueprint version.';
COMMENT ON FUNCTION public.factoryos_guard_cbb_feedback_proposal_close() IS
  'Prevents linked feedback from being RESOLVED or DISMISSED while its change proposal is pending or approved but not yet promoted.';

INSERT INTO schema_migrations(version, checksum)
VALUES ('253_cbb_feedback_change_proposal_bridge', NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
