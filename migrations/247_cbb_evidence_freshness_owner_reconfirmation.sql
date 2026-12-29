BEGIN;

-- Freshness only advances from latest immutable evidence revisions that have
-- independent ACCEPT decisions and SUPPORTS links for the exact graph target.

ALTER TABLE business_cbb_staleness_reviews
  ADD COLUMN IF NOT EXISTS owner_notification_event_id UUID,
  ADD COLUMN IF NOT EXISTS owner_notification_status VARCHAR(20) NOT NULL DEFAULT 'NOT_REQUESTED',
  ADD COLUMN IF NOT EXISTS reconfirmed_evidence_id UUID,
  ADD COLUMN IF NOT EXISTS reconfirm_proposal_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='business_cbb_staleness_reviews'::regclass
      AND conname='fk_cbb_staleness_owner_notification_outbox'
  ) THEN
    ALTER TABLE business_cbb_staleness_reviews
      ADD CONSTRAINT fk_cbb_staleness_owner_notification_outbox
      FOREIGN KEY (owner_notification_event_id,tenant_id)
      REFERENCES outbox_events (id,tenant_id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='business_cbb_staleness_reviews'::regclass
      AND conname='fk_cbb_staleness_reconfirmed_evidence'
  ) THEN
    ALTER TABLE business_cbb_staleness_reviews
      ADD CONSTRAINT fk_cbb_staleness_reconfirmed_evidence
      FOREIGN KEY (reconfirmed_evidence_id,tenant_id,factory_id)
      REFERENCES business_evidence (id,tenant_id,factory_id) ON DELETE RESTRICT;
  END IF;
END;
$$;

ALTER TABLE business_cbb_staleness_reviews
  DROP CONSTRAINT IF EXISTS chk_cbb_staleness_owner_notification_status;
ALTER TABLE business_cbb_staleness_reviews
  ADD CONSTRAINT chk_cbb_staleness_owner_notification_status
  CHECK (owner_notification_status IN ('NOT_REQUESTED','PENDING','ENQUEUED'));

CREATE TABLE IF NOT EXISTS business_cbb_staleness_review_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  factory_id UUID NOT NULL,
  review_id UUID NOT NULL,
  review_version INTEGER NOT NULL,
  action VARCHAR(32) NOT NULL,
  from_status VARCHAR(30),
  to_status VARCHAR(30) NOT NULL,
  target_type VARCHAR(30) NOT NULL,
  target_id UUID NOT NULL,
  actor_user_id UUID,
  reason TEXT,
  snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT uq_cbb_staleness_history_version
    UNIQUE (tenant_id,factory_id,review_id,review_version),
  CONSTRAINT fk_cbb_staleness_history_review
    FOREIGN KEY (review_id,tenant_id,factory_id)
    REFERENCES business_cbb_staleness_reviews (id,tenant_id,factory_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cbb_staleness_history_actor
    FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_cbb_staleness_history_action
    CHECK (action IN ('OPENED','REOPENED','REFRESHED','MARKED_STALE','RECONFIRMED','DISMISSED')),
  CONSTRAINT chk_cbb_staleness_history_target_type
    CHECK (target_type IN ('ENTITY','RELATION','PROCESS','PROCESS_STEP','RULE','TERM','EXCEPTION')),
  CONSTRAINT chk_cbb_staleness_history_snapshot
    CHECK (jsonb_typeof(snapshot)='object')
);

CREATE INDEX IF NOT EXISTS idx_cbb_staleness_history_review
  ON business_cbb_staleness_review_history
    (tenant_id,factory_id,review_id,created_at DESC,id DESC);

ALTER TABLE business_cbb_staleness_review_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_cbb_staleness_review_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS business_cbb_staleness_review_history_tenant_isolation
  ON business_cbb_staleness_review_history;
CREATE POLICY business_cbb_staleness_review_history_tenant_isolation
  ON business_cbb_staleness_review_history
  USING (tenant_id=factoryos_current_tenant_id())
  WITH CHECK (tenant_id=factoryos_current_tenant_id());

CREATE OR REPLACE FUNCTION factoryos_cbb_record_staleness_review_history()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog,public
AS $$
DECLARE
  v_actor UUID;
  v_action TEXT;
  v_from TEXT;
BEGIN
  IF TG_OP='INSERT' THEN
    v_actor := COALESCE(NEW.created_by,NULLIF(current_setting('app.user_id',true),'')::uuid);
    v_action := 'OPENED';
    v_from := NULL;
  ELSE
    IF NEW.review_status IS NOT DISTINCT FROM OLD.review_status
       AND NEW.review_version IS NOT DISTINCT FROM OLD.review_version THEN
      RETURN NEW;
    END IF;
    v_actor := COALESCE(NEW.reviewed_by,NULLIF(current_setting('app.user_id',true),'')::uuid);
    v_from := OLD.review_status;
    IF NEW.review_status IS NOT DISTINCT FROM OLD.review_status THEN
      v_action := 'REFRESHED';
    ELSE
      v_action := CASE NEW.review_status
        WHEN 'OPEN' THEN 'REOPENED'
        WHEN 'MARKED_STALE' THEN 'MARKED_STALE'
        WHEN 'RECONFIRMED' THEN 'RECONFIRMED'
        WHEN 'DISMISSED' THEN 'DISMISSED'
        ELSE 'REOPENED'
      END;
    END IF;
  END IF;
  INSERT INTO public.business_cbb_staleness_review_history(
    tenant_id,factory_id,review_id,review_version,action,from_status,to_status,
    target_type,target_id,actor_user_id,reason,snapshot
  ) VALUES (
    NEW.tenant_id,NEW.factory_id,NEW.id,NEW.review_version,v_action,v_from,NEW.review_status,
    NEW.target_type,NEW.target_id,v_actor,NEW.review_reason,to_jsonb(NEW)
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS business_cbb_staleness_review_history_record
  ON business_cbb_staleness_reviews;
CREATE TRIGGER business_cbb_staleness_review_history_record
AFTER INSERT OR UPDATE OF review_status,review_version ON business_cbb_staleness_reviews
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_record_staleness_review_history();

DROP TRIGGER IF EXISTS business_cbb_staleness_review_history_immutable
  ON business_cbb_staleness_review_history;
CREATE TRIGGER business_cbb_staleness_review_history_immutable
BEFORE UPDATE OR DELETE ON business_cbb_staleness_review_history
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_reject_governance_history_mutation();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='factoryos_app') THEN
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_cbb_staleness_review_history FROM factoryos_app';
    EXECUTE 'GRANT SELECT ON TABLE public.business_cbb_staleness_review_history TO factoryos_app';
  END IF;
END;
$$;

-- Register this governance history relation explicitly. Migration 235 may
-- already have added a generic fail-closed row when it ran earlier in the
-- canonical manifest; replace only that generated placeholder, never a
-- separately reviewed ownership/export decision.
INSERT INTO factoryos_governance.tenant_relation_inventory (
  schema_name,relation_name,scope_model,data_category,export_disposition,
  erasure_disposition,audit_requirement,rationale
) VALUES (
  'public','business_cbb_staleness_review_history','DIRECT_TENANT_ID','UNREVIEWED',
  'EXCLUDED','BLOCKED_UNREVIEWED','REVIEW_REQUIRED',
  'Append-only CBB freshness review history records decision actors and immutable snapshots; it remains excluded from generic export and erasure pending a dedicated category policy.'
)
ON CONFLICT (schema_name,relation_name) DO UPDATE SET
  scope_model=EXCLUDED.scope_model,
  data_category=EXCLUDED.data_category,
  export_disposition=EXCLUDED.export_disposition,
  erasure_disposition=EXCLUDED.erasure_disposition,
  audit_requirement=EXCLUDED.audit_requirement,
  rationale=EXCLUDED.rationale
WHERE factoryos_governance.tenant_relation_inventory.data_category='UNREVIEWED'
  AND factoryos_governance.tenant_relation_inventory.export_disposition='EXCLUDED'
  AND factoryos_governance.tenant_relation_inventory.erasure_disposition='BLOCKED_UNREVIEWED';

INSERT INTO factoryos_governance.tenant_relation_ownership_reviews (
  schema_name,relation_name,ownership_class,evidence_type,evidence_detail,
  scope_predicate,export_disposition,erasure_disposition,review_status
) VALUES (
  'public','business_cbb_staleness_review_history','DIRECT_TENANT','DIRECT_TENANT_COLUMN_AND_RLS',
  'Migration 247 installs direct tenant RLS, an immutable review-history trigger and a dedicated read-only application-role grant.',
  'tenant_id=public.factoryos_current_tenant_id()','EXCLUDED','BLOCKED_UNREVIEWED','VERIFIED'
)
ON CONFLICT (schema_name,relation_name) DO UPDATE SET
  ownership_class=EXCLUDED.ownership_class,
  evidence_type=EXCLUDED.evidence_type,
  evidence_detail=EXCLUDED.evidence_detail,
  scope_predicate=EXCLUDED.scope_predicate,
  export_disposition=EXCLUDED.export_disposition,
  erasure_disposition=EXCLUDED.erasure_disposition,
  review_status=EXCLUDED.review_status,
  reviewed_at=clock_timestamp()
WHERE factoryos_governance.tenant_relation_ownership_reviews.evidence_detail
  LIKE 'Migration 235 discovered%';

ALTER TABLE operational_notifications
  DROP CONSTRAINT IF EXISTS chk_operational_notification_category;
ALTER TABLE operational_notifications
  ADD CONSTRAINT chk_operational_notification_category
  CHECK (category IN ('UTILITY_THRESHOLD','EHS_LIFECYCLE','CBB_STALENESS'));

INSERT INTO schema_migrations(version,checksum)
VALUES ('247_cbb_evidence_freshness_owner_reconfirmation',NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
