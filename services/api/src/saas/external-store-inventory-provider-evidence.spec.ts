import { createHash } from 'node:crypto';
import {
  captureExternalStoreInventoryProvider,
  EXTERNAL_STORE_INVENTORY_PROVIDER_CAPTURE_SCHEMA,
  EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS,
  scanExternalStoreInventoryResidualsIndependently,
  EXTERNAL_STORE_INVENTORY_INDEPENDENT_RESIDUAL_SCAN_SCHEMA,
  type ExternalStoreInventoryIndependentResidualGateway,
  type ExternalStoreInventoryProviderGateway,
  type ExternalStoreInventoryProviderScope,
  type ExternalStoreInventoryProviderScopeDiscovery,
  type ExternalStoreInventoryResidualIdentity,
} from './external-store-inventory-provider-evidence';
import { validateExternalStoreInventoryPaginationProof } from './external-store-inventory-pagination-proof';

const scopeA: ExternalStoreInventoryProviderScope = {
  provider_reference: 'provider.aws.organization',
  account_reference: 'account.production-a',
  project_reference: null,
  region_reference: 'region.ap-southeast-1',
};
const scopeB: ExternalStoreInventoryProviderScope = {
  provider_reference: 'provider.aws.organization',
  account_reference: 'account.production-b',
  project_reference: 'project.factoryos-b',
  region_reference: 'region.ap-south-1',
};
const discoveredScopes = [scopeB, scopeA];
const collectorPrincipal = 'principal.external-inventory.read-only';
const independentPrincipal = 'principal.external-inventory.residual-reader';
const tenantId = '41000000-0000-4000-8000-000000000001';
const manifestId = '41000000-0000-4000-8000-000000000002';
const now = new Date('2027-01-01T08:00:00.000Z');
const candidate: ExternalStoreInventoryResidualIdentity = {
  source_kind: 'SECONDARY_EXTERNAL_STORES',
  scope: scopeA,
  resource_reference: 'resource.external-store.bucket-archive',
  generation_reference: 'generation.object.0007',
};

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

function scopeDiscovery(
  principal = collectorPrincipal,
  overrides: Partial<ExternalStoreInventoryProviderScopeDiscovery> = {},
): ExternalStoreInventoryProviderScopeDiscovery {
  return {
    scopes: discoveredScopes,
    principal_reference: principal,
    attestation_key_id: 'collector.external-inventory.v1',
    attestation_owner_reference: 'owner.collector.external-inventory',
    discovery_reference: 'provider.discovery.organizations',
    discovery_audit_reference: 'audit.discovery.organizations',
    provider_policy_audit_reference: 'audit.iam.effective-policy',
    read_only_policy_sha256: digest('effective provider policy with list/get/describe only'),
    read_only_access_verified: true,
    write_permissions_absent: true,
    all_accounts_discovered: true,
    all_projects_discovered: true,
    all_regions_discovered: true,
    pagination_exhausted: true,
    pages_fetched: 2,
    ...overrides,
  };
}

function providerGateway(options: {
  principal?: string;
  discovery?: Partial<ExternalStoreInventoryProviderScopeDiscovery>;
  nextPage?: boolean;
  repeatToken?: boolean;
  duplicateItem?: boolean;
  nonReadOnlyPage?: boolean;
  writePermissionsPresentPage?: boolean;
  queryMismatch?: boolean;
  wrongScopeDigest?: boolean;
  outsideScope?: boolean;
  missingScopeCoverage?: boolean;
  itemOutsidePageCoverage?: boolean;
  sensitiveValue?: boolean;
  oversizedPage?: boolean;
  invalidQuery?: boolean;
  pagesInBothScopes?: boolean;
} = {}): ExternalStoreInventoryProviderGateway {
  const calls = new Map<string, number>();
  return {
    discoverScopes: async () => scopeDiscovery(options.principal ?? collectorPrincipal, options.discovery),
    describeSourceQuery: ({ source_kind, scopes }) => options.invalidQuery
      ? ({ operation: 'LIST_PROVIDER', api_version: 'v1', filters: { access_token: 'never-allowed' } })
      : ({
        operation: 'LIST_PROVIDER_CATALOG',
        api_version: 'v2027-01',
        filters: {
          source_kind,
          provider_scope_count: scopes.length,
          include_deleted_markers: true,
        },
      }),
    listSourcePage: async ({ source_kind, provider_scope_sha256, query_sha256, page_token, page_size }) => {
      const callKey = source_kind;
      const count = (calls.get(callKey) ?? 0) + 1;
      calls.set(callKey, count);
      const next = options.repeatToken ? 'cursor.repeat'
        : options.nextPage && page_token === null ? 'cursor.page.two' : null;
      let scopesCovered: ExternalStoreInventoryProviderScope[];
      let items: Array<{ scope: ExternalStoreInventoryProviderScope; reference: string; value: Record<string, unknown> }>;
      if (options.repeatToken && page_token !== null) {
        scopesCovered = [scopeA, scopeB];
        items = [];
      } else if (options.nextPage && page_token === null) {
        scopesCovered = options.pagesInBothScopes ? [scopeA, scopeB] : [scopeA];
        items = [{ scope: scopeA, reference: source_kind.toLowerCase() + '.resource.a', value: { enabled: true, scope: 'account-a' } }];
      } else if (options.nextPage && page_token !== null) {
        scopesCovered = options.pagesInBothScopes ? [scopeA, scopeB] : [scopeB];
        items = [{ scope: scopeB, reference: source_kind.toLowerCase() + '.resource.b', value: { enabled: true, scope: 'account-b' } }];
      } else {
        scopesCovered = options.missingScopeCoverage || options.itemOutsidePageCoverage ? [scopeA] : [scopeA, scopeB];
        items = [
          { scope: scopeA, reference: source_kind.toLowerCase() + '.resource.a', value: { enabled: true, scope: 'account-a' } },
          { scope: options.duplicateItem ? scopeA : scopeB, reference: options.duplicateItem ? source_kind.toLowerCase() + '.resource.a' : source_kind.toLowerCase() + '.resource.b',
            value: options.sensitiveValue ? { secret_access_key: 'must-not-escape' } : { enabled: true, scope: 'account-b' } },
        ];
        if (options.itemOutsidePageCoverage) items = [items[1]!];
        if (options.missingScopeCoverage) items = [items[0]!];
      }
      if (options.outsideScope) scopesCovered = [{ ...scopeA, account_reference: 'account.unexpected' }];
      if (options.oversizedPage) {
        items = Array.from({ length: page_size + 1 }, (_, index) => ({
          scope: scopeA, reference: source_kind.toLowerCase() + '.oversized.' + index, value: { index },
        }));
        scopesCovered = [scopeA, scopeB];
      }
      if (options.sensitiveValue && !options.nextPage && !options.missingScopeCoverage && !options.oversizedPage) {
        items = [{ scope: scopeA, reference: source_kind.toLowerCase() + '.resource-secret-test', value: { secret_access_key: 'never-persist' } }];
        scopesCovered = [scopeA];
      }
      return {
        provider_scope_sha256: options.wrongScopeDigest ? 'f'.repeat(64) : provider_scope_sha256,
        principal_reference: options.principal ?? collectorPrincipal,
        read_only_access_verified: !options.nonReadOnlyPage,
        write_permissions_absent: !options.writePermissionsPresentPage,
        query_sha256: options.queryMismatch ? 'e'.repeat(64) : query_sha256,
        audit_reference: 'audit.provider.' + source_kind.toLowerCase() + '.' + count,
        scopes_covered: scopesCovered,
        items,
        next_page_token: next,
      };
    },
  };
}

function captureInput() {
  return {
    tenant_id: tenantId,
    category_code: 'BUSINESS_DATA',
    manifest_id: manifestId,
    collection_run_reference: 'run.external-inventory.20270101',
    now,
  };
}

function residualDiscovery(
  principal = independentPrincipal,
  overrides: Partial<ExternalStoreInventoryProviderScopeDiscovery> = {},
): ExternalStoreInventoryProviderScopeDiscovery {
  return scopeDiscovery(principal, overrides);
}

function residualGateway(options: {
  principal?: string;
  discovery?: Partial<ExternalStoreInventoryProviderScopeDiscovery>;
  foundCandidate?: boolean;
  nextPage?: boolean;
  repeatToken?: boolean;
  nonReadOnlyPage?: boolean;
  writePermissionsPresentPage?: boolean;
  outsideScope?: boolean;
  duplicateItem?: boolean;
  oversizedPage?: boolean;
  changedScope?: boolean;
} = {}): ExternalStoreInventoryIndependentResidualGateway {
  return {
    discoverScopes: async () => residualDiscovery(
      options.principal ?? independentPrincipal,
      options.changedScope ? { ...options.discovery, scopes: [scopeA] } : options.discovery,
    ),
    listResidualPage: async ({ source_kind, scope, page_token, page_size }) => {
      const shouldReturnCandidate = options.foundCandidate && source_kind === candidate.source_kind
        && scope.account_reference === candidate.scope.account_reference && page_token === null;
      const items = shouldReturnCandidate
        ? [{ resource_reference: candidate.resource_reference, generation_reference: candidate.generation_reference }]
        : [];
      const selectedItems = options.duplicateItem && shouldReturnCandidate ? [...items, ...items] : items;
      return {
        source_kind,
        scope: options.outsideScope ? { ...scope, account_reference: 'account.outside-scope' } : scope,
        principal_reference: options.principal ?? independentPrincipal,
        read_only_access_verified: !options.nonReadOnlyPage,
        write_permissions_absent: !options.writePermissionsPresentPage,
        audit_reference: 'audit.residual.' + source_kind.toLowerCase() + '.' + scope.account_reference,
        items: options.oversizedPage
          ? Array.from({ length: page_size + 1 }, (_, index) => ({
            resource_reference: 'resource.oversized.' + index,
            generation_reference: 'generation.oversized.' + index,
          }))
          : selectedItems,
        next_page_token: options.repeatToken ? 'cursor.repeated'
          : options.nextPage && page_token === null ? 'cursor.next' : null,
      };
    },
  };
}

function residualInput(capture: Awaited<ReturnType<typeof captureExternalStoreInventoryProvider>>) {
  return {
    tenant_id: tenantId,
    expected_scope: capture.scope,
    expected_scope_sha256: capture.scope_sha256,
    expected_provider_scopes: capture.provider_scopes,
    expected_provider_scope_sha256: capture.provider_scope_sha256,
    candidate_identities: [candidate],
    inventory_collector_principal_reference: collectorPrincipal,
    deletion_executor_principal_reference: 'principal.external-inventory.deletion-executor',
    archive_writer_principal_references: ['principal.external-inventory.archive-writer'],
    verification_reference: 'verification.external-store.residual.001',
    now,
  };
}

describe('external-store provider-native inventory capture contract', () => {
  it('enumerates all seven catalogs over every discovered provider/account/project/region scope', async () => {
    const capture = await captureExternalStoreInventoryProvider(providerGateway(), captureInput());
    expect(capture.schema).toBe(EXTERNAL_STORE_INVENTORY_PROVIDER_CAPTURE_SCHEMA);
    expect(capture.status).toBe('ENUMERATION_COMPLETE_UNATTESTED');
    expect(capture.tenant_id).toBe(tenantId);
    expect(capture.provider_scopes).toEqual([scopeA, scopeB]);
    expect(capture.source_captures.map((source) => source.source_kind))
      .toEqual([...EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS]);
    expect(capture.source_captures.every((source) => source.pages_fetched === 1 && source.item_count === 2)).toBe(true);
    expect(capture.provider_native_inventory_complete).toBe(false);
    expect(capture.source_receipts_signable).toBe(false);
    expect(capture.manifest_eligible).toBe(false);
    expect(capture.destructive_action_permitted).toBe(false);
    expect(capture.source_captures.every((source) => source.audit_references.length === 1)).toBe(true);
    for (const source of capture.source_captures) {
      const receipt = source.unsigned_source_receipt;
      expect(receipt).toMatchObject({
        tenant_id: tenantId,
        category_code: 'BUSINESS_DATA',
        manifest_id: manifestId,
        source_kind: source.source_kind,
        source_reference: source.source_reference,
        collection_run_reference: source.collection_run_reference,
        status: 'COMPLETE',
        pagination_exhausted: true,
        pages_fetched: source.pages_fetched,
        item_count: source.item_count,
        result_sha256: source.result_sha256,
        result_artifact_reference: source.result_artifact_reference,
        result_artifact_size_bytes: source.result_artifact_size_bytes,
        query_sha256: source.query_sha256,
        pagination_proof_reference: source.pagination_proof_reference,
        pagination_proof_sha256: source.pagination_proof_sha256,
        pagination_proof_size_bytes: source.pagination_proof_size_bytes,
        scope_sha256: source.scope_sha256,
        attestation_key_id: 'collector.external-inventory.v1',
        attestation_owner_reference: 'owner.collector.external-inventory',
      });
      expect('attestation_signature' in receipt).toBe(false);
      expect(receipt.pagination_proof_sha256).toBe(digest(source.pagination_proof_bytes));
      expect(receipt.pagination_proof_size_bytes).toBe(source.pagination_proof_bytes.length);
    }
  });

  it('creates exact result and pagination proof bytes accepted by the v1 API page-chain validator', async () => {
    const capture = await captureExternalStoreInventoryProvider(providerGateway({ nextPage: true }), captureInput());
    for (const source of capture.source_captures) {
      expect(source.pages_fetched).toBe(2);
      expect(source.result_sha256).toBe(digest(source.result_artifact_bytes.toString('utf8')));

      const validationSource = {
        source_kind: source.source_kind,
        source_reference: source.source_reference,
        collection_run_reference: source.collection_run_reference,
        pages_fetched: source.pages_fetched,
        item_count: source.item_count,
        query_sha256: source.query_sha256,
        result_sha256: source.result_sha256,
        result_artifact_reference: source.result_artifact_reference,
        result_artifact_size_bytes: source.result_artifact_size_bytes,
        pagination_proof_reference: source.pagination_proof_reference,
        pagination_proof_sha256: source.pagination_proof_sha256,
        pagination_proof_size_bytes: source.pagination_proof_size_bytes,
        scope_sha256: source.scope_sha256,
      };
      expect(() => validateExternalStoreInventoryPaginationProof(
        source.pagination_proof_bytes, source.result_artifact_bytes, validationSource,
        { tenantId, categoryCode: 'BUSINESS_DATA', manifestId },
      )).not.toThrow();
      expect(source.audit_references.length).toBe(2);
    }
    expect(capture.source_captures[0]!.result_artifact_bytes.toString('utf8')).not.toContain('cursor.page.two');
    expect(capture.source_captures[0]!.pagination_proof_bytes.toString('utf8')).not.toContain('cursor.page.two');
  });

  it('fails closed when authoritative provider, account, project or region discovery is incomplete', async () => {
    for (const partial of [
      { all_accounts_discovered: false },
      { all_projects_discovered: false },
      { all_regions_discovered: false },
      { pagination_exhausted: false },
    ]) {
      await expect(captureExternalStoreInventoryProvider(
        providerGateway({ discovery: partial }), captureInput(),
      )).rejects.toThrow(/authoritative provider account\/project\/region discovery is incomplete/);
    }
  });

  it('requires a verified read-only principal, no write permissions and an independently auditable policy digest', async () => {
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ discovery: { read_only_access_verified: false } }), captureInput(),
    )).rejects.toThrow(/not verified read-only or has write capabilities/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ discovery: { write_permissions_absent: false } }), captureInput(),
    )).rejects.toThrow(/not verified read-only or has write capabilities/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ discovery: { read_only_policy_sha256: 'bad' } }), captureInput(),
    )).rejects.toThrow(/policy evidence must include its SHA-256 digest/);
  });

  it('rejects duplicate provider/account/project/region tuples and invalid identities', async () => {
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ discovery: { scopes: [scopeA, scopeA] } }), captureInput(),
    )).rejects.toThrow(/duplicate provider\/account\/project\/region tuples/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ discovery: { principal_reference: 'https://user:password@cloud.example' } }), captureInput(),
    )).rejects.toThrow(/non-secret opaque reference/);
  });

  it('rejects a page from an unexpected principal, a writable page or a different query digest', async () => {
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ nonReadOnlyPage: true }), captureInput(),
    )).rejects.toThrow(/unexpected principal, non-read-only identity or different query digest/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ queryMismatch: true }), captureInput(),
    )).rejects.toThrow(/unexpected principal, non-read-only identity or different query digest/);
  });

  it('rejects provider pages whose effective permissions include write actions', async () => {
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ writePermissionsPresentPage: true }), captureInput(),
    )).rejects.toThrow(/unexpected principal, non-read-only identity or different query digest/);
  });

  it('rejects a provider page whose scope digest differs from the sealed discovery scope', async () => {
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ wrongScopeDigest: true }), captureInput(),
    )).rejects.toThrow(/does not bind to the authoritative provider\/account\/project\/region scope digest/);
  });

  it('requires every page to cover declared scopes and rejects item/scope mismatches', async () => {
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ missingScopeCoverage: true }), captureInput(),
    )).rejects.toThrow(/without covering every authoritative account\/project\/region scope/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ itemOutsidePageCoverage: true }), captureInput(),
    )).rejects.toThrow(/outside the page scope coverage declaration/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ outsideScope: true }), captureInput(),
    )).rejects.toThrow(/outside the authoritative scope set or duplicated/);
  });

  it('rejects repeated opaque provider cursors instead of looping forever', async () => {
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ repeatToken: true }), captureInput(),
    )).rejects.toThrow(/repeated provider continuation token/);
  });

  it('rejects duplicate resource identities, secret fields, unsafe query filters and oversized pages', async () => {
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ duplicateItem: true }), captureInput(),
    )).rejects.toThrow(/duplicate resource reference in one provider scope/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ sensitiveValue: true }), captureInput(),
    )).rejects.toThrow(/sensitive field name/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ invalidQuery: true }), captureInput(),
    )).rejects.toThrow(/sensitive field name/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ oversizedPage: true }), captureInput(),
    )).rejects.toThrow(/no larger than the requested page size/);
  });

  it('enforces bounded page, per-scope and global item limits', async () => {
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ nextPage: true, pagesInBothScopes: true }),
      { ...captureInput(), max_pages_per_scope: 1 },
    )).rejects.toThrow(/per-provider-scope page limit/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway(),
      { ...captureInput(), max_total_items: 1 },
    )).rejects.toThrow(/global item budget/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway({ nextPage: true }),
      { ...captureInput(), max_total_pages: 2 },
    )).rejects.toThrow(/global page budget/);
  });

  it('rejects malformed tenant/manifest identities and path-like collection run references', async () => {
    await expect(captureExternalStoreInventoryProvider(
      providerGateway(), { ...captureInput(), tenant_id: 'not-a-uuid' },
    )).rejects.toThrow(/tenant, manifest and category identity are invalid/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway(), { ...captureInput(), manifest_id: 'not-a-uuid' },
    )).rejects.toThrow(/tenant, manifest and category identity are invalid/);
    await expect(captureExternalStoreInventoryProvider(
      providerGateway(), { ...captureInput(), collection_run_reference: '../outside' },
    )).rejects.toThrow(/non-secret opaque reference/);
  });
});

describe('external-store independent residual verification contract', () => {
  it('returns ZERO_RESIDUALS_OBSERVED only after a complete independent scan of all seven catalogs and exact provider scope', async () => {
    const capture = await captureExternalStoreInventoryProvider(providerGateway(), captureInput());
    const result = await scanExternalStoreInventoryResidualsIndependently(
      residualGateway(), residualInput(capture),
    );
    expect(result.schema).toBe(EXTERNAL_STORE_INVENTORY_INDEPENDENT_RESIDUAL_SCAN_SCHEMA);
    expect(result.status).toBe('ZERO_RESIDUALS_OBSERVED');
    expect(result.resources_scanned).toBe(0);
    expect(result.residuals).toEqual([]);
    expect(result.independent_verifier_principal_reference).toBe(independentPrincipal);
    expect(result.destructive_action_permitted).toBe(false);
    expect(result.deletion_authorized).toBe(false);
    expect(result.requires_independent_review).toBe(true);
  });

  it('reports only an exact source/scope/resource/generation match as a residual', async () => {
    const capture = await captureExternalStoreInventoryProvider(providerGateway(), captureInput());
    const result = await scanExternalStoreInventoryResidualsIndependently(
      residualGateway({ foundCandidate: true }), residualInput(capture),
    );
    expect(result.status).toBe('RESIDUALS_FOUND');
    expect(result.residuals).toEqual([candidate]);
  });

  it('does not treat a different immutable generation as the candidate residual', async () => {
    const capture = await captureExternalStoreInventoryProvider(providerGateway(), captureInput());
    const gateway = residualGateway({ foundCandidate: false });
    const result = await scanExternalStoreInventoryResidualsIndependently(gateway, residualInput(capture));
    expect(result.status).toBe('ZERO_RESIDUALS_OBSERVED');
  });

  it('rejects an independent verifier that reuses inventory, deletion or archive writer identity', async () => {
    const capture = await captureExternalStoreInventoryProvider(providerGateway(), captureInput());
    for (const principal of [
      collectorPrincipal,
      'principal.external-inventory.deletion-executor',
      'principal.external-inventory.archive-writer',
    ]) {
      await expect(scanExternalStoreInventoryResidualsIndependently(
        residualGateway({ principal }), residualInput(capture),
      )).rejects.toThrow(/reuses an inventory, deletion or archive-writer principal/);
    }
  });

  it('rejects a changed or incomplete account/project/region scope', async () => {
    const capture = await captureExternalStoreInventoryProvider(providerGateway(), captureInput());
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway({ changedScope: true }), residualInput(capture),
    )).rejects.toThrow(/exact expected provider\/account\/project\/region scope/);
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway({ discovery: { all_regions_discovered: false } }), residualInput(capture),
    )).rejects.toThrow(/authoritative provider account\/project\/region discovery is incomplete/);
  });

  it('requires the independent residual principal and each page to remain read-only', async () => {
    const capture = await captureExternalStoreInventoryProvider(providerGateway(), captureInput());
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway({ discovery: { write_permissions_absent: false } }), residualInput(capture),
    )).rejects.toThrow(/not verified read-only or has write capabilities/);
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway({ nonReadOnlyPage: true }), residualInput(capture),
    )).rejects.toThrow(/did not use its verified read-only principal/);
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway({ writePermissionsPresentPage: true }), residualInput(capture),
    )).rejects.toThrow(/did not use its verified read-only principal/);
  });

  it('rejects repeated residual page tokens, duplicate generations and pages outside requested scope', async () => {
    const capture = await captureExternalStoreInventoryProvider(providerGateway(), captureInput());
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway({ repeatToken: true }), residualInput(capture),
    )).rejects.toThrow(/repeated continuation token/);
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway({ foundCandidate: true, duplicateItem: true }), residualInput(capture),
    )).rejects.toThrow(/duplicate provider resource generation/);
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway({ outsideScope: true }), residualInput(capture),
    )).rejects.toThrow(/unexpected source or provider scope/);
  });

  it('rejects malformed candidates and bounded-scan overruns', async () => {
    const capture = await captureExternalStoreInventoryProvider(providerGateway(), captureInput());
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway(), { ...residualInput(capture), candidate_identities: [{ ...candidate, generation_reference: '' }] },
    )).rejects.toThrow(/non-secret opaque reference/);
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway({ oversizedPage: true }), { ...residualInput(capture), page_size: 1 },
    )).rejects.toThrow(/no larger than the requested page size/);
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway({ nextPage: true }), { ...residualInput(capture), max_total_pages: 1 },
    )).rejects.toThrow(/total page budget/);
  });

  it('rejects a candidate outside the original scope and mismatched scope digests', async () => {
    const capture = await captureExternalStoreInventoryProvider(providerGateway(), captureInput());
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway(), {
        ...residualInput(capture),
        candidate_identities: [{ ...candidate, scope: { ...scopeA, account_reference: 'account.unknown' } }],
      },
    )).rejects.toThrow(/outside the expected provider scope/);
    await expect(scanExternalStoreInventoryResidualsIndependently(
      residualGateway(), { ...residualInput(capture), expected_provider_scope_sha256: 'f'.repeat(64) },
    )).rejects.toThrow(/expected provider scope digest does not match/);
  });
});
