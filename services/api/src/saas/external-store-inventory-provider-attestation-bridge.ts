import { createHash } from 'node:crypto';
import {
  EXTERNAL_STORE_INVENTORY_PROVIDER_CAPTURE_SCHEMA,
  EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS,
  type ExternalStoreInventoryProviderCapture,
  type ExternalStoreInventoryProviderSourceKind,
} from './external-store-inventory-provider-evidence';
import {
  EXTERNAL_INVENTORY_PROVIDER_SCOPE_ATTESTATION_SCHEMA,
  EXTERNAL_INVENTORY_PROVIDER_IDENTITY_SCHEMA,
  EXTERNAL_INVENTORY_READ_ONLY_PERMISSION_SCHEMA,
  EXTERNAL_INVENTORY_SCOPE_ENUMERATION_SCHEMA,
  EXTERNAL_INVENTORY_PROVIDER_AUDIT_SCHEMA,
  digestExternalInventoryProviderScope,
  type ExternalInventoryProviderScopeAttestation,
} from './external-store-inventory-provider-scope-attestation';
import { digestExternalStoreInventoryScope } from './external-store-inventory-manifest';
import { validateExternalStoreInventoryPaginationProof } from './external-store-inventory-pagination-proof';

const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const SAFE_ARTIFACT_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const MAX_EVIDENCE_ARTIFACT_BYTES = 16 * 1024 * 1024;
const MAX_PAGES = 10_000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const READ_ONLY_OPERATIONS = new Set(['GET', 'HEAD', 'LIST', 'DESCRIBE', 'READ', 'ENUMERATE', 'SIMULATE']);
const PRINCIPAL_TYPES = new Set(['FEDERATED_ROLE', 'IAM_ROLE', 'SERVICE_PRINCIPAL', 'WORKLOAD_IDENTITY', 'MANAGED_IDENTITY']);

export const EXTERNAL_INVENTORY_PROVIDER_ATTESTATION_PACKAGE_SCHEMA =
  'factoryos.external-inventory-provider-attestation-package/v1';

export interface ExternalInventoryProviderEvidenceArtifact {
  reference: string;
  bytes: Buffer;
}

export interface ExternalInventoryProviderScopeEvidenceBundle {
  provider_reference: string;
  identity: ExternalInventoryProviderEvidenceArtifact;
  permission: ExternalInventoryProviderEvidenceArtifact;
  enumeration: ExternalInventoryProviderEvidenceArtifact;
  audit: ExternalInventoryProviderEvidenceArtifact;
  attestation_key_id: string;
  attestation_owner_reference: string;
  attested_at: string;
}

export type UnsignedExternalInventoryProviderScopeAttestation =
  Omit<ExternalInventoryProviderScopeAttestation, 'attestation_signature'>;

export interface PreparedExternalInventoryProviderEvidenceArtifact {
  reference: string;
  sha256: string;
  size_bytes: number;
  bytes: Buffer;
}

export interface PreparedExternalInventoryProviderScopeAttestation {
  provider_reference: string;
  status: 'READY_FOR_EXTERNAL_SIGNER';
  unsigned_attestation: UnsignedExternalInventoryProviderScopeAttestation;
  unsigned_attestation_json: string;
  artifacts: {
    identity: PreparedExternalInventoryProviderEvidenceArtifact;
    permission: PreparedExternalInventoryProviderEvidenceArtifact;
    enumeration: PreparedExternalInventoryProviderEvidenceArtifact;
    audit: PreparedExternalInventoryProviderEvidenceArtifact;
  };
}

export interface ExternalInventoryProviderAttestationPackage {
  schema: typeof EXTERNAL_INVENTORY_PROVIDER_ATTESTATION_PACKAGE_SCHEMA;
  status: 'ALL_PROVIDER_EVIDENCE_READY_UNSIGNED';
  tenant_id: string;
  category_code: string;
  manifest_id: string;
  generated_at: string;
  source_collection_run_references: string[];
  provider_attestations: PreparedExternalInventoryProviderScopeAttestation[];
  attestation_signatures_present: false;
  manifest_eligible: false;
  erasure_accepted: false;
  deletion_authorized: false;
}

type JsonRecord = Record<string, unknown>;

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeReference(value: unknown, field: string): string {
  if (typeof value !== 'string' || !SAFE_REFERENCE.test(value) || value.includes('://')
    || /(secret|password|credential|access.?key|token)/i.test(value)) {
    return fail(field + ' must be a non-secret opaque reference');
  }
  return value;
}

function safeArtifactReference(value: unknown, field: string): string {
  if (typeof value !== 'string' || !SAFE_ARTIFACT_REFERENCE.test(value)
    || /(secret|password|credential|access.?key|token)/i.test(value)) {
    return fail(field + ' must be a non-secret opaque artifact ID');
  }
  return value;
}

function timestamp(value: unknown, field: string, now: number): number {
  if (typeof value !== 'string' || !value.trim()) return fail(field + ' must be an ISO timestamp');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed > now + MAX_CLOCK_SKEW_MS || parsed < now - MAX_AGE_MS) {
    return fail(field + ' must be current and no more than 30 days old');
  }
  return parsed;
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value) ?? 'null';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return fail('provider scope contains a non-finite value');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (!isRecord(value)) return fail('provider scope contains a non-JSON value');
  return '{' + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}

function scopeTupleKey(scope: {
  provider_reference: string;
  account_reference: string;
  project_reference: string | null;
  region_reference: string;
}): string {
  return [scope.provider_reference, scope.account_reference, scope.project_reference ?? '', scope.region_reference].join('\u0000');
}

function assertExactFields(value: JsonRecord, fields: string[], label: string): void {
  const expected = new Set(fields);
  if (Object.keys(value).some((field) => !expected.has(field))
    || fields.some((field) => !Object.prototype.hasOwnProperty.call(value, field))) {
    fail(label + ' contains missing or unknown fields');
  }
}

function parseArtifact(artifact: ExternalInventoryProviderEvidenceArtifact, label: string): JsonRecord {
  safeArtifactReference(artifact?.reference, label + ' artifact reference');
  if (!Buffer.isBuffer(artifact?.bytes) || artifact.bytes.length < 1
    || artifact.bytes.length > MAX_EVIDENCE_ARTIFACT_BYTES) {
    return fail(label + ' artifact must be a non-empty Buffer no larger than 16 MiB');
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(artifact.bytes.toString('utf8')) as unknown;
  } catch {
    return fail(label + ' artifact must contain exact UTF-8 JSON bytes');
  }
  if (!isRecord(decoded)) return fail(label + ' artifact must be a JSON object');
  return decoded;
}

function normalizedReferences(values: unknown, field: string): string[] {
  if (!Array.isArray(values)) return fail(field + ' must be an array');
  const references = values.map((value, index) => safeReference(value, field + '[' + index + ']'));
  if (new Set(references).size !== references.length) return fail(field + ' must not contain duplicate references');
  return references.sort();
}

function sameArray(actual: string[], expected: string[], field: string): void {
  if (JSON.stringify(actual) !== JSON.stringify([...expected].sort())) {
    fail(field + ' does not match the captured provider scope');
  }
}

function artifactMetadata(artifact: ExternalInventoryProviderEvidenceArtifact): PreparedExternalInventoryProviderEvidenceArtifact {
  return {
    reference: artifact.reference,
    sha256: sha256(artifact.bytes),
    size_bytes: artifact.bytes.length,
    bytes: artifact.bytes,
  };
}

function validateCapture(capture: ExternalStoreInventoryProviderCapture, now: number): {
  sourceRuns: string[];
  sourceStarts: number[];
  sourceEnds: number[];
  collectorKeys: Set<string>;
  collectorOwners: Set<string>;
  allArtifactReferences: Set<string>;
} {
  if (!isRecord(capture) || capture.schema !== EXTERNAL_STORE_INVENTORY_PROVIDER_CAPTURE_SCHEMA
    || capture.status !== 'ENUMERATION_COMPLETE_UNATTESTED'
    || capture.provider_native_inventory_complete !== false
    || capture.source_receipts_signable !== false || capture.manifest_eligible !== false
    || capture.destructive_action_permitted !== false) {
    return fail('provider capture must remain ENUMERATION_COMPLETE_UNATTESTED and non-signable');
  }
  if (typeof capture.tenant_id !== 'string' || !UUID.test(capture.tenant_id)
    || typeof capture.manifest_id !== 'string' || !UUID.test(capture.manifest_id)
    || typeof capture.category_code !== 'string' || !/^[A-Z][A-Z0-9_]{1,63}$/.test(capture.category_code)) {
    return fail('provider capture tenant, manifest or category identity is invalid');
  }
  const generatedAt = timestamp(capture.generated_at, 'capture.generated_at', now);
  if (Math.abs(generatedAt - now) > MAX_CLOCK_SKEW_MS) {
    return fail('provider capture must be prepared against the current evidence generation window');
  }
  safeReference(capture.collector_principal_reference, 'collector_principal_reference');
  safeReference(capture.provider_policy_audit_reference, 'provider_policy_audit_reference');
  safeReference(capture.scope_discovery_reference, 'scope_discovery_reference');
  safeReference(capture.discovery_audit_reference, 'discovery_audit_reference');
  if (!SHA256.test(capture.read_only_policy_sha256)
    || !SHA256.test(capture.scope_sha256) || !SHA256.test(capture.provider_scope_sha256)
    || capture.scope_sha256 !== digestExternalStoreInventoryScope(capture.scope)) {
    return fail('provider capture scope or read-only policy digest is invalid');
  }
  if (!Array.isArray(capture.provider_scopes) || capture.provider_scopes.length < 1
    || capture.provider_scopes.length > 1000 || !Number.isSafeInteger(capture.scope_discovery_pages_fetched)
    || capture.scope_discovery_pages_fetched < 1 || capture.scope_discovery_pages_fetched > MAX_PAGES) {
    return fail('provider capture must include a bounded, non-empty authoritative scope enumeration');
  }
  const canonicalScopes = capture.provider_scopes.map((scope) => {
    if (!isRecord(scope)) return fail('provider capture contains an invalid scope tuple');
    return {
      provider_reference: safeReference(scope.provider_reference, 'provider_reference'),
      account_reference: safeReference(scope.account_reference, 'account_reference'),
      project_reference: scope.project_reference === null ? null : safeReference(scope.project_reference, 'project_reference'),
      region_reference: safeReference(scope.region_reference, 'region_reference'),
    };
  }).sort((left, right) => scopeTupleKey(left).localeCompare(scopeTupleKey(right)));
  const tupleKeys = canonicalScopes.map(scopeTupleKey);
  if (new Set(tupleKeys).size !== tupleKeys.length) return fail('provider capture contains duplicate provider/account/project/region tuples');
  const scopeProviders = normalizedReferences(capture.scope.provider_references, 'scope.provider_references');
  const scopeAccounts = normalizedReferences(capture.scope.account_references, 'scope.account_references');
  const scopeProjects = normalizedReferences(capture.scope.project_references, 'scope.project_references');
  const scopeRegions = normalizedReferences(capture.scope.region_references, 'scope.region_references');
  const tupleProviders = [...new Set(canonicalScopes.map((scope) => scope.provider_reference))].sort();
  const tupleAccounts = [...new Set(canonicalScopes.map((scope) => scope.account_reference))].sort();
  const tupleProjects = [...new Set(canonicalScopes.flatMap((scope) => scope.project_reference ? [scope.project_reference] : []))].sort();
  const tupleRegions = [...new Set(canonicalScopes.map((scope) => scope.region_reference))].sort();
  sameArray(tupleProviders, scopeProviders, 'capture provider references');
  sameArray(tupleAccounts, scopeAccounts, 'capture account references');
  sameArray(tupleProjects, scopeProjects, 'capture project references');
  sameArray(tupleRegions, scopeRegions, 'capture region references');
  const calculatedProviderScopeDigest = sha256(Buffer.from(canonicalJson(canonicalScopes), 'utf8'));
  if (capture.provider_scope_sha256 !== calculatedProviderScopeDigest) {
    return fail('provider capture exact provider/account/project/region scope digest is inconsistent');
  }
  if (!Array.isArray(capture.source_captures)
    || capture.source_captures.length !== EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS.length) {
    return fail('provider capture must contain all seven source captures');
  }
  const sourceKinds = new Set<string>();
  const sourceRuns: string[] = [];
  const sourceStarts: number[] = [];
  const sourceEnds: number[] = [];
  const collectorKeys = new Set<string>();
  const collectorOwners = new Set<string>();
  const allArtifactReferences = new Set<string>();
  for (const source of capture.source_captures) {
    if (!isRecord(source) || !EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS.includes(
      source.source_kind as ExternalStoreInventoryProviderSourceKind,
    ) || sourceKinds.has(String(source.source_kind)) || source.status !== 'COMPLETE_UNATTESTED') {
      return fail('provider capture contains a missing, duplicate or attested source kind');
    }
    sourceKinds.add(String(source.source_kind));
    const run = safeReference(source.collection_run_reference, 'source collection_run_reference');
    if (sourceRuns.includes(run)) return fail('provider capture collection run references must be unique');
    sourceRuns.push(run);
    const startedAt = timestamp(source.started_at, 'source.started_at', now);
    const completedAt = timestamp(source.completed_at, 'source.completed_at', now);
    if (completedAt < startedAt || startedAt < generatedAt - 24 * 60 * 60 * 1000
      || completedAt > generatedAt + MAX_CLOCK_SKEW_MS) {
      return fail('source collection windows are inconsistent with capture generation');
    }
    sourceStarts.push(startedAt);
    sourceEnds.push(completedAt);
    if (source.scope_sha256 !== capture.scope_sha256 || !SHA256.test(source.query_sha256)
      || !Number.isSafeInteger(source.pages_fetched) || source.pages_fetched < 1 || source.pages_fetched > MAX_PAGES
      || !Number.isSafeInteger(source.item_count) || source.item_count < 0) {
      return fail('source capture query, scope, page or item metadata is invalid');
    }
    const resultRef = safeArtifactReference(source.result_artifact_reference, 'source result artifact');
    const proofRef = safeArtifactReference(source.pagination_proof_reference, 'source pagination proof artifact');
    if (resultRef === proofRef || allArtifactReferences.has(resultRef) || allArtifactReferences.has(proofRef)) {
      return fail('provider capture source artifact references must be unique');
    }
    allArtifactReferences.add(resultRef);
    allArtifactReferences.add(proofRef);
    if (!Buffer.isBuffer(source.result_artifact_bytes) || !Buffer.isBuffer(source.pagination_proof_bytes)
      || source.result_artifact_bytes.length < 1 || source.result_artifact_bytes.length > MAX_EVIDENCE_ARTIFACT_BYTES
      || source.pagination_proof_bytes.length < 1 || source.pagination_proof_bytes.length > MAX_EVIDENCE_ARTIFACT_BYTES
      || source.result_artifact_size_bytes !== source.result_artifact_bytes.length
      || source.pagination_proof_size_bytes !== source.pagination_proof_bytes.length
      || source.result_sha256 !== sha256(source.result_artifact_bytes)
      || source.pagination_proof_sha256 !== sha256(source.pagination_proof_bytes)) {
      return fail('source result or pagination-proof bytes do not match the captured digest and exact byte count');
    }
    const receipt = source.unsigned_source_receipt;
    if (!isRecord(receipt) || Object.prototype.hasOwnProperty.call(receipt, 'attestation_signature')
      || receipt.tenant_id !== capture.tenant_id || receipt.category_code !== capture.category_code
      || receipt.manifest_id !== capture.manifest_id || receipt.source_kind !== source.source_kind
      || receipt.source_reference !== source.source_reference || receipt.collection_run_reference !== run
      || receipt.scope_sha256 !== capture.scope_sha256 || receipt.query_sha256 !== source.query_sha256
      || receipt.result_sha256 !== source.result_sha256 || receipt.result_artifact_reference !== resultRef
      || receipt.result_artifact_size_bytes !== source.result_artifact_size_bytes
      || receipt.pagination_proof_reference !== proofRef || receipt.pagination_proof_sha256 !== source.pagination_proof_sha256
      || receipt.pagination_proof_size_bytes !== source.pagination_proof_size_bytes
      || receipt.pages_fetched !== source.pages_fetched || receipt.item_count !== source.item_count
      || receipt.started_at !== source.started_at || receipt.completed_at !== source.completed_at
      || receipt.status !== 'COMPLETE' || receipt.pagination_exhausted !== true) {
      return fail('source collector receipt is not an exact unsigned reflection of the captured bytes');
    }
    if (typeof receipt.attestation_key_id !== 'string' || !KEY_ID.test(receipt.attestation_key_id)
      || typeof receipt.attestation_owner_reference !== 'string') {
      return fail('source collector identity metadata is invalid');
    }
    safeReference(receipt.attestation_owner_reference, 'source collector owner reference');
    collectorKeys.add(receipt.attestation_key_id);
    collectorOwners.add(receipt.attestation_owner_reference);
    validateExternalStoreInventoryPaginationProof(
      source.pagination_proof_bytes,
      source.result_artifact_bytes,
      {
        source_kind: source.source_kind,
        source_reference: source.source_reference,
        collection_run_reference: run,
        pages_fetched: source.pages_fetched,
        item_count: source.item_count,
        query_sha256: source.query_sha256,
        result_sha256: source.result_sha256,
        result_artifact_reference: resultRef,
        result_artifact_size_bytes: source.result_artifact_size_bytes,
        pagination_proof_reference: proofRef,
        pagination_proof_sha256: source.pagination_proof_sha256,
        pagination_proof_size_bytes: source.pagination_proof_size_bytes,
        scope_sha256: capture.scope_sha256,
      },
      { tenantId: capture.tenant_id, categoryCode: capture.category_code, manifestId: capture.manifest_id },
    );
  }
  for (const kind of EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS) {
    if (!sourceKinds.has(kind)) return fail('provider capture is missing source catalog ' + kind);
  }
  return {
    sourceRuns: sourceRuns.sort(),
    sourceStarts,
    sourceEnds,
    collectorKeys,
    collectorOwners,
    allArtifactReferences,
  };
}

function validateBundle(
  capture: ExternalStoreInventoryProviderCapture,
  bundle: ExternalInventoryProviderScopeEvidenceBundle,
  context: ReturnType<typeof validateCapture>,
  now: number,
  usedReferences: Set<string>,
): PreparedExternalInventoryProviderScopeAttestation {
  const providerReference = safeReference(bundle.provider_reference, 'provider evidence provider_reference');
  const providerScopes = capture.provider_scopes.filter((scope) => scope.provider_reference === providerReference);
  if (providerScopes.length === 0) return fail('provider evidence refers to a provider outside the authoritative scope');
  if (typeof bundle.attestation_key_id !== 'string' || !KEY_ID.test(bundle.attestation_key_id)
    || context.collectorKeys.has(bundle.attestation_key_id)) {
    return fail('provider-scope attester key ID must be distinct from source collector key IDs');
  }
  const ownerReference = safeReference(bundle.attestation_owner_reference, 'provider-scope attester owner reference');
  if (context.collectorOwners.has(ownerReference)) {
    return fail('provider-scope attester owner must be independent from source collector owners');
  }
  const attestedAt = timestamp(bundle.attested_at, 'attested_at', now);
  const generatedAt = Date.parse(capture.generated_at);
  if (attestedAt < generatedAt - 24 * 60 * 60 * 1000 || attestedAt > generatedAt + MAX_CLOCK_SKEW_MS) {
    return fail('provider-scope attestation time must fall within 24 hours before manifest generation');
  }
  const accounts = [...new Set(providerScopes.map((scope) => scope.account_reference))].sort();
  const projects = [...new Set(providerScopes.flatMap((scope) => scope.project_reference ? [scope.project_reference] : []))].sort();
  const regions = [...new Set(providerScopes.map((scope) => scope.region_reference))].sort();
  const providerScopeDigest = digestExternalInventoryProviderScope({
    provider_reference: providerReference,
    account_references: accounts,
    project_references: projects,
    region_references: regions,
  });
  const identity = parseArtifact(bundle.identity, 'provider identity');
  assertExactFields(identity, [
    'schema','provider_reference','principal_reference','principal_type','session_reference',
    'identity_verified','provider_request_reference','observed_at',
  ], 'provider identity');
  if (identity.schema !== EXTERNAL_INVENTORY_PROVIDER_IDENTITY_SCHEMA
    || identity.provider_reference !== providerReference
    || identity.principal_reference !== capture.collector_principal_reference
    || identity.identity_verified !== true
    || typeof identity.principal_type !== 'string' || !PRINCIPAL_TYPES.has(identity.principal_type)
    || typeof identity.session_reference !== 'string') {
    return fail('provider identity evidence does not match the verified inventory collector principal');
  }
  safeReference(identity.principal_reference, 'identity principal_reference');
  safeReference(identity.session_reference, 'identity session_reference');
  safeReference(identity.provider_request_reference, 'identity provider_request_reference');
  timestamp(identity.observed_at, 'identity observed_at', now);

  const permission = parseArtifact(bundle.permission, 'effective permission');
  assertExactFields(permission, [
    'schema','provider_reference','principal_reference','evaluator_reference','evaluated_scope_sha256',
    'evaluation_complete','decision','effective_read_action_count','effective_write_actions',
    'wildcard_write_grants','unresolved_permission_edges','policy_snapshot_sha256','evaluated_at',
  ], 'effective permission');
  if (permission.schema !== EXTERNAL_INVENTORY_READ_ONLY_PERMISSION_SCHEMA
    || permission.provider_reference !== providerReference
    || permission.principal_reference !== capture.collector_principal_reference
    || permission.evaluator_reference !== ownerReference
    || permission.evaluated_scope_sha256 !== providerScopeDigest
    || permission.evaluation_complete !== true || permission.decision !== 'READ_ONLY'
    || !Number.isSafeInteger(permission.effective_read_action_count) || Number(permission.effective_read_action_count) < 1
    || !Array.isArray(permission.effective_write_actions) || permission.effective_write_actions.length !== 0
    || !Array.isArray(permission.wildcard_write_grants) || permission.wildcard_write_grants.length !== 0
    || !Array.isArray(permission.unresolved_permission_edges) || permission.unresolved_permission_edges.length !== 0
    || typeof permission.policy_snapshot_sha256 !== 'string' || !SHA256.test(permission.policy_snapshot_sha256)) {
    return fail('effective permission evidence is incomplete or includes write capability');
  }
  timestamp(permission.evaluated_at, 'permission evaluated_at', now);

  const enumeration = parseArtifact(bundle.enumeration, 'provider scope enumeration');
  assertExactFields(enumeration, [
    'schema','provider_reference','enumeration_complete','pagination_exhausted','pages_fetched',
    'account_references','project_references','region_references','resource_count','enumerator_reference','observed_at',
  ], 'provider scope enumeration');
  if (enumeration.schema !== EXTERNAL_INVENTORY_SCOPE_ENUMERATION_SCHEMA
    || enumeration.provider_reference !== providerReference
    || enumeration.enumeration_complete !== true || enumeration.pagination_exhausted !== true
    || !Number.isSafeInteger(enumeration.pages_fetched) || Number(enumeration.pages_fetched) < 1
    || Number(enumeration.pages_fetched) > MAX_PAGES
    || !Number.isSafeInteger(enumeration.resource_count)
    || enumeration.resource_count !== accounts.length + projects.length + regions.length) {
    return fail('provider scope enumeration is incomplete or its resource count does not reconcile');
  }
  sameArray(normalizedReferences(enumeration.account_references, 'enumeration.account_references'), accounts, 'enumeration.account_references');
  sameArray(normalizedReferences(enumeration.project_references, 'enumeration.project_references'), projects, 'enumeration.project_references');
  sameArray(normalizedReferences(enumeration.region_references, 'enumeration.region_references'), regions, 'enumeration.region_references');
  safeReference(enumeration.enumerator_reference, 'enumeration.enumerator_reference');
  timestamp(enumeration.observed_at, 'enumeration observed_at', now);

  const audit = parseArtifact(bundle.audit, 'provider audit');
  assertExactFields(audit, [
    'schema','provider_reference','principal_reference','audit_coverage_complete','audit_source_reference',
    'coverage_start_utc','coverage_end_utc','events','event_count','write_event_count',
  ], 'provider audit');
  if (audit.schema !== EXTERNAL_INVENTORY_PROVIDER_AUDIT_SCHEMA
    || audit.provider_reference !== providerReference
    || audit.principal_reference !== capture.collector_principal_reference
    || audit.audit_coverage_complete !== true || !Array.isArray(audit.events)
    || !Number.isSafeInteger(audit.event_count) || audit.event_count !== audit.events.length
    || audit.write_event_count !== 0) {
    return fail('provider audit evidence is incomplete or reports a write event');
  }
  safeReference(audit.audit_source_reference, 'audit.audit_source_reference');
  const coverageStart = timestamp(audit.coverage_start_utc, 'audit.coverage_start_utc', now);
  const coverageEnd = timestamp(audit.coverage_end_utc, 'audit.coverage_end_utc', now);
  if (coverageStart > Math.min(...context.sourceStarts) || coverageEnd < Math.max(...context.sourceEnds)
    || coverageEnd < coverageStart) {
    return fail('provider audit coverage must span all seven source collection windows');
  }
  const coveredRuns = new Set<string>();
  for (const candidate of audit.events) {
    if (!isRecord(candidate)) return fail('provider audit event must be a JSON object');
    assertExactFields(candidate, ['collection_run_reference','request_reference','operation'], 'provider audit event');
    const run = safeReference(candidate.collection_run_reference, 'audit event collection run');
    safeReference(candidate.request_reference, 'audit event request reference');
    if (!context.sourceRuns.includes(run) || typeof candidate.operation !== 'string'
      || !READ_ONLY_OPERATIONS.has(candidate.operation)) {
      return fail('provider audit event contains an unknown source run or non-read operation');
    }
    coveredRuns.add(run);
  }
  sameArray([...coveredRuns].sort(), context.sourceRuns, 'provider audit source run coverage');

  const artifacts = {
    identity: artifactMetadata(bundle.identity),
    permission: artifactMetadata(bundle.permission),
    enumeration: artifactMetadata(bundle.enumeration),
    audit: artifactMetadata(bundle.audit),
  };
  for (const artifact of Object.values(artifacts)) {
    if (context.allArtifactReferences.has(artifact.reference) || usedReferences.has(artifact.reference)) {
      return fail('provider scope evidence artifact references must be globally unique and distinct from source artifacts');
    }
    usedReferences.add(artifact.reference);
  }
  const unsignedAttestation: UnsignedExternalInventoryProviderScopeAttestation = {
    schema: EXTERNAL_INVENTORY_PROVIDER_SCOPE_ATTESTATION_SCHEMA,
    provider_reference: providerReference,
    principal_reference: capture.collector_principal_reference,
    principal_type: identity.principal_type as string,
    session_reference: identity.session_reference as string,
    account_references: accounts,
    project_references: projects,
    region_references: regions,
    provider_scope_sha256: providerScopeDigest,
    identity_artifact_reference: artifacts.identity.reference,
    identity_artifact_sha256: artifacts.identity.sha256,
    identity_artifact_size_bytes: artifacts.identity.size_bytes,
    permission_artifact_reference: artifacts.permission.reference,
    permission_artifact_sha256: artifacts.permission.sha256,
    permission_artifact_size_bytes: artifacts.permission.size_bytes,
    enumeration_artifact_reference: artifacts.enumeration.reference,
    enumeration_artifact_sha256: artifacts.enumeration.sha256,
    enumeration_artifact_size_bytes: artifacts.enumeration.size_bytes,
    audit_artifact_reference: artifacts.audit.reference,
    audit_artifact_sha256: artifacts.audit.sha256,
    audit_artifact_size_bytes: artifacts.audit.size_bytes,
    source_collection_run_references: context.sourceRuns,
    attested_at: bundle.attested_at,
    attestation_key_id: bundle.attestation_key_id,
    attestation_owner_reference: ownerReference,
  };
  return {
    provider_reference: providerReference,
    status: 'READY_FOR_EXTERNAL_SIGNER',
    unsigned_attestation: unsignedAttestation,
    unsigned_attestation_json: JSON.stringify(unsignedAttestation, null, 2) + '\n',
    artifacts,
  };
}

/**
 * Joins a completed provider capture with provider-native identity, permission,
 * enumeration and audit documents. It prepares the exact unsigned claims and
 * content-addressed artifact bytes consumed by the independent provider-scope signer.
 *
 * This function never signs, persists evidence, approves a NOT_APPLICABLE decision,
 * or authorizes an erasure. The signer and API still enforce distinct trusted keys,
 * immutable read-back, and independent reviewer acceptance.
 */
export function buildExternalInventoryProviderAttestationPackage(
  capture: ExternalStoreInventoryProviderCapture,
  evidenceBundles: ExternalInventoryProviderScopeEvidenceBundle[],
  nowValue: Date | number = Date.now(),
): ExternalInventoryProviderAttestationPackage {
  const now = nowValue instanceof Date ? nowValue.getTime() : nowValue;
  if (!Number.isFinite(now)) return fail('provider attestation packaging clock is invalid');
  const context = validateCapture(capture, now);
  if (!Array.isArray(evidenceBundles) || evidenceBundles.length !== capture.scope.provider_references.length) {
    return fail('exactly one provider evidence bundle is required for each declared provider');
  }
  const expectedProviders = normalizedReferences(capture.scope.provider_references, 'scope.provider_references');
  const actualProviders = evidenceBundles.map((bundle) => safeReference(bundle.provider_reference, 'bundle.provider_reference')).sort();
  sameArray(actualProviders, expectedProviders, 'provider evidence bundle coverage');
  if (new Set(actualProviders).size !== actualProviders.length) {
    return fail('provider evidence bundle must be unique for every provider');
  }
  const coverageByKind = [
    { field: 'account', values: [] as string[] },
    { field: 'project', values: [] as string[] },
    { field: 'region', values: [] as string[] },
  ];
  for (const bundle of evidenceBundles) {
    const providerScopes = capture.provider_scopes.filter((scope) => scope.provider_reference === bundle.provider_reference);
    coverageByKind[0]!.values.push(...providerScopes.map((scope) => scope.account_reference));
    coverageByKind[1]!.values.push(...providerScopes.flatMap((scope) => scope.project_reference ? [scope.project_reference] : []));
    coverageByKind[2]!.values.push(...providerScopes.map((scope) => scope.region_reference));
  }
  for (const coverage of coverageByKind) {
    if (new Set(coverage.values).size !== coverage.values.length) {
      return fail('provider-specific scope references must be unique across provider attestations');
    }
  }
  const usedReferences = new Set<string>();
  const providerAttestations = evidenceBundles
    .slice()
    .sort((left, right) => left.provider_reference.localeCompare(right.provider_reference))
    .map((bundle) => validateBundle(capture, bundle, context, now, usedReferences));
  return {
    schema: EXTERNAL_INVENTORY_PROVIDER_ATTESTATION_PACKAGE_SCHEMA,
    status: 'ALL_PROVIDER_EVIDENCE_READY_UNSIGNED',
    tenant_id: capture.tenant_id,
    category_code: capture.category_code,
    manifest_id: capture.manifest_id,
    generated_at: capture.generated_at,
    source_collection_run_references: context.sourceRuns,
    provider_attestations: providerAttestations,
    attestation_signatures_present: false,
    manifest_eligible: false,
    erasure_accepted: false,
    deletion_authorized: false,
  };
}
