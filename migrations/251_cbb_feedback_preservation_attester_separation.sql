BEGIN;

-- The preserved-export verifier is a separate control actor, not the requester,
-- approval reviewer or PostgreSQL deletion executor. Migration 250's initial
-- gate only excluded the requester; this replaces the same trigger function with
-- the complete four-person separation-of-duties requirement.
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


UPDATE factoryos_governance.tenant_relation_inventory
SET rationale = 'CBB feedback is deleted only by the reviewed tenant BUSINESS_DATA erasure executor after independent export preservation; the attester must differ from requester, reviewer and PostgreSQL executor, and the row trigger requires matching same-transaction execution context.'
WHERE schema_name = 'public'
  AND relation_name = 'business_feedback';

UPDATE factoryos_governance.tenant_relation_ownership_reviews
SET evidence_detail = evidence_detail || ' Migration 251 requires the preserved-export attester to be distinct from the requester, independent reviewer and PostgreSQL executor; external propagation also requires a fourth independent actor.',
    reviewed_at = clock_timestamp()
WHERE schema_name = 'public'
  AND relation_name = 'business_feedback'
  AND position('Migration 251 requires the preserved-export attester' IN evidence_detail) = 0;

INSERT INTO schema_migrations(version, checksum)
VALUES ('251_cbb_feedback_preservation_attester_separation', NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
