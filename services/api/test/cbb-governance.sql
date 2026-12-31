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
    'business_cbb_rollback_owner_requirements',
    'business_cbb_rollback_approvals',
    'business_acl_history',
    'business_feedback',
    'business_change_proposals'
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
    'uq_cbb_blueprint_version_identity_scope',
    'idx_cbb_rollback_requests_scope_status',
    'idx_cbb_rollback_requests_requester',
    'idx_cbb_rollback_owner_requirements_request',
    'idx_cbb_rollback_approvals_request',
    'idx_business_acl_history_scope',
    'idx_business_feedback_author_history',
    'idx_audit_cbb_feedback_review_history',
    'uq_audit_cbb_feedback_review_idempotency',
    'uq_business_feedback_id_scope',
    'uq_business_change_proposals_source_feedback',
    'uq_business_change_proposals_supersedes_proposal',
    'idx_business_change_proposals_source_feedback_scope'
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
    'business_cbb_rollback_request_insert_guard',
    'business_cbb_rollback_owner_requirement_insert_guard',
    'business_cbb_rollback_request_guard',
    'business_cbb_rollback_requests_no_delete',
    'business_cbb_rollback_owner_requirements_immutable',
    'business_cbb_rollback_approvals_immutable',
    'business_cbb_rollback_approvals_actor_guard',
    'business_cbb_impact_links_immutable',
    'business_feedback_append_only',
    'business_feedback_no_truncate',
    'cbb_feedback_review_event_insert_guard',
    'cbb_feedback_review_event_append_only',
    'business_change_proposal_feedback_origin_guard',
    'cbb_feedback_proposal_close_guard',
    'business_change_proposal_cancel_guard',
    'business_change_proposal_replacement_guard',
    'business_change_proposal_feedback_erasure_workflow_guard'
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
  ) OR NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='248_cbb_feedback_author_history'
  ) OR NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='249_cbb_feedback_append_only'
  ) OR NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='250_cbb_feedback_reviewed_erasure_adapter'
  ) OR NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='251_cbb_feedback_preservation_attester_separation'
  ) OR NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='252_cbb_feedback_review_decision_workflow'
  ) OR NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='253_cbb_feedback_change_proposal_bridge'
  ) OR NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='254_cbb_change_proposal_cancellation_stale_recovery'
  ) OR NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='255_cbb_cancelled_feedback_proposal_replacement'
  ) OR NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version='256_cbb_feedback_erasure_promotion_fence'
  ) THEN
    RAISE EXCEPTION 'CBB_GOVERNANCE_MIGRATION_REGISTRATION_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='business_change_proposals'
      AND column_name='source_feedback_id' AND data_type='uuid'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='business_change_proposals'
      AND column_name='source_feedback_digest' AND data_type='character'
      AND character_maximum_length=64
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='business_change_proposals'
      AND column_name='source_feedback_erasure_request_id' AND data_type='uuid'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    WHERE c.conrelid='public.business_change_proposals'::regclass
      AND c.conname='fk_business_change_proposals_source_feedback'
      AND c.contype='f'
      AND c.confdeltype='n'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    WHERE c.conrelid='public.business_change_proposals'::regclass
      AND c.conname='chk_business_change_proposals_feedback_source_tombstone'
      AND c.contype='c'
  ) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_SOURCE_SCOPE_OR_ERASURE_FK_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='business_change_proposals'
      AND column_name='source_feedback_erased_at' AND data_type='timestamp with time zone'
  ) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_ERASURE_TIMESTAMP_COLUMN_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid='public.business_change_proposals'::regclass
      AND t.tgname='business_change_proposal_feedback_erasure_workflow_guard'
      AND NOT t.tgisinternal AND t.tgenabled <> 'D'
  ) OR position('CBB_FEEDBACK_ERASED_PROPOSAL_CANNOT_BE_APPROVED'
       IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_erasure_proposal_workflow()'::regprocedure))=0
    OR position('CBB_FEEDBACK_ERASED_PROPOSAL_CANNOT_BE_PROMOTED'
       IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_erasure_proposal_workflow()'::regprocedure))=0
    OR position('source_feedback_erased_at'
       IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_erasure_proposal_workflow()'::regprocedure))=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_ERASURE_PROPOSAL_WORKFLOW_GUARD_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='business_change_proposals'
      AND column_name='supersedes_proposal_id' AND data_type='uuid'
  ) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_COLUMN_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    WHERE c.conrelid='public.business_change_proposals'::regclass
      AND c.conname='fk_business_change_proposals_supersedes_proposal'
      AND c.contype='f' AND c.confdeltype='a' AND c.condeferrable AND c.condeferred
  ) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_DEFERRED_FK_MISSING';
  END IF;

  IF position('status' IN pg_get_indexdef('public.uq_business_change_proposals_source_feedback'::regclass))=0
     OR position('CANCELLED' IN pg_get_expr((SELECT i.indpred FROM pg_index i WHERE i.indexrelid='public.uq_business_change_proposals_source_feedback'::regclass), 'public.business_change_proposals'::regclass))=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_ACTIVE_UNIQUE_INDEX_INVALID';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class WHERE oid='public.uq_business_change_proposals_supersedes_proposal'::regclass
  ) OR position('supersedes_proposal_id'
        IN pg_get_indexdef('public.uq_business_change_proposals_supersedes_proposal'::regclass))=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_SUCCESSOR_INDEX_MISSING';
  END IF;

  IF position('CBB_FEEDBACK_PROPOSAL_REPLACEMENT_PREDECESSOR_INVALID'
        IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_proposal_replacement()'::regprocedure))=0
     OR position('CBB_FEEDBACK_PROPOSAL_REPLACEMENT_REFERENCE_REQUIRED'
        IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_proposal_replacement()'::regprocedure))=0
     OR position('CBB_FEEDBACK_PROPOSAL_REPLACEMENT_LINEAGE_IS_IMMUTABLE'
        IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_proposal_replacement()'::regprocedure))=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_TRIGGER_STATE_GUARD_MISSING';
  END IF;

  IF position('supersedes_proposal_id'
        IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_proposal_replacement()'::regprocedure))=0
     OR position('NOT EXISTS'
        IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_proposal_replacement()'::regprocedure))=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_TRIGGER_LINEAGE_TIP_GUARD_MISSING';
  END IF;

  RAISE NOTICE 'CBB close guard markers: terminal_state=%, lineage_column=%',
    position('CBB_FEEDBACK_CANNOT_CLOSE_BEFORE_LATEST_LINKED_PROPOSAL_IS_PROMOTED_REJECTED_OR_CANCELLED'
      IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_proposal_close()'::regprocedure)),
    position('supersedes_proposal_id'
      IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_proposal_close()'::regprocedure));

  IF position('CBB_FEEDBACK_CANNOT_CLOSE_BEFORE_LATEST_LINKED_PROPOSAL_IS_PROMOTED_REJECTED_OR_CANCELLED'
        IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_proposal_close()'::regprocedure))=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_CLOSE_TERMINAL_STATE_GUARD_MISSING';
  END IF;

  IF position('supersedes_proposal_id'
        IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_proposal_close()'::regprocedure))=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_CLOSE_LINEAGE_PREDICATE_MISSING';
  END IF;

  IF position('CBB_FEEDBACK_CHANGE_PROPOSAL_TARGET_MUST_MATCH_FEEDBACK_SUBJECT'
      IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_change_proposal_origin()'::regprocedure)) = 0
     OR position('CBB_FEEDBACK_CHANGE_PROPOSAL_TARGET_WRITE_ACCESS_REQUIRED'
      IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_change_proposal_origin()'::regprocedure)) = 0
     OR position('cbb-acl-target:'
      IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_change_proposal_origin()'::regprocedure)) = 0
     OR position('CBB_FEEDBACK_CHANGE_PROPOSAL_ERASURE_CONTEXT_INVALID'
      IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_change_proposal_origin()'::regprocedure)) = 0
     OR position('CBB_FEEDBACK_CANNOT_CLOSE_BEFORE_LATEST_LINKED_PROPOSAL_IS_PROMOTED_REJECTED_OR_CANCELLED'
      IN pg_get_functiondef('public.factoryos_guard_cbb_feedback_proposal_close()'::regprocedure)) = 0
     OR position('CBB_CHANGE_PROPOSAL_CANCEL_INVALID_STATE'
      IN pg_get_functiondef('public.factoryos_guard_cbb_change_proposal_cancel()'::regprocedure)) = 0
     OR position('CBB_CHANGE_PROPOSAL_CANCEL_REQUIRES_ACTIVE_FACTORY_REVIEW_PERMISSION'
      IN pg_get_functiondef('public.factoryos_guard_cbb_change_proposal_cancel()'::regprocedure)) = 0
     OR position('ai.business.review'
      IN pg_get_functiondef('public.factoryos_guard_cbb_change_proposal_cancel()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PROPOSAL_GUARD_DEFINITION_MISSING';
  END IF;

  IF position('BUSINESS_FEEDBACK_IS_APPEND_ONLY'
      IN pg_get_functiondef('public.factoryos_cbb_guard_business_feedback_mutation()'::regprocedure)) = 0
     OR position('CBB_FEEDBACK_APPROVED_ERASURE_V1'
      IN pg_get_functiondef('public.factoryos_cbb_guard_business_feedback_mutation()'::regprocedure)) = 0
     OR position('saas_tenant_data_erasure_requests'
      IN pg_get_functiondef('public.factoryos_cbb_guard_business_feedback_mutation()'::regprocedure)) = 0
     OR position('saas_tenant_data_export_preservation_attestations'
      IN pg_get_functiondef('public.factoryos_cbb_guard_business_feedback_mutation()'::regprocedure)) = 0
     OR position('BUSINESS_FEEDBACK_TRUNCATE_IS_NOT_ALLOWED'
      IN pg_get_functiondef('public.factoryos_cbb_reject_business_feedback_truncate()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_DATABASE_APPEND_ONLY_GUARD_MISSING';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='factoryos_app') THEN
    IF NOT has_table_privilege('factoryos_app','public.business_feedback','SELECT')
       OR NOT has_table_privilege('factoryos_app','public.business_feedback','INSERT')
       OR has_table_privilege('factoryos_app','public.business_feedback','UPDATE')
       OR NOT has_table_privilege('factoryos_app','public.business_feedback','DELETE')
       OR has_table_privilege('factoryos_app','public.business_feedback','TRUNCATE') THEN
      RAISE EXCEPTION 'CBB_FEEDBACK_RUNTIME_PRIVILEGES_INVALID';
    END IF;
  END IF;

  IF position('created_by' IN pg_get_indexdef('public.idx_business_feedback_author_history'::regclass)) = 0
     OR position('created_at' IN pg_get_indexdef('public.idx_business_feedback_author_history'::regclass)) = 0
     OR position('id' IN pg_get_indexdef('public.idx_business_feedback_author_history'::regclass)) = 0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_AUTHOR_HISTORY_INDEX_SHAPE_MISSING';
  END IF;

  IF position('language_code' IN pg_get_indexdef('public.uq_cbb_terminology_alias_scope'::regclass)) = 0
     OR position('source_system' IN pg_get_indexdef('public.uq_cbb_terminology_alias_scope'::regclass)) = 0 THEN
    RAISE EXCEPTION 'CBB_TERMINOLOGY_ALIAS_CONTEXT_UNIQUENESS_MISSING';
  END IF;

  IF position('CBB_GOVERNANCE_HISTORY_IS_APPEND_ONLY'
      IN pg_get_functiondef('public.factoryos_cbb_reject_governance_history_mutation()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_GOVERNANCE_APPEND_ONLY_GUARD_MISSING';
  END IF;

  IF position('CBB_ROLLBACK_REQUEST_INVALID_TRANSITION'
      IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_update()'::regprocedure)) = 0
     OR position('CBB_ROLLBACK_REQUEST_VERSION_MUST_ADVANCE'
      IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_update()'::regprocedure)) = 0
     OR position('CBB_ROLLBACK_APPROVALS_INCOMPLETE'
      IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_update()'::regprocedure)) = 0
     OR position('CBB_ROLLBACK_REJECTION_DECISION_REQUIRED'
      IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_update()'::regprocedure)) = 0
     OR position('CBB_ROLLBACK_OWNER_SNAPSHOT_MISMATCH'
      IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_update()'::regprocedure)) = 0
     OR position('CBB_ROLLBACK_APPROVER_NO_LONGER_ACTIVE_PROCESS_OWNER'
      IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_update()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_STATE_GUARD_MISSING';
  END IF;

  IF position('CBB_ROLLBACK_REQUEST_CREATOR_MISMATCH'
       IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_insert()'::regprocedure))=0
     OR position('CBB_ROLLBACK_REQUESTER_LACKS_BLUEPRINT_WRITE_ACCESS'
       IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_insert()'::regprocedure))=0
     OR position('CBB_ROLLBACK_APPROVED_INSERT_REQUIRES_EMPTY_OWNER_SNAPSHOT'
       IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_request_insert()'::regprocedure))=0 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_REQUEST_INSERT_GUARD_MISSING';
  END IF;

  IF position('CBB_ROLLBACK_OWNER_REQUIREMENT_REQUESTER_ONLY'
       IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_owner_requirement_insert()'::regprocedure))=0
     OR position('CBB_ROLLBACK_OWNER_REQUIREMENT_NOT_LIVE_INDEPENDENT_OWNER'
       IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_owner_requirement_insert()'::regprocedure))=0
     OR position('cbb-acl-target:'
       IN pg_get_functiondef('public.factoryos_cbb_guard_rollback_owner_requirement_insert()'::regprocedure))=0 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_OWNER_REQUIREMENT_INSERT_GUARD_MISSING';
  END IF;

  IF position('blueprint_id' IN pg_get_constraintdef((
      SELECT oid FROM pg_constraint
      WHERE conrelid='public.business_cbb_rollback_requests'::regclass
        AND conname='fk_cbb_rollback_request_from_version'
    ))) = 0
     OR position('blueprint_id' IN pg_get_constraintdef((
      SELECT oid FROM pg_constraint
      WHERE conrelid='public.business_cbb_rollback_requests'::regclass
        AND conname='fk_cbb_rollback_request_restore_version'
    ))) = 0 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_VERSION_BLUEPRINT_SCOPE_FOREIGN_KEYS_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.business_cbb_rollback_owner_requirements'::regclass
      AND conname='fk_cbb_rollback_owner_requirement_process'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.business_cbb_rollback_owner_requirements'::regclass
      AND conname='fk_cbb_rollback_owner_requirement_role'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.business_cbb_rollback_approvals'::regclass
      AND conname='fk_cbb_rollback_approval_requirement'
  ) THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_OWNER_SCOPE_FOREIGN_KEYS_MISSING';
  END IF;

  IF position('CBB_GOVERNANCE_HISTORY_IS_APPEND_ONLY'
      IN pg_get_functiondef('public.factoryos_cbb_reject_governance_history_mutation()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_APPROVAL_APPEND_ONLY_GUARD_MISSING';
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
  -- The restricted runtime identity needs writes only on mutable request
  -- rows and append-only inserts on decision/event ledgers.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='factoryos_app') THEN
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
       OR has_table_privilege('factoryos_app','public.business_cbb_owner_reconfirmation_events','TRUNCATE') THEN
      RAISE EXCEPTION 'CBB_GOVERNANCE_RUNTIME_PRIVILEGES_INVALID';
    END IF;
  END IF;
  IF position('factoryos_current_user_id()' IN pg_get_functiondef(
       'public.factoryos_cbb_guard_rollback_approval_insert()'::regprocedure))=0
     OR position('CBB_ROLLBACK_APPROVAL_ACTOR_MISMATCH' IN pg_get_functiondef(
       'public.factoryos_cbb_guard_rollback_approval_insert()'::regprocedure))=0
     OR position('CBB_ROLLBACK_REQUESTER_CANNOT_APPROVE' IN pg_get_functiondef(
       'public.factoryos_cbb_guard_rollback_approval_insert()'::regprocedure))=0
     OR position('CBB_ROLLBACK_APPROVER_NOT_ACTIVE_PROCESS_OWNER' IN pg_get_functiondef(
       'public.factoryos_cbb_guard_rollback_approval_insert()'::regprocedure))=0
     OR position('pg_advisory_xact_lock' IN pg_get_functiondef(
       'public.factoryos_cbb_guard_rollback_approval_insert()'::regprocedure))=0
     OR position('FOR SHARE OF a,ur,tm,u' IN pg_get_functiondef(
       'public.factoryos_cbb_guard_rollback_approval_insert()'::regprocedure))=0
     OR position('FOR SHARE OF r,q' IN pg_get_functiondef(
       'public.factoryos_cbb_guard_rollback_approval_insert()'::regprocedure))=0 THEN
    RAISE EXCEPTION 'CBB_ROLLBACK_APPROVAL_ACTOR_AND_OWNER_GUARD_MISSING';
  END IF;

  RAISE NOTICE 'CBB governance access, staleness, terminology, impact and owner-approved rollback contract passed';
END $$;


-- Exercise the actual feedback row guards using a disposable fixture. The
-- transaction is rolled back so this contract never retains test data.
BEGIN;
DO $business_feedback_append_only_contract$
DECLARE
  v_feedback_id uuid;
  v_actor_id uuid := gen_random_uuid();
  v_update_rejected boolean := false;
  v_delete_rejected boolean := false;
  v_truncate_rejected boolean := false;
  v_payload jsonb;
  v_created_by uuid;
  v_exists boolean;
BEGIN
  INSERT INTO users (id, external_subject, email, display_name, status)
  VALUES (
    v_actor_id,
    'cbb-feedback-contract-' || v_actor_id::text,
    'cbb-feedback-contract-' || v_actor_id::text || '@factoryos.test',
    'CBB Feedback Contract User',
    'ACTIVE'
  );

  INSERT INTO business_feedback (
    tenant_id, factory_id, subject_type, subject_id, feedback_type, payload_json, created_by
  ) VALUES (
    gen_random_uuid(), gen_random_uuid(), 'ENTITY', gen_random_uuid(),
    'APPEND_ONLY_CONTRACT', jsonb_build_object('note', 'original'), v_actor_id
  )
  RETURNING id INTO v_feedback_id;

  BEGIN
    UPDATE business_feedback
    SET payload_json=jsonb_build_object('note', 'tampered')
    WHERE id=v_feedback_id;
  EXCEPTION WHEN SQLSTATE '55000' THEN
    v_update_rejected := true;
  END;
  IF NOT v_update_rejected THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_UPDATE_WAS_NOT_BLOCKED';
  END IF;

  SELECT payload_json INTO v_payload
  FROM business_feedback
  WHERE id=v_feedback_id;
  IF v_payload IS DISTINCT FROM jsonb_build_object('note', 'original') THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_UPDATE_CHANGED_IMMUTABLE_PAYLOAD';
  END IF;

  BEGIN
    DELETE FROM business_feedback WHERE id=v_feedback_id;
  EXCEPTION WHEN SQLSTATE '55000' THEN
    v_delete_rejected := true;
  END;
  IF NOT v_delete_rejected THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_DELETE_WAS_NOT_BLOCKED';
  END IF;

  SELECT EXISTS(SELECT 1 FROM business_feedback WHERE id=v_feedback_id)
    INTO v_exists;
  IF NOT v_exists THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_DELETE_REMOVED_APPEND_ONLY_ROW';
  END IF;

  BEGIN
    TRUNCATE business_change_proposals, business_feedback;
  EXCEPTION WHEN SQLSTATE '55000' THEN
    v_truncate_rejected := true;
  END;
  IF NOT v_truncate_rejected THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_TRUNCATE_WAS_NOT_BLOCKED';
  END IF;

  -- Exercise the actual users(id) ON DELETE SET NULL action. The feedback row
  -- and payload must survive while only the creator reference is anonymized.
  DELETE FROM users WHERE id=v_actor_id;
  SELECT payload_json, created_by
    INTO v_payload, v_created_by
  FROM business_feedback WHERE id=v_feedback_id;
  IF v_payload IS DISTINCT FROM jsonb_build_object('note', 'original')
     OR v_created_by IS NOT NULL THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_CREATOR_ANONYMIZATION_CONTRACT_FAILED';
  END IF;

  RAISE NOTICE 'CBB feedback UPDATE/DELETE/TRUNCATE guards and FK creator-anonymization exception passed';
END;
$business_feedback_append_only_contract$;
ROLLBACK;


-- This contract proves generic DELETE still fails without a live approved
-- erasure request context. The positive three-person lifecycle is exercised by
-- the non-superuser SaasTenantRetention RLS integration test.


-- The attester is independent from the requester, reviewer and executor.
DO $business_feedback_preservation_attester_separation_contract$
DECLARE
  v_definition text := pg_get_functiondef(
    'public.factoryos_cbb_guard_business_feedback_mutation()'::regprocedure
  );
BEGIN
  IF position('pa.verified_by_user_id <> er.requested_by_user_id' IN v_definition)=0
     OR position('pa.verified_by_user_id <> er.reviewed_by_user_id' IN v_definition)=0
     OR position('pa.verified_by_user_id <> er.execution_started_by_user_id' IN v_definition)=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_PRESERVATION_ATTESTER_ROLE_SEPARATION_GUARD_MISSING';
  END IF;
  RAISE NOTICE 'CBB feedback preservation attester/requester/reviewer/executor separation contract passed';
END;
$business_feedback_preservation_attester_separation_contract$;


-- Review decisions are immutable audit-event transitions, not edits to the
-- business_feedback source row. The database enforces the state machine too.
DO $business_feedback_review_workflow_contract$
DECLARE
  v_insert_definition text := pg_get_functiondef(
    'public.factoryos_guard_cbb_feedback_review_event_insert()'::regprocedure
  );
  v_mutation_definition text := pg_get_functiondef(
    'public.factoryos_guard_cbb_feedback_review_event_mutation()'::regprocedure
  );
BEGIN
  IF to_regclass('public.idx_audit_cbb_feedback_review_history') IS NULL
     OR to_regclass('public.uq_audit_cbb_feedback_review_idempotency') IS NULL THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_INDEXES_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgname='cbb_feedback_review_event_insert_guard'
      AND t.tgrelid='public.audit_events'::regclass AND NOT t.tgisinternal AND t.tgenabled <> 'D'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgname='cbb_feedback_review_event_append_only'
      AND t.tgrelid='public.audit_events'::regclass AND NOT t.tgisinternal AND t.tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_EVENT_TRIGGERS_MISSING';
  END IF;

  IF position('CBB_FEEDBACK_SUBMITTER_CANNOT_REVIEW_OWN_FEEDBACK' IN v_insert_definition)=0
     OR position('ai.business.review' IN v_insert_definition)=0
     OR position('CBB_FEEDBACK_REVIEW_VERSION_CONFLICT' IN v_insert_definition)=0
     OR position('CBB_FEEDBACK_REVIEW_INVALID_STATE_TRANSITION' IN v_insert_definition)=0
     OR position('CBB_FEEDBACK_REVIEW_TERMINAL_DECISION_REQUIRES_SUBMITTER_RESPONSE' IN v_insert_definition)=0
     OR position('app.tenant_id' IN v_insert_definition)=0
     OR position('app.user_id' IN v_insert_definition)=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_INSERT_GUARD_INCOMPLETE';
  END IF;

  IF position('CBB_FEEDBACK_REVIEW_EVENTS_ARE_APPEND_ONLY' IN v_mutation_definition)=0 THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_APPEND_ONLY_GUARD_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    WHERE c.oid='public.audit_events'::regclass AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_AUDIT_RLS_NOT_FORCED';
  END IF;

  IF has_table_privilege('factoryos_app','public.audit_events','UPDATE')
     OR has_table_privilege('factoryos_app','public.audit_events','DELETE')
     OR has_table_privilege('factoryos_app','public.audit_events','TRUNCATE') THEN
    RAISE EXCEPTION 'CBB_FEEDBACK_REVIEW_AUDIT_RUNTIME_MUTATION_PRIVILEGE_PRESENT';
  END IF;

  RAISE NOTICE 'CBB feedback review state machine, IAM, version fence, idempotency and append-only audit contract passed';
END;
$business_feedback_review_workflow_contract$;
