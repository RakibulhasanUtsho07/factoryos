-- PostgreSQL contract checks for CBB Round 26 governance.
DO $$
DECLARE
  required_table TEXT;
  required_index TEXT;
  required_trigger TEXT;
BEGIN
  FOREACH required_table IN ARRAY ARRAY[
    'business_cbb_staleness_reviews',
    'business_terminology_aliases',
    'business_terminology_alias_history',
    'business_cbb_impact_links',
    'business_cbb_rollback_events',
    'business_cbb_rollback_requests',
    'business_cbb_rollback_request_events',
    'business_acl_history'
  ] LOOP
    IF to_regclass('public.' || required_table) IS NULL THEN
      RAISE EXCEPTION 'CBB_GOVERNANCE_REQUIRED_TABLE_MISSING: %', required_table;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c
      WHERE c.oid = to_regclass('public.' || required_table)
        AND c.relrowsecurity AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'CBB_GOVERNANCE_RLS_NOT_FORCED: %', required_table;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname='public' AND tablename=required_table
        AND policyname=required_table || '_tenant_isolation'
    ) THEN
      RAISE EXCEPTION 'CBB_GOVERNANCE_TENANT_POLICY_MISSING: %', required_table;
    END IF;
  END LOOP;

  FOREACH required_index IN ARRAY ARRAY[
    'uq_cbb_staleness_review_subject',
    'idx_cbb_staleness_open_scope',
    'uq_cbb_terminology_alias_scope',
    'idx_cbb_terminology_alias_context',
    'idx_cbb_terminology_canonical_scope',
    'idx_cbb_terminology_history_scope',
    'uq_cbb_impact_link',
    'idx_cbb_impact_source',
    'idx_cbb_impact_ref',
    'idx_cbb_rollback_scope',
    'idx_cbb_rollback_request_queue',
    'uq_cbb_rollback_request_pending_version',
    'idx_cbb_rollback_request_event_scope',
    'idx_business_acl_history_scope'
  ] LOOP
    IF to_regclass('public.' || required_index) IS NULL THEN
      RAISE EXCEPTION 'CBB_GOVERNANCE_REQUIRED_INDEX_MISSING: %', required_index;
    END IF;
  END LOOP;

  FOREACH required_trigger IN ARRAY ARRAY[
    'business_acl_record_history',
    'business_acl_history_immutable',
    'business_terminology_alias_history_record',
    'business_terminology_alias_history_immutable',
    'business_cbb_rollback_events_immutable',
    'business_cbb_rollback_requests_guard_insert',
    'business_cbb_rollback_requests_guard_update',
    'business_cbb_rollback_request_events_guard_insert',
    'business_cbb_rollback_request_events_immutable',
    'business_cbb_rollback_requests_event_required',
    'business_cbb_impact_links_immutable'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger t
      WHERE t.tgname=required_trigger AND NOT t.tgisinternal AND t.tgenabled <> 'D'
    ) THEN
      RAISE EXCEPTION 'CBB_GOVERNANCE_REQUIRED_TRIGGER_MISSING: %', required_trigger;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='132_cbb_governance'
  ) OR NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='133_cbb_terminology_context'
  ) OR NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='245_cbb_owner_approved_rollback'
  ) THEN
    RAISE EXCEPTION 'CBB_GOVERNANCE_MIGRATION_REGISTRATION_MISSING';
  END IF;

  IF position('language_code' IN pg_get_indexdef('public.uq_cbb_terminology_alias_scope'::regclass)) = 0
     OR position('source_system' IN pg_get_indexdef('public.uq_cbb_terminology_alias_scope'::regclass)) = 0 THEN
    RAISE EXCEPTION 'CBB_TERMINOLOGY_ALIAS_CONTEXT_UNIQUENESS_MISSING';
  END IF;

  IF position('CBB_GOVERNANCE_HISTORY_IS_APPEND_ONLY'
      IN pg_get_functiondef('public.factoryos_cbb_reject_governance_history_mutation()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_GOVERNANCE_APPEND_ONLY_GUARD_MISSING';
  END IF;

  IF position('CBB_ROLLBACK_REQUEST_INVALID_OR_IMMUTABLE_TRANSITION'
      IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_write()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_TRANSITION_GUARD_MISSING';
  END IF;
  IF position('CBB_ROLLBACK_REQUEST_EVENTS_ARE_APPEND_ONLY'
      IN pg_get_functiondef('public.factoryos_cbb_reject_rollback_request_event_mutation()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_EVENT_IMMUTABILITY_GUARD_MISSING';
  END IF;
  IF position('CBB_ROLLBACK_REQUEST_EVENT_REQUIRED_AT_COMMIT'
      IN pg_get_functiondef('public.factoryos_cbb_require_rollback_request_event()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_EVENT_COMMIT_GUARD_MISSING';
  END IF;
  IF position('CBB_ROLLBACK_DECISION_REQUIRES_ACTIVE_BLUEPRINT_OWNER'
      IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_write()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_OWNER_DATABASE_GUARD_MISSING';
  END IF;
  IF position('FOR SHARE OF tm, ur, r, acl'
      IN replace(pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_write()'::regprocedure), E'\\n', ' ')) = 0
     AND position('FOR SHARE OF tm,ur,r,acl'
      IN replace(pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_write()'::regprocedure), E'\\n', ' ')) = 0 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_OWNER_GRANT_LOCK_MISSING';
  END IF;

  FOREACH required_table IN ARRAY ARRAY[
    'business_cbb_staleness_policies',
    'business_cbb_owner_reconfirmation_requests',
    'business_cbb_owner_reconfirmation_events'
  ] LOOP
    IF to_regclass('public.' || required_table) IS NULL THEN
      RAISE EXCEPTION 'CBB_STALENESS_OWNER_TABLE_MISSING: %', required_table;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c
      WHERE c.oid=to_regclass('public.' || required_table)
        AND c.relrowsecurity AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'CBB_STALENESS_OWNER_RLS_NOT_FORCED: %', required_table;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname='public' AND tablename=required_table
        AND policyname=required_table || '_tenant_isolation'
    ) THEN
      RAISE EXCEPTION 'CBB_STALENESS_OWNER_TENANT_POLICY_MISSING: %', required_table;
    END IF;
  END LOOP;

  FOREACH required_index IN ARRAY ARRAY[
    'uq_business_cbb_staleness_policy_scope',
    'idx_business_cbb_staleness_policy_scope',
    'uq_business_cbb_owner_reconfirmation_pending',
    'idx_business_cbb_owner_reconfirmation_inbox',
    'idx_business_cbb_owner_reconfirmation_events'
  ] LOOP
    IF to_regclass('public.' || required_index) IS NULL THEN
      RAISE EXCEPTION 'CBB_STALENESS_OWNER_INDEX_MISSING: %', required_index;
    END IF;
  END LOOP;

  FOREACH required_trigger IN ARRAY ARRAY[
    'business_cbb_staleness_policies_guard',
    'business_cbb_owner_reconfirmation_requests_guard',
    'business_cbb_owner_reconfirmation_events_guard_insert',
    'business_cbb_owner_reconfirmation_events_immutable',
    'business_cbb_owner_reconfirmation_event_required'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger t
      WHERE t.tgname=required_trigger AND NOT t.tgisinternal AND t.tgenabled <> 'D'
    ) THEN
      RAISE EXCEPTION 'CBB_STALENESS_OWNER_TRIGGER_MISSING: %', required_trigger;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='business_cbb_staleness_reviews'
      AND column_name='last_reconfirmed_at'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='business_cbb_staleness_reviews'
      AND column_name='last_policy_version'
  ) THEN
    RAISE EXCEPTION 'CBB_STALENESS_RECONFIRMATION_CHECKPOINT_COLUMNS_MISSING';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version='246_cbb_configurable_staleness_owner_reconfirm') THEN
    RAISE EXCEPTION 'CBB_STALENESS_OWNER_MIGRATION_REGISTRATION_MISSING';
  END IF;

  IF position('CBB_STALENESS_POLICY_SCOPE_AND_VERSION_ARE_IMMUTABLE'
      IN pg_get_functiondef('public.factoryos_cbb_guard_staleness_policy_write()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_STALENESS_POLICY_VERSION_GUARD_MISSING';
  END IF;
  IF position('CBB_OWNER_RECONFIRMATION_TARGET_VERSION_MISMATCH'
      IN pg_get_functiondef('public.factoryos_cbb_guard_owner_reconfirmation_request_write()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_TARGET_GUARD_MISSING';
  END IF;
  IF position('CBB_OWNER_RECONFIRMATION_EVENTS_ARE_APPEND_ONLY'
      IN pg_get_functiondef('public.factoryos_cbb_reject_owner_reconfirmation_event_mutation()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_EVENT_IMMUTABILITY_MISSING';
  END IF;
  IF position('CBB_OWNER_RECONFIRMATION_EVENT_REQUIRED_AT_COMMIT'
      IN pg_get_functiondef('public.factoryos_cbb_require_owner_reconfirmation_event()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_OWNER_RECONFIRMATION_EVENT_COMMIT_GUARD_MISSING';
  END IF;
  RAISE NOTICE 'CBB governance access, configurable freshness policies, owner reconfirmation, retrieval staleness, terminology, impact and rollback contract passed';
END $$;
