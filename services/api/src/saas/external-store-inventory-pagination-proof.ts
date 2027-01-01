import { createHash } from 'node:crypto';

export const EXTERNAL_STORE_INVENTORY_PAGINATION_PROOF_SCHEMA =
  'factoryos.external-store-inventory-pagination-proof/v1';

const SHA256 = /^[a-f0-9]{64}$/;
const MAX_PROOF_BYTES = 16 * 1024 * 1024;
export const MAX_PAGINATION_PROOF_PAGES = 10_000;
const INITIAL_CURSOR_DOMAIN = 'factoryos.external-store-inventory.pagination.initial-cursor.v1';

export interface PaginationProofSource {
  source_kind: string;
  source_reference: string;
  collection_run_reference: string;
  pages_fetched: number;
  item_count: number;
  query_sha256: string;
  result_sha256: string;
  result_artifact_reference: string;
  result_artifact_size_bytes: number;
  pagination_proof_reference: string;
  pagination_proof_sha256: string;
  pagination_proof_size_bytes: number;
  scope_sha256: string;
}

export interface PaginationProofContext {
  tenantId: string;
  categoryCode: string;
  manifestId: string;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function digest(value: unknown, field: string): string {
  if (typeof value !== 'string' || !SHA256.test(value)) {
    throw new Error(field + ' must be a lowercase SHA-256 digest');
  }
  return value;
}

export function externalInventoryInitialCursorDigest(): string {
  return createHash('sha256').update(INITIAL_CURSOR_DOMAIN, 'utf8').digest('hex');
}

/**
 * Verifies a collector's page-chain proof against the exact persisted response bytes.
 * Page response ranges must be contiguous and cover the entire result artifact. Cursor
 * tokens are never persisted: only one-way SHA-256 digests are retained.
 */
export function validateExternalStoreInventoryPaginationProof(
  proofBytes: Buffer,
  resultBytes: Buffer,
  source: PaginationProofSource,
  context: PaginationProofContext,
): void {
  if (!Buffer.isBuffer(proofBytes) || proofBytes.length < 1 || proofBytes.length > MAX_PROOF_BYTES) {
    throw new Error('pagination proof must be a non-empty artifact no greater than 16 MiB');
  }
  if (!Buffer.isBuffer(resultBytes) || resultBytes.length < 1
    || resultBytes.length !== source.result_artifact_size_bytes
    || createHash('sha256').update(resultBytes).digest('hex') !== source.result_sha256) {
    throw new Error('pagination proof result bytes do not match the signed source-result artifact');
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(proofBytes.toString('utf8')) as unknown;
  } catch {
    throw new Error('pagination proof artifact must contain valid JSON');
  }
  const proof = object(decoded);
  if (!proof || proof.schema !== EXTERNAL_STORE_INVENTORY_PAGINATION_PROOF_SCHEMA) {
    throw new Error('pagination proof schema is unsupported');
  }
  const allowedProofFields = new Set([
    'schema', 'tenant_id', 'category_code', 'manifest_id', 'source_kind', 'source_reference',
    'collection_run_reference', 'scope_sha256', 'query_sha256', 'result_artifact_reference',
    'result_sha256', 'result_size_bytes', 'pagination_exhausted', 'total_pages', 'total_items', 'pages',
  ]);
  if (Object.keys(proof).some((field) => !allowedProofFields.has(field))) {
    throw new Error('pagination proof contains unsupported fields; raw continuation tokens are not allowed');
  }
  const expected = {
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
  };
  for (const [field, value] of Object.entries(expected)) {
    if (proof[field] !== value) {
      throw new Error('pagination proof ' + field + ' does not match the signed source receipt');
    }
  }
  digest(proof.query_sha256, 'pagination proof query_sha256');
  digest(proof.scope_sha256, 'pagination proof scope_sha256');
  digest(proof.result_sha256, 'pagination proof result_sha256');

  if (!Array.isArray(proof.pages) || proof.pages.length < 1
    || proof.pages.length > MAX_PAGINATION_PROOF_PAGES
    || proof.pages.length !== source.pages_fetched) {
    throw new Error('pagination proof page count does not match the bounded signed pages_fetched count');
  }

  let expectedCursor = externalInventoryInitialCursorDigest();
  const seenCursors = new Set<string>([expectedCursor]);
  let expectedOffset = 0;
  let totalItems = 0;

  for (let index = 0; index < proof.pages.length; index += 1) {
    const page = object(proof.pages[index]);
    if (!page) throw new Error('pagination proof page ' + (index + 1) + ' must be an object');
    const allowedPageFields = new Set([
      'page_number', 'request_cursor_sha256', 'next_cursor_sha256', 'response_offset_bytes',
      'response_size_bytes', 'response_sha256', 'item_count',
    ]);
    if (Object.keys(page).some((field) => !allowedPageFields.has(field))) {
      throw new Error('pagination proof page contains unsupported fields; raw continuation tokens are not allowed');
    }
    const pageNumber = index + 1;
    if (page.page_number !== pageNumber) {
      throw new Error('pagination proof page numbers must be contiguous and start at one');
    }
    if (page.request_cursor_sha256 !== expectedCursor) {
      throw new Error('pagination proof cursor chain contains a gap, replay or reordered page');
    }
    digest(page.request_cursor_sha256, 'page.request_cursor_sha256');
    if (!Number.isSafeInteger(page.response_offset_bytes) || page.response_offset_bytes !== expectedOffset
      || !Number.isSafeInteger(page.response_size_bytes) || (page.response_size_bytes as number) < 1) {
      throw new Error('pagination proof response byte ranges must be positive, contiguous and non-overlapping');
    }
    const responseEnd = expectedOffset + (page.response_size_bytes as number);
    if (!Number.isSafeInteger(responseEnd) || responseEnd > resultBytes.length) {
      throw new Error('pagination proof response byte range exceeds the persisted result artifact');
    }
    const responseBytes = resultBytes.subarray(expectedOffset, responseEnd);
    const responseDigest = digest(page.response_sha256, 'page.response_sha256');
    if (createHash('sha256').update(responseBytes).digest('hex') !== responseDigest) {
      throw new Error('pagination proof page response digest does not match persisted result bytes');
    }
    if (!Number.isSafeInteger(page.item_count) || (page.item_count as number) < 0) {
      throw new Error('pagination proof page item_count must be a non-negative safe integer');
    }
    totalItems += page.item_count as number;
    if (!Number.isSafeInteger(totalItems)) {
      throw new Error('pagination proof total item count exceeds the supported integer range');
    }

    const lastPage = pageNumber === proof.pages.length;
    if (lastPage) {
      if (page.next_cursor_sha256 !== null) {
        throw new Error('pagination proof final page must have a null next_cursor_sha256');
      }
    } else {
      const nextCursor = digest(page.next_cursor_sha256, 'page.next_cursor_sha256');
      if (nextCursor === expectedCursor || seenCursors.has(nextCursor)) {
        throw new Error('pagination proof cursor chain must not repeat or stall');
      }
      seenCursors.add(nextCursor);
      expectedCursor = nextCursor;
    }
    expectedOffset = responseEnd;
  }

  if (expectedOffset !== resultBytes.length) {
    throw new Error('pagination proof page byte ranges must cover the complete result artifact without trailing bytes');
  }
  if (totalItems !== source.item_count || proof.total_items !== totalItems) {
    throw new Error('pagination proof page item counts do not reconcile to the signed source item_count');
  }
  if (proof.pagination_exhausted !== true || proof.pages[proof.pages.length - 1] === null) {
    throw new Error('pagination proof does not prove an exhausted terminal page');
  }
}
