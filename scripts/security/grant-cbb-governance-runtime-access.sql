\set ON_ERROR_STOP on

-- Run after migrations 245-250 when factoryos_app is provisioned after schema
-- migration. The migration files grant the same permissions when the role
-- already exists; this script is the explicit post-provisioning equivalent.
DO $cbb_runtime_access$
DECLARE
  v_app_role oid;
BEGIN
  SELECT oid INTO v_app_role
  FROM pg_roles
  WHERE rolname='factoryos_app';

  IF v_app_role IS NULL THEN
    RAISE EXCEPTION 'FACTORYOS_APP_ROLE_MUST_BE_PROVISIONED_FIRST';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE oid=v_app_role AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'FACTORYOS_APP_MUST_NOT_BYPASS_ROW_LEVEL_SECURITY';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_roles elevated
    WHERE (elevated.rolsuper OR elevated.rolbypassrls)
      AND pg_has_role(v_app_role,elevated.oid,'MEMBER')
  ) THEN
    RAISE EXCEPTION 'FACTORYOS_APP_MUST_NOT_INHERIT_OR_ASSUME_AN_ELEVATED_ROLE';
  END IF;

  IF to_regclass('public.business_cbb_rollback_requests') IS NULL
     OR to_regclass('public.business_cbb_rollback_owner_requirements') IS NULL
     OR to_regclass('public.business_cbb_rollback_approvals') IS NULL
     OR to_regclass('public.business_cbb_staleness_policies') IS NULL
     OR to_regclass('public.business_cbb_owner_reconfirmation_requests') IS NULL
     OR to_regclass('public.business_cbb_owner_reconfirmation_events') IS NULL
     OR to_regclass('public.business_cbb_staleness_review_history') IS NULL
     OR to_regclass('public.business_feedback') IS NULL
     OR NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version='250_cbb_feedback_reviewed_erasure_adapter')
     OR NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version='252_cbb_feedback_review_decision_workflow') THEN
    RAISE EXCEPTION 'CBB_GOVERNANCE_MIGRATIONS_245_252_MUST_BE_APPLIED_FIRST';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class c
    WHERE c.oid IN (
      'public.business_cbb_rollback_requests'::regclass,
      'public.business_cbb_rollback_owner_requirements'::regclass,
      'public.business_cbb_rollback_approvals'::regclass,
      'public.business_cbb_staleness_policies'::regclass,
      'public.business_cbb_owner_reconfirmation_requests'::regclass,
      'public.business_cbb_owner_reconfirmation_events'::regclass,
      'public.business_cbb_staleness_review_history'::regclass,
      'public.business_feedback'::regclass
    )
      AND (c.relowner=v_app_role OR pg_has_role(v_app_role,c.relowner,'MEMBER'))
  ) THEN
    RAISE EXCEPTION 'FACTORYOS_APP_MUST_NOT_OWN_OR_ASSUME_CBB_GOVERNANCE_TABLE_OWNERSHIP';
  END IF;

  EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_rollback_requests FROM factoryos_app';
  EXECUTE 'GRANT SELECT,INSERT,UPDATE ON TABLE public.business_cbb_rollback_requests TO factoryos_app';

  EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_rollback_owner_requirements FROM factoryos_app';
  EXECUTE 'GRANT SELECT,INSERT ON TABLE public.business_cbb_rollback_owner_requirements TO factoryos_app';

  EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_rollback_approvals FROM factoryos_app';
  EXECUTE 'GRANT SELECT,INSERT ON TABLE public.business_cbb_rollback_approvals TO factoryos_app';

  EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_staleness_policies FROM factoryos_app';
  EXECUTE 'GRANT SELECT,INSERT,UPDATE ON TABLE public.business_cbb_staleness_policies TO factoryos_app';

  EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_owner_reconfirmation_requests FROM factoryos_app';
  EXECUTE 'GRANT SELECT,INSERT,UPDATE ON TABLE public.business_cbb_owner_reconfirmation_requests TO factoryos_app';

  EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_owner_reconfirmation_events FROM factoryos_app';
  EXECUTE 'GRANT SELECT,INSERT ON TABLE public.business_cbb_owner_reconfirmation_events TO factoryos_app';

  EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_staleness_review_history FROM factoryos_app';
  EXECUTE 'GRANT SELECT ON TABLE public.business_cbb_staleness_review_history TO factoryos_app';

  -- API feedback is read/insert only. DB triggers are a second fence.
  EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_feedback FROM factoryos_app';
  EXECUTE 'GRANT SELECT,INSERT,DELETE ON TABLE public.business_feedback TO factoryos_app';

  -- All API audit records, including CBB feedback decisions, are append-only.
  EXECUTE 'REVOKE UPDATE,DELETE,TRUNCATE ON TABLE public.audit_events FROM factoryos_app';
  IF has_table_privilege('factoryos_app','public.audit_events','UPDATE')
     OR has_table_privilege('factoryos_app','public.audit_events','DELETE')
     OR has_table_privilege('factoryos_app','public.audit_events','TRUNCATE')
     OR NOT has_table_privilege('factoryos_app','public.audit_events','SELECT')
     OR NOT has_table_privilege('factoryos_app','public.audit_events','INSERT') THEN
    RAISE EXCEPTION 'CBB_GOVERNANCE_AUDIT_RUNTIME_PRIVILEGES_INVALID';
  END IF;

  IF NOT has_table_privilege('factoryos_app','public.business_cbb_rollback_requests','SELECT')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_rollback_requests','INSERT')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_rollback_requests','UPDATE')
     OR has_table_privilege('factoryos_app','public.business_cbb_rollback_requests','DELETE')
     OR has_table_privilege('factoryos_app','public.business_cbb_rollback_requests','TRUNCATE')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_rollback_owner_requirements','SELECT')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_rollback_owner_requirements','INSERT')
     OR has_table_privilege('factoryos_app','public.business_cbb_rollback_owner_requirements','UPDATE')
     OR has_table_privilege('factoryos_app','public.business_cbb_rollback_owner_requirements','DELETE')
     OR has_table_privilege('factoryos_app','public.business_cbb_rollback_owner_requirements','TRUNCATE')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_rollback_approvals','SELECT')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_rollback_approvals','INSERT')
     OR has_table_privilege('factoryos_app','public.business_cbb_rollback_approvals','UPDATE')
     OR has_table_privilege('factoryos_app','public.business_cbb_rollback_approvals','DELETE')
     OR has_table_privilege('factoryos_app','public.business_cbb_rollback_approvals','TRUNCATE')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_staleness_policies','SELECT')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_staleness_policies','INSERT')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_staleness_policies','UPDATE')
     OR has_table_privilege('factoryos_app','public.business_cbb_staleness_policies','DELETE')
     OR has_table_privilege('factoryos_app','public.business_cbb_staleness_policies','TRUNCATE')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_owner_reconfirmation_requests','SELECT')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_owner_reconfirmation_requests','INSERT')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_owner_reconfirmation_requests','UPDATE')
     OR has_table_privilege('factoryos_app','public.business_cbb_owner_reconfirmation_requests','DELETE')
     OR has_table_privilege('factoryos_app','public.business_cbb_owner_reconfirmation_requests','TRUNCATE')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_owner_reconfirmation_events','SELECT')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_owner_reconfirmation_events','INSERT')
     OR has_table_privilege('factoryos_app','public.business_cbb_owner_reconfirmation_events','UPDATE')
     OR has_table_privilege('factoryos_app','public.business_cbb_owner_reconfirmation_events','DELETE')
     OR has_table_privilege('factoryos_app','public.business_cbb_owner_reconfirmation_events','TRUNCATE')
     OR NOT has_table_privilege('factoryos_app','public.business_cbb_staleness_review_history','SELECT')
     OR has_table_privilege('factoryos_app','public.business_cbb_staleness_review_history','INSERT')
     OR has_table_privilege('factoryos_app','public.business_cbb_staleness_review_history','UPDATE')
     OR has_table_privilege('factoryos_app','public.business_cbb_staleness_review_history','DELETE')
     OR has_table_privilege('factoryos_app','public.business_cbb_staleness_review_history','TRUNCATE')
     OR NOT has_table_privilege('factoryos_app','public.business_feedback','SELECT')
     OR NOT has_table_privilege('factoryos_app','public.business_feedback','INSERT')
     OR has_table_privilege('factoryos_app','public.business_feedback','UPDATE')
     OR NOT has_table_privilege('factoryos_app','public.business_feedback','DELETE')
     OR has_table_privilege('factoryos_app','public.business_feedback','TRUNCATE') THEN
    RAISE EXCEPTION 'CBB_GOVERNANCE_RUNTIME_PRIVILEGES_INVALID';
  END IF;
END;
$cbb_runtime_access$;
