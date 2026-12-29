BEGIN;

-- Keep CBB feedback immutable for routine writes. A DELETE is accepted only
-- inside the same tenant-scoped transaction that is executing an independently
-- approved, export-preserved, legal-hold-free BUSINESS_DATA erasure request.
CREATE OR REPLACE FUNCTION factoryos_cbb_guard_business_feedback_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_request_id text;
  v_actor_user_id text;
  v_request_context_ok boolean := false;
  v_erasure_request_ok boolean := false;
  v_preserved_export_ok boolean := false;
  v_preservation_attestation_ok boolean := false;
  v_no_active_business_hold boolean := false;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.created_by IS NULL
     AND (to_jsonb(NEW) - 'created_by') = (to_jsonb(OLD) - 'created_by') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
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
        ) INTO v_preservation_attestation_ok;

        SELECT NOT EXISTS (
          SELECT 1
          FROM public.saas_tenant_data_legal_holds h
          WHERE h.tenant_id = OLD.tenant_id
            AND h.status = 'ACTIVE'
            AND h.categories @> '["BUSINESS_DATA"]'::jsonb
        ) INTO v_no_active_business_hold;
      END IF;

      IF v_erasure_request_ok
         AND v_preserved_export_ok
         AND v_preservation_attestation_ok
         AND v_no_active_business_hold THEN
        RETURN OLD;
      END IF;
    END IF;
  END IF;

  RAISE EXCEPTION
    'BUSINESS_FEEDBACK_IS_APPEND_ONLY: CBB_FEEDBACK_APPROVED_ERASURE_V1 (request_context=%, executing_request=%, preserved_export=%, preservation_attestation=%, no_active_hold=%)',
    v_request_context_ok,
    v_erasure_request_ok,
    v_preserved_export_ok,
    v_preservation_attestation_ok,
    v_no_active_business_hold
    USING ERRCODE = '55000';
END;
$$;

-- Keep the export mapping intact. Mark the narrow approved tenant-erasure
-- adapter as bounded only after its exact trigger and runtime context exist.
UPDATE factoryos_governance.tenant_relation_inventory
SET erasure_disposition = 'BOUNDED_ADAPTER',
    rationale = 'CBB feedback is deleted only by the reviewed tenant BUSINESS_DATA erasure executor after independent export preservation and legal-hold checks; the row trigger requires the same-transaction EXECUTING request context and a distinct requester, reviewer and executor.'
WHERE schema_name = 'public'
  AND relation_name = 'business_feedback'
  AND erasure_disposition = 'BLOCKED_UNREVIEWED';

UPDATE factoryos_governance.tenant_relation_ownership_reviews
SET erasure_disposition = 'BOUNDED_ADAPTER',
    evidence_detail = evidence_detail || ' Migration 250 permits deletion only through CBB_FEEDBACK_APPROVED_ERASURE_V1 with same-tenant EXECUTING request, preserved export, independent attestation, no active BUSINESS_DATA legal hold and distinct requester/reviewer/executor.',
    reviewed_at = clock_timestamp()
WHERE schema_name = 'public'
  AND relation_name = 'business_feedback'
  AND erasure_disposition = 'BLOCKED_UNREVIEWED';

REVOKE ALL PRIVILEGES ON TABLE public.business_feedback FROM PUBLIC;

DO $feedback_reviewed_erasure_access$
DECLARE
  v_app_role oid;
BEGIN
  SELECT oid INTO v_app_role
  FROM pg_roles
  WHERE rolname = 'factoryos_app';

  IF v_app_role IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE c.oid = 'public.business_feedback'::regclass
        AND (c.relowner = v_app_role OR pg_has_role(v_app_role, c.relowner, 'MEMBER'))
    ) THEN
      RAISE EXCEPTION 'FACTORYOS_APP_MUST_NOT_OWN_OR_ASSUME_BUSINESS_FEEDBACK_TABLE';
    END IF;

    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_feedback FROM factoryos_app';
    -- DELETE is available only to the trusted API role. The BEFORE DELETE
    -- trigger remains authoritative; UPDATE and TRUNCATE stay unavailable.
    EXECUTE 'GRANT SELECT,INSERT,DELETE ON TABLE public.business_feedback TO factoryos_app';

    IF NOT has_table_privilege('factoryos_app', 'public.business_feedback', 'SELECT')
       OR NOT has_table_privilege('factoryos_app', 'public.business_feedback', 'INSERT')
       OR NOT has_table_privilege('factoryos_app', 'public.business_feedback', 'DELETE')
       OR has_table_privilege('factoryos_app', 'public.business_feedback', 'UPDATE')
       OR has_table_privilege('factoryos_app', 'public.business_feedback', 'TRUNCATE') THEN
      RAISE EXCEPTION 'CBB_FEEDBACK_REVIEWED_ERASURE_RUNTIME_PRIVILEGES_INVALID';
    END IF;
  END IF;
END;
$feedback_reviewed_erasure_access$;

INSERT INTO schema_migrations(version, checksum)
VALUES ('250_cbb_feedback_reviewed_erasure_adapter', NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
