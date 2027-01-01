import { createHash } from 'node:crypto';
import {
  EXTERNAL_STORE_INVENTORY_PROVIDER_CAPTURE_SCHEMA,
  EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS,
  type ExternalStoreInventoryProviderCapture,
  type ExternalStoreInventoryProviderSourceCapture,
} from './external-store-inventory-provider-evidence';
import {
  EXTERNAL_INVENTORY_PROVIDER_AUDIT_SCHEMA,
  EXTERNAL_INVENTORY_PROVIDER_IDENTITY_SCHEMA,
  EXTERNAL_INVENTORY_READ_ONLY_PERMISSION_SCHEMA,
  EXTERNAL_INVENTORY_SCOPE_ENUMERATION_SCHEMA,
  digestExternalInventoryProviderScope,
} from './external-store-inventory-provider-scope-attestation';
import { externalInventoryInitialCursorDigest } from './external-store-inventory-pagination-proof';
import { digestExternalStoreInventoryScope } from './external-store-inventory-manifest';
import {
  buildExternalInventoryProviderAttestationPackage,
  type ExternalInventoryProviderScopeEvidenceBundle,
} from './external-store-inventory-provider-attestation-bridge';

const tenantId = '7a6f8e10-4d99-4e2d-9f68-123456789abc';
const manifestId = 'a15b2c5d-9b87-4a51-b9fd-66a2bcd3e444';
const generatedAt = '2027-01-01T12:00:00.000Z';
const collectorPrincipal = 'principal.aws.inventory-reader';
const attesterKeyId = 'scope-attester.provider.aws.v1';
const attesterOwner = 'owner.scope-attester.provider.aws';
const sourceKinds = [...EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS];

function hash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value) ?? 'null';
  if (typeof value === 'number') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const record = value as Record<string, unknown>;
  return '{' + Object.keys(record).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(record[key])).join(',') + '}';
}

function scopeKey(scope: { provider_reference: string; account_reference: string; project_reference: string | null; region_reference: string }): string {
  return [scope.provider_reference, scope.account_reference, scope.project_reference ?? '', scope.region_reference].join('\u0000');
}

function captureFixture(): ExternalStoreInventoryProviderCapture {
  const providerScopes = [
    {
      provider_reference: 'provider.aws',
      account_reference: 'account.aws.production',
      project_reference: 'project.factoryos',
      region_reference: 'region.ap-southeast-1',
    },
    {
      provider_reference: 'provider.aws',
      account_reference: 'account.aws.reporting',
      project_reference: null,
      region_reference: 'region.ap-southeast-2',
    },
  ].sort((left, right) => scopeKey(left).localeCompare(scopeKey(right)));
  const scope = {
    provider_references: ['provider.aws'],
    account_references: ['account.aws.production', 'account.aws.reporting'],
    project_references: ['project.factoryos'],
    region_references: ['region.ap-southeast-1', 'region.ap-southeast-2'],
  };
  const scopeSha = digestExternalStoreInventoryScope(scope);
  const providerScopeSha = hash(Buffer.from(canonicalJson(providerScopes), 'utf8'));
  const sources: ExternalStoreInventoryProviderSourceCapture[] = sourceKinds.map((kind, index) => {
    const resultBytes = Buffer.from(JSON.stringify({ source_kind: kind, records: [] }) + '\n', 'utf8');
    const run = 'run.external-inventory.' + String(index + 1);
    const started = '2027-01-01T11:45:00.000Z';
    const completed = '2027-01-01T11:55:00.000Z';
    const responseDigest = hash(resultBytes);
    const proofBytes = Buffer.from(JSON.stringify({
      schema: 'factoryos.external-store-inventory-pagination-proof/v1',
      tenant_id: tenantId,
      category_code: 'BUSINESS_DATA',
      manifest_id: manifestId,
      source_kind: kind,
      source_reference: 'source.' + kind.toLowerCase(),
      collection_run_reference: run,
      scope_sha256: scopeSha,
      query_sha256: 'a'.repeat(64),
      result_artifact_reference: 'artifact.result.' + index,
      result_sha256: responseDigest,
      result_size_bytes: resultBytes.length,
      pagination_exhausted: true,
      total_pages: 1,
      total_items: 0,
      pages: [{
        page_number: 1,
        request_cursor_sha256: externalInventoryInitialCursorDigest(),
        next_cursor_sha256: null,
        response_offset_bytes: 0,
        response_size_bytes: resultBytes.length,
        response_sha256: responseDigest,
        item_count: 0,
      }],
    }) + '\n', 'utf8');
    const receipt = {
      tenant_id: tenantId,
      category_code: 'BUSINESS_DATA',
      manifest_id: manifestId,
      source_kind: kind,
      source_reference: 'source.' + kind.toLowerCase(),
      collection_run_reference: run,
      status: 'COMPLETE' as const,
      pagination_exhausted: true as const,
      pages_fetched: 1,
      item_count: 0,
      result_sha256: responseDigest,
      result_artifact_reference: 'artifact.result.' + index,
      result_artifact_size_bytes: resultBytes.length,
      query_sha256: 'a'.repeat(64),
      pagination_proof_reference: 'artifact.proof.' + index,
      pagination_proof_sha256: hash(proofBytes),
      pagination_proof_size_bytes: proofBytes.length,
      scope_sha256: scopeSha,
      started_at: started,
      completed_at: completed,
      attestation_key_id: 'collector.external-inventory.v1',
      attestation_owner_reference: 'owner.collector.external-inventory',
    };
    return {
      source_kind: kind,
      source_reference: receipt.source_reference,
      collection_run_reference: run,
      status: 'COMPLETE_UNATTESTED',
      pages_fetched: 1,
      item_count: 0,
      query_sha256: receipt.query_sha256,
      result_sha256: receipt.result_sha256,
      result_artifact_reference: receipt.result_artifact_reference,
      result_artifact_size_bytes: resultBytes.length,
      pagination_proof_reference: receipt.pagination_proof_reference,
      pagination_proof_sha256: receipt.pagination_proof_sha256,
      pagination_proof_size_bytes: proofBytes.length,
      scope_sha256: scopeSha,
      started_at: started,
      completed_at: completed,
      audit_references: ['provider.audit.' + index],
      unsigned_source_receipt: receipt,
      result_artifact_bytes: resultBytes,
      pagination_proof_bytes: proofBytes,
    };
  });
  return {
    schema: EXTERNAL_STORE_INVENTORY_PROVIDER_CAPTURE_SCHEMA,
    status: 'ENUMERATION_COMPLETE_UNATTESTED',
    tenant_id: tenantId,
    category_code: 'BUSINESS_DATA',
    manifest_id: manifestId,
    collection_run_reference: 'run.external-inventory.aggregate',
    generated_at: generatedAt,
    collector_principal_reference: collectorPrincipal,
    read_only_policy_sha256: 'b'.repeat(64),
    provider_policy_audit_reference: 'provider.audit.policy',
    scope_discovery_reference: 'provider.discovery.scope',
    discovery_audit_reference: 'provider.audit.scope-discovery',
    scope,
    scope_sha256: scopeSha,
    provider_scope_sha256: providerScopeSha,
    provider_scopes: providerScopes,
    scope_discovery_pages_fetched: 2,
    source_captures: sources,
    provider_native_inventory_complete: false,
    source_receipts_signable: false,
    manifest_eligible: false,
    destructive_action_permitted: false,
  };
}

function cloneBundles(value: ExternalInventoryProviderScopeEvidenceBundle[]): ExternalInventoryProviderScopeEvidenceBundle[] {
  return value.map((bundle) => ({
    ...bundle,
    identity: { ...bundle.identity, bytes: Buffer.from(bundle.identity.bytes) },
    permission: { ...bundle.permission, bytes: Buffer.from(bundle.permission.bytes) },
    enumeration: { ...bundle.enumeration, bytes: Buffer.from(bundle.enumeration.bytes) },
    audit: { ...bundle.audit, bytes: Buffer.from(bundle.audit.bytes) },
  }));
}

function cloneCapture(value: ExternalStoreInventoryProviderCapture): ExternalStoreInventoryProviderCapture {
  return {
    ...value,
    scope: {
      provider_references: [...value.scope.provider_references],
      account_references: [...value.scope.account_references],
      project_references: [...value.scope.project_references],
      region_references: [...value.scope.region_references],
    },
    provider_scopes: value.provider_scopes.map((scope) => ({ ...scope })),
    source_captures: value.source_captures.map((source) => ({
      ...source,
      unsigned_source_receipt: { ...source.unsigned_source_receipt },
      audit_references: [...source.audit_references],
      result_artifact_bytes: Buffer.from(source.result_artifact_bytes),
      pagination_proof_bytes: Buffer.from(source.pagination_proof_bytes),
    })),
  };
}

function evidenceBundles(capture: ExternalStoreInventoryProviderCapture): ExternalInventoryProviderScopeEvidenceBundle[] {
  const starts = capture.source_captures.map((source) => Date.parse(source.started_at));
  const ends = capture.source_captures.map((source) => Date.parse(source.completed_at));
  const sourceRuns = capture.source_captures.map((source) => source.collection_run_reference).sort();
  const providerDigest = digestExternalInventoryProviderScope({
    provider_reference: 'provider.aws',
    account_references: ['account.aws.production', 'account.aws.reporting'],
    project_references: ['project.factoryos'],
    region_references: ['region.ap-southeast-1', 'region.ap-southeast-2'],
  });
  const make = (value: unknown) => Buffer.from(JSON.stringify(value) + '\n', 'utf8');
  const makeEvents = () => sourceRuns.map((run, index) => ({
    collection_run_reference: run,
    request_reference: 'provider.request.' + index,
    operation: 'LIST',
  }));
  return [{
    provider_reference: 'provider.aws',
    identity: {
      reference: 'artifact.provider.aws.identity',
      bytes: make({
        schema: EXTERNAL_INVENTORY_PROVIDER_IDENTITY_SCHEMA,
        provider_reference: 'provider.aws',
        principal_reference: capture.collector_principal_reference,
        principal_type: 'IAM_ROLE',
        session_reference: 'session.inventory.20270101',
        identity_verified: true,
        provider_request_reference: 'provider.request.identity',
        observed_at: generatedAt,
      }),
    },
    permission: {
      reference: 'artifact.provider.aws.permission',
      bytes: make({
        schema: EXTERNAL_INVENTORY_READ_ONLY_PERMISSION_SCHEMA,
        provider_reference: 'provider.aws',
        principal_reference: capture.collector_principal_reference,
        evaluator_reference: attesterOwner,
        evaluated_scope_sha256: providerDigest,
        evaluation_complete: true,
        decision: 'READ_ONLY',
        effective_read_action_count: 8,
        effective_write_actions: [],
        wildcard_write_grants: [],
        unresolved_permission_edges: [],
        policy_snapshot_sha256: 'c'.repeat(64),
        evaluated_at: generatedAt,
      }),
    },
    enumeration: {
      reference: 'artifact.provider.aws.enumeration',
      bytes: make({
        schema: EXTERNAL_INVENTORY_SCOPE_ENUMERATION_SCHEMA,
        provider_reference: 'provider.aws',
        enumeration_complete: true,
        pagination_exhausted: true,
        pages_fetched: 2,
        account_references: ['account.aws.production', 'account.aws.reporting'],
        project_references: ['project.factoryos'],
        region_references: ['region.ap-southeast-1', 'region.ap-southeast-2'],
        resource_count: 5,
        enumerator_reference: 'provider.enumerator.aws',
        observed_at: generatedAt,
      }),
    },
    audit: {
      reference: 'artifact.provider.aws.audit',
      bytes: make({
        schema: EXTERNAL_INVENTORY_PROVIDER_AUDIT_SCHEMA,
        provider_reference: 'provider.aws',
        principal_reference: capture.collector_principal_reference,
        audit_coverage_complete: true,
        audit_source_reference: 'provider.audit.export',
        coverage_start_utc: new Date(Math.min(...starts)).toISOString(),
        coverage_end_utc: new Date(Math.max(...ends)).toISOString(),
        events: makeEvents(),
        event_count: sourceRuns.length,
        write_event_count: 0,
      }),
    },
    attestation_key_id: attesterKeyId,
    attestation_owner_reference: attesterOwner,
    attested_at: generatedAt,
  }];
}

function prepare() {
  const capture = captureFixture();
  return { capture, bundles: evidenceBundles(capture) };
}

describe('external provider inventory to independent provider-scope attestation bridge', () => {
  it('prepares exact unsigned provider-scope claims and four content-addressed evidence artifacts', () => {
    const { capture, bundles } = prepare();
    const result = buildExternalInventoryProviderAttestationPackage(capture, bundles, generatedAt);
    expect(result.schema).toBe('factoryos.external-inventory-provider-attestation-package/v1');
    expect(result.status).toBe('ALL_PROVIDER_EVIDENCE_READY_UNSIGNED');
    expect(result.provider_attestations).toHaveLength(1);
    const provider = result.provider_attestations[0]!;
    expect(provider.status).toBe('READY_FOR_EXTERNAL_SIGNER');
    expect(provider.unsigned_attestation.schema).toBe('factoryos.external-store-inventory-provider-scope-attestation/v1');
    expect(provider.unsigned_attestation.provider_reference).toBe('provider.aws');
    expect(provider.unsigned_attestation.source_collection_run_references)
      .toEqual(sourceKinds.map((_, index) => 'run.external-inventory.' + (index + 1)).sort());
    expect(provider.unsigned_attestation.attestation_key_id).toBe(attesterKeyId);
    expect('attestation_signature' in provider.unsigned_attestation).toBe(false);
    expect(JSON.parse(provider.unsigned_attestation_json)).toEqual(provider.unsigned_attestation);
    expect(provider.artifacts.identity.sha256).toBe(hash(bundles[0]!.identity.bytes));
    expect(provider.artifacts.permission.size_bytes).toBe(bundles[0]!.permission.bytes.length);
    expect(result.attestation_signatures_present).toBe(false);
    expect(result.manifest_eligible).toBe(false);
    expect(result.erasure_accepted).toBe(false);
    expect(result.deletion_authorized).toBe(false);
  });

  it('requires exactly one bundle for each declared provider and rejects duplicates', () => {
    const { capture, bundles } = prepare();
    expect(() => buildExternalInventoryProviderAttestationPackage(capture, [], generatedAt))
      .toThrow(/exactly one provider evidence bundle/);
    expect(() => buildExternalInventoryProviderAttestationPackage(capture, [bundles[0]!, bundles[0]!], generatedAt))
      .toThrow(/exactly one provider evidence bundle/);
  });

  it('rejects permission documents with write actions, wildcard grants or unresolved edges', () => {
    const { capture, bundles } = prepare();
    const bad = cloneBundles(bundles);
    bad[0]!.permission = {
      ...bad[0]!.permission,
      bytes: Buffer.from(JSON.stringify({
        ...JSON.parse(bad[0]!.permission.bytes.toString('utf8')),
        effective_write_actions: ['s3:DeleteObject'],
      }) + '\n'),
    };
    expect(() => buildExternalInventoryProviderAttestationPackage(capture, bad, generatedAt))
      .toThrow(/includes write capability/);
  });

  it('rejects a provider enumeration that omits any account, project or region', () => {
    const { capture, bundles } = prepare();
    const bad = cloneBundles(bundles);
    bad[0]!.enumeration = {
      ...bad[0]!.enumeration,
      bytes: Buffer.from(JSON.stringify({
        ...JSON.parse(bad[0]!.enumeration.bytes.toString('utf8')),
        account_references: ['account.aws.production'],
        resource_count: 4,
      }) + '\n'),
    };
    expect(() => buildExternalInventoryProviderAttestationPackage(capture, bad, generatedAt))
      .toThrow(/does not match the captured provider scope/);
  });

  it('requires provider audit read events for all seven unique collection runs and rejects writes', () => {
    const { capture, bundles } = prepare();
    const bad = cloneBundles(bundles);
    const audit = JSON.parse(bad[0]!.audit.bytes.toString('utf8'));
    audit.events.pop();
    audit.event_count = audit.events.length;
    bad[0]!.audit = { ...bad[0]!.audit, bytes: Buffer.from(JSON.stringify(audit) + '\n') };
    expect(() => buildExternalInventoryProviderAttestationPackage(capture, bad, generatedAt))
      .toThrow(/source run coverage/);
    const withWrite = cloneBundles(bundles);
    const auditWithWrite = JSON.parse(withWrite[0]!.audit.bytes.toString('utf8'));
    auditWithWrite.write_event_count = 1;
    withWrite[0]!.audit = { ...withWrite[0]!.audit, bytes: Buffer.from(JSON.stringify(auditWithWrite) + '\n') };
    expect(() => buildExternalInventoryProviderAttestationPackage(capture, withWrite, generatedAt))
      .toThrow(/reports a write event/);
  });

  it('rejects source collector identity reuse for the provider-scope attester', () => {
    const { capture, bundles } = prepare();
    const bad = cloneBundles(bundles);
    bad[0]!.attestation_key_id = capture.source_captures[0]!.unsigned_source_receipt.attestation_key_id;
    expect(() => buildExternalInventoryProviderAttestationPackage(capture, bad, generatedAt))
      .toThrow(/distinct from source collector key IDs/);
  });

  it('rejects source evidence byte drift and source/proof artifact reference aliasing', () => {
    const { capture, bundles } = prepare();
    const bad = cloneCapture(capture);
    bad.source_captures[0]!.result_artifact_bytes = Buffer.from('tampered');
    expect(() => buildExternalInventoryProviderAttestationPackage(bad, bundles, generatedAt))
      .toThrow(/do not match the captured digest/);
    const aliased = cloneCapture(capture);
    aliased.source_captures[0]!.pagination_proof_reference = aliased.source_captures[0]!.result_artifact_reference;
    expect(() => buildExternalInventoryProviderAttestationPackage(aliased, bundles, generatedAt))
      .toThrow(/source artifact references must be unique/);
  });

  it('rejects provider evidence artifact aliases and unknown evidence fields', () => {
    const { capture, bundles } = prepare();
    const duplicate = cloneBundles(bundles);
    duplicate[0]!.audit = { ...duplicate[0]!.audit, reference: duplicate[0]!.identity.reference };
    expect(() => buildExternalInventoryProviderAttestationPackage(capture, duplicate, generatedAt))
      .toThrow(/globally unique/);
    const extra = cloneBundles(bundles);
    const identity = JSON.parse(extra[0]!.identity.bytes.toString('utf8'));
    identity.access_token = 'must-never-be-accepted';
    extra[0]!.identity = { ...extra[0]!.identity, bytes: Buffer.from(JSON.stringify(identity) + '\n') };
    expect(() => buildExternalInventoryProviderAttestationPackage(capture, extra, generatedAt))
      .toThrow(/missing or unknown fields/);
  });

  it('rejects incomplete, signed or stale captures and malformed artifact references', () => {
    const { capture, bundles } = prepare();
    const invalid = { ...capture, manifest_eligible: true } as unknown as ExternalStoreInventoryProviderCapture;
    expect(() => buildExternalInventoryProviderAttestationPackage(invalid, bundles, generatedAt))
      .toThrow(/must remain ENUMERATION_COMPLETE_UNATTESTED/);
    const badRef = cloneBundles(bundles);
    badRef[0]!.permission = { ...badRef[0]!.permission, reference: '../credentials' };
    expect(() => buildExternalInventoryProviderAttestationPackage(capture, badRef, generatedAt))
      .toThrow(/opaque artifact ID/);
    expect(() => buildExternalInventoryProviderAttestationPackage(capture, bundles, Date.parse(generatedAt) + 26 * 60 * 60 * 1000))
      .toThrow(/current evidence generation window/);
  });
});
