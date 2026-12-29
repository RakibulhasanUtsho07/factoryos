BEGIN;

-- Review feedback without mutating the append-only business_feedback ledger.
-- Status transitions are appended to the existing immutable INTERNAL audit log;
-- the partial index keeps reviewer inbox/history reads bounded and factory-scoped.
CREATE INDEX IF NOT EXISTS idx_audit_cbb_feedback_review_history
  ON public.audit_events (tenant_id, factory_id, resource_id, created_at DESC, id DESC)
  WHERE event_type = 'BUSINESS_MODEL_FEEDBACK'
    AND resource_type = 'BUSINESS_FEEDBACK'
    AND action IN ('ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED');

COMMENT ON INDEX public.idx_audit_cbb_feedback_review_history IS
  'Supports tenant/factory-scoped CBB feedback review inbox and immutable decision history; status transitions remain in audit_events.';

INSERT INTO schema_migrations(version, checksum)
VALUES ('252_cbb_feedback_review_decision_workflow', NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
