\set ON_ERROR_STOP on

-- Run after the factoryos_app login has been provisioned, if it is created
-- after migration 244 has already been applied.
DO $$
BEGIN
  IF to_regclass('public.business_evidence_review_decisions') IS NULL THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_LEDGER_MIGRATION_NOT_APPLIED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='factoryos_app') THEN
    RAISE EXCEPTION 'FACTORYOS_APP_ROLE_MUST_BE_PROVISIONED_FIRST';
  END IF;

  EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_evidence_review_decisions FROM factoryos_app';
  EXECUTE 'GRANT SELECT, INSERT ON TABLE public.business_evidence_review_decisions TO factoryos_app';

  IF NOT has_table_privilege('factoryos_app','public.business_evidence_review_decisions','SELECT')
     OR NOT has_table_privilege('factoryos_app','public.business_evidence_review_decisions','INSERT')
     OR has_table_privilege('factoryos_app','public.business_evidence_review_decisions','UPDATE')
     OR has_table_privilege('factoryos_app','public.business_evidence_review_decisions','DELETE') THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_RUNTIME_PRIVILEGES_INVALID';
  END IF;
END;
$$;
