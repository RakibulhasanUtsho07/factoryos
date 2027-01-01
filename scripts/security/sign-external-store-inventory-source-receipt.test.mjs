import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const script = resolve(dirname(fileURLToPath(import.meta.url)), 'sign-external-store-inventory-source-receipt.mjs');
const RESULT_ARTIFACT_BYTES = Buffer.from('provider-native query result', 'utf8');
const INITIAL_CURSOR_DOMAIN = 'factoryos.external-store-inventory.pagination.initial-cursor.v1';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function paginationProof(receipt, resultBytes = RESULT_ARTIFACT_BYTES, overrides = {}) {
  return Buffer.from(JSON.stringify({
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
    pages: [{
      page_number: 1,
      request_cursor_sha256: digest(INITIAL_CURSOR_DOMAIN),
      next_cursor_sha256: null,
      response_offset_bytes: 0,
      response_size_bytes: resultBytes.length,
      response_sha256: digest(resultBytes),
      item_count: receipt.item_count,
    }],
    ...overrides,
  }), 'utf8');
}

function fixture(overrides = {}) {
  const now = new Date().toISOString();
  const tenantId = '28000000-0000-4000-8000-000000000001';
  const manifestId = '28000000-0000-4000-8000-000000000002';
  const receipt = {
    tenant_id: tenantId,
    category_code: 'BUSINESS_DATA',
    manifest_id: manifestId,
    source_kind: 'IAM_WRITER_PRINCIPALS',
    source_reference: 'cloudtrail.iam-inventory',
    collection_run_reference: 'collector-run.iam.2026-10-31.001',
    status: 'COMPLETE',
    pagination_exhausted: true,
    pages_fetched: 1,
    item_count: 23,
    result_sha256: createHash('sha256').update(RESULT_ARTIFACT_BYTES).digest('hex'),
    result_artifact_reference: 'artifact.inventory.iam-writer-result-v1',
    result_artifact_size_bytes: RESULT_ARTIFACT_BYTES.length,
    query_sha256: digest('canonical provider query'),
    pagination_proof_reference: 'artifact.inventory.iam-pagination-v1',
    pagination_proof_sha256: '',
    pagination_proof_size_bytes: 0,
    scope_sha256: createHash('sha256').update('canonical inventory scope').digest('hex'),
    started_at: now,
    completed_at: now,
    attestation_key_id: 'collector.iam-v1',
    attestation_owner_reference: 'owner.collector.iam.v1',
    ...overrides,
  };
  const proofBytes = paginationProof(receipt);
  receipt.pagination_proof_sha256 = digest(proofBytes);
  receipt.pagination_proof_size_bytes = proofBytes.length;
  return receipt;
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

function invoke(directory, receipt, privateKeyPem, artifactBytes = RESULT_ARTIFACT_BYTES, options = {}) {
  const receiptPath = join(directory, 'receipt.json');
  const keyPath = join(directory, 'collector-private.pem');
  const resultPath = join(directory, 'provider-result.json');
  const proofPath = join(directory, 'pagination-proof.json');
  // Each invocation gets a fresh artifact inode: prior tests deliberately seal files read-only.
  rmSync(resultPath, { force: true });
  rmSync(proofPath, { force: true });
  rmSync(keyPath, { force: true });
  writeFileSync(receiptPath, JSON.stringify(receipt), { mode: 0o600 });
  writeFileSync(keyPath, privateKeyPem, { mode: options.privateKeyMode ?? 0o600 });
  writeFileSync(resultPath, artifactBytes, { mode: options.resultArtifactMode ?? 0o400 });
  const proofBytes = options.paginationProofBytes ?? paginationProof(receipt, artifactBytes);
  writeFileSync(proofPath, proofBytes, { mode: options.paginationProofMode ?? 0o400 });
  const selectedResultPath = options.resultArtifactPath ?? resultPath;
  return spawnSync(process.execPath, [
    script, '--receipt', receiptPath, '--result-artifact-file', selectedResultPath,
    '--pagination-proof-file', proofPath, '--private-key-file', keyPath,
  ], { encoding: 'utf8' });
}

test('source receipt signer binds a valid Ed25519 signature to the exact persisted result artifact bytes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-source-receipt-sign-'));
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const receipt = fixture();
    const result = invoke(directory, receipt, privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
    assert.equal(result.status, 0, result.stderr);
    const signed = JSON.parse(result.stdout);
    assert.match(signed.attestation_signature, /^[A-Za-z0-9_-]{86}$/);
    assert.equal(verify(
      null,
      Buffer.from(canonicalClaims(signed), 'utf8'),
      publicKey,
      Buffer.from(signed.attestation_signature, 'base64url'),
    ), true);
    assert.equal(signed.collection_run_reference, receipt.collection_run_reference);
    assert.equal(signed.result_artifact_reference, receipt.result_artifact_reference);
    assert.equal(signed.result_artifact_size_bytes, RESULT_ARTIFACT_BYTES.length);
    assert.equal(signed.result_sha256, createHash('sha256').update(RESULT_ARTIFACT_BYTES).digest('hex'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('source receipt signer rejects incomplete pagination, stale timestamps and unknown sources', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-source-receipt-reject-'));
  try {
    const { privateKey } = generateKeyPairSync('ed25519');
    const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    for (const [invalid, pattern] of [
      [{ pagination_exhausted: false }, /COMPLETE receipts with pagination_exhausted=true/],
      [{ source_kind: 'UNKNOWN_SOURCE' }, /required discovery source catalog/],
      [{ started_at: new Date(Date.now() - 31 * 86400000).toISOString() }, /no more than 30 days old/],
      [{ completed_at: new Date(Date.now() - 60_000).toISOString() }, /cannot precede started_at/],
      [{ item_count: -1 }, /outside supported bounds/],
    ]) {
      const result = invoke(directory, fixture(invalid), key);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, pattern);
      assert.doesNotMatch(result.stdout, /attestation_signature/);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('source receipt signer rejects unsupported keys and already-signed input', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-source-receipt-key-'));
  try {
    const { privateKey: rsaKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const rsa = invoke(directory, fixture(), rsaKey.export({ type: 'pkcs8', format: 'pem' }).toString());
    assert.notEqual(rsa.status, 0);
    assert.match(rsa.stderr, /must be Ed25519/);

    const { privateKey } = generateKeyPairSync('ed25519');
    const alreadySigned = invoke(directory, { ...fixture(), attestation_signature: 'a'.repeat(86) },
      privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
    assert.notEqual(alreadySigned.status, 0);
    assert.match(alreadySigned.stderr, /Remove attestation_signature/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('source receipt signer rejects a result digest or byte count that does not match the persisted query artifact', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-source-receipt-result-mismatch-'));
  try {
    const { privateKey } = generateKeyPairSync('ed25519');
    const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const digestMismatch = invoke(directory, fixture({ result_sha256: 'a'.repeat(64) }), key);
    assert.notEqual(digestMismatch.status, 0);
    assert.match(digestMismatch.stderr, /does not match the exact persisted query-result artifact bytes/);

    const sizeMismatch = invoke(directory, fixture({ result_artifact_size_bytes: RESULT_ARTIFACT_BYTES.length + 1 }), key);
    assert.notEqual(sizeMismatch.status, 0);
    assert.match(sizeMismatch.stderr, /must match the persisted result file/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('source receipt signer rejects writable or symlinked result artifacts and exposed private keys', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-source-receipt-result-file-policy-'));
  try {
    const { privateKey } = generateKeyPairSync('ed25519');
    const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const writableResult = invoke(directory, fixture(), key, RESULT_ARTIFACT_BYTES, { resultArtifactMode: 0o600 });
    assert.notEqual(writableResult.status, 0);
    assert.match(writableResult.stderr, /result-artifact-file has unsafe file permissions/);

    const keyMode = invoke(directory, fixture(), key, RESULT_ARTIFACT_BYTES, { privateKeyMode: 0o644 });
    assert.notEqual(keyMode.status, 0);
    assert.match(keyMode.stderr, /private-key-file has unsafe file permissions/);

    const actualResultPath = join(directory, 'actual-provider-result.json');
    const linkedResultPath = join(directory, 'provider-result-link.json');
    writeFileSync(actualResultPath, RESULT_ARTIFACT_BYTES, { mode: 0o400 });
    symlinkSync(actualResultPath, linkedResultPath);
    const receiptPath = join(directory, 'receipt.json');
    const keyPath = join(directory, 'collector-private.pem');
    writeFileSync(receiptPath, JSON.stringify(fixture()), { mode: 0o600 });
    writeFileSync(keyPath, key, { mode: 0o600 });
    const symlinkProof = paginationProof(fixture());
    rmSync(join(directory, 'pagination-proof.json'), { force: true });
    writeFileSync(join(directory, 'pagination-proof.json'), symlinkProof, { mode: 0o400 });
    const symlinkResult = spawnSync(process.execPath, [
      script, '--receipt', receiptPath, '--result-artifact-file', linkedResultPath,
      '--pagination-proof-file', join(directory, 'pagination-proof.json'), '--private-key-file', keyPath,
    ], { encoding: 'utf8' });
    assert.notEqual(symlinkResult.status, 0);
    assert.match(symlinkResult.stderr, /single-link regular/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('source receipt signer verifies pagination proof digest and terminal-page semantics before signing', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-source-receipt-pagination-proof-'));
  try {
    const { privateKey } = generateKeyPairSync('ed25519');
    const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const receipt = fixture();
    const terminalCursorProof = paginationProof(receipt, RESULT_ARTIFACT_BYTES, {
      pages: [{
        page_number: 1,
        request_cursor_sha256: digest(INITIAL_CURSOR_DOMAIN),
        next_cursor_sha256: digest('unexpected extra page'),
        response_offset_bytes: 0,
        response_size_bytes: RESULT_ARTIFACT_BYTES.length,
        response_sha256: digest(RESULT_ARTIFACT_BYTES),
        item_count: receipt.item_count,
      }],
    });
    receipt.pagination_proof_sha256 = digest(terminalCursorProof);
    receipt.pagination_proof_size_bytes = terminalCursorProof.length;
    const terminal = invoke(directory, receipt, key, RESULT_ARTIFACT_BYTES, {
      paginationProofBytes: terminalCursorProof,
    });
    assert.notEqual(terminal.status, 0);
    assert.match(terminal.stderr, /final page must have a null next_cursor_sha256/);
    assert.doesNotMatch(terminal.stdout, /attestation_signature/);

    const validReceipt = fixture();
    const wrongDigest = invoke(directory, validReceipt, key, RESULT_ARTIFACT_BYTES, {
      paginationProofBytes: Buffer.from('different proof bytes', 'utf8'),
    });
    assert.notEqual(wrongDigest.status, 0);
    assert.match(wrongDigest.stderr, /must match the persisted pagination proof file/);

    const rawTokenReceipt = fixture();
    const rawTokenProof = paginationProof(rawTokenReceipt, RESULT_ARTIFACT_BYTES, {
      raw_next_cursor_token: 'provider-secret-cursor',
    });
    rawTokenReceipt.pagination_proof_sha256 = digest(rawTokenProof);
    rawTokenReceipt.pagination_proof_size_bytes = rawTokenProof.length;
    const rawToken = invoke(directory, rawTokenReceipt, key, RESULT_ARTIFACT_BYTES, {
      paginationProofBytes: rawTokenProof,
    });
    assert.notEqual(rawToken.status, 0);
    assert.match(rawToken.stderr, /raw continuation tokens are not allowed/);

    const rawPageReceipt = fixture();
    const rawPageProofObject = JSON.parse(paginationProof(rawPageReceipt).toString('utf8'));
    rawPageProofObject.pages[0].next_cursor_token = 'provider-secret-cursor';
    const rawPageProof = Buffer.from(JSON.stringify(rawPageProofObject), 'utf8');
    rawPageReceipt.pagination_proof_sha256 = digest(rawPageProof);
    rawPageReceipt.pagination_proof_size_bytes = rawPageProof.length;
    const rawPage = invoke(directory, rawPageReceipt, key, RESULT_ARTIFACT_BYTES, {
      paginationProofBytes: rawPageProof,
    });
    assert.notEqual(rawPage.status, 0);
    assert.match(rawPage.stderr, /raw continuation tokens are not allowed/);

    const writableProof = invoke(directory, validReceipt, key, RESULT_ARTIFACT_BYTES, {
      paginationProofMode: 0o600,
    });
    assert.notEqual(writableProof.status, 0);
    assert.match(writableProof.stderr, /pagination-proof-file has unsafe file permissions/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('source receipt signer refuses symlinked receipt files', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-source-receipt-symlink-'));
  try {
    const { privateKey } = generateKeyPairSync('ed25519');
    const keyPath = join(directory, 'collector-private.pem');
    const actualPath = join(directory, 'actual-receipt.json');
    const linkedPath = join(directory, 'receipt-link.json');
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    writeFileSync(actualPath, JSON.stringify(fixture()));
    symlinkSync(actualPath, linkedPath);
    const resultArtifactPath = join(directory, 'provider-result.json');
    writeFileSync(resultArtifactPath, RESULT_ARTIFACT_BYTES, { mode: 0o400 });
    const result = spawnSync(process.execPath, [
      script, '--receipt', linkedPath, '--result-artifact-file', resultArtifactPath,
      '--pagination-proof-file', join(directory, 'pagination-proof.json'), '--private-key-file', keyPath,
    ], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /regular, non-empty file/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
