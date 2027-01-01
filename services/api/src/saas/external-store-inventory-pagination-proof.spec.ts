import { createHash } from 'node:crypto';
import {
  EXTERNAL_STORE_INVENTORY_PAGINATION_PROOF_SCHEMA,
  externalInventoryInitialCursorDigest,
  validateExternalStoreInventoryPaginationProof,
  type PaginationProofSource,
} from './external-store-inventory-pagination-proof';

const context = {
  tenantId: '16000000-0000-4000-8000-000000000001',
  categoryCode: 'BUSINESS_DATA',
  manifestId: '17000000-0000-4000-8000-000000000001',
};
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const firstPage = Buffer.from('provider-page-one', 'utf8');
const secondPage = Buffer.from('provider-page-two', 'utf8');
const resultBytes = Buffer.concat([firstPage, secondPage]);
const nextCursor = digest('opaque-continuation-token-v1');

const source: PaginationProofSource = {
  source_kind: 'IAM_WRITER_PRINCIPALS',
  source_reference: 'discovery.iam-writers',
  collection_run_reference: 'collector-run.001',
  pages_fetched: 2,
  item_count: 3,
  query_sha256: digest('canonical read-only query'),
  result_sha256: digest(resultBytes),
  result_artifact_reference: 'artifact.iam-results',
  result_artifact_size_bytes: resultBytes.length,
  pagination_proof_reference: 'artifact.iam-pagination',
  pagination_proof_sha256: '',
  pagination_proof_size_bytes: 0,
  scope_sha256: digest('canonical inventory scope'),
};

function proof(overrides: Record<string, unknown> = {}, pagesOverrides?: unknown[]) {
  const pages = [
    {
      page_number: 1,
      request_cursor_sha256: externalInventoryInitialCursorDigest(),
      next_cursor_sha256: nextCursor,
      response_offset_bytes: 0,
      response_size_bytes: firstPage.length,
      response_sha256: digest(firstPage),
      item_count: 2,
    },
    {
      page_number: 2,
      request_cursor_sha256: nextCursor,
      next_cursor_sha256: null,
      response_offset_bytes: firstPage.length,
      response_size_bytes: secondPage.length,
      response_sha256: digest(secondPage),
      item_count: 1,
    },
  ];
  return Buffer.from(JSON.stringify({
    schema: EXTERNAL_STORE_INVENTORY_PAGINATION_PROOF_SCHEMA,
    tenant_id: context.tenantId.toLowerCase(),
    category_code: context.categoryCode,
    manifest_id: context.manifestId.toLowerCase(),
    source_kind: source.source_kind,
    source_reference: source.source_reference,
    collection_run_reference: source.collection_run_reference,
    scope_sha256: source.scope_sha256,
    query_sha256: source.query_sha256,
    result_artifact_reference: source.result_artifact_reference,
    result_sha256: source.result_sha256,
    result_size_bytes: source.result_artifact_size_bytes,
    pagination_exhausted: true,
    total_pages: source.pages_fetched,
    total_items: source.item_count,
    pages: pagesOverrides ?? pages,
    ...overrides,
  }), 'utf8');
}

describe('external store inventory pagination proof', () => {
  it('accepts a contiguous cursor chain whose exact page bytes cover the result artifact', () => {
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof(), resultBytes, source, context,
    )).not.toThrow();
  });

  it('rejects a page-number gap, reordered pages and cursor-chain gap', () => {
    const valid = JSON.parse(proof().toString('utf8'));
    const missingPage = [{ ...valid.pages[0], page_number: 2 }, valid.pages[1]];
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({}, missingPage), resultBytes, source, context,
    )).toThrow(/page numbers must be contiguous/);

    const reordered = [valid.pages[1], valid.pages[0]];
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({}, reordered), resultBytes, source, context,
    )).toThrow(/page numbers must be contiguous/);

    const brokenCursor = [valid.pages[0], { ...valid.pages[1], request_cursor_sha256: digest('wrong cursor') }];
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({}, brokenCursor), resultBytes, source, context,
    )).toThrow(/cursor chain contains a gap/);
  });

  it('rejects plaintext cursor/token fields at the proof and page levels', () => {
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({ raw_next_cursor_token: 'provider-secret-cursor' }), resultBytes, source, context,
    )).toThrow(/raw continuation tokens are not allowed/);

    const valid = JSON.parse(proof().toString('utf8'));
    const pageWithRawCursor = [{
      ...valid.pages[0],
      next_cursor_token: 'provider-secret-cursor',
    }, valid.pages[1]];
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({}, pageWithRawCursor), resultBytes, source, context,
    )).toThrow(/raw continuation tokens are not allowed/);
  });

  it('rejects repeated or stalled cursors and a non-terminal final page', () => {
    const valid = JSON.parse(proof().toString('utf8'));
    const repeated = [
      { ...valid.pages[0], next_cursor_sha256: externalInventoryInitialCursorDigest() },
      { ...valid.pages[1], request_cursor_sha256: externalInventoryInitialCursorDigest() },
    ];
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({}, repeated), resultBytes, source, context,
    )).toThrow(/must not repeat or stall/);

    const nonTerminal = [
      valid.pages[0],
      { ...valid.pages[1], next_cursor_sha256: digest('extra-page') },
    ];
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({}, nonTerminal), resultBytes, source, context,
    )).toThrow(/final page must have a null/);
  });

  it('rejects byte-range gaps, overlap, trailing bytes and page response digest tampering', () => {
    const valid = JSON.parse(proof().toString('utf8'));
    const gap = [valid.pages[0], { ...valid.pages[1], response_offset_bytes: firstPage.length + 1 }];
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({}, gap), resultBytes, source, context,
    )).toThrow(/contiguous and non-overlapping/);

    const overlap = [valid.pages[0], { ...valid.pages[1], response_offset_bytes: firstPage.length - 1 }];
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({}, overlap), resultBytes, source, context,
    )).toThrow(/contiguous and non-overlapping/);

    const tampered = [valid.pages[0], { ...valid.pages[1], response_sha256: 'f'.repeat(64) }];
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({}, tampered), resultBytes, source, context,
    )).toThrow(/page response digest does not match/);

    const trailing = Buffer.concat([resultBytes, Buffer.from('unclaimed')]);
    const trailingSource = { ...source, result_artifact_size_bytes: trailing.length, result_sha256: digest(trailing) };
    const trailingProof = JSON.parse(proof().toString('utf8'));
    trailingProof.result_sha256 = trailingSource.result_sha256;
    trailingProof.result_size_bytes = trailing.length;
    expect(() => validateExternalStoreInventoryPaginationProof(
      Buffer.from(JSON.stringify(trailingProof), 'utf8'), trailing, trailingSource, context,
    )).toThrow(/cover the complete result artifact/);
  });

  it('reconciles total page/item counts and rejects a missing or incomplete proof', () => {
    const valid = JSON.parse(proof().toString('utf8'));
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({ total_pages: 1 }), resultBytes, source, context,
    )).toThrow(/total_pages does not match/);

    const countMismatch = [valid.pages[0], { ...valid.pages[1], item_count: 2 }];
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({}, countMismatch), resultBytes, source, context,
    )).toThrow(/page item counts do not reconcile/);

    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({ pagination_exhausted: false }), resultBytes, source, context,
    )).toThrow(/pagination_exhausted does not match/);

    expect(() => validateExternalStoreInventoryPaginationProof(
      Buffer.from('{}'), resultBytes, source, context,
    )).toThrow(/schema is unsupported/);
  });

  it('binds the proof to tenant, manifest, source, scope, query and result identity', () => {
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({ tenant_id: '26000000-0000-4000-8000-000000000001' }), resultBytes, source, context,
    )).toThrow(/tenant_id does not match/);
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({ query_sha256: 'f'.repeat(64) }), resultBytes, source, context,
    )).toThrow(/query_sha256 does not match/);
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof({ result_artifact_reference: 'artifact.other' }), resultBytes, source, context,
    )).toThrow(/result_artifact_reference does not match/);
    expect(() => validateExternalStoreInventoryPaginationProof(
      proof(), Buffer.from('changed bytes'), source, context,
    )).toThrow(/result bytes do not match/);
  });
});
