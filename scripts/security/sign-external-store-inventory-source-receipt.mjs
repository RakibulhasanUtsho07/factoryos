#!/usr/bin/env node
import { createHash, createPrivateKey, sign } from 'node:crypto';
import {
  closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readFileSync,
} from 'node:fs';

const SOURCE_KINDS = new Set([
  'TENANT_SCOPE_CATALOG', 'RESOURCE_TYPE_CATALOG', 'IAM_WRITER_PRINCIPALS',
  'REPLICATION_AND_DELIVERY', 'SCHEDULED_AND_DELAYED_WRITERS',
  'RESTORE_AND_DR_PATHS', 'SECONDARY_EXTERNAL_STORES',
]);
const SAFE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const SAFE_ARTIFACT_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_RESULT_ARTIFACT_BYTES = 16 * 1024 * 1024;
const MAX_PAGINATION_PROOF_PAGES = 10000;
const INITIAL_CURSOR_DOMAIN = 'factoryos.external-store-inventory.pagination.initial-cursor.v1';

function usage() {
  throw new Error(
    'Usage: node scripts/security/sign-external-store-inventory-source-receipt.mjs --receipt <source-receipt.json> --result-artifact-file <persisted-query-result> --pagination-proof-file <pagination-proof.json> --private-key-file <collector-ed25519-private.pem>',
  );
}

function argumentsMap(argv) {
  const result = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!name?.startsWith('--') || !value || result.has(name)) usage();
    result.set(name, value);
  }
  const required = ['--receipt', '--result-artifact-file', '--pagination-proof-file', '--private-key-file'];
  if (result.size !== required.length || required.some((name) => !result.has(name))) usage();
  return result;
}

function readRegularFile(path, label, maxBytes, modePolicy = 'non-writable') {
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1
    || before.size < 1 || before.size > maxBytes) {
    throw new Error(label + ' must be a single-link regular, non-empty file within the size bound');
  }
  const mode = before.mode & 0o777;
  if ((mode & 0o022) !== 0 || (modePolicy === 'read-only' && (mode & 0o222) !== 0)
    || (modePolicy === 'private' && (mode & 0o077) !== 0)) {
    throw new Error(label + ' has unsafe file permissions');
  }
  if (typeof fsConstants.O_NOFOLLOW !== 'number') {
    throw new Error('runtime cannot securely open evidence files without O_NOFOLLOW support');
  }
  const flags = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | (fsConstants.O_NONBLOCK ?? 0);
  const descriptor = openSync(path, flags);
  try {
    const opened = fstatSync(descriptor);
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev
      || opened.ino !== before.ino || opened.size !== before.size || opened.mode !== before.mode) {
      throw new Error(label + ' changed between inspection and secure open');
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.size !== opened.size
      || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs
      || after.mode !== opened.mode || after.nlink !== opened.nlink || bytes.length !== opened.size) {
      throw new Error(label + ' changed while it was being read');
    }
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

function requiredReference(value, field) {
  if (typeof value !== 'string' || !SAFE_REFERENCE.test(value) || value.includes('://')
    || /(secret|password|credential|access[-_]?key|token)/i.test(value)) {
    throw new Error(field + ' must be a non-secret opaque reference');
  }
  return value;
}

function timestamp(value, field, now) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(field + ' must be an ISO timestamp');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed > now + MAX_CLOCK_SKEW_MS || parsed < now - MAX_AGE_MS) {
    throw new Error(field + ' must be current and no more than 30 days old');
  }
  return parsed;
}

function canonicalClaims(receipt) {
  return JSON.stringify({
    schema: 'factoryos.external-store-inventory-source-receipt/v3',
    attestationKeyId: receipt.attestation_key_id,
    attestationOwnerReference: receipt.attestation_owner_reference,
    tenantId: receipt.tenant_id.toLowerCase(),
    categoryCode: receipt.category_code,
    manifestId: receipt.manifest_id.toLowerCase(),
    sourceKind: receipt.source_kind,
    sourceReference: receipt.source_reference,
    collectionRunReference: receipt.collection_run_reference,
    status: receipt.status,
    paginationExhausted: receipt.pagination_exhausted,
    pagesFetched: receipt.pages_fetched,
    itemCount: receipt.item_count,
    resultSha256: receipt.result_sha256,
    resultArtifactReference: receipt.result_artifact_reference,
    resultArtifactSizeBytes: receipt.result_artifact_size_bytes,
    querySha256: receipt.query_sha256,
    paginationProofReference: receipt.pagination_proof_reference,
    paginationProofSha256: receipt.pagination_proof_sha256,
    paginationProofSizeBytes: receipt.pagination_proof_size_bytes,
    scopeSha256: receipt.scope_sha256,
    startedAt: receipt.started_at,
    completedAt: receipt.completed_at,
  });
}

function validatePaginationProof(proofBytes, resultBytes, receipt) {
  if (proofBytes.length < 1 || proofBytes.length > MAX_RESULT_ARTIFACT_BYTES
    || receipt.pagination_proof_size_bytes !== proofBytes.length
    || createHash('sha256').update(proofBytes).digest('hex') !== receipt.pagination_proof_sha256) {
    throw new Error('pagination_proof_sha256 and pagination_proof_size_bytes must match the persisted pagination proof file');
  }
  let proof;
  try { proof = JSON.parse(proofBytes.toString('utf8')); } catch {
    throw new Error('--pagination-proof-file must contain valid JSON');
  }
  const allowedProofFields = new Set([
    'schema', 'tenant_id', 'category_code', 'manifest_id', 'source_kind', 'source_reference',
    'collection_run_reference', 'scope_sha256', 'query_sha256', 'result_artifact_reference',
    'result_sha256', 'result_size_bytes', 'pagination_exhausted', 'total_pages', 'total_items', 'pages',
  ]);
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)
    || Object.keys(proof).some((field) => !allowedProofFields.has(field))) {
    throw new Error('pagination proof contains unsupported fields; raw continuation tokens are not allowed');
  }
  const expected = {
    schema: 'factoryos.external-store-inventory-pagination-proof/v1',
    tenant_id: receipt.tenant_id.toLowerCase(),
    category_code: receipt.category_code,
    manifest_id: receipt.manifest_id.toLowerCase(),
    source_kind: receipt.source_kind,
    source_reference: receipt.source_reference,
    collection_run_reference: receipt.collection_run_reference,
    scope_sha256: receipt.scope_sha256,
    query_sha256: receipt.query_sha256,
    result_artifact_reference: receipt.result_artifact_reference,
    result_sha256: receipt.result_sha256,
    result_size_bytes: receipt.result_artifact_size_bytes,
    pagination_exhausted: true,
    total_pages: receipt.pages_fetched,
    total_items: receipt.item_count,
  };
  for (const [field, value] of Object.entries(expected)) {
    if (proof?.[field] !== value) {
      throw new Error('pagination proof ' + field + ' does not match the source receipt');
    }
  }
  if (!Array.isArray(proof.pages) || proof.pages.length < 1
    || proof.pages.length > MAX_PAGINATION_PROOF_PAGES || proof.pages.length !== receipt.pages_fetched) {
    throw new Error('pagination proof page count does not match bounded pages_fetched');
  }
  const initialCursor = createHash('sha256').update(INITIAL_CURSOR_DOMAIN, 'utf8').digest('hex');
  let expectedCursor = initialCursor;
  const seenCursors = new Set([initialCursor]);
  let expectedOffset = 0;
  let itemCount = 0;
  for (let index = 0; index < proof.pages.length; index += 1) {
    const page = proof.pages[index];
    const allowedPageFields = new Set([
      'page_number', 'request_cursor_sha256', 'next_cursor_sha256', 'response_offset_bytes',
      'response_size_bytes', 'response_sha256', 'item_count',
    ]);
    if (!page || typeof page !== 'object' || Array.isArray(page)
      || Object.keys(page).some((field) => !allowedPageFields.has(field))) {
      throw new Error('pagination proof page contains unsupported fields; raw continuation tokens are not allowed');
    }
    if (page.page_number !== index + 1) {
      throw new Error('pagination proof page numbers must be contiguous and start at one');
    }
    if (page.request_cursor_sha256 !== expectedCursor) {
      throw new Error('pagination proof cursor chain contains a gap, replay or reordered page');
    }
    if (!SHA256.test(page.request_cursor_sha256)) throw new Error('pagination proof request cursor digest is invalid');
    if (!Number.isSafeInteger(page.response_offset_bytes) || page.response_offset_bytes !== expectedOffset
      || !Number.isSafeInteger(page.response_size_bytes) || page.response_size_bytes < 1) {
      throw new Error('pagination proof response byte ranges must be positive, contiguous and non-overlapping');
    }
    const end = expectedOffset + page.response_size_bytes;
    if (!Number.isSafeInteger(end) || end > resultBytes.length) {
      throw new Error('pagination proof response byte range exceeds the persisted result artifact');
    }
    const responseDigest = createHash('sha256').update(resultBytes.subarray(expectedOffset, end)).digest('hex');
    if (page.response_sha256 !== responseDigest) {
      throw new Error('pagination proof page response digest does not match persisted result bytes');
    }
    if (!Number.isSafeInteger(page.item_count) || page.item_count < 0) {
      throw new Error('pagination proof page item_count must be a non-negative safe integer');
    }
    itemCount += page.item_count;
    if (!Number.isSafeInteger(itemCount)) throw new Error('pagination proof item count exceeds the safe integer range');
    const lastPage = index === proof.pages.length - 1;
    if (lastPage) {
      if (page.next_cursor_sha256 !== null) throw new Error('pagination proof final page must have a null next_cursor_sha256');
    } else {
      const nextCursor = page.next_cursor_sha256;
      if (typeof nextCursor !== 'string' || !SHA256.test(nextCursor)
        || nextCursor === expectedCursor || seenCursors.has(nextCursor)) {
        throw new Error('pagination proof cursor chain must not repeat or stall');
      }
      seenCursors.add(nextCursor);
      expectedCursor = nextCursor;
    }
    expectedOffset = end;
  }
  if (expectedOffset !== resultBytes.length) {
    throw new Error('pagination proof byte ranges must cover the complete result artifact without trailing bytes');
  }
  if (itemCount !== receipt.item_count || proof.total_items !== itemCount) {
    throw new Error('pagination proof page item counts do not reconcile to receipt item_count');
  }
}

function validateReceipt(receipt, resultArtifactBytes, paginationProofBytes) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    throw new Error('Source receipt must be a JSON object');
  }
  if (typeof receipt.tenant_id !== 'string' || !UUID.test(receipt.tenant_id)
    || typeof receipt.manifest_id !== 'string' || !UUID.test(receipt.manifest_id)) {
    throw new Error('tenant_id and manifest_id must be UUIDs');
  }
  if (typeof receipt.category_code !== 'string' || !/^[A-Z][A-Z0-9_]{1,63}$/.test(receipt.category_code)) {
    throw new Error('category_code is invalid');
  }
  if (typeof receipt.source_kind !== 'string' || !SOURCE_KINDS.has(receipt.source_kind)) {
    throw new Error('source_kind is not in the required discovery source catalog');
  }
  requiredReference(receipt.source_reference, 'source_reference');
  requiredReference(receipt.collection_run_reference, 'collection_run_reference');
  if (!SAFE_ARTIFACT_REFERENCE.test(receipt.result_artifact_reference ?? '')) {
    throw new Error('result_artifact_reference must be an opaque single-component artifact ID');
  }
  if (!SAFE_ARTIFACT_REFERENCE.test(receipt.pagination_proof_reference ?? '')
    || receipt.pagination_proof_reference === receipt.result_artifact_reference) {
    throw new Error('pagination_proof_reference must be a unique opaque single-component artifact ID');
  }
  if (!SHA256.test(receipt.query_sha256 ?? '') || !SHA256.test(receipt.pagination_proof_sha256 ?? '')
    || !Number.isSafeInteger(receipt.pagination_proof_size_bytes) || receipt.pagination_proof_size_bytes < 1
    || receipt.pagination_proof_size_bytes > MAX_RESULT_ARTIFACT_BYTES) {
    throw new Error('query and pagination proof claims must include valid digests and a bounded proof byte length');
  }
  if (receipt.status !== 'COMPLETE' || receipt.pagination_exhausted !== true) {
    throw new Error('Only COMPLETE receipts with pagination_exhausted=true may be signed');
  }
  if (!Number.isSafeInteger(receipt.pages_fetched) || receipt.pages_fetched < 1 || receipt.pages_fetched > MAX_PAGINATION_PROOF_PAGES
    || !Number.isSafeInteger(receipt.item_count) || receipt.item_count < 0) {
    throw new Error('pages_fetched and item_count are outside supported bounds');
  }
  if (!SHA256.test(receipt.result_sha256) || !SHA256.test(receipt.scope_sha256)) {
    throw new Error('result_sha256 and scope_sha256 must be lowercase SHA-256 digests');
  }
  if (!Number.isSafeInteger(receipt.result_artifact_size_bytes)
    || receipt.result_artifact_size_bytes < 1 || receipt.result_artifact_size_bytes > MAX_RESULT_ARTIFACT_BYTES
    || receipt.result_artifact_size_bytes !== resultArtifactBytes.length) {
    throw new Error('result_artifact_size_bytes must match the persisted result file and be no greater than 16 MiB');
  }
  const actualResultDigest = createHash('sha256').update(resultArtifactBytes).digest('hex');
  if (receipt.result_sha256 !== actualResultDigest) {
    throw new Error('result_sha256 does not match the exact persisted query-result artifact bytes');
  }
  validatePaginationProof(paginationProofBytes, resultArtifactBytes, receipt);
  if (!KEY_ID.test(receipt.attestation_key_id)) throw new Error('attestation_key_id is invalid');
  requiredReference(receipt.attestation_owner_reference, 'attestation_owner_reference');
  const now = Date.now();
  const startedAt = timestamp(receipt.started_at, 'started_at', now);
  const completedAt = timestamp(receipt.completed_at, 'completed_at', now);
  if (completedAt < startedAt) throw new Error('completed_at cannot precede started_at');
  if ('attestation_signature' in receipt) {
    throw new Error('Remove attestation_signature before signing a new source receipt');
  }
}

function main() {
  const args = argumentsMap(process.argv.slice(2));
  const receiptBytes = readRegularFile(args.get('--receipt'), '--receipt', MAX_INPUT_BYTES);
  const resultArtifactBytes = readRegularFile(
    args.get('--result-artifact-file'), '--result-artifact-file', MAX_RESULT_ARTIFACT_BYTES, 'read-only',
  );
  const paginationProofBytes = readRegularFile(
    args.get('--pagination-proof-file'), '--pagination-proof-file', MAX_RESULT_ARTIFACT_BYTES, 'read-only',
  );
  let receipt;
  try {
    receipt = JSON.parse(receiptBytes.toString('utf8'));
  } catch {
    throw new Error('--receipt must contain valid JSON');
  }
  validateReceipt(receipt, resultArtifactBytes, paginationProofBytes);
  const privateKeyBytes = readRegularFile(args.get('--private-key-file'), '--private-key-file', 8 * 1024, 'private');
  const privateKey = createPrivateKey(privateKeyBytes.toString('utf8'));
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('Source receipt signing key must be Ed25519');
  }
  const signature = sign(null, Buffer.from(canonicalClaims(receipt), 'utf8'), privateKey).toString('base64url');
  process.stdout.write(JSON.stringify({ ...receipt, attestation_signature: signature }, null, 2) + '\n');
}

try {
  main();
} catch (error) {
  process.stderr.write('external inventory source receipt refused: '
    + (error instanceof Error ? error.message : 'unknown error') + '\n');
  process.exitCode = 1;
}
