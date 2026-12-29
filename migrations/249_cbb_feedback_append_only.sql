BEGIN;

-- Feedback is a durable append-only business ledger. The only permitted
-- UPDATE shape preserves every feedback field and clears created_by to honour
-- the existing users(id) ON DELETE SET NULL privacy behavior.
CREATE OR REPLACE FUNCTION factoryos_cbb_guard_business_feedback_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.created_by IS NULL
     AND (to_jsonb(NEW) - 'created_by') = (to_jsonb(OLD) - 'created_by') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'BUSINESS_FEEDBACK_IS_APPEND_ONLY'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS business_feedback_append_only ON business_feedback;
CREATE TRIGGER business_feedback_append_only
BEFORE UPDATE OR DELETE ON business_feedback
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_guard_business_feedback_mutation();

CREATE OR REPLACE FUNCTION factoryos_cbb_reject_business_feedback_truncate()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'BUSINESS_FEEDBACK_TRUNCATE_IS_NOT_ALLOWED'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS business_feedback_no_truncate ON business_feedback;
CREATE TRIGGER business_feedback_no_truncate
BEFORE TRUNCATE ON business_feedback
FOR EACH STATEMENT EXECUTE FUNCTION factoryos_cbb_reject_business_feedback_truncate();

COMMENT ON TABLE public.business_feedback IS
  'Append-only CBB feedback ledger. Only creator anonymization via the users FK is allowed; row rewrite/delete/truncate are blocked.';

-- Keep the export mapping, but block generic retention/erasure until a
-- reviewed category-specific deletion/anonymization adapter is implemented.
UPDATE factoryos_governance.tenant_relation_inventory
SET erasure_disposition='BLOCKED_UNREVIEWED',
    audit_requirement='DOMAIN_LEDGER_OR_AUDIT_REVIEW',
    rationale='CBB feedback is an append-only business ledger. Generic retention/erasure DELETE is blocked by migration 249; a category-specific reviewed erasure/anonymization adapter is required.'
WHERE schema_name='public'
  AND relation_name='business_feedback'
  AND erasure_disposition='BOUNDED_ADAPTER';

-- Migration 159 keeps a second ownership-review crosswalk. Mirror the same
-- approved export/erasure classification there so tenant-ownership-review.sql
-- cannot observe conflicting direct-tenant records.
UPDATE factoryos_governance.tenant_relation_ownership_reviews
SET erasure_disposition='BLOCKED_UNREVIEWED',
    evidence_detail=evidence_detail || ' Migration 249 enforces immutable feedback rows; generic deletion is blocked pending a dedicated reviewed adapter.',
    reviewed_at=clock_timestamp()
WHERE schema_name='public'
  AND relation_name='business_feedback'
  AND erasure_disposition='BOUNDED_ADAPTER';

REVOKE ALL PRIVILEGES ON TABLE public.business_feedback FROM PUBLIC;

DO $feedback_runtime_access$
DECLARE
  v_app_role oid;
BEGIN
  SELECT oid INTO v_app_role
  FROM pg_roles
  WHERE rolname='factoryos_app';

  IF v_app_role IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM pg_class c
      WHERE c.oid='public.business_feedback'::regclass
        AND (c.relowner=v_app_role OR pg_has_role(v_app_role,c.relowner,'MEMBER'))
    ) THEN
      RAISE EXCEPTION 'FACTORYOS_APP_MUST_NOT_OWN_OR_ASSUME_BUSINESS_FEEDBACK_TABLE';
    END IF;

    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_feedback FROM factoryos_app';
    EXECUTE 'GRANT SELECT,INSERT ON TABLE public.business_feedback TO factoryos_app';

    IF NOT has_table_privilege('factoryos_app','public.business_feedback','SELECT')
       OR NOT has_table_privilege('factoryos_app','public.business_feedback','INSERT')
       OR has_table_privilege('factoryos_app','public.business_feedback','UPDATE')
       OR has_table_privilege('factoryos_app','public.business_feedback','DELETE')
       OR has_table_privilege('factoryos_app','public.business_feedback','TRUNCATE') THEN
      RAISE EXCEPTION 'CBB_FEEDBACK_RUNTIME_PRIVILEGES_INVALID';
    END IF;
  END IF;
END;
$feedback_runtime_access$;

INSERT INTO schema_migrations(version,checksum)
VALUES ('249_cbb_feedback_append_only',NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
