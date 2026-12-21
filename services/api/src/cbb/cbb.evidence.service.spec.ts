import { jest } from '@jest/globals';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { CbbEvidenceService } from './cbb.evidence.service';
import type { CreateCbbEvidenceDto, LinkCbbEvidenceDto } from './dto/cbb-evidence.dto';

type TestRow = Record<string, unknown>;
type TestResult = { rows: TestRow[] };
type Query = (sql: string, values?: unknown[]) => Promise<TestResult>;

const query = jest.fn<Query>();
const auditRecord = jest.fn<(input: unknown) => Promise<string>>();
const auditRecordWithClient = jest.fn<(client: PoolClient, input: unknown) => Promise<string>>();
const client = { query } as unknown as PoolClient;
const transaction = jest.fn(async (_context: unknown, callback: (c: PoolClient) => Promise<unknown>) => callback(client));
const database = { query, transaction };
const auditService = { record: auditRecord, recordWithClient: auditRecordWithClient };
const assertTargetWriteAccessInTransaction = jest.fn<
  (client: PoolClient, scope: { tenantId: string; factoryId: string; userId: string }, targetType: string, targetId: string) => Promise<void>
>();
const cbbGovernanceService = { assertTargetWriteAccessInTransaction };

describe('CbbEvidenceService', () => {
  const tenantId = 'faaab63d-c447-46ce-950d-deebdd7f5f30';
  const factoryId = '6fa03a36-6e3e-45ff-8f48-9ce3e2af0001';
  const userId = '5e8d2d2b-4a11-4ac7-8db9-cda1eafaf001';
  const blueprintId = 'b0000000-0000-4000-8000-000000000001';
  const versionId = 'c0000000-0000-4000-8000-000000000001';
  const evidenceId = 'e0000000-0000-4000-8000-000000000001';
  const otherEvidenceId = 'e0000000-0000-4000-8000-000000000002';
  const entityId = 'f0000000-0000-4000-8000-000000000001';
  const conflictId = 'a0000000-0000-4000-8000-000000000001';
  const digestA = 'a'.repeat(64);
  const digestB = 'b'.repeat(64);
  let service: CbbEvidenceService;

  const evidenceRow = (overrides: TestRow = {}): TestRow => ({
    id: evidenceId, tenant_id: tenantId, factory_id: factoryId, source_type: 'ERP',
    source_ref: 'purchase-order:PO-100', source_timestamp: '2026-10-19T05:00:00.000Z',
    evidence_grade: 'AUTHORITATIVE', confidence: 0.99, state: 'PROPOSED',
    content_hash: digestA, visibility: 'INTERNAL', metadata: {}, created_by: userId,
    created_at: '2026-10-19T05:01:00.000Z', source_key: 'erp:po-100', source_system: 'ERP',
    source_record_id: 'PO-100', source_version: '1', source_uri: null,
    supersedes_evidence_id: null, revision_no: 1, ...overrides,
  });

  const createDto = (overrides: Partial<CreateCbbEvidenceDto> = {}): CreateCbbEvidenceDto => ({
    source_type: 'ERP',
    source_ref: 'purchase-order:PO-100',
    source_key: 'erp:po-100',
    source_system: 'ERP',
    source_record_id: 'PO-100',
    source_version: '1',
    source_timestamp: '2026-10-19T05:00:00Z',
    content_hash: digestA,
    evidence_grade: 'AUTHORITATIVE',
    confidence: 0.99,
    state: 'PROPOSED',
    visibility: 'INTERNAL',
    metadata: { fixture: true },
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    query.mockReset();
    auditRecord.mockReset();
    auditRecordWithClient.mockReset();
    auditRecordWithClient.mockResolvedValue('audit-event-id');
    assertTargetWriteAccessInTransaction.mockResolvedValue(undefined);
    service = new CbbEvidenceService(database as never, auditService as never, cbbGovernanceService as never);
  });

  function queue(...results: TestResult[]) {
    for (const result of results) query.mockResolvedValueOnce(result as never);
  }

  it('records a source fingerprint and auditable revision metadata atomically', async () => {
    queue(
      { rows: [{ id: blueprintId }] },
      { rows: [] },
      { rows: [] },
      { rows: [evidenceRow()] },
    );
    const result = await service.createEvidence({ tenantId, factoryId, userId }, createDto());

    expect(result.id).toBe(evidenceId);
    expect(result.revision).toBe(1);
    expect(result.contentHash).toBe(digestA);
    expect(result.sourceUri).toBeNull();
    expect(result.replayed).toBe(false);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(auditRecordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      eventType: 'BUSINESS_MODEL_EVIDENCE',
      action: 'RECORD_SOURCE_EVIDENCE',
      resourceId: evidenceId,
      payload: expect.objectContaining({ contentHash: digestA, revisionNo: 1 }),
    }));
    expect(auditRecord).not.toHaveBeenCalled();
  });

  it('filters evidence by the requested graph target and defaults to internal visibility', async () => {
    queue(
      { rows: [{ total: 0 }] },
      { rows: [] },
    );
    const result = await service.listEvidence(tenantId, factoryId, {
      targetType: 'ENTITY',
      targetId: entityId,
      limit: 20,
      offset: 0,
    });

    expect(result.items).toEqual([]);
    expect(query.mock.calls[0]?.[1]).toEqual([
      tenantId, factoryId, null, null, null, 'INTERNAL', 'ENTITY', entityId,
    ]);
    expect(query.mock.calls[1]?.[1]).toEqual([
      tenantId, factoryId, null, null, null, 'INTERNAL', 'ENTITY', entityId, 20, 0,
    ]);
    // Keep page contents consistent with the count query: filters on the count
    // alone can both leak restricted records and return unrelated targets.
    expect(query.mock.calls[1]?.[0]).toContain('AND e.visibility=$6');
    expect(query.mock.calls[1]?.[0]).toContain('AND ($7::text IS NULL OR EXISTS');
  });

  it('treats an identical source revision as an idempotent replay', async () => {
    queue(
      { rows: [{ id: blueprintId }] },
      { rows: [] },
      { rows: [{ id: evidenceId, source_version: '1', content_hash: digestA, revision_no: 1 }] },
      { rows: [evidenceRow()] },
    );
    const result = await service.createEvidence({ tenantId, factoryId, userId }, createDto());

    expect(result.replayed).toBe(true);
    expect(result.id).toBe(evidenceId);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
  });

  it('rejects a changed source without the latest predecessor to prevent lost updates', async () => {
    queue(
      { rows: [{ id: blueprintId }] },
      { rows: [] },
      { rows: [{ id: evidenceId, source_version: '1', content_hash: digestA, revision_no: 1 }] },
    );
    await expect(service.createEvidence(
      { tenantId, factoryId, userId },
      createDto({ content_hash: digestB, source_version: '2' }),
    )).rejects.toBeInstanceOf(ConflictException);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
  });

  it('requires explicit timezone metadata for source timestamps', async () => {
    await expect(service.createEvidence(
      { tenantId, factoryId, userId },
      createDto({ source_timestamp: '2026-10-19T05:00:00' }),
    )).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('does not insert or audit an evidence link when the transaction-scoped target ACL denies access', async () => {
    queue({ rows: [{ id: evidenceId }] });
    assertTargetWriteAccessInTransaction.mockRejectedValueOnce(
      new ForbiddenException('CBB target is read-only for this role'),
    );

    await expect(service.createEvidenceLink(
      { tenantId, factoryId, userId },
      evidenceId,
      { target_type: 'ENTITY', target_id: entityId, link_type: 'SUPPORTS' } as LinkCbbEvidenceDto,
    )).rejects.toThrow('CBB target is read-only for this role');

    expect(assertTargetWriteAccessInTransaction).toHaveBeenCalledWith(
      client, { tenantId, factoryId, userId }, 'ENTITY', entityId,
    );
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_evidence_links'))).toBe(false);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('creates a review conflict when contradictory evidence is linked to a graph target', async () => {
    const link: TestRow = {
      id: otherEvidenceId, evidence_id: otherEvidenceId, blueprint_id: blueprintId,
      blueprint_version_id: versionId, target_type: 'ENTITY', target_id: entityId,
      link_type: 'CONTRADICTS', created_by: userId, created_at: '2026-10-19T05:00:00Z',
    };
    queue(
      { rows: [{ id: otherEvidenceId }] },
      { rows: [{ id: blueprintId, current_version_id: versionId }] },
      { rows: [] }, // transaction-scoped advisory lock
      { rows: [{ id: entityId }] },
      { rows: [link] },
      { rows: [{ evidence_id: evidenceId }, { evidence_id: otherEvidenceId }] },
      { rows: [] },
      { rows: [{ id: conflictId }] },
    );
    const result = await service.createEvidenceLink(
      { tenantId, factoryId, userId },
      otherEvidenceId,
      { target_type: 'ENTITY', target_id: entityId, link_type: 'CONTRADICTS' } as LinkCbbEvidenceDto,
    );

    expect(result.conflictId).toBe(conflictId);
    expect(result.replayed).toBe(false);
    expect(auditRecordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'LINK_SOURCE_EVIDENCE',
      payload: expect.objectContaining({ linkType: 'CONTRADICTS', conflictId }),
    }));
    expect(auditRecord).not.toHaveBeenCalled();
  });

  it('does not reopen a closed conflict when the same contradiction link is replayed', async () => {
    const link: TestRow = {
      id: otherEvidenceId,
      evidence_id: otherEvidenceId,
      blueprint_id: blueprintId,
      blueprint_version_id: versionId,
      target_type: 'ENTITY',
      target_id: entityId,
      link_type: 'CONTRADICTS',
      created_by: userId,
      created_at: '2026-10-19T05:00:00Z',
    };
    queue(
      { rows: [{ id: otherEvidenceId }] },
      { rows: [{ id: blueprintId, current_version_id: versionId }] },
      { rows: [] }, // transaction-scoped advisory lock
      { rows: [{ id: entityId }] },
      { rows: [] }, // idempotent link insert found an existing link
      { rows: [link] }, // load the existing provenance link
      { rows: [{ evidence_id: otherEvidenceId }] },
      { rows: [] }, // the conflict has already been resolved or dismissed
    );

    const result = await service.createEvidenceLink(
      { tenantId, factoryId, userId },
      otherEvidenceId,
      { target_type: 'ENTITY', target_id: entityId, link_type: 'CONTRADICTS' } as LinkCbbEvidenceDto,
    );

    expect(result.replayed).toBe(true);
    expect(result.conflictId).toBeNull();
    expect(query).toHaveBeenCalledTimes(8);
    expect(query.mock.calls[7]?.[0]).toContain("status='OPEN'");
    expect(auditRecordWithClient).not.toHaveBeenCalled();
  });

  it('appends new supporting evidence to an existing open conflict with actor attribution', async () => {
    const priorEvidenceId = 'e0000000-0000-4000-8000-000000000003';
    const link: TestRow = {
      id: otherEvidenceId,
      evidence_id: otherEvidenceId,
      blueprint_id: blueprintId,
      blueprint_version_id: versionId,
      target_type: 'ENTITY',
      target_id: entityId,
      link_type: 'SUPPORTS',
      created_by: userId,
      created_at: '2026-10-19T05:00:00Z',
    };
    queue(
      { rows: [{ id: otherEvidenceId }] },
      { rows: [{ id: blueprintId, current_version_id: versionId }] },
      { rows: [] }, // transaction-scoped advisory lock
      { rows: [{ id: entityId }] },
      { rows: [link] },
      { rows: [{ id: conflictId, version: 1, evidence_refs: [priorEvidenceId] }] },
      { rows: [] },
    );

    const result = await service.createEvidenceLink(
      { tenantId, factoryId, userId },
      otherEvidenceId,
      { target_type: 'ENTITY', target_id: entityId, link_type: 'SUPPORTS' } as LinkCbbEvidenceDto,
    );

    expect(result.conflictId).toBe(conflictId);
    expect(query.mock.calls[6]?.[0]).toContain('updated_by=$2');
    expect(query.mock.calls[6]?.[1]).toEqual([
      JSON.stringify([priorEvidenceId, otherEvidenceId]),
      userId,
      conflictId,
      tenantId,
      factoryId,
      1,
    ]);
  });

  it('does not let stale conflict decisions overwrite a newer review version', async () => {
    queue({ rows: [{ id: conflictId, status: 'OPEN', version: 2, evidence_refs: [evidenceId] }] });
    await expect(service.decideConflict(
      { tenantId, factoryId, userId },
      conflictId,
      {
        action: 'RESOLVE', expected_version: 1, reason: 'Reviewed source discrepancy',
        resolution_reference: 'Approved decision record', resolution_evidence_id: evidenceId,
      },
    )).rejects.toBeInstanceOf(ConflictException);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
  });

  it('returns only links for the requested graph target', async () => {
    const link = {
      id: 'd0000000-0000-4000-8000-000000000001',
      evidence_id: evidenceId,
      blueprint_id: blueprintId,
      blueprint_version_id: versionId,
      target_type: 'ENTITY',
      target_id: entityId,
      link_type: 'SUPPORTS',
      created_by: userId,
      created_at: '2026-10-19T05:00:00.000Z',
    };
    queue(
      { rows: [{ total: 1 }] },
      { rows: [evidenceRow()] },
      { rows: [link] },
    );

    const result = await service.listEvidence(tenantId, factoryId, {
      targetType: 'ENTITY',
      targetId: entityId,
      limit: 20,
      offset: 0,
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.links).toEqual([link]);
    expect(query.mock.calls[2]?.[0]).toContain('target_type=$4 AND target_id=$5::uuid');
    expect(query.mock.calls[2]?.[1]).toEqual([tenantId, factoryId, [evidenceId], 'ENTITY', entityId]);
  });

  it('restricts source revision history to the caller-specified visibility', async () => {
    queue(
      { rows: [{ source_key: 'erp:po-100' }] },
      { rows: [evidenceRow()] },
      { rows: [] },
    );

    const result = await service.getEvidenceHistory(tenantId, factoryId, evidenceId, 'INTERNAL');

    expect(result.revisions).toHaveLength(1);
    expect(query.mock.calls[0]?.[0]).toContain('visibility=$4');
    expect(query.mock.calls[0]?.[1]).toEqual([evidenceId, tenantId, factoryId, 'INTERNAL']);
    expect(query.mock.calls[1]?.[0]).toContain('visibility=$5');
    expect(query.mock.calls[1]?.[1]).toEqual([tenantId, factoryId, 'erp:po-100', evidenceId, 'INTERNAL']);
    expect(query.mock.calls[2]?.[0]).toContain('business_evidence_review_decisions');
    expect(query.mock.calls[2]?.[1]).toEqual([tenantId, factoryId, [evidenceId], 'INTERNAL']);
  });

  it('does not report evidence creation success when the transactional audit insert fails', async () => {
    queue(
      { rows: [{ id: blueprintId }] },
      { rows: [] },
      { rows: [] },
      { rows: [evidenceRow()] },
    );
    auditRecordWithClient.mockRejectedValueOnce(new Error('AUDIT_EVENT_INSERT_FAILED'));

    await expect(service.createEvidence(
      { tenantId, factoryId, userId },
      createDto(),
    )).rejects.toThrow('AUDIT_EVENT_INSERT_FAILED');

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(auditRecordWithClient).toHaveBeenCalledWith(client, expect.any(Object));
  });

  it('records conflict decisions in the same transaction as the state transition', async () => {
    queue(
      { rows: [{ id: conflictId, status: 'OPEN', version: 2, evidence_refs: [evidenceId] }] },
      { rows: [{ id: evidenceId }] },
      { rows: [{ id: conflictId, status: 'RESOLVED', version: 3, resolved_at: '2026-10-19T06:00:00.000Z' }] },
    );

    const result = await service.decideConflict(
      { tenantId, factoryId, userId },
      conflictId,
      {
        action: 'RESOLVE',
        expected_version: 2,
        reason: 'Reviewed and accepted the corrected source evidence',
        resolution_reference: 'review-ticket: CBB-1042',
        resolution_evidence_id: evidenceId,
      },
    );

    expect(result).toEqual({
      id: conflictId,
      status: 'RESOLVED',
      version: 3,
      resolvedAt: '2026-10-19T06:00:00.000Z',
    });
    expect(auditRecordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      eventType: 'BUSINESS_MODEL_CONFLICT',
      action: 'RESOLVE',
      resourceId: conflictId,
      payload: expect.objectContaining({ status: 'RESOLVED', version: 3 }),
    }));
    expect(auditRecord).not.toHaveBeenCalled();
  });

  it('rejects non-HTTP source URIs before opening a transaction', async () => {
    await expect(service.createEvidence(
      { tenantId, factoryId, userId },
      createDto({ source_uri: 'javascript:alert(1)' }),
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(transaction).not.toHaveBeenCalled();
    expect(auditRecordWithClient).not.toHaveBeenCalled();
  });

  it('lists only current-rights documents with the latest independently accepted authenticity check and no content bytes', async () => {
    query.mockResolvedValueOnce({ rows: [] } as never);
    const result = await service.listImportableResearchDocuments({ tenantId, factoryId, userId }, 10, 20);
    expect(result).toEqual({ items: [], total: 0, truncated: false, limit: 10, offset: 20 });
    const sql = String(query.mock.calls[0]?.[0]);
    expect(sql).toContain("s.access_status='APPROVED'");
    expect(sql).toContain("s.full_text_storage_allowed IS TRUE");
    expect(sql).toContain("d.storage_status='STORED'");
    expect(sql).toContain("auth.decision='ACCEPT'");
    expect(sql).toContain("auth.reviewed_by IS DISTINCT FROM auth.checked_by");
    expect(sql).toMatch(/SELECT c\.id,c\.provider,c\.verification_status,c\.checked_by,c\.checked_at/);
    expect(sql).toContain("ORDER BY c.checked_at DESC,c.id DESC LIMIT 1");
    expect(sql).toContain("WITH eligible AS");
    expect(sql).toContain("SELECT COUNT(*)::int AS total_count FROM eligible");
    expect(sql).toContain("FROM totals LEFT JOIN page ON TRUE");
    expect(sql).toContain("LIMIT $2 OFFSET $3");
    expect(query.mock.calls[0]?.[1]).toEqual([tenantId, 11, 20]);
    expect(sql).toContain('research_source_document_content');
    expect(sql).not.toContain('raw_content');
    expect(sql).not.toContain('SELECT d.extracted_text');
  });

  it('returns the exact eligible total when a requested page is beyond the final record', async () => {
    query.mockResolvedValueOnce({ rows: [{ total_count: 240, document_id: null }] } as never);

    const result = await service.listImportableResearchDocuments(
      { tenantId, factoryId, userId }, 100, 100000,
    );

    expect(result).toEqual({
      items: [], total: 240, truncated: false, limit: 100, offset: 100000,
    });
    const sql = String(query.mock.calls[0]?.[0]);
    expect(sql).toContain('FROM totals LEFT JOIN page ON TRUE');
    expect(query.mock.calls[0]?.[1]).toEqual([tenantId, 101, 100000]);
  });

  it('aborts the Research import transaction when the target write ACL is denied', async () => {
    const sourceId = '11111111-1111-4111-8111-111111111111';
    const documentId = '22222222-2222-4222-8222-222222222222';
    query.mockImplementation(async (sql) => {
      if (sql.includes('FROM research_sources WHERE')) return { rows: [{
        id: sourceId, access_status: 'APPROVED', license_status: 'OPEN_ACCESS',
        rights_basis: 'Authorized reuse basis', full_text_storage_allowed: true,
        source_revision: 3, rights_version: 2, namespace: 'TENANT',
      }] } as never;
      if (sql.includes('FROM research_source_documents d')) return { rows: [{
        id: documentId, source_revision: 3, rights_version: 2, content_sha256: digestA,
        created_at: '2026-12-17T08:00:00.000Z',
      }] } as never;
      if (sql.includes('FROM research_source_authenticity_checks c')) return { rows: [{
        id: '33333333-3333-4333-8333-333333333333', verification_status: 'VERIFIED',
        decision: 'ACCEPT', review_id: '55555555-5555-4555-8555-555555555555',
        checked_by: '44444444-4444-4444-8444-444444444444', reviewed_by: userId,
      }] } as never;
      if (sql.includes('FROM business_blueprints')) return { rows: [{
        id: blueprintId, current_version_id: versionId,
      }] } as never;
      if (sql.includes('INSERT INTO business_evidence (')) return { rows: [evidenceRow({
        source_type: 'RESEARCH_DOCUMENT', source_key: 'research-document:' + documentId,
        source_version: 'sr:3;rv:2;doc:' + documentId, content_hash: digestA,
        visibility: 'RESTRICTED', state: 'PROPOSED',
      })] } as never;
      return { rows: [] } as never;
    });
    assertTargetWriteAccessInTransaction.mockRejectedValueOnce(
      new ForbiddenException('CBB target is read-only for this role'),
    );

    await expect(service.importResearchDocument({ tenantId, factoryId, userId }, {
      source_id: sourceId, document_id: documentId, target_type: 'ENTITY',
      target_id: entityId, link_type: 'SUPPORTS',
    } as never)).rejects.toThrow('CBB target is read-only for this role');

    expect(assertTargetWriteAccessInTransaction).toHaveBeenCalledWith(
      client, { tenantId, factoryId, userId }, 'ENTITY', entityId,
    );
    // The evidence insert is inside the transaction; ACL denial aborts that transaction before audit or link writes.
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_evidence ('))).toBe(true);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_evidence_links'))).toBe(false);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('blocks an import when the latest authenticity decision is not independently accepted', async () => {
    query.mockImplementation(async (sql) => {
      if (sql.includes('FROM research_sources WHERE')) return { rows: [{
        id: '11111111-1111-4111-8111-111111111111', access_status: 'APPROVED',
        license_status: 'OPEN_ACCESS', rights_basis: 'Open access terms', full_text_storage_allowed: true,
        source_revision: 3, rights_version: 2, namespace: 'TENANT',
      }] } as never;
      if (sql.includes('FROM research_source_documents d')) return { rows: [{
        id: '22222222-2222-4222-8222-222222222222', source_revision: 3, rights_version: 2,
        content_sha256: digestA, created_at: '2026-12-17T08:00:00.000Z',
      }] } as never;
      if (sql.includes('FROM research_source_authenticity_checks c')) return { rows: [{
        id: '33333333-3333-4333-8333-333333333333', verification_status: 'VERIFIED',
        decision: 'REJECT', checked_by: '44444444-4444-4444-8444-444444444444',
        reviewed_by: userId, review_id: '55555555-5555-4555-8555-555555555555',
      }] } as never;
      return { rows: [] } as never;
    });
    await expect(service.importResearchDocument({ tenantId, factoryId, userId }, {
      source_id: '11111111-1111-4111-8111-111111111111',
      document_id: '22222222-2222-4222-8222-222222222222',
      target_type: 'ENTITY', target_id: entityId, link_type: 'SUPPORTS',
    } as never)).rejects.toThrow('latest authenticity check must be VERIFIED and ACCEPTED');
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_evidence ('))).toBe(false);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_evidence_links'))).toBe(false);
  });

  it('imports research provenance and links it atomically as PROPOSED RESTRICTED metadata-only evidence', async () => {
    const sourceId = '11111111-1111-4111-8111-111111111111';
    const documentId = '22222222-2222-4222-8222-222222222222';
    const checkId = '33333333-3333-4333-8333-333333333333';
    const reviewId = '55555555-5555-4555-8555-555555555555';
    const linkId = '66666666-6666-4666-8666-666666666666';
    query.mockImplementation(async (sql) => {
      if (sql.includes('FROM research_sources WHERE')) return { rows: [{
        id: sourceId, title: 'Approved source', source_type: 'DOI_METADATA', doi: '10.1000/example',
        source_url: null, access_status: 'APPROVED', license_status: 'OPEN_ACCESS',
        rights_basis: 'Creative Commons licence', license_reference: 'https://example.org/licence',
        full_text_storage_allowed: true, source_revision: 3, rights_version: 2, namespace: 'TENANT',
      }] } as never;
      if (sql.includes('FROM research_source_documents d')) return { rows: [{
        id: documentId, source_revision: 3, rights_version: 2, original_filename: 'paper.txt',
        media_type: 'text/plain', byte_size: 1024, content_sha256: digestA,
        extracted_text_sha256: digestB, parser_version: 'plain-text.v1',
        created_at: '2026-12-17T08:00:00.000Z',
      }] } as never;
      if (sql.includes('FROM research_source_authenticity_checks c')) return { rows: [{
        id: checkId, provider: 'CROSSREF', provider_record_id: '10.1000/example',
        verification_status: 'VERIFIED', canonical_doi: '10.1000/example',
        canonical_url: 'https://doi.org/10.1000/example', provider_title: 'Approved source',
        title_similarity: 1, response_sha256: digestB, checked_by: '44444444-4444-4444-8444-444444444444',
        checked_at: '2026-12-17T08:10:00.000Z', review_id: reviewId, decision: 'ACCEPT',
        reviewed_by: userId, reviewed_at: '2026-12-17T08:15:00.000Z',
      }] } as never;
      if (sql.includes('FROM business_blueprints')) return { rows: [{ id: blueprintId, current_version_id: versionId }] } as never;
      if (sql.includes('FROM business_evidence WHERE')) return { rows: [] } as never;
      if (sql.includes('INSERT INTO business_evidence (')) return { rows: [evidenceRow({
        source_type: 'RESEARCH_DOCUMENT', source_ref: '10.1000/example',
        source_key: 'research-document:' + documentId, source_system: 'RESEARCH_REGISTRY',
        source_record_id: sourceId, source_version: 'sr:3;rv:2;doc:' + documentId,
        content_hash: digestA, visibility: 'RESTRICTED', state: 'PROPOSED',
        evidence_grade: 'SOURCE_IDENTITY_VERIFIED',
      })] } as never;
      if (sql.includes('SELECT id FROM business_entities')) return { rows: [{ id: entityId }] } as never;
      if (sql.includes('INSERT INTO business_evidence_links')) return { rows: [{
        id: linkId, evidence_id: evidenceId, blueprint_id: blueprintId, blueprint_version_id: versionId,
        target_type: 'ENTITY', target_id: entityId, link_type: 'SUPPORTS', created_by: userId,
        created_at: '2026-12-17T08:20:00.000Z',
      }] } as never;
      if (sql.includes('FROM business_conflicts')) return { rows: [] } as never;
      return { rows: [] } as never;
    });
    const result = await service.importResearchDocument({ tenantId, factoryId, userId }, {
      source_id: sourceId, document_id: documentId, target_type: 'ENTITY',
      target_id: entityId, link_type: 'SUPPORTS',
    } as never);
    expect(assertTargetWriteAccessInTransaction).toHaveBeenCalledWith(
      client, { tenantId, factoryId, userId }, 'ENTITY', entityId,
    );
    expect(result).toMatchObject({
      replayed: false, metadataOnly: true, fullTextCopied: false,
      evidenceState: 'PROPOSED', visibility: 'RESTRICTED',
      evidence: { sourceType: 'RESEARCH_DOCUMENT', state: 'PROPOSED', visibility: 'RESTRICTED' },
      link: { id: linkId, target_id: entityId, link_type: 'SUPPORTS' },
    });
    const evidenceInsert = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO business_evidence ('));
    expect(String(evidenceInsert?.[0])).toContain("'PROPOSED'");
    expect(String(evidenceInsert?.[0])).toContain("'RESTRICTED'");
    expect(auditRecordWithClient).toHaveBeenCalledTimes(3);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('raw_content') || String(sql).includes('extracted_text,'))).toBe(false);
  });

  it('replays the same Research document snapshot without creating duplicate evidence or link rows', async () => {
    const sourceId = '11111111-1111-4111-8111-111111111111';
    const documentId = '22222222-2222-4222-8222-222222222222';
    const checkId = '33333333-3333-4333-8333-333333333333';
    const reviewId = '55555555-5555-4555-8555-555555555555';
    const linkId = '66666666-6666-4666-8666-666666666666';
    const sourceVersion = 'sr:3;rv:2;doc:' + documentId;
    const existingLink = {
      id: linkId, evidence_id: evidenceId, blueprint_id: blueprintId,
      blueprint_version_id: versionId, target_type: 'ENTITY', target_id: entityId,
      link_type: 'SUPPORTS', created_by: userId, created_at: '2026-12-17T08:20:00.000Z',
    };

    query.mockImplementation(async (sql) => {
      if (sql.includes('FROM research_sources WHERE')) return { rows: [{
        id: sourceId, title: 'Approved source', source_type: 'DOI_METADATA', doi: '10.1000/example',
        source_url: null, access_status: 'APPROVED', license_status: 'OPEN_ACCESS',
        rights_basis: 'Creative Commons licence', license_reference: 'https://example.org/licence',
        full_text_storage_allowed: true, source_revision: 3, rights_version: 2, namespace: 'TENANT',
      }] } as never;
      if (sql.includes('FROM research_source_documents d')) return { rows: [{
        id: documentId, source_revision: 3, rights_version: 2, original_filename: 'paper.txt',
        media_type: 'text/plain', byte_size: 1024, content_sha256: digestA,
        extracted_text_sha256: digestB, parser_version: 'plain-text.v1',
        created_at: '2026-12-17T08:00:00.000Z',
      }] } as never;
      if (sql.includes('FROM research_source_authenticity_checks c')) return { rows: [{
        id: checkId, provider: 'CROSSREF', provider_record_id: '10.1000/example',
        verification_status: 'VERIFIED', canonical_doi: '10.1000/example',
        canonical_url: 'https://doi.org/10.1000/example', provider_title: 'Approved source',
        title_similarity: 1, response_sha256: digestB, checked_by: '44444444-4444-4444-8444-444444444444',
        checked_at: '2026-12-17T08:10:00.000Z', review_id: reviewId, decision: 'ACCEPT',
        reviewed_by: userId, reviewed_at: '2026-12-17T08:15:00.000Z',
      }] } as never;
      if (sql.includes('FROM business_blueprints')) return { rows: [{
        id: blueprintId, current_version_id: versionId,
      }] } as never;
      if (sql.includes('FROM business_evidence WHERE tenant_id=$1 AND factory_id=$2 AND source_key=$3')) {
        return { rows: [{
          id: evidenceId, source_version: sourceVersion, content_hash: digestA, revision_no: 1,
        }] } as never;
      }
      if (sql.includes('FROM business_evidence WHERE id=$1 AND tenant_id=$2 AND factory_id=$3')) {
        return { rows: [evidenceRow({
          source_type: 'RESEARCH_DOCUMENT', source_ref: '10.1000/example',
          source_key: 'research-document:' + documentId, source_system: 'RESEARCH_REGISTRY',
          source_record_id: sourceId, source_version: sourceVersion,
          content_hash: digestA, visibility: 'RESTRICTED', state: 'PROPOSED',
          evidence_grade: 'SOURCE_IDENTITY_VERIFIED',
        })] } as never;
      }
      if (sql.includes('SELECT id FROM business_entities')) return { rows: [{ id: entityId }] } as never;
      if (sql.includes('INSERT INTO business_evidence_links')) return { rows: [] } as never;
      if (sql.includes('FROM business_evidence_links') && sql.includes('evidence_id=$3') && sql.includes('link_type=$6')) {
        return { rows: [existingLink] } as never;
      }
      if (sql.includes('FROM business_conflicts')) return { rows: [] } as never;
      return { rows: [] } as never;
    });

    const result = await service.importResearchDocument({ tenantId, factoryId, userId }, {
      source_id: sourceId, document_id: documentId, target_type: 'ENTITY',
      target_id: entityId, link_type: 'SUPPORTS',
    } as never);

    expect(result).toMatchObject({
      replayed: true,
      metadataOnly: true,
      fullTextCopied: false,
      evidenceState: 'PROPOSED',
      visibility: 'RESTRICTED',
      evidence: { id: evidenceId, sourceType: 'RESEARCH_DOCUMENT', state: 'PROPOSED', visibility: 'RESTRICTED' },
      link: { id: linkId, evidence_id: evidenceId, replayed: true },
    });
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_evidence ('))).toBe(false);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_evidence_links'))).toBe(true);
    expect(auditRecordWithClient.mock.calls.map(([, event]) => (event as { action?: string }).action))
      .toEqual(['IMPORT_RESEARCH_SOURCE_DOCUMENT']);
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('rejects an import when current source reuse rights or full-text storage permission are revoked', async () => {
    query.mockResolvedValueOnce({ rows: [{
      id: '11111111-1111-4111-8111-111111111111', access_status: 'REVOKED',
      license_status: 'OPEN_ACCESS', rights_basis: 'Old basis', full_text_storage_allowed: true,
      source_revision: 3, rights_version: 4, namespace: 'TENANT',
    }] } as never);
    await expect(service.importResearchDocument({ tenantId, factoryId, userId }, {
      source_id: '11111111-1111-4111-8111-111111111111',
      document_id: '22222222-2222-4222-8222-222222222222',
      target_type: 'ENTITY', target_id: entityId, link_type: 'SUPPORTS',
    } as never)).rejects.toThrow('Current approved reuse rights');
    expect(query).toHaveBeenCalledTimes(1);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
  });

  it('returns only valid tenant/factory-scoped CBB review targets', async () => {
    query.mockResolvedValueOnce({ rows: [
      { target_type: 'ENTITY', target_id: entityId },
      { target_type: 'PROCESS', target_id: otherEvidenceId },
    ] } as never);
    await expect(service.listEvidenceReviewTargets({ tenantId, factoryId, userId }, evidenceId)).resolves.toEqual([
      { target_type: 'ENTITY', target_id: entityId },
      { target_type: 'PROCESS', target_id: otherEvidenceId },
    ]);
    expect(query.mock.calls[0]?.[0]).toContain('tenant_id=$1 AND factory_id=$2 AND evidence_id=$3');
  });

  it('fails closed when evidence links contain an unsupported CBB target type', async () => {
    query.mockResolvedValueOnce({ rows: [{ target_type: 'UNKNOWN', target_id: entityId }] } as never);
    await expect(service.listEvidenceReviewTargets({ tenantId, factoryId, userId }, evidenceId))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('records one immutable CBB evidence review decision and timeline mirror in the same transaction', async () => {
    queue(
      { rows: [{ source_key: 'erp:po-100' }] },
      { rows: [] },
      { rows: [evidenceRow({ created_by: otherEvidenceId })] },
      { rows: [{ id: evidenceId, revision_no: 1 }] },
      { rows: [] },
      { rows: [] }, // no target links; target ACL check is still inside this transaction
      { rows: [{ id: 'review-decision-id', reviewed_at: '2026-12-18T12:30:00.000Z' }] },
    );
    const result = await service.reviewEvidence(
      { tenantId, factoryId, userId },
      evidenceId,
      { decision: 'ACCEPT', expected_revision_no: 1, reason: 'Reviewed the origin and corroborating record.' } as never,
    );
    expect(result).toMatchObject({
      evidenceId, decision: 'ACCEPT', revisionNo: 1, reviewDecisionId: 'review-decision-id',
      evidenceState: 'PROPOSED', graphStateChanged: false,
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(String(query.mock.calls[6]?.[0])).toContain('INSERT INTO business_evidence_review_decisions');
    expect(query.mock.calls[6]?.[1]).toEqual([
      tenantId, factoryId, evidenceId, 1, 'ACCEPT',
      'Reviewed the origin and corroborating record.', 'ERP', 'CBB_SOURCE', 'INTERNAL', userId,
    ]);
    expect(auditRecordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      eventType: 'BUSINESS_MODEL_EVIDENCE', action: 'REVIEW_ACCEPT',
      resourceType: 'BUSINESS_EVIDENCE', resourceId: evidenceId,
      dataClass: 'INTERNAL',
      payload: expect.objectContaining({
        decision: 'ACCEPT', revisionNo: 1, evidenceStateUnchanged: true, graphStateChanged: false,
      }),
    }));
  });

  it('aborts the review transaction when any linked CBB target write ACL is denied', async () => {
    queue(
      { rows: [{ source_key: 'erp:po-100' }] },
      { rows: [] },
      { rows: [evidenceRow({ created_by: otherEvidenceId })] },
      { rows: [{ id: evidenceId, revision_no: 1 }] },
      { rows: [] },
      { rows: [{ target_type: 'ENTITY', target_id: entityId }] },
    );
    assertTargetWriteAccessInTransaction.mockRejectedValueOnce(
      new ForbiddenException('CBB target is read-only for this role'),
    );

    await expect(service.reviewEvidence(
      { tenantId, factoryId, userId },
      evidenceId,
      { decision: 'ACCEPT', expected_revision_no: 1, reason: 'Target access must remain valid when the decision commits.' } as never,
    )).rejects.toThrow('CBB target is read-only for this role');

    expect(assertTargetWriteAccessInTransaction).toHaveBeenCalledWith(
      client, { tenantId, factoryId, userId }, 'ENTITY', entityId,
    );
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_evidence_review_decisions'))).toBe(false);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('rejects a stale evidence revision before writing a review event', async () => {
    queue(
      { rows: [{ source_key: 'erp:po-100' }] },
      { rows: [] },
      { rows: [evidenceRow({ revision_no: 2, created_by: otherEvidenceId })] },
    );
    await expect(service.reviewEvidence(
      { tenantId, factoryId, userId },
      evidenceId,
      { decision: 'REJECT', expected_revision_no: 1, reason: 'The evidence revision is no longer current.' } as never,
    )).rejects.toBeInstanceOf(ConflictException);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
  });

  it('prevents a second review decision for the same immutable evidence revision', async () => {
    queue(
      { rows: [{ source_key: 'erp:po-100' }] },
      { rows: [] },
      { rows: [evidenceRow({ created_by: otherEvidenceId })] },
      { rows: [{ id: evidenceId, revision_no: 1 }] },
      { rows: [{ id: 'review-decision-id' }] },
    );
    await expect(service.reviewEvidence(
      { tenantId, factoryId, userId },
      evidenceId,
      { decision: 'REQUEST_REVISION', expected_revision_no: 1, reason: 'Please provide a more current source snapshot.' } as never,
    )).rejects.toBeInstanceOf(ConflictException);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
  });

  it('rejects legacy evidence without a stable source key before review', async () => {
    queue({ rows: [{ source_key: null, metadata: {} }] });

    await expect(service.reviewEvidence(
      { tenantId, factoryId, userId },
      evidenceId,
      { decision: 'REJECT', expected_revision_no: 1, reason: 'Legacy evidence must be reconciled before a review decision.' } as never,
    )).rejects.toThrow('Legacy evidence without an immutable source key');

    expect(query).toHaveBeenCalledTimes(1);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
    expect(assertTargetWriteAccessInTransaction).not.toHaveBeenCalled();
  });

  it('requires the source creator to be different from the CBB evidence reviewer', async () => {
    queue(
      { rows: [{ source_key: 'erp:po-100', metadata: {
        origin: 'RESEARCH_SOURCE_DOCUMENT', researchSourceId: '11111111-1111-4111-8111-111111111111',
      } }] },
      { rows: [{ id: '11111111-1111-4111-8111-111111111111' }] },
      { rows: [] },
      { rows: [evidenceRow({ source_type: 'RESEARCH_DOCUMENT', metadata: { origin: 'RESEARCH_SOURCE_DOCUMENT' } })] },
      { rows: [{ id: evidenceId, revision_no: 1 }] },
      { rows: [] }, // no prior decision
      { rows: [] }, // no linked targets before creator/independent-reviewer check
    );
    await expect(service.reviewEvidence(
      { tenantId, factoryId, userId },
      evidenceId,
      { decision: 'REJECT', expected_revision_no: 1, reason: 'The business claim is unsupported by current context.' } as never,
    )).rejects.toBeInstanceOf(ForbiddenException);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
  });

  it('revalidates live Research rights and the exact stored digest before CBB acceptance', async () => {
    const researchSourceId = '11111111-1111-4111-8111-111111111111';
    const researchDocumentId = '22222222-2222-4222-8222-222222222222';
    const checkId = '33333333-3333-4333-8333-333333333333';
    const row = evidenceRow({
      source_type: 'RESEARCH_DOCUMENT',
      created_by: otherEvidenceId,
      metadata: {
        origin: 'RESEARCH_SOURCE_DOCUMENT', researchSourceId, researchDocumentId,
        researchSourceRevision: 3, researchRightsVersion: 2,
        document: { contentSha256: digestA, extractedTextSha256: digestB },
        authenticity: { checkId },
      },
    });
    query.mockResolvedValueOnce({ rows: [{
      source_key: 'erp:po-100',
      metadata: { origin: 'RESEARCH_SOURCE_DOCUMENT', researchSourceId },
    }] } as never);
    query.mockResolvedValueOnce({ rows: [{ id: researchSourceId }] } as never);
    query.mockResolvedValueOnce({ rows: [] } as never);
    query.mockResolvedValueOnce({ rows: [row] } as never);
    query.mockResolvedValueOnce({ rows: [{ id: evidenceId, revision_no: 1 }] } as never);
    query.mockResolvedValueOnce({ rows: [] } as never); // no prior decision
    query.mockResolvedValueOnce({ rows: [] } as never); // no target links
    query.mockResolvedValueOnce({ rows: [] } as never); // current source/document snapshot is absent
    await expect(service.reviewEvidence(
      { tenantId, factoryId, userId },
      evidenceId,
      { decision: 'ACCEPT', expected_revision_no: 1, reason: 'Reviewed the source evidence and its business relevance.' } as never,
    )).rejects.toBeInstanceOf(ForbiddenException);
    expect(auditRecordWithClient).not.toHaveBeenCalled();
    expect(String(query.mock.calls[7]?.[0])).toContain('research_source_document_content');
  });

  it('accepts Research evidence only when the exact stored snapshot and latest independent authenticity review remain current', async () => {
    const researchSourceId = '11111111-1111-4111-8111-111111111111';
    const researchDocumentId = '22222222-2222-4222-8222-222222222222';
    const checkId = '33333333-3333-4333-8333-333333333333';
    const reviewerId = '44444444-4444-4444-8444-444444444444';
    const row = evidenceRow({
      source_type: 'RESEARCH_DOCUMENT',
      visibility: 'RESTRICTED',
      created_by: otherEvidenceId,
      metadata: {
        origin: 'RESEARCH_SOURCE_DOCUMENT', researchSourceId, researchDocumentId,
        researchSourceRevision: 3, researchRightsVersion: 2,
        document: { contentSha256: digestA, extractedTextSha256: digestB },
        authenticity: { checkId },
      },
    });
    queue(
      { rows: [{
        source_key: 'erp:po-100',
        metadata: { origin: 'RESEARCH_SOURCE_DOCUMENT', researchSourceId },
      }] },
      { rows: [{ id: researchSourceId }] },
      { rows: [] },
      { rows: [row] },
      { rows: [{ id: evidenceId, revision_no: 1 }] },
      { rows: [] }, // no linked targets; still runs the transactional ACL query
      { rows: [] }, // no target links
      { rows: [{
        source_id: researchSourceId, namespace: 'TENANT', access_status: 'APPROVED',
        license_status: 'OPEN_ACCESS', rights_basis: 'Current licence', full_text_storage_allowed: true,
        source_revision: 3, rights_version: 2, document_id: researchDocumentId, storage_status: 'STORED',
        document_source_revision: 3, document_rights_version: 2,
        content_sha256: digestA, extracted_text_sha256: digestB,
      }] },
      { rows: [{
        id: checkId, verification_status: 'VERIFIED', checked_by: reviewerId,
        review_id: '55555555-5555-4555-8555-555555555555', decision: 'ACCEPT',
        reviewed_by: '66666666-6666-4666-8666-666666666666',
      }] },
      { rows: [{ id: 'research-review-decision-id', reviewed_at: '2026-12-18T12:45:00.000Z' }] },
    );
    const result = await service.reviewEvidence(
      { tenantId, factoryId, userId },
      evidenceId,
      { decision: 'ACCEPT', expected_revision_no: 1, reason: 'Current source rights and independent authenticity were rechecked.' } as never,
    );
    expect(result).toMatchObject({ decision: 'ACCEPT', evidenceState: 'PROPOSED', graphStateChanged: false });
    expect(query.mock.calls[7]?.[0]).toContain("s.access_status");
    expect(query.mock.calls[8]?.[0]).toContain("ORDER BY c.checked_at DESC,c.id DESC LIMIT 1");
    expect(query.mock.calls[9]?.[0]).toContain("INSERT INTO business_evidence_review_decisions");
    expect(result.reviewDecisionId).toBe('research-review-decision-id');
    expect(auditRecordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'REVIEW_ACCEPT',
      dataClass: 'RESTRICTED',
      payload: expect.objectContaining({ origin: 'RESEARCH_SOURCE_DOCUMENT', graphStateChanged: false }),
    }));
  });

  it('does not report an evidence review success when the transactional audit insert fails', async () => {
    queue(
      { rows: [{ source_key: 'erp:po-100' }] },
      { rows: [] },
      { rows: [evidenceRow({ created_by: otherEvidenceId })] },
      { rows: [{ id: evidenceId, revision_no: 1 }] },
      { rows: [] }, // no prior decision
      { rows: [] }, // no linked targets
      { rows: [{ id: 'review-decision-id', reviewed_at: '2026-12-18T12:50:00.000Z' }] },
    );
    auditRecordWithClient.mockRejectedValueOnce(new Error('AUDIT_EVENT_INSERT_FAILED'));
    await expect(service.reviewEvidence(
      { tenantId, factoryId, userId },
      evidenceId,
      { decision: 'ACCEPT', expected_revision_no: 1, reason: 'Review audit must commit with the evidence decision.' } as never,
    )).rejects.toThrow('AUDIT_EVENT_INSERT_FAILED');
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(String(query.mock.calls[6]?.[0])).toContain('INSERT INTO business_evidence_review_decisions');
    expect(auditRecordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'REVIEW_ACCEPT', resourceId: evidenceId,
    }));
  });

  it('rejects a review reason shorter than the audit threshold before opening a transaction', async () => {
    await expect(service.reviewEvidence(
      { tenantId, factoryId, userId },
      evidenceId,
      { decision: 'REJECT', expected_revision_no: 1, reason: 'too short' } as never,
    )).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

});
