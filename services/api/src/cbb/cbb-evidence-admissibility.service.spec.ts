import { jest } from '@jest/globals';
import { ConflictException } from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import { CbbEvidenceAdmissibilityService } from './cbb-evidence-admissibility.service';

type Result = { rows: QueryResultRow[] };
const query = jest.fn<(sql: string, values?: unknown[]) => Promise<Result>>();
const client = { query } as unknown as PoolClient;

describe('CbbEvidenceAdmissibilityService', () => {
  const tenantId = 'faaab63d-c447-46ce-950d-deebdd7f5f30';
  const factoryId = '6fa03a36-6e3e-45ff-8f48-9ce3e2af0001';
  const blueprintId = 'b0000000-0000-4000-8000-000000000001';
  const versionId = 'c0000000-0000-4000-8000-000000000001';
  const targetId = 'e0000000-0000-4000-8000-000000000001';
  const evidenceId = 'f0000000-0000-4000-8000-000000000001';
  const sourceId = 'a0000000-0000-4000-8000-000000000001';
  const documentId = 'a0000000-0000-4000-8000-000000000002';
  const checkId = 'a0000000-0000-4000-8000-000000000003';
  const contentHash = 'a'.repeat(64);
  const textHash = 'b'.repeat(64);
  let service: CbbEvidenceAdmissibilityService;
  const scope = {tenantId,factoryId,blueprintId,blueprintVersionId:versionId,targetType:'ENTITY',targetId};
  const cbbCandidate = (overrides: Record<string, unknown> = {}) => ({
    id:evidenceId,source_type:'ERP',source_system:'ERP',source_record_id:'PO-100',source_version:'1',source_key:'erp:po:100',metadata:{origin:'ERP'},visibility:'INTERNAL',content_hash:contentHash,...overrides,
  });
  const researchMetadata = () => ({
    origin:'RESEARCH_SOURCE_DOCUMENT',researchSourceId:sourceId,researchDocumentId:documentId,
    researchSourceRevision:3,researchRightsVersion:2,authenticity:{checkId},
    document:{contentSha256:contentHash,extractedTextSha256:textHash},
  });
  const researchCandidate = () => cbbCandidate({
    source_type:'RESEARCH_DOCUMENT',source_system:'RESEARCH_REGISTRY',source_record_id:sourceId,
    source_version:'sr:3;rv:2;doc:' + documentId,source_key:'research-document:' + documentId,
    metadata:researchMetadata(),visibility:'RESTRICTED',
  });
  beforeEach(() => { jest.clearAllMocks(); query.mockReset(); service = new CbbEvidenceAdmissibilityService(); });
  function queue(...results: Result[]) { for (const result of results) query.mockResolvedValueOnce(result); }

  it('accepts a current CBB source linked as SUPPORTS to the exact version and target', async () => {
    queue({rows:[cbbCandidate()]},{rows:[]},{rows:[cbbCandidate()]});
    await expect(service.assertCurrentAcceptedSupportingEvidence(client,scope)).resolves.toBeUndefined();
    expect(query.mock.calls[0]?.[0]).toContain("l.link_type='SUPPORTS'");
    expect(query.mock.calls[0]?.[0]).toContain("rd.decision='ACCEPT'");
    expect(query.mock.calls[2]?.[0]).toContain('newer.revision_no>e.revision_no');
    expect(query.mock.calls[2]?.[0]).toContain('FOR SHARE OF e');
  });
  it('fails closed when no accepted supporting evidence exists', async () => {
    queue({rows:[]});
    await expect(service.assertCurrentAcceptedSupportingEvidence(client,scope)).rejects.toBeInstanceOf(ConflictException);
  });
  it('fails closed when a newer source revision supersedes the accepted revision', async () => {
    queue({rows:[cbbCandidate()]},{rows:[]},{rows:[]});
    await expect(service.assertCurrentAcceptedSupportingEvidence(client,scope)).rejects.toBeInstanceOf(ConflictException);
  });
  it('rechecks current Research rights, stored digests and the latest independent authenticity decision', async () => {
    const candidate = researchCandidate();
    queue(
      {rows:[candidate]},{rows:[{id:sourceId}]},{rows:[]},{rows:[candidate]},
      {rows:[{
        source_id:sourceId,namespace:'TENANT',access_status:'APPROVED',license_status:'LICENSED',
        rights_basis:'Authorized internal research use',full_text_storage_allowed:true,source_revision:3,rights_version:2,
        document_id:documentId,storage_status:'STORED',document_source_revision:3,document_rights_version:2,
        content_sha256:contentHash,extracted_text_sha256:textHash,
      }]},
      {rows:[{id:checkId,verification_status:'VERIFIED',checked_by:'checker',review_id:'review-1',decision:'ACCEPT',reviewed_by:'reviewer'}]},
    );
    await expect(service.assertCurrentAcceptedSupportingEvidence(client,scope)).resolves.toBeUndefined();
    expect(query.mock.calls[1]?.[0]).toContain('research_sources');
    expect(query.mock.calls[2]?.[0]).toContain('pg_advisory_xact_lock');
    expect(query.mock.calls[4]?.[0]).toContain('research_source_document_content');
    expect(query.mock.calls[5]?.[0]).toContain('research_source_authenticity_reviews');
  });
  it('does not classify a RESEARCH_DOCUMENT source as ordinary CBB evidence when its Research provenance metadata is incomplete', async () => {
    const candidate = cbbCandidate({source_type:'RESEARCH_DOCUMENT',metadata:{origin:'ERP'},visibility:'RESTRICTED'});
    queue({rows:[candidate]},{rows:[]},{rows:[candidate]});
    await expect(service.assertCurrentAcceptedSupportingEvidence(client,scope)).rejects.toBeInstanceOf(ConflictException);
  });
  it('rejects Research evidence when its immutable source version or source identity does not match the import snapshot', async () => {
    const candidate = researchCandidate();
    candidate.source_version = 'sr:2;rv:2;doc:' + documentId;
    queue({rows:[candidate]},{rows:[{id:sourceId}]},{rows:[]},{rows:[candidate]});
    await expect(service.assertCurrentAcceptedSupportingEvidence(client,scope)).rejects.toBeInstanceOf(ConflictException);
  });
  it('rejects Research evidence after rights revocation or document purge', async () => {
    const candidate = cbbCandidate({metadata:researchMetadata(),visibility:'RESTRICTED'});
    queue({rows:[candidate]},{rows:[{id:sourceId}]},{rows:[]},{rows:[candidate]},{rows:[]});
    await expect(service.assertCurrentAcceptedSupportingEvidence(client,scope)).rejects.toBeInstanceOf(ConflictException);
  });
  it('rejects a non-independent latest authenticity decision', async () => {
    const candidate = cbbCandidate({metadata:researchMetadata(),visibility:'RESTRICTED'});
    queue(
      {rows:[candidate]},{rows:[{id:sourceId}]},{rows:[]},{rows:[candidate]},
      {rows:[{
        source_id:sourceId,namespace:'TENANT',access_status:'APPROVED',license_status:'LICENSED',
        rights_basis:'Authorized internal research use',full_text_storage_allowed:true,source_revision:3,rights_version:2,
        document_id:documentId,storage_status:'STORED',document_source_revision:3,document_rights_version:2,
        content_sha256:contentHash,extracted_text_sha256:textHash,
      }]},
      {rows:[{id:checkId,verification_status:'VERIFIED',checked_by:'same-user',review_id:'review-1',decision:'ACCEPT',reviewed_by:'same-user'}]},
    );
    await expect(service.assertCurrentAcceptedSupportingEvidence(client,scope)).rejects.toBeInstanceOf(ConflictException);
  });
  it('rejects a new object declared VERIFIED before an evidence target exists', async () => {
    await expect(service.assertCurrentAcceptedSupportingEvidence(client,{...scope,targetId:null})).rejects.toBeInstanceOf(ConflictException);
    expect(query).not.toHaveBeenCalled();
  });
  it('serializes contradiction insertion and blocks VERIFIED promotion while an OPEN conflict exists', async () => {
    query.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{id:'conflict-id'}]});
    await expect(service.assertNoOpenConflict(client,scope)).rejects.toBeInstanceOf(ConflictException);
    expect(query.mock.calls[0]?.[0]).toContain('pg_advisory_xact_lock');
    expect(query.mock.calls[0]?.[1]).toEqual([tenantId+':'+factoryId+':'+blueprintId+':ENTITY:'+targetId]);
    expect(query.mock.calls[1]?.[0]).toContain("status='OPEN'");
    expect(query.mock.calls[1]?.[0]).toContain('FOR SHARE');
  });
});
