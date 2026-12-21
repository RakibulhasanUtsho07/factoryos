BEGIN;

-- CBB evidence decisions are a separate, immutable review ledger. The generic
-- audit_events table remains a timeline mirror, not the source of review truth.
CREATE TABLE IF NOT EXISTS business_evidence_review_decisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  factory_id UUID NOT NULL,
  evidence_id UUID NOT NULL,
  revision_no INTEGER NOT NULL,
  decision VARCHAR(30) NOT NULL,
  reason TEXT NOT NULL,
  source_type VARCHAR(100) NOT NULL,
  source_origin VARCHAR(40) NOT NULL,
  visibility VARCHAR(20) NOT NULL,
  reviewer_user_id UUID NOT NULL,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT chk_business_evidence_review_decision_revision
    CHECK (revision_no >= 1),
  CONSTRAINT chk_business_evidence_review_decision_value
    CHECK (decision IN ('ACCEPT','REJECT','REQUEST_REVISION')),
  CONSTRAINT chk_business_evidence_review_decision_reason
    CHECK (length(btrim(reason)) BETWEEN 10 AND 2000),
  CONSTRAINT chk_business_evidence_review_decision_origin
    CHECK (source_origin IN ('CBB_SOURCE','RESEARCH_SOURCE_DOCUMENT')),
  CONSTRAINT chk_business_evidence_review_decision_visibility
    CHECK (visibility IN ('INTERNAL','RESTRICTED')),
  CONSTRAINT fk_business_evidence_review_decision_evidence_scope
    FOREIGN KEY (evidence_id,tenant_id,factory_id)
    REFERENCES business_evidence(id,tenant_id,factory_id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_business_evidence_review_decision_reviewer
    FOREIGN KEY (reviewer_user_id)
    REFERENCES users(id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_business_evidence_review_decision_per_revision
    UNIQUE (tenant_id,factory_id,evidence_id)
);

CREATE INDEX IF NOT EXISTS idx_business_evidence_review_decisions_scope
  ON business_evidence_review_decisions
    (tenant_id,factory_id,evidence_id,reviewed_at DESC,id DESC);

CREATE OR REPLACE FUNCTION factoryos_cbb_guard_evidence_review_decision_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_source_key TEXT;
  v_metadata JSONB;
  v_evidence RECORD;
  v_latest_id UUID;
  v_actor UUID;
  v_expected_origin TEXT;
  v_research_source_id UUID;
  v_research_document_id UUID;
  v_authenticity_check_id UUID;
  v_source_revision INTEGER;
  v_rights_version INTEGER;
  v_research_snapshot RECORD;
  v_authenticity RECORD;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM factoryos_current_tenant_id() THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_TENANT_SCOPE_MISMATCH'
      USING ERRCODE = '42501';
  END IF;

  v_actor := factoryos_current_user_id();
  IF v_actor IS NULL OR NEW.reviewer_user_id IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_ACTOR_MISMATCH'
      USING ERRCODE = '42501';
  END IF;

  -- Acquire the same source-key lock as ingestion before taking row locks.
  SELECT e.source_key,e.metadata INTO v_source_key,v_metadata
  FROM business_evidence e
  WHERE e.id=NEW.evidence_id
    AND e.tenant_id=NEW.tenant_id
    AND e.factory_id=NEW.factory_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_EVIDENCE_NOT_FOUND'
      USING ERRCODE = '23503';
  END IF;
  IF v_source_key IS NULL OR length(btrim(v_source_key))=0 THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_SOURCE_KEY_REQUIRED'
      USING ERRCODE = '23514';
  END IF;

  -- Match Research import lock order for direct inserts too: source rights
  -- row first, then source-key advisory lock, then the immutable evidence row.
  IF COALESCE(v_metadata->>'origin','')='RESEARCH_SOURCE_DOCUMENT' THEN
    v_research_source_id := NULLIF(v_metadata->>'researchSourceId','')::uuid;
    IF v_research_source_id IS NOT NULL THEN
      PERFORM 1
      FROM research_sources s
      WHERE s.id=v_research_source_id
        AND s.tenant_id=NEW.tenant_id
        AND s.namespace='TENANT'
      FOR UPDATE;
    END IF;
  END IF;

  IF v_source_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(
      NEW.tenant_id::text || ':' || NEW.factory_id::text || ':' || v_source_key, 0
    ));
  END IF;

  SELECT e.id,e.source_key,e.source_type,e.state,e.revision_no,e.created_by,
         e.metadata,e.visibility,e.content_hash
    INTO v_evidence
  FROM business_evidence e
  WHERE e.id=NEW.evidence_id
    AND e.tenant_id=NEW.tenant_id
    AND e.factory_id=NEW.factory_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_EVIDENCE_NOT_FOUND'
      USING ERRCODE = '23503';
  END IF;
  IF v_evidence.source_key IS DISTINCT FROM v_source_key THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_SOURCE_IDENTITY_CHANGED'
      USING ERRCODE = '23514';
  END IF;

  IF v_evidence.state <> 'PROPOSED' THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_IS_NOT_PROPOSED'
      USING ERRCODE = '23514';
  END IF;
  IF v_evidence.revision_no <> NEW.revision_no THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_REVISION_MISMATCH'
      USING ERRCODE = '23514';
  END IF;
  IF v_evidence.created_by IS NOT DISTINCT FROM NEW.reviewer_user_id THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_REQUIRES_INDEPENDENT_REVIEWER'
      USING ERRCODE = '42501';
  END IF;
  IF v_evidence.visibility IS DISTINCT FROM NEW.visibility
     OR v_evidence.source_type IS DISTINCT FROM NEW.source_type THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_PROVENANCE_SCOPE_MISMATCH'
      USING ERRCODE = '23514';
  END IF;

  v_expected_origin := CASE
    WHEN COALESCE(v_evidence.metadata->>'origin','')='RESEARCH_SOURCE_DOCUMENT'
      THEN 'RESEARCH_SOURCE_DOCUMENT'
    ELSE 'CBB_SOURCE'
  END;
  IF NEW.source_origin IS DISTINCT FROM v_expected_origin THEN
    RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_ORIGIN_MISMATCH'
      USING ERRCODE = '23514';
  END IF;

  IF v_source_key IS NOT NULL THEN
    SELECT e.id INTO v_latest_id
    FROM business_evidence e
    WHERE e.tenant_id=NEW.tenant_id
      AND e.factory_id=NEW.factory_id
      AND e.source_key=v_source_key
    ORDER BY e.revision_no DESC,e.created_at DESC,e.id DESC
    LIMIT 1
    FOR UPDATE;
    IF v_latest_id IS DISTINCT FROM NEW.evidence_id THEN
      RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_REVISION_IS_NOT_LATEST'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Research-origin ACCEPT is independently re-authorized at the database
  -- boundary too; no direct INSERT may bypass current rights or authenticity.
  IF NEW.decision='ACCEPT' AND NEW.source_origin='RESEARCH_SOURCE_DOCUMENT' THEN
    v_research_source_id := NULLIF(v_evidence.metadata->>'researchSourceId','')::uuid;
    v_research_document_id := NULLIF(v_evidence.metadata->>'researchDocumentId','')::uuid;
    v_authenticity_check_id := NULLIF(v_evidence.metadata->'authenticity'->>'checkId','')::uuid;
    v_source_revision := NULLIF(v_evidence.metadata->>'researchSourceRevision','')::integer;
    v_rights_version := NULLIF(v_evidence.metadata->>'researchRightsVersion','')::integer;

    IF v_research_source_id IS NULL OR v_research_document_id IS NULL
       OR v_authenticity_check_id IS NULL OR v_source_revision IS NULL
       OR v_rights_version IS NULL THEN
      RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_RESEARCH_PROVENANCE_INCOMPLETE'
        USING ERRCODE = '23514';
    END IF;

    SELECT s.id,s.namespace,s.access_status,s.license_status,s.rights_basis,
           s.full_text_storage_allowed,s.source_revision,s.rights_version,
           d.id AS document_id,d.storage_status,d.source_revision AS document_source_revision,
           d.rights_version AS document_rights_version,d.content_sha256,d.extracted_text_sha256
      INTO v_research_snapshot
    FROM research_sources s
    JOIN research_source_documents d
      ON d.tenant_id=s.tenant_id AND d.source_id=s.id
     AND d.source_revision=s.source_revision AND d.rights_version=s.rights_version
    JOIN research_source_document_content dc
      ON dc.tenant_id=d.tenant_id AND dc.document_id=d.id
    WHERE s.id=v_research_source_id
      AND s.tenant_id=NEW.tenant_id
      AND s.namespace='TENANT'
      AND d.id=v_research_document_id
    FOR UPDATE OF s,d,dc;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_RESEARCH_DOCUMENT_NOT_FOUND'
        USING ERRCODE = '42501';
    END IF;
    IF v_research_snapshot.access_status IS DISTINCT FROM 'APPROVED'
       OR v_research_snapshot.license_status IS NULL
       OR v_research_snapshot.license_status NOT IN ('OPEN_ACCESS','LICENSED','USER_PROVIDED_AUTHORIZED')
       OR v_research_snapshot.rights_basis IS NULL
       OR length(btrim(v_research_snapshot.rights_basis))=0
       OR v_research_snapshot.full_text_storage_allowed IS DISTINCT FROM TRUE
       OR v_research_snapshot.storage_status IS DISTINCT FROM 'STORED'
       OR v_research_snapshot.source_revision IS DISTINCT FROM v_source_revision
       OR v_research_snapshot.document_source_revision IS DISTINCT FROM v_source_revision
       OR v_research_snapshot.rights_version IS DISTINCT FROM v_rights_version
       OR v_research_snapshot.document_rights_version IS DISTINCT FROM v_rights_version
       OR lower(v_research_snapshot.content_sha256) IS DISTINCT FROM lower(v_evidence.content_hash)
       OR lower(v_research_snapshot.content_sha256) IS DISTINCT FROM
          lower(COALESCE(v_evidence.metadata->'document'->>'contentSha256',''))
       OR lower(v_research_snapshot.extracted_text_sha256) IS DISTINCT FROM
          lower(COALESCE(v_evidence.metadata->'document'->>'extractedTextSha256','')) THEN
      RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_RESEARCH_RIGHTS_OR_DIGEST_REQUIRED'
        USING ERRCODE = '42501';
    END IF;

    SELECT c.id,c.verification_status,c.checked_by,r.id AS review_id,
           r.decision,r.reviewed_by
      INTO v_authenticity
    FROM research_source_authenticity_checks c
    LEFT JOIN research_source_authenticity_reviews r
      ON r.tenant_id=c.tenant_id AND r.source_id=c.source_id
     AND r.authenticity_check_id=c.id
    WHERE c.tenant_id=NEW.tenant_id
      AND c.source_id=v_research_source_id
      AND c.source_revision=v_source_revision
      AND c.rights_version=v_rights_version
    ORDER BY c.checked_at DESC,c.id DESC
    LIMIT 1
    FOR UPDATE OF c;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_RESEARCH_AUTHENTICITY_CHECK_NOT_FOUND'
        USING ERRCODE = '42501';
    END IF;
    IF v_authenticity.id IS DISTINCT FROM v_authenticity_check_id
       OR v_authenticity.verification_status IS DISTINCT FROM 'VERIFIED'
       OR v_authenticity.decision IS DISTINCT FROM 'ACCEPT'
       OR v_authenticity.review_id IS NULL
       OR v_authenticity.checked_by IS NOT DISTINCT FROM v_authenticity.reviewed_by THEN
      RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_RESEARCH_AUTHENTICITY_REVIEW_REQUIRED'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS business_evidence_review_decisions_guard_insert
  ON business_evidence_review_decisions;
CREATE TRIGGER business_evidence_review_decisions_guard_insert
BEFORE INSERT ON business_evidence_review_decisions
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_guard_evidence_review_decision_insert();

CREATE OR REPLACE FUNCTION factoryos_cbb_reject_evidence_review_decision_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'CBB_EVIDENCE_REVIEW_DECISIONS_ARE_APPEND_ONLY'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS business_evidence_review_decisions_immutable
  ON business_evidence_review_decisions;
CREATE TRIGGER business_evidence_review_decisions_immutable
BEFORE UPDATE OR DELETE ON business_evidence_review_decisions
FOR EACH ROW EXECUTE FUNCTION factoryos_cbb_reject_evidence_review_decision_mutation();

ALTER TABLE business_evidence_review_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_evidence_review_decisions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS business_evidence_review_decisions_tenant_isolation
  ON business_evidence_review_decisions;
CREATE POLICY business_evidence_review_decisions_tenant_isolation
ON business_evidence_review_decisions
USING (tenant_id = factoryos_current_tenant_id())
WITH CHECK (tenant_id = factoryos_current_tenant_id());

-- The API role may inspect and append decisions, but cannot rewrite or erase
-- the immutable ledger even if broad default table grants are configured.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='factoryos_app') THEN
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.business_evidence_review_decisions FROM factoryos_app';
    EXECUTE 'GRANT SELECT, INSERT ON TABLE public.business_evidence_review_decisions TO factoryos_app';
  END IF;
END;
$$;

-- Keep immutable review decisions out of generic export/erasure until a
-- category-specific adapter and retention policy are separately reviewed.
INSERT INTO factoryos_governance.tenant_relation_inventory (
  schema_name,relation_name,scope_model,data_category,export_disposition,
  erasure_disposition,audit_requirement,rationale
) VALUES (
  'public','business_evidence_review_decisions','DIRECT_TENANT_ID','UNREVIEWED',
  'EXCLUDED','BLOCKED_UNREVIEWED','REVIEW_REQUIRED',
  'Immutable CBB evidence review decisions preserve reviewer accountability and evidence disposition; generic export and erasure remain blocked pending dedicated retention/export policy.'
) ON CONFLICT (schema_name,relation_name) DO NOTHING;

INSERT INTO factoryos_governance.tenant_relation_ownership_reviews (
  schema_name,relation_name,ownership_class,evidence_type,evidence_detail,
  scope_predicate,export_disposition,erasure_disposition,review_status
) VALUES (
  'public','business_evidence_review_decisions','DIRECT_TENANT','DIRECT_TENANT_COLUMN_AND_RLS',
  'Migration 244 installs direct tenant_id RLS, a same-tenant/factory evidence FK and append-only review-decision guards. Technical scope verification does not approve export or erasure.',
  'tenant_id=public.factoryos_current_tenant_id()','EXCLUDED','BLOCKED_UNREVIEWED','VERIFIED'
) ON CONFLICT DO NOTHING;

INSERT INTO schema_migrations(version,checksum)
VALUES ('244_cbb_evidence_review_decisions',NULL)
ON CONFLICT (version) DO NOTHING;

COMMIT;
