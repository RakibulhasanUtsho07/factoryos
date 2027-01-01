import { createHash, createPublicKey, verify } from 'node:crypto';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ERASURE_LEDGER_ATTESTATION_SCHEMA = 'factoryos.dr-erasure-ledger-attestation/v1';
export const ERASURE_LEDGER_SCOPE = 'GLOBAL_TENANT_ERASURE_TOMBSTONES';

const SHA256 = /^[a-f0-9]{64}$/;
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const SAFE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/;
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_SIGNATURE_BYTES = 1024;
const MAX_PUBLIC_KEY_BYTES = 8 * 1024;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

function fail(message) {
  throw new Error(message);
}

function safeReference(value, field) {
  if (typeof value !== 'string' || !SAFE_REFERENCE.test(value)
    || value.includes('://') || /(secret|password|credential|access[-_]?key|token)/i.test(value)) {
    fail(field + ' must be a non-secret opaque reference');
  }
  return value;
}

function timestamp(value, field) {
  if (typeof value !== 'string' || !UTC_TIMESTAMP.test(value)) {
    fail(field + ' must be a UTC RFC 3339 timestamp ending in Z');
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) fail(field + ' is not a valid timestamp');
  return parsed;
}

function assertExactKeys(value, expected) {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    fail('ledger attestation must contain exactly the versioned fields; unknown or missing fields are rejected');
  }
}

export function validateErasureLedgerAttestation({
  manifestBytes,
  signatureBytes,
  publicKeyPem,
  trustedKeyId,
  trustedKeySha256,
  expectedLedgerReference,
  expectedLedgerSha256,
  snapshotWatermarkUtc,
  incidentCutoffUtc,
  now = Date.now(),
}) {
  if (!Buffer.isBuffer(manifestBytes) || manifestBytes.length < 2 || manifestBytes.length > MAX_MANIFEST_BYTES) {
    fail('erasure ledger manifest must be a non-empty bounded byte sequence');
  }
  if (!Buffer.isBuffer(signatureBytes) || signatureBytes.length < 1 || signatureBytes.length > MAX_SIGNATURE_BYTES) {
    fail('erasure ledger detached signature must be a non-empty bounded file');
  }
  if (typeof publicKeyPem !== 'string' || publicKeyPem.length < 1 || Buffer.byteLength(publicKeyPem) > MAX_PUBLIC_KEY_BYTES
    || !publicKeyPem.includes('-----BEGIN PUBLIC KEY-----') || publicKeyPem.includes('PRIVATE KEY')) {
    fail('erasure ledger signer key must be a bounded Ed25519 public-key PEM');
  }
  if (typeof now !== 'number' || !Number.isFinite(now)) fail('verification clock is invalid');
  if (typeof trustedKeyId !== 'string' || !KEY_ID.test(trustedKeyId)) fail('trusted erasure ledger key ID is invalid');
  if (typeof trustedKeySha256 !== 'string' || !SHA256.test(trustedKeySha256)) {
    fail('trusted erasure ledger public-key SHA-256 pin is invalid');
  }
  const ledgerReference = safeReference(expectedLedgerReference, 'expected ledger reference');
  if (typeof expectedLedgerSha256 !== 'string' || !SHA256.test(expectedLedgerSha256)) {
    fail('expected erasure ledger SHA-256 is invalid');
  }

  let decoded;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes);
    decoded = JSON.parse(text);
  } catch {
    fail('erasure ledger manifest must be valid UTF-8 JSON');
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    fail('erasure ledger manifest must be a JSON object');
  }
  assertExactKeys(decoded, [
    'schema', 'key_id', 'ledger_reference', 'ledger_sha256', 'scope',
    'coverage_from_utc', 'coverage_through_utc', 'generated_at_utc',
    'entry_count', 'tenant_count', 'enumeration_complete',
    'pagination_exhausted', 'source_reference',
  ]);

  if (decoded.schema !== ERASURE_LEDGER_ATTESTATION_SCHEMA) fail('erasure ledger attestation schema is unsupported');
  if (decoded.key_id !== trustedKeyId) fail('erasure ledger attestation key ID does not match the protected trust configuration');
  if (safeReference(decoded.ledger_reference, 'ledger_reference') !== ledgerReference) {
    fail('signed erasure ledger reference does not match the approved external ledger reference');
  }
  if (decoded.ledger_sha256 !== expectedLedgerSha256) {
    fail('signed erasure ledger digest does not match the approved external ledger digest');
  }
  if (decoded.scope !== ERASURE_LEDGER_SCOPE) fail('erasure ledger must attest the complete global tenant tombstone scope');
  safeReference(decoded.source_reference, 'source_reference');
  if (!Number.isSafeInteger(decoded.entry_count) || decoded.entry_count < 0) {
    fail('erasure ledger entry_count must be a non-negative safe integer');
  }
  if (!Number.isSafeInteger(decoded.tenant_count) || decoded.tenant_count < 0
    || decoded.tenant_count > decoded.entry_count) {
    fail('erasure ledger tenant_count must be a non-negative integer no greater than entry_count');
  }
  if (decoded.enumeration_complete !== true || decoded.pagination_exhausted !== true) {
    fail('erasure ledger must attest complete enumeration and exhausted pagination');
  }

  const generatedAt = timestamp(decoded.generated_at_utc, 'generated_at_utc');
  const coverageFrom = timestamp(decoded.coverage_from_utc, 'coverage_from_utc');
  const coverageThrough = timestamp(decoded.coverage_through_utc, 'coverage_through_utc');
  const snapshotWatermark = timestamp(snapshotWatermarkUtc, 'snapshot watermark');
  const incidentCutoff = timestamp(incidentCutoffUtc, 'incident cutoff');
  if (snapshotWatermark > incidentCutoff) fail('restored snapshot watermark cannot be later than the incident cutoff');
  if (generatedAt > now + MAX_CLOCK_SKEW_MS || generatedAt < now - MAX_AGE_MS) {
    fail('signed erasure ledger manifest must be current and no more than 24 hours old');
  }
  if (coverageFrom > coverageThrough) fail('erasure ledger coverage start must not be after its coverage watermark');
  if (coverageFrom > snapshotWatermark) fail('erasure ledger coverage does not begin early enough to cover the restored snapshot');
  if (coverageThrough < incidentCutoff) fail('erasure ledger coverage watermark does not cover the incident cutoff');
  if (coverageThrough > generatedAt + MAX_CLOCK_SKEW_MS) {
    fail('erasure ledger coverage watermark cannot be later than its signed generation time');
  }
  if (incidentCutoff > now + MAX_CLOCK_SKEW_MS) fail('incident cutoff cannot be in the future');

  let publicKey;
  try {
    publicKey = createPublicKey(publicKeyPem);
  } catch {
    fail('erasure ledger public key is not valid PEM');
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') fail('erasure ledger signer must use Ed25519');
  const signerFingerprint = createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  if (signerFingerprint !== trustedKeySha256) {
    fail('erasure ledger public key does not match the protected SHA-256 trust pin');
  }

  const signatureText = signatureBytes.toString('ascii').trim();
  if (!SIGNATURE.test(signatureText)) fail('erasure ledger signature must be canonical base64url Ed25519');
  const signature = Buffer.from(signatureText, 'base64url');
  if (signature.length !== 64 || signature.toString('base64url') !== signatureText) {
    fail('erasure ledger signature encoding is invalid');
  }
  if (!verify(null, manifestBytes, publicKey, signature)) {
    fail('erasure ledger signature does not authenticate the exact manifest bytes');
  }

  return {
    schema: 'factoryos.dr-erasure-ledger-verification/v1',
    ledgerReference,
    ledgerSha256: expectedLedgerSha256,
    scope: ERASURE_LEDGER_SCOPE,
    sourceReference: decoded.source_reference,
    keyId: decoded.key_id,
    signerFingerprint,
    manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
    signatureSha256: createHash('sha256').update(signatureBytes).digest('hex'),
    coverageFromUtc: decoded.coverage_from_utc,
    coverageThroughUtc: decoded.coverage_through_utc,
    generatedAtUtc: decoded.generated_at_utc,
    entryCount: decoded.entry_count,
    tenantCount: decoded.tenant_count,
    snapshotWatermarkUtc,
    incidentCutoffUtc,
    verifiedAtUtc: new Date(now).toISOString(),
    signatureStatus: 'VALID_PINNED_ED25519_SIGNER',
    enumerationStatus: 'COMPLETE_PAGINATION_EXHAUSTED',
  };
}

async function readProtectedFile(path, label, maxBytes) {
  if (typeof path !== 'string' || !path.startsWith('/')) fail(label + ' path must be absolute');
  const stat = await lstat(path).catch(() => fail(label + ' must be an existing readable regular file'));
  if (!stat.isFile() || stat.isSymbolicLink()) fail(label + ' must be a regular file, not a symlink');
  if ((stat.mode & 0o022) !== 0) fail(label + ' must not be group/world writable');
  if (stat.size < 1 || stat.size > maxBytes) fail(label + ' file size is outside the supported bounds');
  return readFile(path).catch(() => fail(label + ' could not be read'));
}

function parseArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith('--') || index + 1 >= argv.length || argv[index + 1].startsWith('--')) {
      fail('expected --name value arguments');
    }
    const name = key.slice(2);
    if (values[name] !== undefined) fail('duplicate argument: ' + key);
    values[name] = argv[index + 1];
    index += 1;
  }
  const allowed = new Set([
    'manifest', 'signature', 'public-key', 'trusted-key-id',
    'trusted-key-sha256', 'ledger-reference', 'ledger-sha256',
    'snapshot-watermark-utc', 'incident-cutoff-utc', 'output',
  ]);
  for (const key of Object.keys(values)) if (!allowed.has(key)) fail('unsupported argument: --' + key);
  for (const key of allowed) if (!values[key]?.trim()) fail('missing required argument: --' + key);
  if (!values.output.startsWith('/')) fail('--output must be an absolute path');
  return values;
}

async function main(argv) {
  const args = parseArguments(argv);
  const [manifestBytes, signatureBytes, publicKeyBytes] = await Promise.all([
    readProtectedFile(args.manifest, 'erasure ledger manifest', MAX_MANIFEST_BYTES),
    readProtectedFile(args.signature, 'erasure ledger detached signature', MAX_SIGNATURE_BYTES),
    readProtectedFile(args['public-key'], 'erasure ledger public key', MAX_PUBLIC_KEY_BYTES),
  ]);
  const receipt = validateErasureLedgerAttestation({
    manifestBytes,
    signatureBytes,
    publicKeyPem: publicKeyBytes.toString('utf8'),
    trustedKeyId: args['trusted-key-id'],
    trustedKeySha256: args['trusted-key-sha256'],
    expectedLedgerReference: args['ledger-reference'],
    expectedLedgerSha256: args['ledger-sha256'],
    snapshotWatermarkUtc: args['snapshot-watermark-utc'],
    incidentCutoffUtc: args['incident-cutoff-utc'],
  });
  const output = resolve(args.output);
  const outputDirectory = await lstat(dirname(output)).catch(() => fail('verification receipt directory must already exist'));
  if (!outputDirectory.isDirectory() || outputDirectory.isSymbolicLink()) {
    fail('verification receipt directory must be a real directory, not a symlink');
  }
  await writeFile(output, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    .catch((error) => fail(error.code === 'EEXIST'
      ? 'verification receipt already exists; never overwrite evidence'
      : 'could not create erasure ledger verification receipt'));
  console.log('erasure_ledger_verification_receipt=' + output);
  console.log('erasure_ledger_manifest_sha256=' + receipt.manifestSha256);
  console.log('erasure_ledger_signer_fingerprint=' + receipt.signerFingerprint);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error('Erasure tombstone ledger rejected: ' + (error instanceof Error ? error.message : 'verification failed'));
    process.exitCode = 2;
  });
}
