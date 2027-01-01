#!/usr/bin/env node
import {
  createHash, createPrivateKey, sign,
} from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readFileSync,
} from 'node:fs';

const ATTESTATION_SCHEMA = 'factoryos.external-store-inventory-provider-scope-attestation/v1';
const IDENTITY_SCHEMA = 'factoryos.external-inventory-provider-identity-observation/v1';
const PERMISSION_SCHEMA = 'factoryos.external-inventory-read-only-permission-evaluation/v1';
const ENUMERATION_SCHEMA = 'factoryos.external-inventory-provider-scope-enumeration/v1';
const AUDIT_SCHEMA = 'factoryos.external-inventory-provider-audit-evidence/v1';
const REQUIRED_SOURCE_KINDS = [
  'TENANT_SCOPE_CATALOG', 'RESOURCE_TYPE_CATALOG', 'IAM_WRITER_PRINCIPALS',
  'REPLICATION_AND_DELIVERY', 'SCHEDULED_AND_DELAYED_WRITERS',
  'RESTORE_AND_DR_PATHS', 'SECONDARY_EXTERNAL_STORES',
];
const PRINCIPAL_TYPES = new Set([
  'FEDERATED_ROLE', 'IAM_ROLE', 'SERVICE_PRINCIPAL', 'WORKLOAD_IDENTITY', 'MANAGED_IDENTITY',
]);
const READ_ONLY_AUDIT_OPERATIONS = new Set([
  'GET', 'HEAD', 'LIST', 'DESCRIBE', 'READ', 'ENUMERATE', 'SIMULATE',
]);
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const ARTIFACT_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

function usage() {
  throw new Error(
    'Usage: node scripts/security/sign-external-inventory-provider-scope-attestation.mjs --attestation <unsigned-provider-scope-attestation.json> --manifest-file <unsigned-inventory-manifest.json> --identity-artifact-file <provider-identity.json> --permission-artifact-file <effective-permissions.json> --enumeration-artifact-file <provider-scope-enumeration.json> --audit-artifact-file <provider-audit-evidence.json> --private-key-file <independent-scope-attester-ed25519-private.pem>',
  );
}

function argumentsMap(argv) {
  const values = new Map();
  if (argv.length % 2 !== 0) usage();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!name?.startsWith('--') || !value || values.has(name)) usage();
    values.set(name, value);
  }
  const required = [
    '--attestation', '--manifest-file', '--identity-artifact-file',
    '--permission-artifact-file', '--enumeration-artifact-file', '--audit-artifact-file',
    '--private-key-file',
  ];
  for (const name of required) if (!values.has(name)) usage();
  if (values.size !== required.length) usage();
  return values;
}

function safeReference(value, field) {
  if (typeof value !== 'string' || !REFERENCE.test(value) || value.includes('://')
    || /(secret|password|credential|access[-_]?key|token)/i.test(value)) {
    throw new Error(field + ' must be a non-secret opaque reference');
  }
  return value;
}

function referenceArray(value, field) {
  if (!Array.isArray(value)) throw new Error(field + ' must be an array');
  const refs = value.map((item) => safeReference(item, field)).sort();
  if (new Set(refs).size !== refs.length) throw new Error(field + ' contains duplicate references');
  return refs;
}

function timestamp(value, field, now = Date.now()) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(field + ' must be an ISO timestamp');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed > now + MAX_CLOCK_SKEW_MS || parsed < now - MAX_AGE_MS) {
    throw new Error(field + ' must be current and no more than 30 days old');
  }
  return parsed;
}

function parseJsonBytes(bytes, label) {
  let parsed;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch {
    throw new Error(label + ' must contain valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(label + ' must contain a JSON object');
  }
  return parsed;
}

function assertFields(value, allowed, label) {
  const set = new Set(allowed);
  if (Object.keys(value).some((field) => !set.has(field))) {
    throw new Error(label + ' contains unsupported fields; do not persist provider credentials or raw session tokens');
  }
}

function readStableEvidence(path, label) {
  const noFollow = constants.O_NOFOLLOW;
  if (typeof noFollow !== 'number') throw new Error('This runtime cannot securely open evidence files without O_NOFOLLOW');
  let descriptor;
  try {
    const pathStat = lstatSync(path, { bigint: true });
    if (!pathStat.isFile() || pathStat.nlink !== 1n || pathStat.size < 1n
      || pathStat.size > BigInt(MAX_BYTES) || (pathStat.mode & 0o222n) !== 0n) {
      throw new Error(label + ' must be a non-empty, single-link, read-only regular file no greater than 16 MiB');
    }
    descriptor = openSync(path, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
    const before = fstatSync(descriptor, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size !== pathStat.size
      || (before.mode & 0o222n) !== 0n) {
      throw new Error(label + ' changed before it could be securely read');
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor, { bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs
      || before.mode !== after.mode || before.nlink !== after.nlink || BigInt(bytes.length) !== before.size) {
      throw new Error(label + ' changed while being read');
    }
    return bytes;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function readJsonDocument(path, label) {
  return parseJsonBytes(readStableEvidence(path, label), label);
}

function scopeDigest(providerReference, accounts, projects, regions) {
  return createHash('sha256').update(JSON.stringify({
    provider_reference: providerReference,
    account_references: accounts,
    project_references: projects,
    region_references: regions,
  }), 'utf8').digest('hex');
}

function validateProviderEvidence(attestation, manifest, artifacts) {
  const now = Date.now();
  const allowedAttestationFields = new Set([
    'schema', 'provider_reference', 'principal_reference', 'principal_type', 'session_reference',
    'account_references', 'project_references', 'region_references', 'provider_scope_sha256',
    'identity_artifact_reference', 'permission_artifact_reference',
    'enumeration_artifact_reference', 'audit_artifact_reference', 'attested_at',
    'attestation_key_id', 'attestation_owner_reference',
  ]);
  if (Object.keys(attestation).some((field) => !allowedAttestationFields.has(field))) {
    throw new Error('attestation contains unsupported fields; provider credentials and raw session tokens are not permitted');
  }
  if (attestation.schema !== ATTESTATION_SCHEMA || 'attestation_signature' in attestation) {
    throw new Error('Unsigned provider-scope attestation must use the v1 schema and must not already be signed');
  }
  if (!UUID.test(manifest.tenant_id ?? '') || !UUID.test(manifest.manifest_id ?? '')
    || typeof manifest.category_code !== 'string' || !manifest.category_code
    || !Array.isArray(manifest.sources) || manifest.sources.length !== REQUIRED_SOURCE_KINDS.length) {
    throw new Error('Manifest must contain tenant/category/manifest identity and all seven source receipts');
  }
  const generatedAt = timestamp(manifest.generated_at, 'manifest.generated_at', now);
  const scope = manifest.scope;
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) throw new Error('manifest.scope must be an object');
  const providers = referenceArray(scope.provider_references, 'scope.provider_references');
  const declaredScope = {
    provider_references: providers,
    account_references: referenceArray(scope.account_references, 'scope.account_references'),
    project_references: referenceArray(scope.project_references, 'scope.project_references'),
    region_references: referenceArray(scope.region_references, 'scope.region_references'),
  };
  const declaredScopeDigest = createHash('sha256').update(JSON.stringify(declaredScope), 'utf8').digest('hex');
  if (manifest.scope_sha256 !== declaredScopeDigest) throw new Error('manifest.scope_sha256 does not match its canonical scope');
  if (typeof attestation.attestation_key_id !== 'string' || !KEY_ID.test(attestation.attestation_key_id)
    || typeof attestation.attestation_owner_reference !== 'string'
    || !REFERENCE.test(attestation.attestation_owner_reference)
    || attestation.attestation_owner_reference.includes('://')
    || /(secret|password|credential|access[-_]?key|token)/i.test(attestation.attestation_owner_reference)) {
    throw new Error('attestation_key_id or attestation_owner_reference is invalid');
  }
  const globalAccounts = referenceArray(scope.account_references, 'scope.account_references');
  const globalProjects = referenceArray(scope.project_references, 'scope.project_references');
  const globalRegions = referenceArray(scope.region_references, 'scope.region_references');
  if (!providers.includes(attestation.provider_reference)) throw new Error('attestation provider_reference is not in manifest.scope');
  safeReference(attestation.principal_reference, 'principal_reference');
  safeReference(attestation.session_reference, 'session_reference');
  if (!PRINCIPAL_TYPES.has(attestation.principal_type)) throw new Error('principal_type is unsupported');

  const accounts = referenceArray(attestation.account_references, 'account_references');
  const projects = referenceArray(attestation.project_references, 'project_references');
  const regions = referenceArray(attestation.region_references, 'region_references');
  if (accounts.some((item) => !globalAccounts.includes(item))
    || projects.some((item) => !globalProjects.includes(item))
    || regions.some((item) => !globalRegions.includes(item))) {
    throw new Error('attestation account/project/region references exceed the global manifest scope');
  }
  const providerScopeSha = scopeDigest(attestation.provider_reference, accounts, projects, regions);
  if (typeof attestation.provider_scope_sha256 !== 'string' || !SHA256.test(attestation.provider_scope_sha256)
    || attestation.provider_scope_sha256 !== providerScopeSha) {
    throw new Error('provider_scope_sha256 does not match the canonical provider scope');
  }
  const sourceRuns = referenceArray(manifest.sources.map((source) => source.collection_run_reference), 'manifest source collection runs');
  const attestedRuns = referenceArray(attestation.source_collection_run_references, 'source_collection_run_references');
  const sourceKinds = manifest.sources.map((source) => source.source_kind);
  if (new Set(sourceKinds).size !== REQUIRED_SOURCE_KINDS.length
    || REQUIRED_SOURCE_KINDS.some((kind) => !sourceKinds.includes(kind))) {
    throw new Error('Manifest must contain exactly one receipt for every required discovery source kind');
  }
  for (const source of manifest.sources) {
    const started = timestamp(source.started_at, 'source.started_at', now);
    const completed = timestamp(source.completed_at, 'source.completed_at', now);
    if (completed < started || started < generatedAt - 24 * 60 * 60 * 1000 || completed > generatedAt + MAX_CLOCK_SKEW_MS) {
      throw new Error('source collection run timestamps are invalid or stale');
    }
  }
  if (JSON.stringify(sourceRuns) !== JSON.stringify(attestedRuns)) {
    throw new Error('attestation must cover every collection_run_reference in the seven signed source receipts');
  }
  const nowAttested = timestamp(attestation.attested_at, 'attested_at', now);
  if (nowAttested < generatedAt - 24 * 60 * 60 * 1000 || nowAttested > generatedAt + MAX_CLOCK_SKEW_MS) {
    throw new Error('attested_at must fall within 24 hours before manifest generation');
  }

  const identity = parseJsonBytes(artifacts.identity, 'provider identity artifact');
  assertFields(identity, ['schema','provider_reference','principal_reference','principal_type','session_reference','identity_verified','provider_request_reference','observed_at'], 'provider identity artifact');
  if (identity.schema !== IDENTITY_SCHEMA || identity.provider_reference !== attestation.provider_reference
    || identity.principal_reference !== attestation.principal_reference || identity.principal_type !== attestation.principal_type
    || identity.session_reference !== attestation.session_reference || identity.identity_verified !== true) {
    throw new Error('provider identity artifact does not match the attested principal/session');
  }
  safeReference(identity.provider_request_reference, 'provider_request_reference');
  timestamp(identity.observed_at, 'provider identity observed_at', now);

  const permissions = parseJsonBytes(artifacts.permission, 'effective permission artifact');
  assertFields(permissions, ['schema','provider_reference','principal_reference','evaluator_reference','evaluated_scope_sha256','evaluation_complete','decision','effective_read_action_count','effective_write_actions','wildcard_write_grants','unresolved_permission_edges','policy_snapshot_sha256','evaluated_at'], 'effective permission artifact');
  if (permissions.schema !== PERMISSION_SCHEMA || permissions.provider_reference !== attestation.provider_reference
    || permissions.principal_reference !== attestation.principal_reference
    || permissions.evaluator_reference !== attestation.attestation_owner_reference
    || permissions.evaluated_scope_sha256 !== providerScopeSha || permissions.evaluation_complete !== true
    || permissions.decision !== 'READ_ONLY' || !Number.isSafeInteger(permissions.effective_read_action_count)
    || permissions.effective_read_action_count < 1
    || !Array.isArray(permissions.effective_write_actions) || permissions.effective_write_actions.length !== 0
    || !Array.isArray(permissions.wildcard_write_grants) || permissions.wildcard_write_grants.length !== 0
    || !Array.isArray(permissions.unresolved_permission_edges) || permissions.unresolved_permission_edges.length !== 0
    || typeof permissions.policy_snapshot_sha256 !== 'string' || !SHA256.test(permissions.policy_snapshot_sha256)) {
    throw new Error('effective permission evidence is incomplete or includes write capability');
  }
  timestamp(permissions.evaluated_at, 'permission evaluation evaluated_at', now);

  const enumeration = parseJsonBytes(artifacts.enumeration, 'provider scope enumeration artifact');
  assertFields(enumeration, ['schema','provider_reference','enumeration_complete','pagination_exhausted','pages_fetched','account_references','project_references','region_references','resource_count','enumerator_reference','observed_at'], 'provider scope enumeration artifact');
  if (enumeration.schema !== ENUMERATION_SCHEMA || enumeration.provider_reference !== attestation.provider_reference
    || enumeration.enumeration_complete !== true || enumeration.pagination_exhausted !== true
    || !Number.isSafeInteger(enumeration.pages_fetched) || enumeration.pages_fetched < 1 || enumeration.pages_fetched > 10000
    || !Number.isSafeInteger(enumeration.resource_count) || enumeration.resource_count < 0
    || enumeration.resource_count !== accounts.length + projects.length + regions.length) {
    throw new Error('provider scope enumeration is incomplete or its resource count does not reconcile');
  }
  for (const [field, expected] of [['account_references', accounts], ['project_references', projects], ['region_references', regions]]) {
    const actual = referenceArray(enumeration[field], 'enumeration.' + field);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('enumeration.' + field + ' differs from the signed provider scope');
  }
  safeReference(enumeration.enumerator_reference, 'enumerator_reference');
  timestamp(enumeration.observed_at, 'scope enumeration observed_at', now);

  const audit = parseJsonBytes(artifacts.audit, 'provider audit artifact');
  assertFields(audit, ['schema','provider_reference','principal_reference','audit_coverage_complete','audit_source_reference','coverage_start_utc','coverage_end_utc','events','event_count','write_event_count'], 'provider audit artifact');
  if (audit.schema !== AUDIT_SCHEMA || audit.provider_reference !== attestation.provider_reference
    || audit.principal_reference !== attestation.principal_reference || audit.audit_coverage_complete !== true
    || !Array.isArray(audit.events) || audit.events.length < sourceRuns.length
    || !Number.isSafeInteger(audit.event_count) || audit.event_count !== audit.events.length
    || audit.write_event_count !== 0) {
    throw new Error('provider audit evidence is incomplete or reports a write event');
  }
  safeReference(audit.audit_source_reference, 'audit_source_reference');
  const coverageStart = timestamp(audit.coverage_start_utc, 'audit.coverage_start_utc', now);
  const coverageEnd = timestamp(audit.coverage_end_utc, 'audit.coverage_end_utc', now);
  const sourceStarts = manifest.sources.map((source) => Date.parse(source.started_at));
  const sourceEnds = manifest.sources.map((source) => Date.parse(source.completed_at));
  if (coverageStart > Math.min(...sourceStarts) || coverageEnd < Math.max(...sourceEnds) || coverageEnd < coverageStart) {
    throw new Error('provider audit coverage must span all seven source collection windows');
  }
  const covered = new Set();
  for (const event of audit.events) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('provider audit event must be an object');
    assertFields(event, ['collection_run_reference','request_reference','operation'], 'provider audit event');
    const run = safeReference(event.collection_run_reference, 'audit event collection_run_reference');
    safeReference(event.request_reference, 'audit event request_reference');
    if (!sourceRuns.includes(run) || !READ_ONLY_AUDIT_OPERATIONS.has(event.operation)) {
      throw new Error('provider audit evidence contains an unknown source run or non-read operation');
    }
    covered.add(run);
  }
  if (JSON.stringify([...covered].sort()) !== JSON.stringify(sourceRuns)) {
    throw new Error('provider audit evidence must include at least one read event for every source collection run');
  }
  return { accounts, projects, regions, sourceRuns };
}

function main() {
  const args = argumentsMap(process.argv.slice(2));
  const attestation = readJsonDocument(args.get('--attestation'), 'attestation');
  const manifest = readJsonDocument(args.get('--manifest-file'), 'manifest');
  if (!attestation || typeof attestation !== 'object' || Array.isArray(attestation)) {
    throw new Error('attestation must be a JSON object');
  }
  if (attestation.attestation_signature !== undefined) {
    throw new Error('Remove attestation_signature before creating a new provider-scope attestation');
  }
  const artifacts = {
    identity: readStableEvidence(args.get('--identity-artifact-file'), 'identity artifact'),
    permission: readStableEvidence(args.get('--permission-artifact-file'), 'permission artifact'),
    enumeration: readStableEvidence(args.get('--enumeration-artifact-file'), 'scope enumeration artifact'),
    audit: readStableEvidence(args.get('--audit-artifact-file'), 'provider audit artifact'),
  };
  const { accounts, projects, regions, sourceRuns } = validateProviderEvidence(attestation, manifest, artifacts);
  const artifactClaims = {
    identity_artifact_sha256: createHash('sha256').update(artifacts.identity).digest('hex'),
    identity_artifact_size_bytes: artifacts.identity.length,
    permission_artifact_sha256: createHash('sha256').update(artifacts.permission).digest('hex'),
    permission_artifact_size_bytes: artifacts.permission.length,
    enumeration_artifact_sha256: createHash('sha256').update(artifacts.enumeration).digest('hex'),
    enumeration_artifact_size_bytes: artifacts.enumeration.length,
    audit_artifact_sha256: createHash('sha256').update(artifacts.audit).digest('hex'),
    audit_artifact_size_bytes: artifacts.audit.length,
  };
  for (const [field, bytes] of [
    ['identity_artifact_reference', artifacts.identity],
    ['permission_artifact_reference', artifacts.permission],
    ['enumeration_artifact_reference', artifacts.enumeration],
    ['audit_artifact_reference', artifacts.audit],
  ]) {
    if (typeof attestation[field] !== 'string' || !ARTIFACT_REFERENCE.test(attestation[field])
      || /(secret|password|credential|access[-_]?key|token)/i.test(attestation[field])) {
      throw new Error(field + ' must be a unique opaque artifact identifier');
    }
  }
  const refs = [
    attestation.identity_artifact_reference, attestation.permission_artifact_reference,
    attestation.enumeration_artifact_reference, attestation.audit_artifact_reference,
  ];
  if (new Set(refs).size !== refs.length) throw new Error('provider scope evidence artifact references must be unique');
  const priorArtifactReferences = new Set();
  for (const source of manifest.sources) {
    priorArtifactReferences.add(source.result_artifact_reference);
    priorArtifactReferences.add(source.pagination_proof_reference);
  }
  for (const priorAttestation of manifest.provider_scope_attestations ?? []) {
    if (priorAttestation === attestation) continue;
    for (const field of ['identity_artifact_reference','permission_artifact_reference','enumeration_artifact_reference','audit_artifact_reference']) {
      if (typeof priorAttestation[field] === 'string') priorArtifactReferences.add(priorAttestation[field]);
    }
  }
  if (refs.some((reference) => priorArtifactReferences.has(reference))) {
    throw new Error('provider evidence artifact references must be distinct from all source and other provider evidence artifacts');
  }
  const privateKeyBytes = readStableEvidence(args.get('--private-key-file'), 'attester private key');
  // Key material may be read-only; enforce no group/other permission bits before parsing.
  const keyStat = lstatSync(args.get('--private-key-file'), { bigint: true });
  if ((keyStat.mode & 0o077n) !== 0n) throw new Error('private-key-file must be owner-only (no group/other access)');
  const privateKey = createPrivateKey(privateKeyBytes.toString('utf8'));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('provider-scope signing key must use Ed25519');
  const unsigned = {
    ...attestation,
    account_references: accounts,
    project_references: projects,
    region_references: regions,
    source_collection_run_references: sourceRuns,
    ...artifactClaims,
  };
  const context = {
    tenantId: manifest.tenant_id.toLowerCase(),
    categoryCode: manifest.category_code,
    manifestId: manifest.manifest_id.toLowerCase(),
    scopeSha256: manifest.scope_sha256,
  };
  const claims = JSON.stringify({
    schema: ATTESTATION_SCHEMA,
    attestationKeyId: unsigned.attestation_key_id,
    attestationOwnerReference: unsigned.attestation_owner_reference,
    tenantId: context.tenantId,
    categoryCode: context.categoryCode,
    manifestId: context.manifestId,
    scopeSha256: context.scopeSha256,
    providerReference: unsigned.provider_reference,
    principalReference: unsigned.principal_reference,
    principalType: unsigned.principal_type,
    sessionReference: unsigned.session_reference,
    accountReferences: unsigned.account_references,
    projectReferences: unsigned.project_references,
    regionReferences: unsigned.region_references,
    providerScopeSha256: unsigned.provider_scope_sha256,
    identityArtifactReference: unsigned.identity_artifact_reference,
    identityArtifactSha256: unsigned.identity_artifact_sha256,
    identityArtifactSizeBytes: unsigned.identity_artifact_size_bytes,
    permissionArtifactReference: unsigned.permission_artifact_reference,
    permissionArtifactSha256: unsigned.permission_artifact_sha256,
    permissionArtifactSizeBytes: unsigned.permission_artifact_size_bytes,
    enumerationArtifactReference: unsigned.enumeration_artifact_reference,
    enumerationArtifactSha256: unsigned.enumeration_artifact_sha256,
    enumerationArtifactSizeBytes: unsigned.enumeration_artifact_size_bytes,
    auditArtifactReference: unsigned.audit_artifact_reference,
    auditArtifactSha256: unsigned.audit_artifact_sha256,
    auditArtifactSizeBytes: unsigned.audit_artifact_size_bytes,
    sourceCollectionRunReferences: unsigned.source_collection_run_references,
    attestedAt: unsigned.attested_at,
  });
  const signature = sign(null, Buffer.from(claims, 'utf8'), privateKey).toString('base64url');
  process.stdout.write(JSON.stringify({ ...unsigned, schema: ATTESTATION_SCHEMA, attestation_signature: signature }, null, 2) + '\n');
}

try {
  main();
} catch (error) {
  process.stderr.write('provider-scope attestation refused: ' + (error instanceof Error ? error.message : 'unknown error') + '\n');
  process.exitCode = 1;
}
