import { createHash } from 'node:crypto';
import {
  canonicalizeExternalStoreInventoryScope,
  digestExternalStoreInventoryScope,
  type ExternalStoreInventoryScope,
} from './external-store-inventory-manifest';
import {
  EXTERNAL_STORE_INVENTORY_PAGINATION_PROOF_SCHEMA,
  externalInventoryInitialCursorDigest,
} from './external-store-inventory-pagination-proof';

export const EXTERNAL_STORE_INVENTORY_PROVIDER_CAPTURE_SCHEMA =
  'factoryos.external-store-inventory-provider-capture/v1';
export const EXTERNAL_STORE_INVENTORY_INDEPENDENT_RESIDUAL_SCAN_SCHEMA =
  'factoryos.external-store-inventory-independent-residual-scan/v1';

export const EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS = [
  'TENANT_SCOPE_CATALOG',
  'RESOURCE_TYPE_CATALOG',
  'IAM_WRITER_PRINCIPALS',
  'REPLICATION_AND_DELIVERY',
  'SCHEDULED_AND_DELAYED_WRITERS',
  'RESTORE_AND_DR_PATHS',
  'SECONDARY_EXTERNAL_STORES',
] as const;
export type ExternalStoreInventoryProviderSourceKind =
  typeof EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS[number];

const SAFE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const DEFAULT_PAGE_SIZE = 500;
const MAX_PAGE_SIZE = 1000;
const DEFAULT_MAX_PAGES_PER_SCOPE = 1000;
const MAX_PAGES_PER_SCOPE = 5000;
const DEFAULT_MAX_TOTAL_ITEMS = 20000;
const MAX_TOTAL_ITEMS = 100000;
const DEFAULT_MAX_TOTAL_PAGES = 10000;
const MAX_TOTAL_PAGES = 50000;
const MAX_ITEM_BYTES = 64 * 1024;
const MAX_SCOPES = 1000;
const MAX_CURSOR_BYTES = 2048;
const MAX_REFERENCE_SET = 10000;
const MAX_RESULT_ARTIFACT_BYTES = 16 * 1024 * 1024;
const MAX_PAGINATION_PROOF_PAGES = 10000;
const MAX_PAGINATION_PROOF_BYTES = 16 * 1024 * 1024;
const SENSITIVE_KEY = /(secret|password|credential|access.?key|access.?token|session.?token|refresh.?token|private.?key|connection.?string|authorization|bearer|token|raw.?payload|signed.?url|^url$|_url$|^uri$|_uri$|endpoint)/i;
const URL_WITH_CREDENTIALS = /^[a-z][a-z0-9+.-]*:\/\/[^/@\s]+:[^/@\s]+@/i;
const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:\/\//i;
const INITIAL_CURSOR_DOMAIN = 'factoryos.external-store-inventory.pagination.initial-cursor.v1';

export interface ExternalStoreInventoryProviderScope {
  provider_reference: string;
  account_reference: string;
  project_reference: string | null;
  region_reference: string;
}

export interface ExternalStoreInventoryProviderScopeDiscovery {
  scopes: ExternalStoreInventoryProviderScope[];
  principal_reference: string;
  attestation_key_id: string;
  attestation_owner_reference: string;
  discovery_reference: string;
  discovery_audit_reference: string;
  provider_policy_audit_reference: string;
  read_only_policy_sha256: string;
  read_only_access_verified: boolean;
  write_permissions_absent: boolean;
  all_accounts_discovered: boolean;
  all_projects_discovered: boolean;
  all_regions_discovered: boolean;
  pagination_exhausted: boolean;
  pages_fetched: number;
}

export interface ExternalStoreInventoryProviderQueryDefinition {
  /** Stable, non-secret provider operation descriptor; never a URL or raw request. */
  operation: string;
  filters: Record<string, unknown>;
  api_version: string;
}

export interface ExternalStoreInventoryProviderPage {
  provider_scope_sha256: string;
  principal_reference: string;
  read_only_access_verified: boolean;
  write_permissions_absent: boolean;
  query_sha256: string;
  audit_reference: string;
  /** Scopes whose provider catalog segment was observed on this page, including empty catalogs. */
  scopes_covered: ExternalStoreInventoryProviderScope[];
  items: Array<{ scope: ExternalStoreInventoryProviderScope; reference: string; value: Record<string, unknown> }>;
  next_page_token: string | null;
}

export interface ExternalStoreInventoryProviderGateway {
  /**
   * Must enumerate the provider's authoritative account, project and region catalog,
   * not only the scopes already configured in FactoryOS. The policy digest must be
   * derived from the effective provider policy/audit response, with write permissions
   * explicitly absent. This gateway must use a dedicated read-only identity.
   */
  discoverScopes(): Promise<ExternalStoreInventoryProviderScopeDiscovery>;
  /**
   * Return the stable logical query for this source/scope. The capture layer canonicalizes
   * and hashes it, so provider credentials and request URLs never enter the digest.
   */
  describeSourceQuery(input: {
    source_kind: ExternalStoreInventoryProviderSourceKind;
    scopes: ExternalStoreInventoryProviderScope[];
  }): ExternalStoreInventoryProviderQueryDefinition;
  /**
   * List one page using provider-native read/list/describe operations only. The gateway
   * must pass through the same effective read-only identity and return normalized,
   * manifest-ready records rather than raw provider payloads or credentials.
   */
  listSourcePage(input: {
    source_kind: ExternalStoreInventoryProviderSourceKind;
    scopes: ExternalStoreInventoryProviderScope[];
    provider_scope_sha256: string;
    query_definition: ExternalStoreInventoryProviderQueryDefinition;
    query_sha256: string;
    page_token: string | null;
    page_size: number;
  }): Promise<ExternalStoreInventoryProviderPage>;
}

export interface ExternalStoreInventoryProviderCaptureInput {
  tenant_id: string;
  category_code: string;
  manifest_id: string;
  collection_run_reference: string;
  page_size?: number;
  max_pages_per_scope?: number;
  max_total_items?: number;
  max_total_pages?: number;
  now?: Date;
}

export interface ExternalStoreInventoryUnsignedSourceReceipt {
  tenant_id: string;
  category_code: string;
  manifest_id: string;
  source_kind: ExternalStoreInventoryProviderSourceKind;
  source_reference: string;
  collection_run_reference: string;
  status: 'COMPLETE';
  pagination_exhausted: true;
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
}

export interface ExternalStoreInventoryProviderSourceCapture {
  source_kind: ExternalStoreInventoryProviderSourceKind;
  source_reference: string;
  collection_run_reference: string;
  status: 'COMPLETE_UNATTESTED';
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
  started_at: string;
  completed_at: string;
  audit_references: string[];
  /** Direct input for the collector signer after result/proof files are staged read-only. */
  unsigned_source_receipt: ExternalStoreInventoryUnsignedSourceReceipt;
  /** Exact page payload bytes, in page order, newline-delimited. Stage as a read-only file. */
  result_artifact_bytes: Buffer;
  /** Exact v1 page-chain proof JSON bytes. Stage as a separate read-only file. */
  pagination_proof_bytes: Buffer;
}

export interface ExternalStoreInventoryProviderCapture {
  schema: typeof EXTERNAL_STORE_INVENTORY_PROVIDER_CAPTURE_SCHEMA;
  status: 'ENUMERATION_COMPLETE_UNATTESTED';
  tenant_id: string;
  category_code: string;
  manifest_id: string;
  collection_run_reference: string;
  generated_at: string;
  collector_principal_reference: string;
  read_only_policy_sha256: string;
  provider_policy_audit_reference: string;
  scope_discovery_reference: string;
  discovery_audit_reference: string;
  scope: ExternalStoreInventoryScope;
  scope_sha256: string;
  provider_scope_sha256: string;
  provider_scopes: ExternalStoreInventoryProviderScope[];
  scope_discovery_pages_fetched: number;
  source_captures: ExternalStoreInventoryProviderSourceCapture[];
  provider_native_inventory_complete: false;
  source_receipts_signable: false;
  manifest_eligible: false;
  destructive_action_permitted: false;
}

export interface ExternalStoreInventoryResidualIdentity {
  source_kind: ExternalStoreInventoryProviderSourceKind;
  scope: ExternalStoreInventoryProviderScope;
  resource_reference: string;
  generation_reference: string;
}

export interface ExternalStoreInventoryResidualProviderPage {
  source_kind: ExternalStoreInventoryProviderSourceKind;
  scope: ExternalStoreInventoryProviderScope;
  principal_reference: string;
  read_only_access_verified: boolean;
  write_permissions_absent: boolean;
  audit_reference: string;
  items: Array<{
    resource_reference: string;
    generation_reference: string;
  }>;
  next_page_token: string | null;
}

export interface ExternalStoreInventoryIndependentResidualGateway {
  /** Must use a dedicated identity distinct from collector, deleter and archive writer. */
  discoverScopes(): Promise<ExternalStoreInventoryProviderScopeDiscovery>;
  /** Independently re-enumerates a source catalog; read-only calls only. */
  listResidualPage(input: {
    source_kind: ExternalStoreInventoryProviderSourceKind;
    scope: ExternalStoreInventoryProviderScope;
    page_token: string | null;
    page_size: number;
    verification_reference: string;
  }): Promise<ExternalStoreInventoryResidualProviderPage>;
}

export interface ExternalStoreInventoryIndependentResidualScanInput {
  tenant_id: string;
  expected_scope: ExternalStoreInventoryScope;
  expected_scope_sha256: string;
  expected_provider_scopes: ExternalStoreInventoryProviderScope[];
  expected_provider_scope_sha256: string;
  candidate_identities: ExternalStoreInventoryResidualIdentity[];
  inventory_collector_principal_reference: string;
  deletion_executor_principal_reference: string;
  archive_writer_principal_references: string[];
  verification_reference: string;
  page_size?: number;
  max_pages_per_scope?: number;
  max_total_items?: number;
  max_total_pages?: number;
  now?: Date;
}

export interface ExternalStoreInventoryIndependentResidualScanResult {
  schema: typeof EXTERNAL_STORE_INVENTORY_INDEPENDENT_RESIDUAL_SCAN_SCHEMA;
  status: 'ZERO_RESIDUALS_OBSERVED' | 'RESIDUALS_FOUND';
  tenant_id: string;
  scanned_at: string;
  independent_verifier_principal_reference: string;
  verification_reference: string;
  scope_sha256: string;
  provider_scope_sha256: string;
  pages_fetched: number;
  resources_scanned: number;
  residuals: ExternalStoreInventoryResidualIdentity[];
  residual_manifest_sha256: string;
  independent_audit_references: string[];
  destructive_action_permitted: false;
  deletion_authorized: false;
  requires_independent_review: true;
}

function fail(message: string): never {
  throw new Error('External store provider evidence refused: ' + message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeReference(value: unknown, field: string): string {
  if (typeof value !== 'string' || !SAFE_REFERENCE.test(value) || value.includes('://')
    || /(secret|password|credential|access.?key|token)/i.test(value)) {
    return fail(field + ' must be a non-secret opaque reference');
  }
  return value;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value) ?? 'null';
  if (typeof value === 'string') {
    if (URL_WITH_CREDENTIALS.test(value) || ABSOLUTE_URL.test(value)) {
      return fail('provider record contains an absolute URL or embedded URL credential');
    }
    return JSON.stringify(value) ?? 'null';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return fail('provider record contains a non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (!isRecord(value)) return fail('provider record contains a non-JSON value');
  const entries = Object.keys(value).sort().map((key) => {
    if (SENSITIVE_KEY.test(key)) return fail('provider record contains a sensitive field name');
    return JSON.stringify(key) + ':' + canonicalJson(value[key]);
  });
  return '{' + entries.join(',') + '}';
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeScope(value: unknown): ExternalStoreInventoryProviderScope {
  if (!isRecord(value)) return fail('provider scope is malformed');
  return {
    provider_reference: safeReference(value.provider_reference, 'provider_reference'),
    account_reference: safeReference(value.account_reference, 'account_reference'),
    project_reference: value.project_reference === null
      ? null : safeReference(value.project_reference, 'project_reference'),
    region_reference: safeReference(value.region_reference, 'region_reference'),
  };
}

function scopeKey(scope: ExternalStoreInventoryProviderScope): string {
  return [
    scope.provider_reference,
    scope.account_reference,
    scope.project_reference ?? '',
    scope.region_reference,
  ].join('\u0000');
}

function canonicalProviderScopes(value: unknown): ExternalStoreInventoryProviderScope[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_SCOPES) {
    return fail('authoritative provider account/project/region discovery must return 1..' + MAX_SCOPES + ' explicit scopes');
  }
  const scopes = value.map(normalizeScope).sort((left, right) =>
    scopeKey(left) < scopeKey(right) ? -1 : scopeKey(left) > scopeKey(right) ? 1 : 0);
  const keys = scopes.map(scopeKey);
  if (new Set(keys).size !== keys.length) return fail('provider scope discovery contains duplicate provider/account/project/region tuples');
  return scopes;
}

function scopeDigest(scopes: ExternalStoreInventoryProviderScope[]): string {
  return sha256(canonicalJson(scopes));
}

function manifestScope(scopes: ExternalStoreInventoryProviderScope[]): ExternalStoreInventoryScope {
  const projects = [...new Set(scopes.flatMap((scope) => scope.project_reference === null ? [] : [scope.project_reference]))];
  return canonicalizeExternalStoreInventoryScope({
    provider_references: [...new Set(scopes.map((scope) => scope.provider_reference))],
    account_references: [...new Set(scopes.map((scope) => scope.account_reference))],
    project_references: projects,
    region_references: [...new Set(scopes.map((scope) => scope.region_reference))],
  });
}

function validateDiscovery(value: ExternalStoreInventoryProviderScopeDiscovery): {
  scopes: ExternalStoreInventoryProviderScope[];
  principal: string;
  attestationKeyId: string;
  attestationOwner: string;
  discovery: string;
  discoveryAudit: string;
  policyAudit: string;
  policyDigest: string;
  pagesFetched: number;
} {
  if (!isRecord(value)) return fail('provider scope discovery evidence is missing');
  const scopes = canonicalProviderScopes(value.scopes);
  const principal = safeReference(value.principal_reference, 'provider inventory collector principal');
  if (typeof value.attestation_key_id !== 'string' || !KEY_ID.test(value.attestation_key_id)) {
    return fail('provider collector attestation key ID is invalid');
  }
  const attestationOwner = safeReference(value.attestation_owner_reference, 'provider collector attestation owner');
  const discovery = safeReference(value.discovery_reference, 'provider scope discovery reference');
  const discoveryAudit = safeReference(value.discovery_audit_reference, 'provider scope discovery audit reference');
  const policyAudit = safeReference(value.provider_policy_audit_reference, 'provider read-only policy audit reference');
  if (typeof value.read_only_policy_sha256 !== 'string' || !SHA256.test(value.read_only_policy_sha256)) {
    return fail('provider read-only policy evidence must include its SHA-256 digest');
  }
  if (value.read_only_access_verified !== true || value.write_permissions_absent !== true) {
    return fail('provider discovery identity is not verified read-only or has write capabilities');
  }
  if (value.all_accounts_discovered !== true || value.all_projects_discovered !== true
    || value.all_regions_discovered !== true || value.pagination_exhausted !== true) {
    return fail('authoritative provider account/project/region discovery is incomplete');
  }
  if (!Number.isSafeInteger(value.pages_fetched) || value.pages_fetched < 1 || value.pages_fetched > MAX_TOTAL_PAGES) {
    return fail('provider scope discovery page count is outside its bounded limit');
  }
  return {
    scopes, principal, attestationKeyId: value.attestation_key_id, attestationOwner,
    discovery, discoveryAudit, policyAudit,
    policyDigest: value.read_only_policy_sha256, pagesFetched: value.pages_fetched,
  };
}

function validateBounds(input: {
  page_size?: number;
  max_pages_per_scope?: number;
  max_total_items?: number;
  max_total_pages?: number;
  now?: Date;
}): { pageSize: number; maxPages: number; maxItems: number; maxTotalPages: number; now: Date } {
  const pageSize = input.page_size ?? DEFAULT_PAGE_SIZE;
  const maxPages = input.max_pages_per_scope ?? DEFAULT_MAX_PAGES_PER_SCOPE;
  const maxItems = input.max_total_items ?? DEFAULT_MAX_TOTAL_ITEMS;
  const maxTotalPages = input.max_total_pages ?? DEFAULT_MAX_TOTAL_PAGES;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE
    || !Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > MAX_PAGES_PER_SCOPE
    || !Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > MAX_TOTAL_ITEMS
    || !Number.isSafeInteger(maxTotalPages) || maxTotalPages < 1 || maxTotalPages > MAX_TOTAL_PAGES) {
    return fail('provider inventory bounds are outside supported limits');
  }
  const now = input.now ?? new Date();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return fail('capture clock is invalid');
  return { pageSize, maxPages, maxItems, maxTotalPages, now };
}

function validateCaptureInput(input: ExternalStoreInventoryProviderCaptureInput): void {
  if (!isRecord(input) || typeof input.tenant_id !== 'string' || !UUID.test(input.tenant_id)
    || typeof input.manifest_id !== 'string' || !UUID.test(input.manifest_id)
    || typeof input.category_code !== 'string' || !/^[A-Z][A-Z0-9_]{1,63}$/.test(input.category_code)) {
    return fail('tenant, manifest and category identity are invalid');
  }
  const runReference = safeReference(input.collection_run_reference, 'collection_run_reference');
  if (runReference.length + 1 + 63 > 200) {
    return fail('collection_run_reference is too long to derive seven unique source run references');
  }
}

function artifactReference(manifestId: string, kind: string, type: 'result' | 'pagination'): string {
  return [
    'external.inventory',
    manifestId.replace(/-/g, ''),
    kind.toLowerCase().replace(/_/g, '.'),
    type,
  ].join('.');
}

function sourceSuffix(kind: ExternalStoreInventoryProviderSourceKind): string {
  return kind.toLowerCase().replace(/_/g, '.');
}

function validateQueryDefinition(value: unknown): ExternalStoreInventoryProviderQueryDefinition {
  if (!isRecord(value)
    || typeof value.operation !== 'string' || !/^[A-Z][A-Z0-9_]{1,63}$/.test(value.operation)
    || typeof value.api_version !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value.api_version)
    || !isRecord(value.filters)) {
    return fail('provider source query definition is malformed');
  }
  const canonical = canonicalJson(value.filters);
  if (Buffer.byteLength(canonical, 'utf8') > 64 * 1024) return fail('provider source query filters exceed the supported size');
  return { operation: value.operation, api_version: value.api_version, filters: JSON.parse(canonical) as Record<string, unknown> };
}

function queryDigest(
  kind: ExternalStoreInventoryProviderSourceKind,
  scopes: ExternalStoreInventoryProviderScope[],
  providerScopeSha256: string,
  definition: ExternalStoreInventoryProviderQueryDefinition,
): string {
  return sha256(canonicalJson({
    schema: 'factoryos.external-store-inventory-provider-query/v1',
    source_kind: kind,
    provider_scope_sha256: providerScopeSha256,
    scopes,
    definition,
  }));
}

function normalizeItems(
  items: unknown,
  allowedScopes: ExternalStoreInventoryProviderScope[],
  kind: ExternalStoreInventoryProviderSourceKind,
  globalReferences: Set<string>,
): Array<{ scope: ExternalStoreInventoryProviderScope; reference: string; value: Record<string, unknown> }> {
  if (!Array.isArray(items)) return fail(kind + ' provider page items must be an array');
  const allowedScopeKeys = new Set(allowedScopes.map(scopeKey));
  return items.map((candidate, index) => {
    if (!isRecord(candidate) || !isRecord(candidate.value)) return fail(kind + ' contains malformed provider item ' + index);
    const scope = normalizeScope(candidate.scope);
    if (!allowedScopeKeys.has(scopeKey(scope))) return fail(kind + ' returned a resource outside the authoritative provider scope set');
    const reference = safeReference(candidate.reference, kind + ' provider resource reference');
    const identity = [scopeKey(scope), reference].join('\u0000');
    if (globalReferences.has(identity)) return fail(kind + ' contains a duplicate resource reference in one provider scope');
    globalReferences.add(identity);
    const valueText = canonicalJson(candidate.value);
    if (Buffer.byteLength(valueText, 'utf8') > MAX_ITEM_BYTES) return fail(kind + ' contains an oversized normalized provider record');
    return { scope, reference, value: JSON.parse(valueText) as Record<string, unknown> };
  });
}

async function captureSource(
  gateway: ExternalStoreInventoryProviderGateway,
  kind: ExternalStoreInventoryProviderSourceKind,
  scopes: ExternalStoreInventoryProviderScope[],
  providerScopeSha256: string,
  principal: string,
  manifestScopeSha256: string,
  manifestId: string,
  tenantId: string,
  categoryCode: string,
  attestationKeyId: string,
  attestationOwner: string,
  baseRunReference: string,
  startedAt: string,
  bounds: { pageSize: number; maxPages: number; now: Date },
  budgets: { items: { total: number; maximum: number }; pages: { total: number; maximum: number } },
): Promise<ExternalStoreInventoryProviderSourceCapture> {
  const definition = validateQueryDefinition(gateway.describeSourceQuery({ source_kind: kind, scopes }));
  const querySha = queryDigest(kind, scopes, providerScopeSha256, definition);
  const referenceSet = new Set<string>();
  const pageBytes: Buffer[] = [];
  const pageProofs: Array<Record<string, unknown>> = [];
  const auditReferences = new Set<string>();
  let itemCount = 0;
  let pagesFetched = 0;
  let byteOffset = 0;
  let token: string | null = null;
  let requestCursorSha = externalInventoryInitialCursorDigest();
  const seenTokens = new Set<string>();
  const allowedScopeKeys = new Set(scopes.map(scopeKey));
  const coveredScopeKeys = new Set<string>();
  const pageCountByScope = new Map<string, number>();

  do {
    if (budgets.pages.total >= budgets.pages.maximum) return fail('external inventory exceeded its global page budget');
    budgets.pages.total += 1;
    const page = await gateway.listSourcePage({
      source_kind: kind, scopes, provider_scope_sha256: providerScopeSha256,
      query_definition: definition, query_sha256: querySha,
      page_token: token, page_size: bounds.pageSize,
    });
    if (!isRecord(page) || page.provider_scope_sha256 !== providerScopeSha256) {
      return fail(kind + ' page does not bind to the authoritative provider/account/project/region scope digest');
    }
    if (page.principal_reference !== principal || page.read_only_access_verified !== true
      || page.write_permissions_absent !== true || page.query_sha256 !== querySha) {
      return fail(kind + ' page used an unexpected principal, non-read-only identity or different query digest');
    }
    const auditReference = safeReference(page.audit_reference, kind + ' provider query audit reference');
    auditReferences.add(auditReference);
    if (!Array.isArray(page.scopes_covered) || page.scopes_covered.length < 1) {
      return fail(kind + ' page must identify at least one provider scope covered by this query page');
    }
    const pageScopeKeys = new Set<string>();
    for (const rawScope of page.scopes_covered) {
      const pageScopeKey = scopeKey(normalizeScope(rawScope));
      if (!allowedScopeKeys.has(pageScopeKey) || pageScopeKeys.has(pageScopeKey)) {
        return fail(kind + ' page scope coverage is outside the authoritative scope set or duplicated');
      }
      pageScopeKeys.add(pageScopeKey);
      coveredScopeKeys.add(pageScopeKey);
      const scopePageCount = (pageCountByScope.get(pageScopeKey) ?? 0) + 1;
      pageCountByScope.set(pageScopeKey, scopePageCount);
      if (scopePageCount > bounds.maxPages) return fail(kind + ' exceeded its per-provider-scope page limit');
    }
    if (!Array.isArray(page.items) || page.items.length > bounds.pageSize) {
      return fail(kind + ' page items must be an array no larger than the requested page size');
    }
    if (page.items.some((item) => !isRecord(item) || !pageScopeKeys.has(scopeKey(normalizeScope(item.scope))))) {
      return fail(kind + ' page contains an item outside the page scope coverage declaration');
    }
    const items = normalizeItems(page.items, scopes, kind, referenceSet);
    const dataBytes = Buffer.from(canonicalJson(items) + '\n', 'utf8');
    if (dataBytes.length < 1 || dataBytes.length > MAX_ITEM_BYTES * bounds.pageSize) {
      return fail(kind + ' page data payload exceeds its bounded page response size');
    }
    const endOffset = byteOffset + dataBytes.length;
    if (!Number.isSafeInteger(endOffset)) return fail(kind + ' result artifact byte offset overflowed');
    if (endOffset > MAX_RESULT_ARTIFACT_BYTES) {
      return fail(kind + ' result artifact exceeded its 16 MiB limit before buffering another page');
    }
    if (pagesFetched + 1 > MAX_PAGINATION_PROOF_PAGES) {
      return fail(kind + ' exceeded the 10,000-page pagination proof limit');
    }
    pageBytes.push(dataBytes);
    const next = page.next_page_token;
    if (next !== null && (typeof next !== 'string' || Buffer.byteLength(next, 'utf8') < 1
      || Buffer.byteLength(next, 'utf8') > MAX_CURSOR_BYTES)) {
      return fail(kind + ' returned an invalid provider continuation token');
    }
    if (next !== null && (seenTokens.has(next) || next === token)) {
      return fail(kind + ' returned a repeated provider continuation token');
    }
    if (next !== null) seenTokens.add(next);
    pageProofs.push({
      page_number: pagesFetched + 1,
      request_cursor_sha256: requestCursorSha,
      next_cursor_sha256: next === null ? null : sha256(next),
      response_offset_bytes: byteOffset,
      response_size_bytes: dataBytes.length,
      response_sha256: sha256(dataBytes),
      item_count: items.length,
    });
    pagesFetched += 1;
    if (pagesFetched > bounds.maxPages * scopes.length) {
      return fail(kind + ' exceeded its aggregate provider scope page limit');
    }
    itemCount += items.length;
    byteOffset = endOffset;
    budgets.items.total += items.length;
    if (itemCount > MAX_TOTAL_ITEMS || budgets.items.total > budgets.items.maximum) {
      return fail('external inventory exceeded its global item budget');
    }
    if (next !== null) requestCursorSha = sha256(next);
    token = next;
  } while (token !== null);

  if (coveredScopeKeys.size !== allowedScopeKeys.size
    || [...allowedScopeKeys].some((key) => !coveredScopeKeys.has(key))) {
    return fail(kind + ' provider pagination completed without covering every authoritative account/project/region scope');
  }
  if (pagesFetched < 1) return fail(kind + ' did not produce any provider pages');
  const resultBytes = Buffer.concat(pageBytes);
  const resultDigest = sha256(resultBytes);
  const kindSuffix = sourceSuffix(kind);
  const sourceReference = 'provider.inventory.' + kindSuffix;
  const sourceRunReference = baseRunReference + '.' + kindSuffix;
  const proof = {
    schema: EXTERNAL_STORE_INVENTORY_PAGINATION_PROOF_SCHEMA,
    tenant_id: '',
    category_code: '',
    manifest_id: manifestId.toLowerCase(),
    source_kind: kind,
    source_reference: sourceReference,
    collection_run_reference: sourceRunReference,
    scope_sha256: manifestScopeSha256,
    query_sha256: querySha,
    result_artifact_reference: artifactReference(manifestId, kind, 'result'),
    result_sha256: resultDigest,
    result_size_bytes: resultBytes.length,
    pagination_exhausted: true,
    total_pages: pagesFetched,
    total_items: itemCount,
    pages: pageProofs,
  };
  const proofBytes = Buffer.from(JSON.stringify(proof), 'utf8');
  if (resultBytes.length > MAX_RESULT_ARTIFACT_BYTES || proofBytes.length > MAX_PAGINATION_PROOF_BYTES) {
    return fail(kind + ' result or pagination proof artifact exceeds 16 MiB');
  }
  const resultArtifactReference = proof.result_artifact_reference;
  const paginationProofReference = artifactReference(manifestId, kind, 'pagination');
  const completedAt = bounds.now.toISOString();
  const unsignedSourceReceipt: ExternalStoreInventoryUnsignedSourceReceipt = {
    tenant_id: tenantId,
    category_code: categoryCode,
    manifest_id: manifestId.toLowerCase(),
    source_kind: kind,
    source_reference: sourceReference,
    collection_run_reference: sourceRunReference,
    status: 'COMPLETE',
    pagination_exhausted: true,
    pages_fetched: pagesFetched,
    item_count: itemCount,
    result_sha256: resultDigest,
    result_artifact_reference: resultArtifactReference,
    result_artifact_size_bytes: resultBytes.length,
    query_sha256: querySha,
    pagination_proof_reference: paginationProofReference,
    pagination_proof_sha256: sha256(proofBytes),
    pagination_proof_size_bytes: proofBytes.length,
    scope_sha256: manifestScopeSha256,
    started_at: startedAt,
    completed_at: completedAt,
    attestation_key_id: attestationKeyId,
    attestation_owner_reference: attestationOwner,
  };
  return {
    source_kind: kind,
    source_reference: sourceReference,
    collection_run_reference: sourceRunReference,
    status: 'COMPLETE_UNATTESTED',
    pages_fetched: pagesFetched,
    item_count: itemCount,
    query_sha256: querySha,
    result_sha256: resultDigest,
    result_artifact_reference: proof.result_artifact_reference,
    result_artifact_size_bytes: resultBytes.length,
    pagination_proof_reference: artifactReference(manifestId, kind, 'pagination'),
    pagination_proof_sha256: sha256(proofBytes),
    pagination_proof_size_bytes: proofBytes.length,
    scope_sha256: manifestScopeSha256,
    started_at: startedAt,
    completed_at: completedAt,
    audit_references: [...auditReferences].sort(),
    unsigned_source_receipt: unsignedSourceReceipt,
    result_artifact_bytes: resultBytes,
    pagination_proof_bytes: proofBytes,
  };
}

/**
 * Captures all seven external-store discovery catalogs across the provider's complete
 * account/project/region inventory. It creates exact result/proof files, but does not
 * sign receipts or make the provider claims eligible for acceptance.
 */
export async function captureExternalStoreInventoryProvider(
  gateway: ExternalStoreInventoryProviderGateway,
  input: ExternalStoreInventoryProviderCaptureInput,
): Promise<ExternalStoreInventoryProviderCapture> {
  if (!gateway || typeof gateway.discoverScopes !== 'function'
    || typeof gateway.describeSourceQuery !== 'function' || typeof gateway.listSourcePage !== 'function') {
    return fail('a provider-specific read-only external inventory gateway is not registered');
  }
  validateCaptureInput(input);
  const bounds = validateBounds(input);
  const startedAt = bounds.now.toISOString();
  const discovery = validateDiscovery(await gateway.discoverScopes());
  if (discovery.pagesFetched > bounds.maxTotalPages) return fail('provider scope discovery exceeded the total page budget');
  const scope = manifestScope(discovery.scopes);
  const manifestScopeSha256 = digestExternalStoreInventoryScope(scope);
  const providerScopeSha256 = scopeDigest(discovery.scopes);
  const itemBudget = { total: 0, maximum: bounds.maxItems };
  const pageBudget = { total: discovery.pagesFetched, maximum: bounds.maxTotalPages };
  const sourceCaptures: ExternalStoreInventoryProviderSourceCapture[] = [];
  for (const kind of EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS) {
    const captured = await captureSource(
      gateway, kind, discovery.scopes, providerScopeSha256, discovery.principal,
      manifestScopeSha256, input.manifest_id, input.tenant_id.toLowerCase(), input.category_code,
      discovery.attestationKeyId, discovery.attestationOwner, input.collection_run_reference,
      startedAt, bounds, { items: itemBudget, pages: pageBudget },
    );
    const proofObject = JSON.parse(captured.pagination_proof_bytes.toString('utf8')) as Record<string, unknown>;
    proofObject.tenant_id = input.tenant_id.toLowerCase();
    proofObject.category_code = input.category_code;
    const proofBytes = Buffer.from(JSON.stringify(proofObject), 'utf8');
    if (proofBytes.length > MAX_PAGINATION_PROOF_BYTES) return fail(kind + ' pagination proof exceeds 16 MiB after tenant/category binding');
    captured.pagination_proof_bytes = proofBytes;
    captured.pagination_proof_sha256 = sha256(proofBytes);
    captured.pagination_proof_size_bytes = proofBytes.length;
    captured.unsigned_source_receipt.pagination_proof_sha256 = captured.pagination_proof_sha256;
    captured.unsigned_source_receipt.pagination_proof_size_bytes = captured.pagination_proof_size_bytes;
    sourceCaptures.push(captured);
  }
  const completedSources = sourceCaptures;
  return {
    schema: EXTERNAL_STORE_INVENTORY_PROVIDER_CAPTURE_SCHEMA,
    status: 'ENUMERATION_COMPLETE_UNATTESTED',
    tenant_id: input.tenant_id.toLowerCase(),
    category_code: input.category_code,
    manifest_id: input.manifest_id.toLowerCase(),
    collection_run_reference: input.collection_run_reference,
    generated_at: bounds.now.toISOString(),
    collector_principal_reference: discovery.principal,
    read_only_policy_sha256: discovery.policyDigest,
    provider_policy_audit_reference: discovery.policyAudit,
    scope_discovery_reference: discovery.discovery,
    discovery_audit_reference: discovery.discoveryAudit,
    scope,
    scope_sha256: manifestScopeSha256,
    provider_scope_sha256: providerScopeSha256,
    provider_scopes: discovery.scopes,
    scope_discovery_pages_fetched: discovery.pagesFetched,
    source_captures: completedSources,
    provider_native_inventory_complete: false,
    source_receipts_signable: false,
    manifest_eligible: false,
    destructive_action_permitted: false,
  };
}

function residualIdentityKey(value: ExternalStoreInventoryResidualIdentity): string {
  return [
    value.source_kind, scopeKey(value.scope), value.resource_reference, value.generation_reference,
  ].join('\u0000');
}

function normalizeResidualIdentity(
  value: unknown,
  expectedSourceKind: ExternalStoreInventoryProviderSourceKind,
): ExternalStoreInventoryResidualIdentity {
  if (!isRecord(value) || value.source_kind !== expectedSourceKind) {
    return fail('independent residual gateway returned a malformed or unexpected source kind');
  }
  return {
    source_kind: expectedSourceKind,
    scope: normalizeScope(value.scope),
    resource_reference: safeReference(value.resource_reference, 'residual provider resource reference'),
    generation_reference: safeReference(value.generation_reference, 'residual provider generation reference'),
  };
}

function canonicalScopeSet(value: unknown): ExternalStoreInventoryProviderScope[] {
  return canonicalProviderScopes(value);
}

function scopeSetText(scopes: ExternalStoreInventoryProviderScope[]): string {
  return canonicalScopeSet(scopes).map(scopeKey).join('\n');
}

/**
 * Re-enumerates all seven catalogs through a separate read-only principal and matches
 * the exact immutable resource generations selected for independent verification.
 * A zero-result scan is observational only, never deletion authorization or acceptance.
 */
export async function scanExternalStoreInventoryResidualsIndependently(
  gateway: ExternalStoreInventoryIndependentResidualGateway,
  input: ExternalStoreInventoryIndependentResidualScanInput,
): Promise<ExternalStoreInventoryIndependentResidualScanResult> {
  if (!gateway || typeof gateway.discoverScopes !== 'function' || typeof gateway.listResidualPage !== 'function') {
    return fail('an independent read-only residual gateway is not registered');
  }
  if (!isRecord(input) || typeof input.tenant_id !== 'string' || !UUID.test(input.tenant_id)) {
    return fail('independent residual scan tenant identity is invalid');
  }
  const verificationReference = safeReference(input.verification_reference, 'verification_reference');
  const inventoryPrincipal = safeReference(input.inventory_collector_principal_reference, 'inventory collector principal');
  const deletionPrincipal = safeReference(input.deletion_executor_principal_reference, 'deletion executor principal');
  if (!Array.isArray(input.archive_writer_principal_references)
    || input.archive_writer_principal_references.length > MAX_REFERENCE_SET) {
    return fail('archive writer principal list is malformed or exceeds its bound');
  }
  const archivePrincipals = input.archive_writer_principal_references.map((item) =>
    safeReference(item, 'archive writer principal'));
  const forbiddenPrincipals = new Set([inventoryPrincipal, deletionPrincipal, ...archivePrincipals]);
  const expectedProviderScopes = canonicalScopeSet(input.expected_provider_scopes);
  if (scopeSetText(expectedProviderScopes) !== scopeSetText(input.expected_provider_scopes)) {
    return fail('expected provider scopes are not canonical');
  }
  if (!SHA256.test(input.expected_provider_scope_sha256)
    || scopeDigest(expectedProviderScopes) !== input.expected_provider_scope_sha256) {
    return fail('expected provider scope digest does not match its canonical scope tuples');
  }
  const expectedManifestScope = canonicalizeExternalStoreInventoryScope(input.expected_scope);
  if (!SHA256.test(input.expected_scope_sha256)
    || digestExternalStoreInventoryScope(expectedManifestScope) !== input.expected_scope_sha256) {
    return fail('expected manifest scope digest does not match its canonical provider/account/project/region sets');
  }
  const expectedScopeFromTuples = manifestScope(expectedProviderScopes);
  if (digestExternalStoreInventoryScope(expectedScopeFromTuples) !== input.expected_scope_sha256) {
    return fail('provider scope tuples do not reconcile to the expected inventory manifest scope');
  }
  if (!Array.isArray(input.candidate_identities) || input.candidate_identities.length > MAX_TOTAL_ITEMS) {
    return fail('independent residual candidate set is malformed or exceeds the item bound');
  }
  const candidates = new Map<string, ExternalStoreInventoryResidualIdentity>();
  for (const raw of input.candidate_identities) {
    if (!isRecord(raw) || typeof raw.source_kind !== 'string'
      || !EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS.includes(raw.source_kind as ExternalStoreInventoryProviderSourceKind)) {
      return fail('independent residual candidate has an unsupported source kind');
    }
    const normalized = normalizeResidualIdentity(raw, raw.source_kind as ExternalStoreInventoryProviderSourceKind);
    if (!expectedProviderScopes.some((scope) => scopeKey(scope) === scopeKey(normalized.scope))) {
      return fail('residual candidate is outside the expected provider scope');
    }
    const key = residualIdentityKey(normalized);
    if (candidates.has(key)) return fail('independent residual candidate set contains duplicate identities');
    candidates.set(key, normalized);
  }
  const bounds = validateBounds(input);
  const discovery = validateDiscovery(await gateway.discoverScopes());
  if (forbiddenPrincipals.has(discovery.principal)) {
    return fail('independent residual scanner reuses an inventory, deletion or archive-writer principal');
  }
  if (scopeSetText(discovery.scopes) !== scopeSetText(expectedProviderScopes)
    || scopeDigest(discovery.scopes) !== input.expected_provider_scope_sha256) {
    return fail('independent residual discovery does not match the exact expected provider/account/project/region scope');
  }
  if (discovery.pagesFetched > bounds.maxTotalPages) {
    return fail('independent residual discovery exceeded its total page budget');
  }
  const residuals = new Map<string, ExternalStoreInventoryResidualIdentity>();
  const auditReferences = new Set([discovery.discoveryAudit, discovery.policyAudit]);
  const pageBudget = { total: discovery.pagesFetched, maximum: bounds.maxTotalPages };
  let resourcesScanned = 0;
  for (const sourceKind of EXTERNAL_STORE_INVENTORY_PROVIDER_SOURCE_KINDS) {
    for (const scope of expectedProviderScopes) {
      let token: string | null = null;
      const seenTokens = new Set<string>();
      let pagesForScope = 0;
      do {
        if (pageBudget.total >= pageBudget.maximum) return fail('independent residual scan exceeded its total page budget');
        pageBudget.total += 1;
        const page = await gateway.listResidualPage({
          source_kind: sourceKind, scope, page_token: token, page_size: bounds.pageSize,
          verification_reference: verificationReference,
        });
        if (!isRecord(page) || page.source_kind !== sourceKind
          || scopeKey(normalizeScope(page.scope)) !== scopeKey(scope)) {
          return fail('independent residual page was returned for an unexpected source or provider scope');
        }
        if (page.principal_reference !== discovery.principal || page.read_only_access_verified !== true
          || page.write_permissions_absent !== true) {
          return fail('independent residual page did not use its verified read-only principal');
        }
        auditReferences.add(safeReference(page.audit_reference, 'independent residual query audit reference'));
        if (!Array.isArray(page.items) || page.items.length > bounds.pageSize) {
          return fail('independent residual page must be an array no larger than the requested page size');
        }
        pagesForScope += 1;
        if (pagesForScope > bounds.maxPages) return fail('independent residual scan exceeded its per-scope page limit');
        for (const raw of page.items) {
          const item = normalizeResidualIdentity({ ...raw, source_kind: sourceKind, scope }, sourceKind);
          const key = residualIdentityKey(item);
          if (residuals.has(key)) return fail('independent residual gateway returned a duplicate provider resource generation');
          residuals.set(key, item);
          resourcesScanned += 1;
          if (resourcesScanned > bounds.maxItems) return fail('independent residual scan exceeded its total resource budget');
        }
        const next = page.next_page_token;
        if (next !== null && (typeof next !== 'string' || Buffer.byteLength(next, 'utf8') < 1
          || Buffer.byteLength(next, 'utf8') > MAX_CURSOR_BYTES)) {
          return fail('independent residual gateway returned an invalid continuation token');
        }
        if (next !== null) {
          if (seenTokens.has(next)) return fail('independent residual gateway returned a repeated continuation token');
          seenTokens.add(next);
        }
        token = next;
      } while (token !== null);
    }
  }
  const matchingResiduals = [...candidates.entries()].flatMap(([key, candidate]) =>
    residuals.has(key) ? [candidate] : []).sort((left, right) =>
    residualIdentityKey(left).localeCompare(residualIdentityKey(right)));
  const now = bounds.now.toISOString();
  return {
    schema: EXTERNAL_STORE_INVENTORY_INDEPENDENT_RESIDUAL_SCAN_SCHEMA,
    status: matchingResiduals.length === 0 ? 'ZERO_RESIDUALS_OBSERVED' : 'RESIDUALS_FOUND',
    tenant_id: input.tenant_id.toLowerCase(),
    scanned_at: now,
    independent_verifier_principal_reference: discovery.principal,
    verification_reference: verificationReference,
    scope_sha256: input.expected_scope_sha256,
    provider_scope_sha256: input.expected_provider_scope_sha256,
    pages_fetched: pageBudget.total,
    resources_scanned: resourcesScanned,
    residuals: matchingResiduals,
    residual_manifest_sha256: sha256(canonicalJson(matchingResiduals)),
    independent_audit_references: [...auditReferences].sort(),
    destructive_action_permitted: false,
    deletion_authorized: false,
    requires_independent_review: true,
  };
}
