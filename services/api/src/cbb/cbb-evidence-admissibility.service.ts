import { ConflictException, Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { PoolClient, QueryResultRow } from 'pg';

type Row = QueryResultRow;
export interface CbbEvidenceAdmissibilityScope {
  tenantId: string;
  factoryId: string;
  blueprintId: string;
  blueprintVersionId: string;
  targetType: string;
  targetId: string | null;
}
interface CandidateRow extends Row {
  id: string;
  source_type: string;
  source_system: string;
  source_record_id: string;
  source_version: string;
  source_key: string;
  metadata: unknown;
  visibility: string;
  content_hash: string;
}
interface ResearchMetadata {
  origin?: unknown;
  researchSourceId?: unknown;
  researchDocumentId?: unknown;
  researchSourceRevision?: unknown;
  researchRightsVersion?: unknown;
  authenticity?: unknown;
  document?: unknown;
}

@Injectable()
export class CbbEvidenceAdmissibilityService {
  async assertCurrentAcceptedSupportingEvidence(client: PoolClient, scope: CbbEvidenceAdmissibilityScope): Promise<void> {
    if (scope.targetType.toUpperCase() === 'BLUEPRINT') return;
    if (!scope.targetId) {
      throw new ConflictException('New CBB objects must first be created as PROPOSED; attach accepted evidence in that version, then submit a separate VERIFIED state proposal');
    }
    const identityResult = await client.query<CandidateRow>(
      `
      SELECT e.id::text AS id,e.source_type,e.source_system,e.source_record_id,e.source_version,e.source_key,e.metadata,e.visibility,e.content_hash
      FROM business_evidence_links l
      JOIN business_evidence e
        ON e.id=l.evidence_id AND e.tenant_id=l.tenant_id AND e.factory_id=l.factory_id
      JOIN business_evidence_review_decisions rd
        ON rd.evidence_id=e.id AND rd.tenant_id=e.tenant_id AND rd.factory_id=e.factory_id
       AND rd.revision_no=e.revision_no AND rd.visibility=e.visibility AND rd.source_type=e.source_type
      WHERE l.tenant_id=$1 AND l.factory_id=$2
        AND l.blueprint_id=$3 AND l.blueprint_version_id=$4
        AND l.target_type=$5 AND l.target_id=$6::uuid
        AND l.link_type='SUPPORTS' AND rd.decision='ACCEPT'
        AND rd.source_origin=CASE WHEN e.source_type='RESEARCH_DOCUMENT'
          OR e.metadata->>'origin'='RESEARCH_SOURCE_DOCUMENT'
          THEN 'RESEARCH_SOURCE_DOCUMENT' ELSE 'CBB_SOURCE' END
        AND e.state='PROPOSED'
        AND e.source_key IS NOT NULL AND length(btrim(e.source_key))>0
      ORDER BY e.source_key,e.id
      `,
      [scope.tenantId,scope.factoryId,scope.blueprintId,scope.blueprintVersionId,scope.targetType.toUpperCase(),scope.targetId],
    );
    const identities = identityResult.rows;
    if (!identities.length) throw this.missingEvidenceError();

    const researchSourceIds = [...new Set(identities.flatMap((row) => {
      const metadata = this.readMetadata(row.metadata);
      if (!this.isResearchOrigin(row) || !metadata) return [];
      const sourceId = String(metadata.researchSourceId ?? '');
      return isUUID(sourceId) ? [sourceId] : [];
    }))].sort();
    if (researchSourceIds.length) {
      await client.query(
        `SELECT id FROM research_sources
         WHERE tenant_id=$1 AND id=ANY($2::uuid[])
         ORDER BY id FOR SHARE`,
        [scope.tenantId,researchSourceIds],
      );
    }
    const sourceKeys = [...new Set(identities.map((row) => String(row.source_key).trim()).filter(Boolean))].sort();
    for (const sourceKey of sourceKeys) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [scope.tenantId + ':' + scope.factoryId + ':' + sourceKey]);
    }

    const currentResult = await client.query<CandidateRow>(
      `
      SELECT e.id::text AS id,e.source_type,e.source_system,e.source_record_id,e.source_version,e.source_key,e.metadata,e.visibility,e.content_hash
      FROM business_evidence_links l
      JOIN business_evidence e
        ON e.id=l.evidence_id AND e.tenant_id=l.tenant_id AND e.factory_id=l.factory_id
      JOIN business_evidence_review_decisions rd
        ON rd.evidence_id=e.id AND rd.tenant_id=e.tenant_id AND rd.factory_id=e.factory_id
       AND rd.revision_no=e.revision_no AND rd.visibility=e.visibility AND rd.source_type=e.source_type
      WHERE l.tenant_id=$1 AND l.factory_id=$2
        AND l.blueprint_id=$3 AND l.blueprint_version_id=$4
        AND l.target_type=$5 AND l.target_id=$6::uuid
        AND l.link_type='SUPPORTS' AND rd.decision='ACCEPT'
        AND rd.source_origin=CASE WHEN e.source_type='RESEARCH_DOCUMENT'
          OR e.metadata->>'origin'='RESEARCH_SOURCE_DOCUMENT'
          THEN 'RESEARCH_SOURCE_DOCUMENT' ELSE 'CBB_SOURCE' END
        AND e.state='PROPOSED'
        AND e.source_key IS NOT NULL AND length(btrim(e.source_key))>0
        AND NOT EXISTS (
          SELECT 1 FROM business_evidence newer
          WHERE newer.tenant_id=e.tenant_id AND newer.factory_id=e.factory_id
            AND newer.source_key=e.source_key AND newer.revision_no>e.revision_no
        )
      ORDER BY e.source_key,e.id
      FOR SHARE OF e
      `,
      [scope.tenantId,scope.factoryId,scope.blueprintId,scope.blueprintVersionId,scope.targetType.toUpperCase(),scope.targetId],
    );

    for (const candidate of currentResult.rows) {
      const metadata = this.readMetadata(candidate.metadata);
      if (!this.isResearchOrigin(candidate)) return;
      if (!metadata || metadata.origin !== 'RESEARCH_SOURCE_DOCUMENT') continue;
      if (candidate.visibility !== 'RESTRICTED') continue;
      const sourceId = String(metadata.researchSourceId ?? '');
      const documentId = String(metadata.researchDocumentId ?? '');
      const sourceRevision = Number(metadata.researchSourceRevision);
      const rightsVersion = Number(metadata.researchRightsVersion);
      const authenticity = this.readObject(metadata.authenticity);
      const document = this.readObject(metadata.document);
      const checkId = String(authenticity?.checkId ?? '');
      const contentHash = String(document?.contentSha256 ?? '').toLowerCase();
      const extractedTextHash = String(document?.extractedTextSha256 ?? '').toLowerCase();
      const expectedSourceVersion = 'sr:' + sourceRevision + ';rv:' + rightsVersion + ';doc:' + documentId;
      if (candidate.source_type !== 'RESEARCH_DOCUMENT'
        || candidate.source_system !== 'RESEARCH_REGISTRY'
        || candidate.source_record_id !== sourceId
        || candidate.source_key !== 'research-document:' + documentId
        || candidate.source_version !== expectedSourceVersion) continue;
      if (!isUUID(sourceId) || !isUUID(documentId) || !isUUID(checkId)
        || !Number.isInteger(sourceRevision) || sourceRevision < 1
        || !Number.isInteger(rightsVersion) || rightsVersion < 1
        || !/^[a-f0-9]{64}$/.test(contentHash)
        || !/^[a-f0-9]{64}$/.test(extractedTextHash)
        || contentHash !== String(candidate.content_hash).toLowerCase()) continue;

      const snapshot = await client.query<Row>(
        `SELECT s.id::text AS source_id,s.namespace,s.access_status,s.license_status,
            s.rights_basis,s.full_text_storage_allowed,s.source_revision,s.rights_version,
            d.id::text AS document_id,d.storage_status,d.source_revision AS document_source_revision,
            d.rights_version AS document_rights_version,d.content_sha256,d.extracted_text_sha256
         FROM research_sources s
         JOIN research_source_documents d
           ON d.tenant_id=s.tenant_id AND d.source_id=s.id
          AND d.source_revision=s.source_revision AND d.rights_version=s.rights_version
         JOIN research_source_document_content dc
           ON dc.tenant_id=d.tenant_id AND dc.document_id=d.id
         WHERE s.id=$1 AND s.tenant_id=$2 AND s.namespace='TENANT' AND d.id=$3
           AND s.access_status='APPROVED'
           AND s.license_status IN ('OPEN_ACCESS','LICENSED','USER_PROVIDED_AUTHORIZED')
           AND NULLIF(btrim(s.rights_basis),'') IS NOT NULL
           AND s.full_text_storage_allowed IS TRUE
           AND s.source_revision=$4 AND s.rights_version=$5
           AND d.storage_status='STORED'
           AND d.source_revision=$4 AND d.rights_version=$5
           AND lower(d.content_sha256)=lower($6)
           AND lower(d.extracted_text_sha256)=lower($7)
         FOR SHARE OF s,d,dc`,
        [sourceId,scope.tenantId,documentId,sourceRevision,rightsVersion,contentHash,extractedTextHash],
      );
      if (!snapshot.rows[0]) continue;
      const authenticityResult = await client.query<Row>(
        `SELECT c.id::text AS id,c.verification_status,c.checked_by::text AS checked_by,
            review.id::text AS review_id,review.decision,review.reviewed_by::text AS reviewed_by
         FROM research_source_authenticity_checks c
         LEFT JOIN LATERAL (
           SELECT r.id,r.decision,r.reviewed_by
           FROM research_source_authenticity_reviews r
           WHERE r.tenant_id=c.tenant_id AND r.source_id=c.source_id AND r.authenticity_check_id=c.id
           ORDER BY r.reviewed_at DESC,r.id DESC LIMIT 1
         ) review ON TRUE
         WHERE c.tenant_id=$1 AND c.source_id=$2
           AND c.source_revision=$3 AND c.rights_version=$4
         ORDER BY c.checked_at DESC,c.id DESC LIMIT 1
         FOR SHARE OF c`,
        [scope.tenantId,sourceId,sourceRevision,rightsVersion],
      );
      const latest = authenticityResult.rows[0];
      if (latest && String(latest.id) === checkId && latest.verification_status === 'VERIFIED'
        && latest.decision === 'ACCEPT' && latest.review_id
        && String(latest.checked_by) !== String(latest.reviewed_by)) return;
    }
    throw this.missingEvidenceError();
  }

  async assertNoOpenConflict(client: PoolClient, scope: CbbEvidenceAdmissibilityScope): Promise<void> {
    if (scope.targetType.toUpperCase() === 'BLUEPRINT' || !scope.targetId) return;
    // Share the exact graph-subject advisory lock used by evidence-link creation.
    // Otherwise a contradiction could be inserted after this check but before promotion.
    const subjectKey = [
      scope.tenantId,
      scope.factoryId,
      scope.blueprintId,
      scope.targetType.toUpperCase(),
      scope.targetId,
    ].join(':');
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [subjectKey],
    );
    const result = await client.query<Row>(
      `SELECT id FROM business_conflicts
       WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_id=$3
         AND subject_type=$4 AND subject_id=$5::uuid AND status='OPEN'
       LIMIT 1 FOR SHARE`,
      [scope.tenantId,scope.factoryId,scope.blueprintId,scope.targetType.toUpperCase(),scope.targetId],
    );
    if (result.rows[0]) throw new ConflictException('An OPEN CBB evidence conflict must be resolved or dismissed before the target can become VERIFIED');
  }

  private isResearchOrigin(row: CandidateRow): boolean {
    return String(row.source_type ?? '').trim().toUpperCase() === 'RESEARCH_DOCUMENT'
      || this.readMetadata(row.metadata)?.origin === 'RESEARCH_SOURCE_DOCUMENT';
  }

  private readMetadata(value: unknown): ResearchMetadata | null {
    if (typeof value === 'string') {
      try {
        const parsed: unknown = JSON.parse(value);
        return this.readObject(parsed) as ResearchMetadata | null;
      } catch { return null; }
    }
    return this.readObject(value) as ResearchMetadata | null;
  }
  private readObject(value: unknown): Record<string, unknown> | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
  }
  private missingEvidenceError(): ConflictException {
    return new ConflictException('VERIFIED CBB state requires at least one independently ACCEPTED, current SUPPORTS evidence revision linked to this exact blueprint version and target');
  }
}
