-- PostgreSQL contract checks for CBB evidence provenance and review decisions.
-- Run after the repository migration manifest through migration 244.
DO $cbb_evidence_contract$
DECLARE
  required_column TEXT;
  missing_columns TEXT[] := ARRAY[]::TEXT[];
  required_name TEXT;
  v_app_role oid;
  v_app_super boolean;
  v_app_bypass boolean;
  required_table TEXT;
  v_policy_count INTEGER;
  v_policy_command TEXT;
  v_policy_permissive TEXT;
  v_policy_roles name[];
  v_policy_qual TEXT;
  v_policy_check TEXT;
  policy_item RECORD;
BEGIN
  IF to_regclass('public.business_evidence') IS NULL
     OR to_regclass('public.business_evidence_links') IS NULL
     OR to_regclass('public.business_conflicts') IS NULL
     OR to_regclass('public.business_conflict_history') IS NULL
     OR to_regclass('public.business_evidence_review_decisions') IS NULL THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_SCHEMA_TABLE_MISSING';
  END IF;

  FOREACH required_column IN ARRAY ARRAY[
    'business_evidence.source_key',
    'business_evidence.source_system',
    'business_evidence.source_record_id',
    'business_evidence.source_version',
    'business_evidence.source_uri',
    'business_evidence.supersedes_evidence_id',
    'business_evidence.revision_no',
    'business_evidence_links.blueprint_id',
    'business_evidence_links.blueprint_version_id',
    'business_conflicts.version',
    'business_conflicts.updated_by',
    'business_conflicts.updated_at',
    'business_conflicts.resolution_reason',
    'business_conflicts.resolution_evidence_id',
    'business_conflict_history.conflict_id',
    'business_conflict_history.version',
    'business_conflict_history.action',
    'business_conflict_history.evidence_refs',
    'business_conflict_history.actor_user_id',
    'business_evidence_review_decisions.tenant_id',
    'business_evidence_review_decisions.factory_id',
    'business_evidence_review_decisions.evidence_id',
    'business_evidence_review_decisions.revision_no',
    'business_evidence_review_decisions.decision',
    'business_evidence_review_decisions.reason',
    'business_evidence_review_decisions.source_type',
    'business_evidence_review_decisions.source_origin',
    'business_evidence_review_decisions.visibility',
    'business_evidence_review_decisions.reviewer_user_id',
    'business_evidence_review_decisions.reviewed_at'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = split_part(required_column, '.', 1)
        AND a.attname = split_part(required_column, '.', 2)
        AND a.attnum > 0
        AND NOT a.attisdropped
    ) THEN
      missing_columns := array_append(missing_columns, required_column);
    END IF;
  END LOOP;
  IF cardinality(missing_columns) > 0 THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REQUIRED_COLUMNS_MISSING: %', array_to_string(missing_columns, ', ');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    WHERE c.oid='public.business_conflict_history'::regclass
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'CBB_CONFLICT_HISTORY_RLS_MUST_BE_ENABLED_AND_FORCED';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public'
      AND tablename='business_conflict_history'
      AND policyname='business_conflict_history_tenant_isolation'
  ) THEN
    RAISE EXCEPTION 'CBB_CONFLICT_HISTORY_TENANT_POLICY_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    WHERE c.oid='public.business_evidence_review_decisions'::regclass
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_RLS_MUST_BE_ENABLED_AND_FORCED';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public'
      AND tablename='business_evidence_review_decisions'
      AND policyname='business_evidence_review_decisions_tenant_isolation'
  ) THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_TENANT_POLICY_MISSING';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='factoryos_app') THEN
    IF NOT has_table_privilege('factoryos_app','public.business_evidence_review_decisions','SELECT')
       OR NOT has_table_privilege('factoryos_app','public.business_evidence_review_decisions','INSERT')
       OR has_table_privilege('factoryos_app','public.business_evidence_review_decisions','UPDATE')
       OR has_table_privilege('factoryos_app','public.business_evidence_review_decisions','DELETE') THEN
      RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_RUNTIME_PRIVILEGES_INVALID';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.business_evidence_review_decisions'::regclass
      AND conname='uq_business_evidence_review_decision_per_revision'
      AND contype='u'
  ) THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_ONE_DECISION_CONSTRAINT_MISSING';
  END IF;

  IF position('CBB_EVIDENCE_REVIEW_IS_NOT_PROPOSED' IN pg_get_functiondef('public.factoryos_cbb_guard_evidence_review_decision_insert()'::regprocedure)) = 0
     OR position('CBB_EVIDENCE_REVIEW_REVISION_IS_NOT_LATEST' IN pg_get_functiondef('public.factoryos_cbb_guard_evidence_review_decision_insert()'::regprocedure)) = 0
     OR position('CBB_EVIDENCE_REVIEW_REQUIRES_INDEPENDENT_REVIEWER' IN pg_get_functiondef('public.factoryos_cbb_guard_evidence_review_decision_insert()'::regprocedure)) = 0
     OR position('CBB_EVIDENCE_REVIEW_SOURCE_KEY_REQUIRED' IN pg_get_functiondef('public.factoryos_cbb_guard_evidence_review_decision_insert()'::regprocedure)) = 0
     OR position('CBB_EVIDENCE_REVIEW_RESEARCH_RIGHTS_OR_DIGEST_REQUIRED' IN pg_get_functiondef('public.factoryos_cbb_guard_evidence_review_decision_insert()'::regprocedure)) = 0
     OR position('CBB_EVIDENCE_REVIEW_RESEARCH_AUTHENTICITY_REVIEW_REQUIRED' IN pg_get_functiondef('public.factoryos_cbb_guard_evidence_review_decision_insert()'::regprocedure)) = 0
     OR position('CBB_EVIDENCE_REVIEW_DECISIONS_ARE_APPEND_ONLY' IN pg_get_functiondef('public.factoryos_cbb_reject_evidence_review_decision_mutation()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_GUARD_FUNCTIONS_INCOMPLETE';
  END IF;

  FOREACH required_name IN ARRAY ARRAY[
    'uq_business_evidence_source_revision',
    'idx_business_evidence_source_history',
    'idx_business_evidence_links_blueprint_version',
    'idx_business_conflict_history_scope',
    'idx_business_evidence_review_decisions_scope'
  ] LOOP
    IF to_regclass('public.' || required_name) IS NULL THEN
      RAISE EXCEPTION 'CBB_EVIDENCE_REQUIRED_INDEX_MISSING: %', required_name;
    END IF;
  END LOOP;

  FOREACH required_name IN ARRAY ARRAY[
    'business_evidence_revision_guard',
    'business_evidence_immutable',
    'business_evidence_links_validate',
    'business_evidence_links_immutable',
    'business_conflicts_guard_transition',
    'business_conflicts_record_history',
    'business_conflict_history_guard_insert',
    'business_conflict_history_immutable',
    'business_evidence_review_decisions_guard_insert',
    'business_evidence_review_decisions_immutable'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger t
      WHERE t.tgrelid IN (
        'public.business_evidence'::regclass,
        'public.business_evidence_links'::regclass,
        'public.business_conflicts'::regclass,
        'public.business_conflict_history'::regclass,
        'public.business_evidence_review_decisions'::regclass
      )
        AND t.tgname=required_name
        AND NOT t.tgisinternal
        AND t.tgenabled <> 'D'
    ) THEN
      RAISE EXCEPTION 'CBB_EVIDENCE_REQUIRED_TRIGGER_MISSING: %', required_name;
    END IF;
  END LOOP;

  FOREACH required_name IN ARRAY ARRAY[
    'fk_business_evidence_supersedes_scope',
    'fk_business_evidence_links_evidence_scope',
    'fk_business_evidence_links_blueprint_scope',
    'fk_business_evidence_links_version_scope',
    'fk_business_conflicts_resolution_evidence',
    'fk_business_evidence_review_decision_evidence_scope',
    'fk_business_evidence_review_decision_reviewer'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE connamespace='public'::regnamespace
        AND conname=required_name
        AND contype='f'
    ) THEN
      RAISE EXCEPTION 'CBB_EVIDENCE_REQUIRED_FOREIGN_KEY_MISSING: %', required_name;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
    WHERE version='131_cbb_evidence_provenance'
  ) THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_MIGRATION_REGISTRATION_MISSING';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
    WHERE version='244_cbb_evidence_review_decisions'
  ) THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_MIGRATION_REGISTRATION_MISSING';
  END IF;

  IF position('CBB_EVIDENCE_PREDECESSOR_IS_NOT_LATEST' IN pg_get_functiondef('public.factoryos_cbb_guard_evidence_revision()'::regprocedure)) = 0
     OR position('CBB_EVIDENCE_TARGET_NOT_FOUND_IN_FACTORY' IN pg_get_functiondef('public.factoryos_cbb_validate_evidence_link()'::regprocedure)) = 0
     OR position('CBB_CONFLICT_EXPECTED_VERSION_MISMATCH' IN pg_get_functiondef('public.factoryos_cbb_guard_conflict_transition()'::regprocedure)) = 0
     OR position('CBB_CONFLICT_OPEN_DUPLICATE' IN pg_get_functiondef('public.factoryos_cbb_guard_conflict_transition()'::regprocedure)) = 0
     OR position('CBB_CONFLICT_HISTORY_IS_APPEND_ONLY' IN pg_get_functiondef('public.factoryos_cbb_reject_conflict_history_update()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_GUARD_FUNCTIONS_INCOMPLETE';
  END IF;


  IF to_regclass('public.business_cbb_staleness_review_history') IS NULL THEN
    RAISE EXCEPTION 'CBB_STALENESS_REVIEW_HISTORY_TABLE_MISSING';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    WHERE c.oid='public.business_cbb_staleness_review_history'::regclass
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'CBB_STALENESS_HISTORY_RLS_MUST_BE_ENABLED_AND_FORCED';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='business_cbb_staleness_review_history'
      AND policyname='business_cbb_staleness_review_history_tenant_isolation'
  ) THEN
    RAISE EXCEPTION 'CBB_STALENESS_HISTORY_TENANT_POLICY_MISSING';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM factoryos_governance.tenant_relation_inventory
    WHERE schema_name='public' AND relation_name='business_cbb_staleness_review_history'
      AND scope_model='DIRECT_TENANT_ID' AND data_category='UNREVIEWED'
      AND export_disposition='EXCLUDED' AND erasure_disposition='BLOCKED_UNREVIEWED'
      AND audit_requirement='REVIEW_REQUIRED'
  ) THEN
    RAISE EXCEPTION 'CBB_STALENESS_HISTORY_PRIVACY_INVENTORY_MISSING';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM factoryos_governance.tenant_relation_ownership_reviews
    WHERE schema_name='public' AND relation_name='business_cbb_staleness_review_history'
      AND ownership_class='DIRECT_TENANT'
      AND evidence_type='DIRECT_TENANT_COLUMN_AND_RLS'
      AND export_disposition='EXCLUDED' AND erasure_disposition='BLOCKED_UNREVIEWED'
      AND review_status='VERIFIED'
  ) THEN
    RAISE EXCEPTION 'CBB_STALENESS_HISTORY_OWNERSHIP_REVIEW_MISSING';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.business_cbb_staleness_reviews'::regclass
      AND tgname='business_cbb_staleness_review_history_record'
      AND NOT tgisinternal AND tgenabled<>'D'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.business_cbb_staleness_review_history'::regclass
      AND tgname='business_cbb_staleness_review_history_immutable'
      AND NOT tgisinternal AND tgenabled<>'D'
  ) THEN
    RAISE EXCEPTION 'CBB_STALENESS_HISTORY_TRIGGERS_MISSING';
  END IF;
  IF position('RECONFIRMED' IN pg_get_functiondef(
       'public.factoryos_cbb_record_staleness_review_history()'::regprocedure))=0
     OR position('REFRESHED' IN pg_get_functiondef(
       'public.factoryos_cbb_record_staleness_review_history()'::regprocedure))=0
     OR position('review_version' IN pg_get_triggerdef((
       SELECT oid FROM pg_trigger
       WHERE tgrelid='public.business_cbb_staleness_reviews'::regclass
         AND tgname='business_cbb_staleness_review_history_record'
         AND NOT tgisinternal
     )))=0
     OR position('CBB_GOVERNANCE_HISTORY_IS_APPEND_ONLY' IN pg_get_functiondef(
       'public.factoryos_cbb_reject_governance_history_mutation()'::regprocedure))=0 THEN
    RAISE EXCEPTION 'CBB_STALENESS_HISTORY_FUNCTIONS_INCOMPLETE';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.operational_notifications'::regclass
      AND conname='chk_operational_notification_category'
      AND pg_get_constraintdef(oid) LIKE '%CBB_STALENESS%'
  ) THEN
    RAISE EXCEPTION 'CBB_STALENESS_NOTIFICATION_CATEGORY_MISSING';
  END IF;
  SELECT oid,rolsuper,rolbypassrls
    INTO v_app_role,v_app_super,v_app_bypass
  FROM pg_roles
  WHERE rolname='factoryos_app';
  IF v_app_role IS NULL OR v_app_super OR v_app_bypass THEN
    RAISE EXCEPTION 'CBB_RUNTIME_ROLE_MUST_EXIST_WITHOUT_SUPERUSER_OR_BYPASSRLS';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles elevated
    WHERE (elevated.rolsuper OR elevated.rolbypassrls)
      AND pg_has_role(v_app_role,elevated.oid,'MEMBER')
  ) THEN
    RAISE EXCEPTION 'CBB_RUNTIME_ROLE_MUST_NOT_ASSUME_AN_ELEVATED_ROLE';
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
      'public.business_cbb_staleness_review_history'::regclass
    )
      AND (c.relowner=v_app_role OR pg_has_role(v_app_role,c.relowner,'MEMBER'))
  ) THEN
    RAISE EXCEPTION 'CBB_RUNTIME_ROLE_MUST_NOT_OWN_OR_ASSUME_TABLE_OWNERSHIP';
  END IF;
  IF NOT has_table_privilege(v_app_role,'public.business_cbb_staleness_review_history','SELECT')
     OR has_table_privilege(v_app_role,'public.business_cbb_staleness_review_history','INSERT')
     OR has_table_privilege(v_app_role,'public.business_cbb_staleness_review_history','UPDATE')
     OR has_table_privilege(v_app_role,'public.business_cbb_staleness_review_history','DELETE')
     OR has_table_privilege(v_app_role,'public.business_cbb_staleness_review_history','TRUNCATE') THEN
    RAISE EXCEPTION 'CBB_STALENESS_HISTORY_RUNTIME_PRIVILEGES_INVALID';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
    WHERE c.oid='public.business_cbb_staleness_review_history'::regclass
      AND a.grantee=0
      AND a.privilege_type IN ('SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER')
  ) THEN
    RAISE EXCEPTION 'PUBLIC_MUST_NOT_ACCESS_CBB_STALENESS_REVIEW_HISTORY';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
    WHERE version='247_cbb_evidence_freshness_owner_reconfirmation'
  ) THEN
    RAISE EXCEPTION 'CBB_STALENESS_FRESHNESS_MIGRATION_REGISTRATION_MISSING';
  END IF;

  -- Every governance table must have one and only one permissive tenant policy.
  -- Check both read visibility (USING) and write admission (WITH CHECK) so
  -- a broad OR policy or a missing write predicate cannot silently weaken isolation.
  FOREACH required_table IN ARRAY ARRAY[
    'business_cbb_rollback_requests',
    'business_cbb_rollback_owner_requirements',
    'business_cbb_rollback_approvals',
    'business_cbb_staleness_policies',
    'business_cbb_owner_reconfirmation_requests',
    'business_cbb_owner_reconfirmation_events',
    'business_cbb_staleness_review_history'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE c.oid=to_regclass('public.' || required_table)
        AND c.relrowsecurity
        AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'CBB_RUNTIME_RLS_NOT_ENABLED_AND_FORCED: %',required_table;
    END IF;

    SELECT count(*)
      INTO v_policy_count
    FROM pg_policies
    WHERE schemaname='public'
      AND tablename=required_table
      AND permissive='PERMISSIVE';

    IF v_policy_count < 1 THEN
      RAISE EXCEPTION 'CBB_RUNTIME_TENANT_PERMISSIVE_POLICY_MISSING: %',
        required_table;
    END IF;

    SELECT permissive,cmd,roles,qual,with_check
      INTO v_policy_permissive,v_policy_command,v_policy_roles,
           v_policy_qual,v_policy_check
    FROM pg_policies
    WHERE schemaname='public'
      AND tablename=required_table
      AND policyname=required_table || '_tenant_isolation';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'CBB_RUNTIME_TENANT_POLICY_MISSING: %',required_table;
    END IF;

    IF v_policy_permissive <> 'PERMISSIVE'
       OR v_policy_command <> 'ALL'
       OR cardinality(v_policy_roles) <> 1
       OR NOT ('public'::name = ANY(v_policy_roles)) THEN
      RAISE EXCEPTION 'CBB_RUNTIME_TENANT_POLICY_SCOPE_INVALID: %',required_table;
    END IF;

    -- PostgreSQL combines permissive policies with OR. Keep the CBB-specific
    -- policy and every additional permissive policy tenant-bound. Restrictive
    -- governance policies are intentionally allowed because they only AND
    -- additional conditions and cannot widen access.
    FOR policy_item IN
      SELECT policyname,qual,with_check
      FROM pg_policies
      WHERE schemaname='public'
        AND tablename=required_table
        AND permissive='PERMISSIVE'
    LOOP
      v_policy_qual := regexp_replace(
        lower(coalesce(policy_item.qual,'')),
        '[[:space:]()]',
        '',
        'g'
      );
      v_policy_check := regexp_replace(
        lower(coalesce(policy_item.with_check,'')),
        '[[:space:]()]',
        '',
        'g'
      );

      IF v_policy_qual NOT IN (
           'tenant_id=factoryos_current_tenant_id',
           'tenant_id=public.factoryos_current_tenant_id'
         )
         OR v_policy_check NOT IN (
           'tenant_id=factoryos_current_tenant_id',
           'tenant_id=public.factoryos_current_tenant_id'
         ) THEN
        RAISE EXCEPTION
          'CBB_RUNTIME_PERMISSIVE_POLICY_NOT_TENANT_BOUND: % policy % (USING %, WITH CHECK %)',
          required_table,policy_item.policyname,v_policy_qual,v_policy_check;
      END IF;
    END LOOP;
  END LOOP;

  RAISE NOTICE 'CBB evidence provenance, review and freshness governance contract passed';
END
$cbb_evidence_contract$;

-- Exercise the actual least-privilege runtime identity against real rows.
-- Seed one disposable row per relation under a synthetic tenant, then prove
-- the runtime role can read its own row and cannot read it under another
-- tenant context. session_replication_role is changed only while the isolated
-- CI fixture is inserted, to avoid invoking unrelated domain/FK guards for
-- deliberately synthetic references; it is restored before SET ROLE and the
-- entire transaction is rolled back.
BEGIN;
DO $cbb_runtime_fixture_seed$
DECLARE
  v_tenant UUID := gen_random_uuid();
  v_factory UUID := gen_random_uuid();
  v_blueprint UUID := gen_random_uuid();
  v_version UUID := gen_random_uuid();
  v_restore_version UUID := gen_random_uuid();
  v_user UUID := gen_random_uuid();
  v_process UUID := gen_random_uuid();
  v_role UUID := gen_random_uuid();
  v_review UUID := gen_random_uuid();
  v_target UUID := gen_random_uuid();
  v_rollback_request UUID := gen_random_uuid();
  v_owner_requirement UUID := gen_random_uuid();
  v_reconfirmation_request UUID := gen_random_uuid();
BEGIN
  PERFORM set_config('session_replication_role','replica',true);

  INSERT INTO business_cbb_rollback_requests (
    id,tenant_id,factory_id,blueprint_id,from_version_id,restore_version_id,
    reason,requested_by,status
  ) VALUES (
    v_rollback_request,v_tenant,v_factory,v_blueprint,v_version,v_restore_version,
    'CBB RLS cross-tenant probe request',v_user,'PENDING'
  );

  INSERT INTO business_cbb_rollback_owner_requirements (
    id,tenant_id,factory_id,request_id,process_id,process_version_id,
    process_name,role_id,role_code
  ) VALUES (
    v_owner_requirement,v_tenant,v_factory,v_rollback_request,v_process,
    v_version,'RLS probe process',v_role,'PROCESS_OWNER'
  );

  INSERT INTO business_cbb_rollback_approvals (
    tenant_id,factory_id,request_id,requirement_id,decision,reason,approver_user_id
  ) VALUES (
    v_tenant,v_factory,v_rollback_request,v_owner_requirement,'APPROVE',
    'CBB RLS cross-tenant probe approval',v_user
  );

  INSERT INTO business_cbb_staleness_policies (
    tenant_id,factory_id,target_type,stale_after_days,policy_version,
    created_by,updated_by
  ) VALUES (
    v_tenant,v_factory,'ENTITY',90,1,v_user,v_user
  );

  INSERT INTO business_cbb_owner_reconfirmation_requests (
    id,tenant_id,factory_id,blueprint_id,blueprint_version_id,staleness_review_id,
    target_type,target_id,owner_role_id,status,request_version,request_reason,
    stale_after_days,requested_by
  ) VALUES (
    v_reconfirmation_request,v_tenant,v_factory,v_blueprint,v_version,v_review,
    'ENTITY',v_target,v_role,'PENDING',1,
    'CBB RLS cross-tenant probe reconfirmation',90,v_user
  );

  INSERT INTO business_cbb_owner_reconfirmation_events (
    tenant_id,factory_id,request_id,event_type,request_version,actor_user_id,reason
  ) VALUES (
    v_tenant,v_factory,v_reconfirmation_request,'REQUESTED',1,v_user,
    'CBB RLS cross-tenant probe event'
  );

  -- The review's blueprint and version parents must remain valid once we
  -- restore origin mode and exercise the update trigger (which rechecks FKs).
  INSERT INTO business_blueprints (
    id,tenant_id,factory_id,current_version_id,status
  ) VALUES (
    v_blueprint,v_tenant,v_factory,NULL,'ACTIVE'
  );
  INSERT INTO business_blueprint_versions (
    id,tenant_id,factory_id,blueprint_id,version,status
  ) VALUES (
    v_version,v_tenant,v_factory,v_blueprint,1,'PROPOSED'
  );

  -- Seed the parent review while replica mode suppresses its domain triggers.
  -- After restoring origin mode, the version-only update below exercises the real
  -- migration-247 history trigger against a persisted review row.
  INSERT INTO business_cbb_staleness_reviews (
    id,tenant_id,factory_id,blueprint_id,blueprint_version_id,target_type,target_id,
    last_evidence_at,stale_threshold_days,review_status,review_version,
    reviewed_by,reviewed_at,review_reason,created_by
  ) VALUES (
    v_review,v_tenant,v_factory,v_blueprint,v_version,'ENTITY',v_target,
    NULL,90,'OPEN',1,NULL,NULL,NULL,NULL
  );

  -- Keep an explicit OPENED baseline so both history versions are independently
  -- present in this isolated fixture before exercising the real REFRESHED trigger.
  INSERT INTO business_cbb_staleness_review_history (
    tenant_id,factory_id,review_id,review_version,action,to_status,
    target_type,target_id,snapshot
  ) VALUES (
    v_tenant,v_factory,v_review,1,'OPENED','OPEN','ENTITY',v_target,'{}'::jsonb
  );

  PERFORM set_config('session_replication_role','origin',true);
  PERFORM set_config('app.cbb_probe_tenant_id',v_tenant::text,true);
  PERFORM set_config('app.cbb_probe_review_id',v_review::text,true);
END
$cbb_runtime_fixture_seed$;

-- An UPDATE statement that mentions review_version but does not change it must
-- not create another history entry. This protects repeated scans from noisy
-- snapshots while the trigger is declared UPDATE OF review_status,review_version.
UPDATE business_cbb_staleness_reviews
SET review_version=review_version,last_scanned_at=clock_timestamp()
WHERE id=current_setting('app.cbb_probe_review_id',true)::uuid;

DO $cbb_staleness_history_noop$
DECLARE
  v_review UUID := current_setting('app.cbb_probe_review_id',true)::uuid;
BEGIN
  IF (SELECT count(*) FROM business_cbb_staleness_review_history WHERE review_id=v_review) <> 1 THEN
    RAISE EXCEPTION 'CBB_STALENESS_HISTORY_NOOP_UPDATE_CREATED_EVENT';
  END IF;
END
$cbb_staleness_history_noop$;

-- A review-version advance without a status transition must create exactly one
-- REFRESHED snapshot with the new version and unchanged OPEN status.
UPDATE business_cbb_staleness_reviews
SET review_version=review_version+1,last_evidence_at=clock_timestamp()
WHERE id=current_setting('app.cbb_probe_review_id',true)::uuid;

DO $cbb_staleness_history_contract$
DECLARE
  v_review UUID := current_setting('app.cbb_probe_review_id',true)::uuid;
BEGIN
  IF (SELECT count(*) FROM business_cbb_staleness_review_history WHERE review_id=v_review) <> 2
     OR NOT EXISTS (
       SELECT 1 FROM business_cbb_staleness_review_history
       WHERE review_id=v_review AND review_version=2 AND action='REFRESHED'
         AND from_status='OPEN' AND to_status='OPEN'
         AND snapshot->>'review_version'='2'
     ) THEN
    RAISE EXCEPTION 'CBB_STALENESS_HISTORY_REFRESHED_EVENT_MISSING_OR_INVALID';
  END IF;
END
$cbb_staleness_history_contract$;

-- History must reject both UPDATE and DELETE even when invoked by the migration
-- test's privileged database role.
DO $cbb_staleness_history_immutable$
DECLARE
  v_review UUID := current_setting('app.cbb_probe_review_id',true)::uuid;
  v_update_rejected BOOLEAN := FALSE;
  v_delete_rejected BOOLEAN := FALSE;
BEGIN
  BEGIN
    UPDATE business_cbb_staleness_review_history
    SET reason='tamper attempt'
    WHERE review_id=v_review AND review_version=2;
  EXCEPTION WHEN OTHERS THEN
    IF position('CBB_GOVERNANCE_HISTORY_IS_APPEND_ONLY' IN SQLERRM)=0 THEN
      RAISE;
    END IF;
    v_update_rejected := TRUE;
  END;
  BEGIN
    DELETE FROM business_cbb_staleness_review_history
    WHERE review_id=v_review AND review_version=2;
  EXCEPTION WHEN OTHERS THEN
    IF position('CBB_GOVERNANCE_HISTORY_IS_APPEND_ONLY' IN SQLERRM)=0 THEN
      RAISE;
    END IF;
    v_delete_rejected := TRUE;
  END;
  IF NOT v_update_rejected OR NOT v_delete_rejected THEN
    RAISE EXCEPTION 'CBB_STALENESS_HISTORY_MUTATION_WAS_NOT_REJECTED';
  END IF;
  IF (SELECT count(*) FROM business_cbb_staleness_review_history WHERE review_id=v_review) <> 2 THEN
    RAISE EXCEPTION 'CBB_STALENESS_HISTORY_MUTATION_CHANGED_ROWS';
  END IF;
END
$cbb_staleness_history_immutable$;

SET LOCAL ROLE factoryos_app;
DO $cbb_runtime_rls$
DECLARE
  required_table TEXT;
  v_probe_tenant UUID := current_setting('app.cbb_probe_tenant_id')::uuid;
  v_other_tenant UUID := gen_random_uuid();
  has_visible_rows BOOLEAN;
BEGIN
  FOREACH required_table IN ARRAY ARRAY[
    'business_cbb_rollback_requests',
    'business_cbb_rollback_owner_requirements',
    'business_cbb_rollback_approvals',
    'business_cbb_staleness_policies',
    'business_cbb_owner_reconfirmation_requests',
    'business_cbb_owner_reconfirmation_events',
    'business_cbb_staleness_review_history'
  ] LOOP
    IF row_security_active(to_regclass('public.' || required_table)) IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'CBB_RUNTIME_ROLE_RLS_NOT_ACTIVE: %',required_table;
    END IF;

    PERFORM set_config('app.tenant_id',v_probe_tenant::text,true);
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM public.%I WHERE tenant_id=$1)',
      required_table
    ) INTO has_visible_rows USING v_probe_tenant;
    IF NOT has_visible_rows THEN
      RAISE EXCEPTION 'CBB_RUNTIME_ROLE_TENANT_OWN_ROW_NOT_VISIBLE: %',required_table;
    END IF;

    PERFORM set_config('app.tenant_id',v_other_tenant::text,true);
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM public.%I WHERE tenant_id=$1)',
      required_table
    ) INTO has_visible_rows USING v_probe_tenant;
    IF has_visible_rows THEN
      RAISE EXCEPTION 'CBB_RUNTIME_ROLE_CROSS_TENANT_ROW_LEAK: %',required_table;
    END IF;
  END LOOP;
END
$cbb_runtime_rls$;
ROLLBACK;
