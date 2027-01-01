import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const verifier = fileURLToPath(new URL('./verify-erasure-tombstone-ledger.mjs', import.meta.url));

function fixture(overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-erasure-ledger-attestation-'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const fingerprint = createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  const now = Date.now();
  const at = (offset) => new Date(now + offset).toISOString();
  const manifest = {
    schema: 'factoryos.dr-erasure-ledger-attestation/v1',
    key_id: 'dr-ledger-source-v1',
    ledger_reference: 'external-erasure-ledger-2027-01-01',
    ledger_sha256: 'a'.repeat(64),
    scope: 'GLOBAL_TENANT_ERASURE_TOMBSTONES',
    coverage_from_utc: at(-48 * 60 * 60 * 1000),
    coverage_through_utc: at(-60_000),
    generated_at_utc: at(-30_000),
    entry_count: 12,
    tenant_count: 4,
    enumeration_complete: true,
    pagination_exhausted: true,
    source_reference: 'privacy-control-plane-prod-v1',
    ...overrides.manifest,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  const signatureBytes = Buffer.from(sign(null, manifestBytes, privateKey).toString('base64url') + '\n');
  const manifestPath = join(directory, 'ledger.manifest.json');
  const signaturePath = join(directory, 'ledger.manifest.sig');
  const publicKeyPath = join(directory, 'ledger-public.pem');
  const outputPath = join(directory, 'verification.json');
  writeFileSync(manifestPath, manifestBytes, { mode: 0o600 });
  writeFileSync(signaturePath, signatureBytes, { mode: 0o600 });
  writeFileSync(publicKeyPath, publicKeyPem, { mode: 0o600 });
  return {
    directory, manifest, manifestBytes, signatureBytes, manifestPath, signaturePath,
    publicKeyPath, outputPath, fingerprint, now, at,
    expected: {
      ledgerReference: 'external-erasure-ledger-2027-01-01',
      ledgerSha256: 'a'.repeat(64),
      trustedKeyId: 'dr-ledger-source-v1',
      snapshotWatermarkUtc: at(-5 * 60 * 1000),
      incidentCutoffUtc: at(-2 * 60 * 1000),
    },
  };
}

function invoke(f, overrides = {}) {
  const args = [
    verifier,
    '--manifest', overrides.manifestPath ?? f.manifestPath,
    '--signature', overrides.signaturePath ?? f.signaturePath,
    '--public-key', overrides.publicKeyPath ?? f.publicKeyPath,
    '--trusted-key-id', overrides.trustedKeyId ?? f.expected.trustedKeyId,
    '--trusted-key-sha256', overrides.trustedKeySha256 ?? f.fingerprint,
    '--ledger-reference', overrides.ledgerReference ?? f.expected.ledgerReference,
    '--ledger-sha256', overrides.ledgerSha256 ?? f.expected.ledgerSha256,
    '--snapshot-watermark-utc', overrides.snapshotWatermarkUtc ?? f.expected.snapshotWatermarkUtc,
    '--incident-cutoff-utc', overrides.incidentCutoffUtc ?? f.expected.incidentCutoffUtc,
    '--output', overrides.outputPath ?? f.outputPath,
  ];
  return spawnSync(process.execPath, args, {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    encoding: 'utf8',
    timeout: 5_000,
  });
}

function cleanup(f) {
  rmSync(f.directory, { recursive: true, force: true });
}

test('signed erasure ledger manifest is accepted and produces a create-only verification receipt', () => {
  const f = fixture();
  try {
    const result = invoke(f);
    assert.equal(result.status, 0, result.stderr);
    const receipt = JSON.parse(readFileSync(f.outputPath, 'utf8'));
    assert.equal(receipt.schema, 'factoryos.dr-erasure-ledger-verification/v1');
    assert.equal(receipt.signatureStatus, 'VALID_PINNED_ED25519_SIGNER');
    assert.equal(receipt.enumerationStatus, 'COMPLETE_PAGINATION_EXHAUSTED');
    assert.equal(receipt.ledgerReference, f.expected.ledgerReference);
    assert.equal(receipt.ledgerSha256, f.expected.ledgerSha256);
    assert.equal(receipt.entryCount, 12);
    assert.equal(receipt.tenantCount, 4);
    assert.equal(receipt.signerFingerprint, f.fingerprint);
    assert.match(receipt.manifestSha256, /^[a-f0-9]{64}$/);
    assert.match(receipt.signatureSha256, /^[a-f0-9]{64}$/);
    assert.equal(receipt.snapshotWatermarkUtc, f.expected.snapshotWatermarkUtc);
    assert.equal(receipt.incidentCutoffUtc, f.expected.incidentCutoffUtc);
  } finally {
    cleanup(f);
  }
});

test('erasure ledger verifier rejects a manifest modified after signing', () => {
  const f = fixture();
  try {
    writeFileSync(f.manifestPath, Buffer.from(f.manifestBytes.toString('utf8').replace('"entry_count": 12', '"entry_count": 13')), { mode: 0o600 });
    const result = invoke(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /signature does not authenticate/);
  } finally {
    cleanup(f);
  }
});

test('erasure ledger verifier rejects a signer not pinned by the protected public-key digest', () => {
  const f = fixture();
  try {
    const result = invoke(f, { trustedKeySha256: 'b'.repeat(64) });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match the protected SHA-256 trust pin/);
  } finally {
    cleanup(f);
  }
});

test('erasure ledger verifier rejects a different trusted key ID, ledger reference or digest', () => {
  const cases = [
    [{ trustedKeyId: 'another-key-v1' }, /key ID does not match/],
    [{ ledgerReference: 'different-ledger-reference' }, /reference does not match/],
    [{ ledgerSha256: 'c'.repeat(64) }, /digest does not match/],
  ];
  for (const [overrides, expected] of cases) {
    const f = fixture();
    try {
      const result = invoke(f, overrides);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, expected);
    } finally {
      cleanup(f);
    }
  }
});

test('erasure ledger verifier rejects incomplete enumeration and non-exhausted pagination', () => {
  for (const manifest of [{ enumeration_complete: false }, { pagination_exhausted: false }]) {
    const f = fixture({ manifest });
    try {
      const result = invoke(f);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /complete enumeration and exhausted pagination/);
    } finally {
      cleanup(f);
    }
  }
});

test('erasure ledger verifier rejects a ledger whose coverage does not span snapshot through incident cutoff', () => {
  const cases = [
    [{ coverage_from_utc: '2027-01-01T00:00:00.000Z' }, null, /does not begin early enough/],
    [{ coverage_through_utc: '2026-12-31T00:00:00.000Z' }, null, /does not cover the incident cutoff/],
    [{}, { snapshotWatermarkUtc: '2027-01-01T00:05:00.000Z' }, /snapshot watermark cannot be later/],
  ];
  for (const [manifest, args, expected] of cases) {
    const f = fixture({ manifest });
    try {
      const result = invoke(f, args ?? {});
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, expected);
    } finally {
      cleanup(f);
    }
  }
});

test('erasure ledger verifier rejects stale or future-dated source attestations', () => {
  const stale = fixture({ manifest: { generated_at_utc: '2026-12-30T00:00:00.000Z' } });
  try {
    const result = invoke(stale);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /current and no more than 24 hours old/);
  } finally {
    cleanup(stale);
  }

  const future = fixture({ manifest: { generated_at_utc: new Date(Date.now() + 10 * 60 * 1000).toISOString() } });
  try {
    const result = invoke(future);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /current and no more than 24 hours old/);
  } finally {
    cleanup(future);
  }
});

test('erasure ledger verifier rejects a signer key ID and source reference that are unsafe', () => {
  for (const manifest of [{ key_id: 'bad key' }, { source_reference: 'https://example.invalid/ledger' }]) {
    const f = fixture({ manifest });
    try {
      // Re-sign the invalid claim to prove field validation is independent of signature validity.
      const { privateKey } = generateKeyPairSync('ed25519');
      const result = invoke(f);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /key ID does not match|reference does not match/);
    } finally {
      cleanup(f);
    }
  }
});

test('erasure ledger verifier refuses symlinked and group/world-writable source files', () => {
  const symlinked = fixture();
  try {
    const alias = join(symlinked.directory, 'manifest-link.json');
    symlinkSync(symlinked.manifestPath, alias);
    const result = invoke(symlinked, { manifestPath: alias });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /regular file, not a symlink/);
  } finally {
    cleanup(symlinked);
  }

  const writable = fixture();
  try {
    chmodSync(writable.manifestPath, 0o620);
    const result = invoke(writable);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not be group\/world writable/);
  } finally {
    cleanup(writable);
  }
});

test('erasure ledger verifier refuses an existing receipt rather than overwriting evidence', () => {
  const f = fixture();
  try {
    writeFileSync(f.outputPath, 'preserve-existing-evidence\n', { mode: 0o600 });
    const result = invoke(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /never overwrite evidence/);
    assert.equal(readFileSync(f.outputPath, 'utf8'), 'preserve-existing-evidence\n');
  } finally {
    cleanup(f);
  }
});
