BEGIN;

-- Efficient chronological reads for the authenticated feedback submitter.
-- The predicate omits legacy/system rows without a creator; application reads
-- additionally enforce tenant_id, factory_id, and created_by on every request.
CREATE INDEX IF NOT EXISTS idx_business_feedback_author_history
  ON business_feedback (
    tenant_id,
    factory_id,
    created_by,
    created_at DESC,
    id DESC
  )
  WHERE created_by IS NOT NULL;

INSERT INTO schema_migrations(version,checksum)
VALUES ('248_cbb_feedback_author_history',NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
