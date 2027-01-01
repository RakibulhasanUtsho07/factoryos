import { ServiceUnavailableException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  canonicalizeExternalStoreInventorySourceReceipt,
  digestExternalStoreInventoryScope,
  EXTERNAL_STORE_INVENTORY_MANIFEST_SCHEMA,
  REQUIRED_EXTERNAL_INVENTORY_SOURCE_KINDS,
  validateExternalStoreInventoryManifest,
  verifyExternalStoreInventorySourceArtifacts,
} from './external-store-inventory-manifest';
import {
  canonicalizeExternalInventoryProviderScopeAttestation,
  digestExternalInventoryProviderScope,
  verifyExternalInventoryProviderScopeArtifacts,
  EXTERNAL_INVENTORY_PROVIDER_AUDIT_SCHEMA,
  EXTERNAL_INVENTORY_PROVIDER_IDENTITY_SCHEMA,
  EXTERNAL_INVENTORY_PROVIDER_SCOPE_ATTESTATION_SCHEMA,
  EXTERNAL_INVENTORY_READ_ONLY_PERMISSION_SCHEMA,
  EXTERNAL_INVENTORY_SCOPE_ENUMERATION_SCHEMA,
} from './external-store-inventory-provider-scope-attestation';

const tenant = '16000000-0000-4000-8000-000000000001';
const manifestId = '17000000-0000-4000-8000-000000000001';
const scope = {
  provider_references: ['provider.aws-account-001'],
  account_references: ['account.001'],
  project_references: ['project.factoryos'],
  region_references: ['region.ap-southeast-1'],
};
const priorSourceTrust = process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON;
const priorScopeTrust = process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON;
const scopeKeyPair = generateKeyPairSync('ed25519');
const scopeKeyId = 'scope-attester.aws-test';
const scopeOwner = 'owner.scope-attester.aws-test';
const scopeArtifactBytes = new Map<string, Buffer>();
const collectorKeys = new Map(REQUIRED_EXTERNAL_INVENTORY_SOURCE_KINDS.map((sourceKind) => {
  const pair = generateKeyPairSync('ed25519');
  return [sourceKind, {
    keyId: 'collector.' + sourceKind.toLowerCase(),
    ownerReference: 'owner.collector.' + sourceKind.toLowerCase(),
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
  }] as const;
}));
const trustedSourceKeys = JSON.stringify([...collectorKeys.entries()].map(([sourceKind, key]) => ({
  keyId: key.keyId,
  ownerReference: key.ownerReference,
  sourceKinds: [sourceKind],
  publicKeyPem: key.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
})));
const scopeTrustJson = JSON.stringify([{
  keyId: scopeKeyId,
  ownerReference: scopeOwner,
  providerReferences: [...scope.provider_references],
  publicKeyPem: scopeKeyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
}]);
process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON = trustedSourceKeys;
process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON = scopeTrustJson;
afterAll(() => {
  if (priorSourceTrust === undefined) delete process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON;
  else process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON = priorSourceTrust;
  if (priorScopeTrust === undefined) delete process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON;
  else process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON = priorScopeTrust;
});

interface InventoryManifestFixture {
  schema: string;
  tenant_id: string;
  category_code: string;
  generated_at: string;
  scope: typeof scope;
  scope_sha256: string;
  inventory_complete: boolean;
  unclassified_store_count: number;
  discovered_store_kinds: string[];
  manifest_id: string;
  provider_scope_attestations: Array<Record<string, unknown>>;
  sources: Array<{
    source_kind: string;
    source_reference: string;
    collection_run_reference: string;
    status: string;
    pagination_exhausted: boolean;
    pages_fetched: number;
    item_count: number;
    result_sha256: string;
    result_artifact_reference: string;
    result_artifact_size_bytes: number;
    query_sha256: string;
    pagination_proof_reference: string;
    pagination_proof_sha256: string;
    pagination_proof_size_bytes: number;
    scope_sha256: string;
    started_at: string;
    completed_at: string;
    attestation_key_id: string;
    attestation_owner_reference: string;
    attestation_signature: string;
  }>;
}

function providerScopeAttestationFixture(base: InventoryManifestFixture) {
  const now = base.generated_at;
  const providerReference = base.scope.provider_references[0]!;
  const principalReference = 'principal.aws.inventory-reader';
  const principalType = 'IAM_ROLE';
  const sessionReference = 'session.inventory-ci-run';
  const accounts = [...base.scope.account_references].sort();
  const projects = [...base.scope.project_references].sort();
  const regions = [...base.scope.region_references].sort();
  const providerScopeSha = digestExternalInventoryProviderScope({
    provider_reference: providerReference,
    account_references: accounts,
    project_references: projects,
    region_references: regions,
  });
  const sourceRuns = base.sources.map((source) => source.collection_run_reference).sort();
  const identity = Buffer.from(JSON.stringify({
    schema: EXTERNAL_INVENTORY_PROVIDER_IDENTITY_SCHEMA,
    provider_reference: providerReference,
    principal_reference: principalReference,
    principal_type: principalType,
    session_reference: sessionReference,
    identity_verified: true,
    provider_request_reference: 'provider.request.identity-check',
    observed_at: now,
  }), 'utf8');
  const permissions = Buffer.from(JSON.stringify({
    schema: EXTERNAL_INVENTORY_READ_ONLY_PERMISSION_SCHEMA,
    provider_reference: providerReference,
    principal_reference: principalReference,
    evaluator_reference: scopeOwner,
    evaluated_scope_sha256: providerScopeSha,
    evaluation_complete: true,
    decision: 'READ_ONLY',
    effective_read_action_count: 8,
    effective_write_actions: [],
    wildcard_write_grants: [],
    unresolved_permission_edges: [],
    policy_snapshot_sha256: createHash('sha256').update('synthetic-policy-snapshot').digest('hex'),
    evaluated_at: now,
  }), 'utf8');
  const enumeration = Buffer.from(JSON.stringify({
    schema: EXTERNAL_INVENTORY_SCOPE_ENUMERATION_SCHEMA,
    provider_reference: providerReference,
    enumeration_complete: true,
    pagination_exhausted: true,
    pages_fetched: 1,
    account_references: accounts,
    project_references: projects,
    region_references: regions,
    resource_count: accounts.length + projects.length + regions.length,
    enumerator_reference: 'provider.enumerator.aws-test',
    observed_at: now,
  }), 'utf8');
  const audit = Buffer.from(JSON.stringify({
    schema: EXTERNAL_INVENTORY_PROVIDER_AUDIT_SCHEMA,
    provider_reference: providerReference,
    principal_reference: principalReference,
    audit_coverage_complete: true,
    audit_source_reference: 'provider.audit-stream.aws-test',
    coverage_start_utc: new Date(Date.parse(now) - 60_000).toISOString(),
    coverage_end_utc: now,
    events: base.sources.map((source) => ({
      collection_run_reference: source.collection_run_reference,
      request_reference: 'provider.request.' + source.source_kind.toLowerCase(),
      operation: 'LIST',
    })),
    event_count: base.sources.length,
    write_event_count: 0,
  }), 'utf8');
  const artifacts = [
    ['identity', 'artifact.provider-identity.aws-test', identity],
    ['permission', 'artifact.provider-permissions.aws-test', permissions],
    ['enumeration', 'artifact.provider-enumeration.aws-test', enumeration],
    ['audit', 'artifact.provider-audit.aws-test', audit],
  ] as const;
  for (const [, reference, bytes] of artifacts) scopeArtifactBytes.set(reference, bytes);
  const attestation = {
    schema: EXTERNAL_INVENTORY_PROVIDER_SCOPE_ATTESTATION_SCHEMA,
    provider_reference: providerReference,
    principal_reference: principalReference,
    principal_type: principalType,
    session_reference: sessionReference,
    account_references: accounts,
    project_references: projects,
    region_references: regions,
    provider_scope_sha256: providerScopeSha,
    identity_artifact_reference: artifacts[0][1],
    identity_artifact_sha256: createHash('sha256').update(identity).digest('hex'),
    identity_artifact_size_bytes: identity.length,
    permission_artifact_reference: artifacts[1][1],
    permission_artifact_sha256: createHash('sha256').update(permissions).digest('hex'),
    permission_artifact_size_bytes: permissions.length,
    enumeration_artifact_reference: artifacts[2][1],
    enumeration_artifact_sha256: createHash('sha256').update(enumeration).digest('hex'),
    enumeration_artifact_size_bytes: enumeration.length,
    audit_artifact_reference: artifacts[3][1],
    audit_artifact_sha256: createHash('sha256').update(audit).digest('hex'),
    audit_artifact_size_bytes: audit.length,
    source_collection_run_references: sourceRuns,
    attested_at: now,
    attestation_key_id: scopeKeyId,
    attestation_owner_reference: scopeOwner,
    attestation_signature: '',
  };
  const claims = Buffer.from(canonicalizeExternalInventoryProviderScopeAttestation(attestation, {
    tenantId: base.tenant_id, categoryCode: base.category_code, manifestId: base.manifest_id,
    scopeSha256: base.scope_sha256,
  }), 'utf8');
  attestation.attestation_signature = sign(null, claims, scopeKeyPair.privateKey).toString('base64url');
  return attestation;
}

function manifest(overrides: Partial<InventoryManifestFixture> = {}): InventoryManifestFixture {
  const now = new Date().toISOString();
  const scopeSha256 = digestExternalStoreInventoryScope(scope);
  const base: InventoryManifestFixture = {
    schema: EXTERNAL_STORE_INVENTORY_MANIFEST_SCHEMA,
    manifest_id: manifestId,
    tenant_id: tenant,
    category_code: 'BUSINESS_DATA',
    generated_at: now,
    scope,
    scope_sha256: scopeSha256,
    inventory_complete: true,
    unclassified_store_count: 0,
    discovered_store_kinds: ['OBJECT_STORAGE', 'CACHE', 'BACKUP'],
    provider_scope_attestations: [],
    sources: REQUIRED_EXTERNAL_INVENTORY_SOURCE_KINDS.map((sourceKind) => ({
      source_kind: sourceKind,
      source_reference: 'discovery.' + sourceKind.toLowerCase(),
      collection_run_reference: 'collector-run.' + sourceKind.toLowerCase(),
      status: 'COMPLETE',
      pagination_exhausted: true,
      pages_fetched: 1,
      item_count: 0,
      result_sha256: createHash('sha256').update(sourceKind).digest('hex'),
      result_artifact_reference: 'artifact.inventory.' + sourceKind.toLowerCase(),
      result_artifact_size_bytes: Buffer.byteLength(sourceKind, 'utf8'),
      query_sha256: createHash('sha256').update('query:' + sourceKind).digest('hex'),
      pagination_proof_reference: 'artifact.pagination.' + sourceKind.toLowerCase(),
      pagination_proof_sha256: '',
      pagination_proof_size_bytes: 0,
      scope_sha256: scopeSha256,
      started_at: now,
      completed_at: now,
      attestation_key_id: collectorKeys.get(sourceKind)!.keyId,
      attestation_owner_reference: collectorKeys.get(sourceKind)!.ownerReference,
      attestation_signature: '',
    })).map((source) => {
      const resultBytes = Buffer.from(source.source_kind, 'utf8');
      const proofBytes = Buffer.from(JSON.stringify({
        schema: 'factoryos.external-store-inventory-pagination-proof/v1',
        tenant_id: tenant,
        category_code: 'BUSINESS_DATA',
        manifest_id: manifestId,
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
        pages: [{
          page_number: 1,
          request_cursor_sha256: createHash('sha256')
            .update('factoryos.external-store-inventory.pagination.initial-cursor.v1').digest('hex'),
          next_cursor_sha256: null,
          response_offset_bytes: 0,
          response_size_bytes: resultBytes.length,
          response_sha256: createHash('sha256').update(resultBytes).digest('hex'),
          item_count: source.item_count,
        }],
      }), 'utf8');
      source.pagination_proof_sha256 = createHash('sha256').update(proofBytes).digest('hex');
      source.pagination_proof_size_bytes = proofBytes.length;
      const key = collectorKeys.get(source.source_kind as typeof REQUIRED_EXTERNAL_INVENTORY_SOURCE_KINDS[number])!;
      const message = Buffer.from(canonicalizeExternalStoreInventorySourceReceipt(source, {
        tenantId: tenant, categoryCode: 'BUSINESS_DATA', manifestId,
      }), 'utf8');
      source.attestation_signature = sign(null, message, key.privateKey).toString('base64url');
      return source;
    }),
  };
  const final: InventoryManifestFixture = { ...base, ...overrides };
  final.provider_scope_attestations = [providerScopeAttestationFixture(final)];
  return final;
}

describe('external-store inventory manifest', () => {
  it('accepts a complete, scope-bound discovery pack for the exact tenant and category', () => {
    const bytes = Buffer.from(JSON.stringify(manifest()), 'utf8');
    expect(() => validateExternalStoreInventoryManifest(bytes, tenant, 'BUSINESS_DATA')).not.toThrow();
  });

  it('requires a deployment-configured source receipt trust store without duplicate key aliases', () => {
    const bytes = Buffer.from(JSON.stringify(manifest()), 'utf8');
    expect(() => validateExternalStoreInventoryManifest(bytes, tenant, 'BUSINESS_DATA', Date.now(), '[]'))
      .toThrow(ServiceUnavailableException);
    expect(() => validateExternalStoreInventoryManifest(bytes, tenant, 'BUSINESS_DATA', Date.now(), ''))
      .toThrow(ServiceUnavailableException);
    const duplicateAlias = JSON.parse(trustedSourceKeys);
    duplicateAlias.push({
      ...duplicateAlias[0],
      keyId: 'collector.alias',
      ownerReference: 'owner.collector.alias',
    });
    expect(() => validateExternalStoreInventoryManifest(
      bytes, tenant, 'BUSINESS_DATA', Date.now(), JSON.stringify(duplicateAlias),
    )).toThrow(/duplicate public key/);
  });

  it('rejects collector receipts older than 24 hours before manifest generation', () => {
    const base = manifest();
    const staleSources = base.sources.map((source, index) => index === 0
      ? {
        ...source,
        started_at: new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString(),
        completed_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
      } : source);
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify({ ...base, sources: staleSources })), tenant, 'BUSINESS_DATA',
    )).toThrow(/within 24 hours before manifest generation/);
  });

  it('rejects source receipt tampering and replay into another manifest ID', () => {
    const base = manifest();
    const tamperedSources = base.sources.map((source, index) => index === 0
      ? { ...source, result_sha256: 'f'.repeat(64) } : source);
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify({ ...base, sources: tamperedSources })), tenant, 'BUSINESS_DATA',
    )).toThrow(/signature does not match/);
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify({ ...base, manifest_id: '17000000-0000-4000-8000-000000000002' })),
      tenant, 'BUSINESS_DATA',
    )).toThrow(/signature does not match/);
  });

  it('rejects a trusted collector key outside its approved discovery source kinds', () => {
    const base = manifest();
    const other = base.sources[1]!;
    const sourceRows = base.sources.map((source, index) => index === 0
      ? {
        ...source,
        attestation_key_id: other.attestation_key_id,
        attestation_owner_reference: other.attestation_owner_reference,
        attestation_signature: other.attestation_signature,
      } : source);
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify({ ...base, sources: sourceRows })), tenant, 'BUSINESS_DATA',
    )).toThrow(/signer is not trusted for TENANT_SCOPE_CATALOG/);
  });

  it('rejects a tenant or category mismatch', () => {
    const bytes = Buffer.from(JSON.stringify(manifest()), 'utf8');
    expect(() => validateExternalStoreInventoryManifest(bytes, '26000000-0000-4000-8000-000000000001', 'BUSINESS_DATA'))
      .toThrow(/tenant does not match/);
    expect(() => validateExternalStoreInventoryManifest(bytes, tenant, 'AUDIT_LOG'))
      .toThrow(/category does not match/);
  });

  it('rejects missing discovery sources, incomplete pagination and duplicate sources', () => {
    const base = manifest();
    const missing = { ...base, sources: base.sources.slice(1) };
    expect(() => validateExternalStoreInventoryManifest(Buffer.from(JSON.stringify(missing)), tenant, 'BUSINESS_DATA'))
      .toThrow(/required discovery source set/);
    const partial = manifest({
      sources: base.sources.map((source, index) => index === 0
        ? { ...source, pagination_exhausted: false } : source),
    });
    expect(() => validateExternalStoreInventoryManifest(Buffer.from(JSON.stringify(partial)), tenant, 'BUSINESS_DATA'))
      .toThrow(/pagination exhausted/);
    const duplicate = manifest({
      sources: base.sources.map((source, index) => index === 1
        ? { ...source, source_kind: base.sources[0].source_kind } : source),
    });
    expect(() => validateExternalStoreInventoryManifest(Buffer.from(JSON.stringify(duplicate)), tenant, 'BUSINESS_DATA'))
      .toThrow(/duplicate or unsupported/);
  });

  it('rejects stale evidence, an unclassified store and non-catalogued store kinds', () => {
    const stale = manifest({ generated_at: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString() });
    expect(() => validateExternalStoreInventoryManifest(Buffer.from(JSON.stringify(stale)), tenant, 'BUSINESS_DATA'))
      .toThrow(/no more than 30 days old/);
    const unclassified = manifest({ unclassified_store_count: 1 });
    expect(() => validateExternalStoreInventoryManifest(Buffer.from(JSON.stringify(unclassified)), tenant, 'BUSINESS_DATA'))
      .toThrow(/unknown or unclassified/);
    const unknownKind = manifest({ discovered_store_kinds: ['OBJECT_STORAGE', 'NEW_UNKNOWN_STORE'] });
    expect(() => validateExternalStoreInventoryManifest(Buffer.from(JSON.stringify(unknownKind)), tenant, 'BUSINESS_DATA'))
      .toThrow(/catalogued external store kinds/);
  });

  it('requires unique, bounded opaque result artifact references and exact byte counts', () => {
    const base = manifest();
    const duplicate = manifest({
      sources: base.sources.map((source, index) => index === 1
        ? { ...source, result_artifact_reference: base.sources[0]!.result_artifact_reference } : source),
    });
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(duplicate)), tenant, 'BUSINESS_DATA',
    )).toThrow(/unique result artifact reference/);

    const invalid = manifest({
      sources: base.sources.map((source, index) => index === 0
        ? { ...source, result_artifact_reference: '../outside' } : source),
    });
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(invalid)), tenant, 'BUSINESS_DATA',
    )).toThrow(/opaque single-component artifact ID/);

    const oversized = manifest({
      sources: base.sources.map((source, index) => index === 0
        ? { ...source, result_artifact_size_bytes: 16 * 1024 * 1024 + 1 } : source),
    });
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(oversized)), tenant, 'BUSINESS_DATA',
    )).toThrow(/no greater than 16 MiB/);

    const missing = manifest({
      sources: base.sources.map((source, index) => index === 0
        ? { ...source, result_artifact_size_bytes: undefined as never } : source),
    });
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(missing)), tenant, 'BUSINESS_DATA',
    )).toThrow(/positive size no greater than 16 MiB/);
  });

  it('rejects cross-kind artifact aliases and source page counts beyond the proof limit', () => {
    const base = manifest();
    const crossKindAlias = manifest({
      sources: base.sources.map((source, index) => index === 0
        ? { ...source, pagination_proof_reference: source.result_artifact_reference } : source),
    });
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(crossKindAlias)), tenant, 'BUSINESS_DATA',
    )).toThrow(/unique opaque pagination proof artifact reference/);

    const duplicateProof = manifest({
      sources: base.sources.map((source, index) => index === 1
        ? { ...source, pagination_proof_reference: base.sources[0]!.pagination_proof_reference } : source),
    });
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(duplicateProof)), tenant, 'BUSINESS_DATA',
    )).toThrow(/unique opaque pagination proof artifact reference/);

    const overBudget = manifest({
      sources: base.sources.map((source, index) => index === 0
        ? { ...source, pages_fetched: 10_001 } : source),
    });
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(overBudget)), tenant, 'BUSINESS_DATA',
    )).toThrow(/10,000-page proof limit/);
  });

  it('requires one separately trusted provider-scope attestation per provider', () => {
    const base = manifest();
    const missing = { ...base, provider_scope_attestations: [] };
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(missing)), tenant, 'BUSINESS_DATA',
    )).toThrow(/exactly one independent provider-scope attestation/);

    const prior = process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON;
    try {
      process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON = '[]';
      expect(() => validateExternalStoreInventoryManifest(
        Buffer.from(JSON.stringify(base)), tenant, 'BUSINESS_DATA',
      )).toThrow(ServiceUnavailableException);
    } finally {
      if (prior === undefined) delete process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON;
      else process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON = prior;
    }
  });

  it('rejects provider-scope attesters that reuse a collector key or are trusted for another provider', () => {
    const base = manifest();
    const prior = process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON;
    try {
      process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON = JSON.stringify([{
        keyId: 'scope.alias.collector',
        ownerReference: 'owner.scope.alias',
        providerReferences: ['provider.aws-account-001'],
        publicKeyPem: collectorKeys.get(REQUIRED_EXTERNAL_INVENTORY_SOURCE_KINDS[0])!.publicKey
          .export({ type: 'spki', format: 'pem' }).toString(),
      }]);
      expect(() => validateExternalStoreInventoryManifest(
        Buffer.from(JSON.stringify(base)), tenant, 'BUSINESS_DATA',
      )).toThrow(/keys distinct from source collectors/);

      process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON = JSON.stringify([{
        keyId: 'scope.wrong-provider',
        ownerReference: scopeOwner,
        providerReferences: ['provider.other'],
        publicKeyPem: scopeKeyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      }]);
      expect(() => validateExternalStoreInventoryManifest(
        Buffer.from(JSON.stringify(base)), tenant, 'BUSINESS_DATA',
      )).toThrow(/not independently trusted for/);
    } finally {
      if (prior === undefined) delete process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON;
      else process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON = prior;
    }
  });

  it('rejects unknown provider-scope fields that could smuggle credentials or session tokens', () => {
    const base = manifest();
    const smuggled = {
      ...base,
      provider_scope_attestations: base.provider_scope_attestations.map((attestation) => ({
        ...attestation,
        raw_session_token: 'must-never-be-persisted',
      })),
    };
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(smuggled)), tenant, 'BUSINESS_DATA',
    )).toThrow(/provider credentials and opaque session tokens are not permitted/);
  });

  it('rejects provider-scope claim tampering and incomplete account/project/region coverage', () => {
    const base = manifest();
    const tampered = {
      ...base,
      provider_scope_attestations: base.provider_scope_attestations.map((attestation) => ({
        ...attestation,
        principal_reference: 'principal.changed.after-signing',
      })),
    };
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(tampered)), tenant, 'BUSINESS_DATA',
    )).toThrow(/signature does not match its claims/);

    const incompleteAttestation = {
      ...base.provider_scope_attestations![0]!,
      region_references: [],
      provider_scope_sha256: digestExternalInventoryProviderScope({
        provider_reference: scope.provider_references[0]!,
        account_references: scope.account_references,
        project_references: scope.project_references,
        region_references: [],
      }),
      attestation_signature: '',
    };
    incompleteAttestation.attestation_signature = sign(null, Buffer.from(canonicalizeExternalInventoryProviderScopeAttestation(
      incompleteAttestation as never,
      { tenantId: tenant, categoryCode: 'BUSINESS_DATA', manifestId, scopeSha256: base.scope_sha256 },
    ), 'utf8'), scopeKeyPair.privateKey).toString('base64url');
    const incomplete = { ...base, provider_scope_attestations: [incompleteAttestation] };
    expect(() => validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(incomplete)), tenant, 'BUSINESS_DATA',
    )).toThrow(/do not cover the complete declared account\/project\/region scope/);
  });

  it('independently reads every source result artifact and matches digest and byte count', async () => {
    const validated = validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(manifest())), tenant, 'BUSINESS_DATA',
    );
    const seen: string[] = [];
    const reader = {
      readVerifiedArtifact: jest.fn(async (reference: string) => {
        seen.push(reference);
        const source = validated.sources.find((item) => item.result_artifact_reference === reference
          || item.pagination_proof_reference === reference);
        let bytes: Buffer | undefined;
        if (source) {
          const resultBytes = Buffer.from(source.source_kind, 'utf8');
          const proofBytes = Buffer.from(JSON.stringify({
            schema: 'factoryos.external-store-inventory-pagination-proof/v1',
            tenant_id: tenant,
            category_code: 'BUSINESS_DATA',
            manifest_id: manifestId,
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
            pages: [{
              page_number: 1,
              request_cursor_sha256: createHash('sha256')
                .update('factoryos.external-store-inventory.pagination.initial-cursor.v1').digest('hex'),
              next_cursor_sha256: null,
              response_offset_bytes: 0,
              response_size_bytes: resultBytes.length,
              response_sha256: createHash('sha256').update(resultBytes).digest('hex'),
              item_count: source.item_count,
            }],
          }), 'utf8');
          bytes = reference === source.result_artifact_reference ? resultBytes : proofBytes;
        } else {
          bytes = scopeArtifactBytes.get(reference);
        }
        if (!bytes) throw new Error('Unexpected artifact reference: ' + reference);
        return {
          reference,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          sizeBytes: bytes.length,
          bytes,
        };
      }),
    };
    await expect(verifyExternalStoreInventorySourceArtifacts(validated, reader, 'outer-inventory-manifest'))
      .resolves.toBeUndefined();
    expect(reader.readVerifiedArtifact).toHaveBeenCalledTimes(REQUIRED_EXTERNAL_INVENTORY_SOURCE_KINDS.length * 2 + 4);
    expect(new Set(seen).size).toBe(REQUIRED_EXTERNAL_INVENTORY_SOURCE_KINDS.length * 2 + 4);
  });

  it('rejects provider permission artifact byte changes during independent read-back', async () => {
    const validated = validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(manifest())), tenant, 'BUSINESS_DATA',
    );
    const attestation = validated.provider_scope_attestations[0]!;
    const reference = attestation.permission_artifact_reference;
    const original = scopeArtifactBytes.get(reference)!;
    try {
      const tampered = Buffer.from(JSON.stringify({
        ...JSON.parse(original.toString('utf8')),
        effective_write_actions: ['s3:PutObject'],
      }), 'utf8');
      scopeArtifactBytes.set(reference, tampered);
      const sourceReferences = new Set(validated.sources.flatMap((source) => [
        source.result_artifact_reference, source.pagination_proof_reference,
      ]));
      const reader = {
        readVerifiedArtifact: jest.fn(async (artifactReference: string) => {
          const bytes = scopeArtifactBytes.get(artifactReference);
          if (!bytes) throw new Error('Unexpected provider evidence artifact: ' + artifactReference);
          return {
            reference: artifactReference,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            sizeBytes: bytes.length,
            bytes,
          };
        }),
      };
      await expect(verifyExternalInventoryProviderScopeArtifacts(
        validated.provider_scope_attestations, validated, reader, sourceReferences, 'outer-inventory-manifest',
      )).rejects.toThrow(/provider identity artifact read-back does not match|read-only permissions artifact read-back does not match/);
      expect(reader.readVerifiedArtifact).toHaveBeenCalledTimes(2);
    } finally {
      scopeArtifactBytes.set(reference, original);
    }
  });

  it('rejects changed source bytes, wrong byte counts and manifest self-reference during read-back', async () => {
    const validated = validateExternalStoreInventoryManifest(
      Buffer.from(JSON.stringify(manifest())), tenant, 'BUSINESS_DATA',
    );
    const first = validated.sources[0]!;
    const wrongDigestReader = {
      readVerifiedArtifact: jest.fn(async (reference: string) => {
        const bytes = Buffer.from(first.source_kind, 'utf8');
        return { reference, sha256: 'f'.repeat(64), sizeBytes: bytes.length, bytes };
      }),
    };
    await expect(verifyExternalStoreInventorySourceArtifacts(validated, wrongDigestReader, 'outer-manifest'))
      .rejects.toThrow(/does not match the signed digest and byte count/);

    const wrongSizeReader = {
      readVerifiedArtifact: jest.fn(async (reference: string) => {
        const bytes = Buffer.from(first.source_kind, 'utf8');
        return {
          reference, sha256: createHash('sha256').update(bytes).digest('hex'),
          sizeBytes: bytes.length + 1, bytes,
        };
      }),
    };
    await expect(verifyExternalStoreInventorySourceArtifacts(validated, wrongSizeReader, 'outer-manifest'))
      .rejects.toThrow(/does not match the signed digest and byte count/);

    await expect(verifyExternalStoreInventorySourceArtifacts(
      validated,
      { readVerifiedArtifact: jest.fn(async (reference: string) => {
        const bytes = Buffer.from(first.source_kind, 'utf8');
        return { reference, sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length, bytes };
      }) },
      first.result_artifact_reference,
    )).rejects.toThrow(/distinct from the inventory manifest/);
  });

  it('rejects source results that are not bound to the declared complete scope', () => {
    const base = manifest();
    const sourceRows = base.sources.map((source, index) => index === 0
      ? { ...source, scope_sha256: 'f'.repeat(64) } : source);
    const mismatch = manifest({ sources: sourceRows });
    expect(() => validateExternalStoreInventoryManifest(Buffer.from(JSON.stringify(mismatch)), tenant, 'BUSINESS_DATA'))
      .toThrow(/bind to the complete inventory scope/);
  });
});
