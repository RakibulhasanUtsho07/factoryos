import { jest } from '@jest/globals';
import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { SaasTenantPropagationService } from './saas-tenant-propagation.service';
import { BackupCopyClassEvidenceArtifactReader } from './backup-copy-class-evidence-artifact-reader';
import type { BackupCopyEvidenceMountVerifier } from './backup-copy-class-evidence-mount-verifier';

const tenant = '16000000-0000-4000-8000-000000000001';
const requester = '16010000-0000-4000-8000-000000000001';
const reviewer = '16010000-0000-4000-8000-000000000002';
const postgresExecutor = '16010000-0000-4000-8000-000000000003';
const propagationExecutor = '16010000-0000-4000-8000-000000000004';
const independentAttestor = '16010000-0000-4000-8000-000000000005';
const requestId = '16020000-0000-4000-8000-000000000001';
const sourceDigest = 'a'.repeat(64);

describe('SaasTenantPropagationService', () => {
  const clientQuery = jest.fn<(...args: unknown[]) => Promise<{ rows: unknown[] }>>();
  const database = {
    query: jest.fn<(...args: unknown[]) => Promise<{ rows: unknown[] }>>(),
    transaction: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
  };
  const iam = { authorize: jest.fn<(...args: unknown[]) => Promise<void>>() };
  const audit = { recordWithClient: jest.fn<(...args: unknown[]) => Promise<string>>() };
  const adapter = {
    storeKind: 'OBJECT_STORAGE' as const,
    adapterKey: 'object-store.v1',
    adapterVersion: '1.0.0',
    isConfigured: jest.fn<(...args: unknown[]) => Promise<boolean>>(),
    prepare: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    erase: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    verify: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    recover: jest.fn<(...args: unknown[]) => Promise<void>>(),
  };
  let service: SaasTenantPropagationService;

  beforeEach(() => {
    jest.resetAllMocks();
    iam.authorize.mockResolvedValue(undefined);
    audit.recordWithClient.mockResolvedValue('audit-event');
    adapter.isConfigured.mockResolvedValue(true);
    database.transaction.mockImplementation(async (...args: unknown[]) => {
      const callback = args.find((value) => typeof value === 'function') as
        ((client: unknown) => Promise<unknown>) | undefined;
      if (!callback) throw new Error('transaction callback is required');
      return callback({ query: clientQuery } as never);
    });
    clientQuery.mockImplementation(async (...args: unknown[]) => {
      const sql = String(args[0]);
      if (sql.includes('FROM tenants')) return { rows: [{ id: tenant }] };
      if (sql.includes('FROM saas_tenant_data_erasure_requests') && sql.includes('FOR UPDATE')) {
        return { rows: [{
          tenant_id: tenant, request_id: requestId, version: 1, row_version: 4,
          status: 'PROPAGATION_PENDING', categories: ['BUSINESS_DATA'],
          export_transfer_id: '16030000-0000-4000-8000-000000000001', export_transfer_version: 1,
          export_bundle_digest: sourceDigest, requested_by_user_id: requester,
          reviewed_by_user_id: reviewer, execution_started_by_user_id: postgresExecutor,
          execution_run_id: '16040000-0000-4000-8000-000000000001',
          execution_manifest_digest: 'b'.repeat(64),
        }] };
      }
      if (sql.includes('FROM saas_tenant_external_propagation_runs') && sql.includes('idempotency_key')) return { rows: [] };
      if (sql.includes('FROM saas_tenant_data_transfers')) {
        return { rows: [{ source_manifest: { categories: ['BUSINESS_DATA'] }, source_bundle_digest: sourceDigest, actor_user_id: requester }] };
      }
      if (sql.includes('FROM saas_tenant_data_export_preservation_attestations')) {
        return { rows: [{ verified_by_user_id: independentAttestor }] };
      }
      if (sql.includes('FROM saas_tenant_data_legal_holds')) return { rows: [] };
      if (sql.includes('FROM saas_tenant_data_retention_policies')) {
        return { rows: [{ category_code: 'BUSINESS_DATA', version: 1, disposition: 'DELETE' }] };
      }
      if (sql.includes('FROM saas_tenant_external_data_targets')) return { rows: [] };
      if (sql.includes('FROM public.saas_tenant_external_copy_coverage_decisions')) return { rows: [] };
      throw new Error('unexpected SQL in no-target closure test: ' + sql);
    });
    const testMountVerifier: BackupCopyEvidenceMountVerifier = { assertPathMountedReadOnly: async () => undefined };
    service = new SaasTenantPropagationService(database as never, iam as never, audit as never, new BackupCopyClassEvidenceArtifactReader(testMountVerifier as never), [adapter as never]);
  });

  it('does not call a provider or complete erasure when a required external-copy class has no reviewed target', async () => {
    await expect(service.propagateErasure(tenant, propagationExecutor, requestId, {
      expected_version: 4,
      reason: 'Verify all external copies after PostgreSQL erasure',
      idempotency_key: 'propagate-run-160-v1',
    })).rejects.toBeInstanceOf(ConflictException);

    expect(iam.authorize).toHaveBeenCalledWith(propagationExecutor, tenant, 'saas.data_retention.propagate');
    expect(adapter.prepare).not.toHaveBeenCalled();
    expect(adapter.erase).not.toHaveBeenCalled();
    expect(adapter.verify).not.toHaveBeenCalled();
    expect(clientQuery.mock.calls.some((call) => String(call[0]).includes('INSERT INTO saas_tenant_external_propagation_runs'))).toBe(false);
    expect(clientQuery.mock.calls.some((call) => String(call[0]).includes("SET status='VERIFIED'"))).toBe(false);
    expect(audit.recordWithClient).not.toHaveBeenCalled();
  });

  it('refuses to activate search, vector, learning-artifact, external-provider and replica targets without selected provider adapters', async () => {
    const unsupportedKinds = ['SEARCH_INDEX', 'VECTOR_STORE', 'LEARNING_ARTIFACT', 'EXTERNAL_PROVIDER', 'REPLICA'] as const;
    for (const [index, storeKind] of unsupportedKinds.entries()) {
      const targetId = 'unconfigured-' + storeKind.toLowerCase();
      database.query.mockResolvedValue({
        rows: [{
          id: '16050000-0000-4000-8000-' + String(index + 10).padStart(12, '0'),
          tenant_id: tenant,
          target_id: targetId,
          store_kind: storeKind,
          adapter_key: 'unselected.' + storeKind.toLowerCase() + '.v1',
          config_reference: 'provider-scope.' + storeKind.toLowerCase(),
          categories: ['BUSINESS_DATA'],
          required: true,
          status: 'PENDING',
          registered_by_user_id: requester,
        }],
      } as never);

      await expect(service.reviewTarget(tenant, reviewer, targetId, {
        decision: 'APPROVE',
        expected_status: 'PENDING',
        reason: 'Provider and tenant data ownership have not been selected and reviewed',
      })).rejects.toThrow('No provider adapter registered for target ' + targetId);
    }
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it('refuses to activate a registered adapter when its deployment configuration is unavailable', async () => {
    const targetRow = {
      id: '16050000-0000-4000-8000-000000000002',
      tenant_id: tenant,
      target_id: 'object-store-main',
      store_kind: 'OBJECT_STORAGE',
      adapter_key: 'object-store.v1',
      config_reference: 'factoryos-object-store-prod-v1',
      categories: ['BUSINESS_DATA'],
      required: true,
      status: 'PENDING',
      registered_by_user_id: requester,
    };
    database.query.mockResolvedValue({ rows: [targetRow] } as never);
    adapter.isConfigured.mockResolvedValue(false);

    await expect(service.reviewTarget(tenant, reviewer, 'object-store-main', {
      decision: 'APPROVE',
      expected_status: 'PENDING',
      reason: 'Config reference must resolve before activation',
    })).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(adapter.isConfigured).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: tenant,
      targetId: 'object-store-main',
      storeKind: 'OBJECT_STORAGE',
      adapterKey: 'object-store.v1',
      configReference: 'factoryos-object-store-prod-v1',
    }));
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it('requires a propagation actor distinct from the requester, reviewer and PostgreSQL executor', async () => {
    await expect(service.propagateErasure(tenant, reviewer, requestId, {
      expected_version: 4,
      reason: 'Separate executor check',
      idempotency_key: 'propagate-separation-v1',
    })).rejects.toBeInstanceOf(ConflictException);
    expect(adapter.prepare).not.toHaveBeenCalled();
    expect(adapter.erase).not.toHaveBeenCalled();
  });

  it('redacts raw source manifests and provider configuration references from propagation history', async () => {
    database.query.mockResolvedValue({ rows: [{
      run_id: '16060000-0000-4000-8000-000000000001', status: 'PARTIAL',
      manifest_digest: null, target_count: 1, verified_targets: 1,
      planned_copies: '2', deleted_copies: '1', residual_copies: '1',
      failure_code: 'EXTERNAL_RESIDUALS_REMAIN',
      external_manifest: {
        version: 2, requestId, requestVersion: 1, sourceExportDigest: sourceDigest,
        sourceManifestDigest: 'c'.repeat(64), sourceManifest: { customerPayload: 'RAW_SOURCE_EXPORT_PAYLOAD' },
        plans: { 'target-main': {
          resourceManifestId: '16070000-0000-4000-8000-000000000001',
          manifestDigest: 'd'.repeat(64), plannedCopies: '2', storeKind: 'OBJECT_STORAGE',
          adapterKey: 'object-store.v1', adapterVersion: '1.0.0', resourceClass: 'OBJECT',
          configReference: 'PRIVATE_VAULT_CONFIG_REFERENCE', planReference: 'PRIVATE_PROVIDER_SNAPSHOT_CURSOR',
        } },
        targetManifest: { 'target-main': {
          storeKind: 'OBJECT_STORAGE', status: 'FAILED', plannedCopies: '2', deletedCopies: '1',
          residualCopies: '1', manifestDigest: 'd'.repeat(64), residualManifest: ['raw-private-bucket/key'],
          providerReceiptReference: 'PROVIDER_RECEIPT_PRIVATE',
        } },
      },
    }] } as never);

    const result = await service.listPropagationRuns(tenant, propagationExecutor, requestId);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('RAW_SOURCE_EXPORT_PAYLOAD');
    expect(serialized).not.toContain('PRIVATE_VAULT_CONFIG_REFERENCE');
    expect(serialized).not.toContain('PRIVATE_PROVIDER_SNAPSHOT_CURSOR');
    expect(serialized).not.toContain('raw-private-bucket/key');
    expect(serialized).not.toContain('PROVIDER_RECEIPT_PRIVATE');
    expect(result.items[0]).toMatchObject({
      runId: '16060000-0000-4000-8000-000000000001', status: 'PARTIAL',
      externalManifest: { sourceManifestDigest: 'c'.repeat(64) },
    });
    expect((result.items[0] as { externalManifest: Record<string, unknown> }).externalManifest).not.toHaveProperty('sourceManifest');
    expect(iam.authorize).toHaveBeenCalledWith(propagationExecutor, tenant, 'saas.data_retention.read');
  });

  it('returns tenant/request/run-scoped target receipts and a paginated resource digest inventory', async () => {
    const run = {
      run_id: '16060000-0000-4000-8000-000000000002', request_version: 1, status: 'PARTIAL',
      manifest_digest: null, target_count: 1, verified_targets: 1,
      planned_copies: '1', deleted_copies: '1', residual_copies: '0', failure_code: null,
      external_manifest: { version: 2, targetIds: ['target-main'], sourceExportDigest: sourceDigest, sourceManifest: { secret: 'not-for-readback' } },
    };
    clientQuery.mockImplementation(async (...args: unknown[]) => {
      const sql = String(args[0]);
      if (sql.includes('FROM saas_tenant_data_erasure_requests')) return { rows: [{ status: 'PROPAGATION_PENDING', export_bundle_digest: sourceDigest, propagation_run_id: null, propagation_manifest_digest: null, propagation_verified_at: null }] };
      if (sql.includes('FROM saas_tenant_external_propagation_runs') && sql.includes('SELECT *')) return { rows: [run] };
      if (sql.includes('FROM saas_tenant_external_propagation_receipts')) return { rows: [{
        target_id: 'target-main', store_kind: 'OBJECT_STORAGE', attempt_no: 1, status: 'VERIFIED',
        outcome_code: 'COMPLETED', manifest_kind: 'RESOURCE_IDENTITIES', resource_class: 'OBJECT',
        adapter_version: '1.0.0', planned_copies: '1', deleted_copies: '1', residual_copies: '0',
        manifest_digest: 'd'.repeat(64), verified_manifest_digest: 'd'.repeat(64),
        verification_reference: 'verify.ref.1', provider_receipt_reference: 'provider.ref.1',
        residual_manifest: [], failure_code: null, residual_reason: null, policy_versions: {},
        max_page_size: 100, max_batch_size: 50, created_at: '2027-01-01T00:00:00Z',
        completed_at: '2027-01-01T00:01:00Z',
      }] };
      if (sql.includes('FROM saas_tenant_external_propagation_manifests') && sql.includes('GROUP BY m.id')) return { rows: [{
        manifest_id: '16070000-0000-4000-8000-000000000002', target_id: 'target-main',
        store_kind: 'OBJECT_STORAGE', adapter_key: 'object-store.v1', adapter_version: '1.0.0',
        resource_class: 'OBJECT', manifest_digest: 'd'.repeat(64), resource_count: 1, state: 'SEALED',
        sealed_at: '2027-01-01T00:00:00Z', policy_versions: {}, prepared_count: 0,
        delete_requested_count: 0, deleted_count: 0, verified_count: 1, blocked_count: 0,
        retained_count: 0, retryable_count: 0, missing_event_count: 0, verified_bound_count: 1,
      }] };
      if (sql.includes('FROM saas_tenant_external_propagation_manifests m') && sql.includes('i.resource_ordinal') && sql.includes('LIMIT $4 OFFSET $5')) return { rows: [{
        manifest_id: '16070000-0000-4000-8000-000000000002', target_id: 'target-main',
        resource_id: '16080000-0000-4000-8000-000000000002', resource_ordinal: 1,
        resource_kind: 'OBJECT_VERSION', resource_identity_digest: 'e'.repeat(64),
        latest_outcome: 'VERIFIED', latest_attempt_no: 1, latest_event_no: 4,
        residual_count: '0', failure_code: null, last_event_at: '2027-01-01T00:01:00Z',
      }] };
      throw new Error('Unexpected evidence query: ' + sql);
    });

    const result = await service.getPropagationRunEvidence(
      tenant, propagationExecutor, requestId, run.run_id, '1', '0',
    );
    expect(result.run.status).toBe('PARTIAL');
    expect(database.transaction).toHaveBeenCalledWith(expect.any(Function), {
      tenantId: tenant, userId: propagationExecutor, isolationLevel: 'REPEATABLE READ', readOnly: true,
    });
    const requestVersionQuery = clientQuery.mock.calls.find((call) => String(call[0]).includes('FROM saas_tenant_data_erasure_requests'));
    expect(requestVersionQuery?.[1]).toEqual([tenant, requestId, 1]);
    expect(result.verificationSummary).toMatchObject({
      requestStatus: 'PROPAGATION_PENDING', requestBoundToThisRun: false,
      targetReceiptCoverageComplete: true, perResourceEventCoverageComplete: true,
      runTotalsMatchLatestReceipts: true, aggregateResidualCopies: '0', wholeTenantErasureVerified: false,
    });
    expect(result.receiptAttempts[0]).toMatchObject({ targetId: 'target-main', outcomeCode: 'COMPLETED', residualCopies: '0' });
    expect(result.manifests[0].latestResourceOutcomes.verified).toBe(1);
    expect(result.resources).toMatchObject({ limit: 1, offset: 0, totalCount: 1, hasMore: false });
    expect(result.resources.items[0]).toMatchObject({ latestOutcome: 'VERIFIED', identityDigest: 'e'.repeat(64) });
    expect(result.resources.items[0]).not.toHaveProperty('resourceReference');
    expect(JSON.stringify(result)).not.toContain('not-for-readback');
    expect(iam.authorize).toHaveBeenCalledWith(propagationExecutor, tenant, 'saas.data_retention.read');
  });

  it('returns a resource event timeline only when the resource belongs to the requested tenant, request and run', async () => {
    clientQuery.mockImplementation(async (...args: unknown[]) => {
      const sql = String(args[0]);
      if (sql.includes('JOIN saas_tenant_external_propagation_runs')) return { rows: [{
        manifest_id: '16070000-0000-4000-8000-000000000003', target_id: 'target-main',
        resource_id: '16080000-0000-4000-8000-000000000003', resource_kind: 'OBJECT_VERSION',
        resource_identity_digest: 'f'.repeat(64), manifest_digest: 'a'.repeat(64),
      }] };
      if (sql.includes('FROM saas_tenant_external_propagation_resource_events')) return { rows: [{
        attempt_no: 1, event_no: 4, outcome_code: 'VERIFIED',
        provider_receipt_reference: 'provider.receipt.2', verification_reference: 'verify.receipt.2',
        verified_manifest_digest: 'a'.repeat(64), residual_count: '0', failure_code: null,
        residual_reason: null, created_at: '2027-01-01T00:02:00Z',
      }] };
      throw new Error('Unexpected resource-event query: ' + sql);
    });
    const resourceId = '16080000-0000-4000-8000-000000000003';
    const result = await service.listPropagationResourceEvents(
      tenant, propagationExecutor, requestId, '16060000-0000-4000-8000-000000000003', resourceId,
    );
    expect(result.resource).toMatchObject({ resourceId, identityDigest: 'f'.repeat(64) });
    expect(database.transaction).toHaveBeenCalledWith(expect.any(Function), {
      tenantId: tenant, userId: propagationExecutor, isolationLevel: 'REPEATABLE READ', readOnly: true,
    });
    expect(result.events.items[0]).toMatchObject({ outcomeCode: 'VERIFIED', residualCount: '0' });
    expect(JSON.stringify(result)).not.toContain('resourceReference');
  });

  it('does not disclose an event timeline for a resource outside the requested run', async () => {
    clientQuery.mockResolvedValue({ rows: [] } as never);
    await expect(service.listPropagationResourceEvents(
      tenant, propagationExecutor, requestId, '16060000-0000-4000-8000-000000000004',
      '16080000-0000-4000-8000-000000000004',
    )).rejects.toBeInstanceOf(NotFoundException);
  });


  it('does not mark a VERIFIED request complete when a resource VERIFIED event digest differs from its sealed manifest', async () => {
    const runId = '16060000-0000-4000-8000-000000000005';
    const runDigest = 'a'.repeat(64);
    const targetDigest = 'd'.repeat(64);
    clientQuery.mockImplementation(async (...args: unknown[]) => {
      const sql = String(args[0]);
      if (sql.includes('FROM saas_tenant_external_propagation_runs') && sql.includes('SELECT *')) return { rows: [{
        run_id: runId, request_version: 1, status: 'VERIFIED', manifest_digest: runDigest,
        target_count: 1, verified_targets: 1, planned_copies: '1', deleted_copies: '1',
        residual_copies: '0', failure_code: null,
        external_manifest: { targetIds: ['target-main'], sourceExportDigest: sourceDigest },
      }] };
      if (sql.includes('FROM saas_tenant_data_erasure_requests')) return { rows: [{
        status: 'VERIFIED', export_bundle_digest: sourceDigest, propagation_run_id: runId, propagation_manifest_digest: runDigest,
        propagation_verified_at: '2027-01-01T00:03:00Z',
      }] };
      if (sql.includes('FROM saas_tenant_external_propagation_receipts')) return { rows: [{
        target_id: 'target-main', store_kind: 'OBJECT_STORAGE', attempt_no: 1, status: 'VERIFIED',
        outcome_code: 'COMPLETED', manifest_kind: 'RESOURCE_IDENTITIES', resource_class: 'OBJECT',
        adapter_version: '1.0.0', planned_copies: '1', deleted_copies: '1', residual_copies: '0',
        manifest_digest: targetDigest, verified_manifest_digest: targetDigest,
        verification_reference: 'verify.ref.verified', provider_receipt_reference: 'provider.ref.verified',
        residual_manifest: [], failure_code: null, residual_reason: null, policy_versions: {},
        max_page_size: 100, max_batch_size: 50, created_at: '2027-01-01T00:00:00Z',
        completed_at: '2027-01-01T00:01:00Z',
      }] };
      if (sql.includes('FROM saas_tenant_external_propagation_manifests') && sql.includes('GROUP BY m.id')) return { rows: [{
        manifest_id: '16070000-0000-4000-8000-000000000005', target_id: 'target-main',
        store_kind: 'OBJECT_STORAGE', adapter_key: 'object-store.v1', adapter_version: '1.0.0',
        resource_class: 'OBJECT', manifest_digest: targetDigest, resource_count: 1, state: 'SEALED',
        sealed_at: '2027-01-01T00:00:00Z', policy_versions: {}, prepared_count: 0,
        delete_requested_count: 0, deleted_count: 0, verified_count: 1, verified_bound_count: 0,
        blocked_count: 0, retained_count: 0, retryable_count: 0, missing_event_count: 0,
      }] };
      if (sql.includes('FROM saas_tenant_external_propagation_manifests m')
        && sql.includes('i.resource_ordinal') && sql.includes('LIMIT $4 OFFSET $5')) return { rows: [{
          manifest_id: '16070000-0000-4000-8000-000000000005', target_id: 'target-main',
          resource_id: '16080000-0000-4000-8000-000000000005', resource_ordinal: 1,
          resource_kind: 'OBJECT_VERSION', resource_identity_digest: 'f'.repeat(64),
          latest_outcome: 'VERIFIED', latest_attempt_no: 1, latest_event_no: 4,
          residual_count: '0', failure_code: null, last_event_at: '2027-01-01T00:02:00Z',
        }] };
      throw new Error('Unexpected mismatched-digest evidence query: ' + sql);
    });

    const result = await service.getPropagationRunEvidence(tenant, propagationExecutor, requestId, runId);
    expect(result.verificationSummary).toMatchObject({
      requestBoundToThisRun: true, targetReceiptCoverageComplete: true,
      perResourceEventCoverageComplete: false, runTotalsMatchLatestReceipts: true,
      aggregateResidualCopies: '0', wholeTenantErasureVerified: false,
    });
  });


  it('marks the whole-tenant evidence verified only for a complete digest-bound zero-residual chain', async () => {
    const runId = '16060000-0000-4000-8000-000000000007';
    const runDigest = 'a'.repeat(64);
    const targetDigest = 'd'.repeat(64);
    clientQuery.mockImplementation(async (...args: unknown[]) => {
      const sql = String(args[0]);
      if (sql.includes('FROM saas_tenant_external_propagation_runs') && sql.includes('SELECT *')) return { rows: [{
        run_id: runId, request_version: 1, status: 'VERIFIED', manifest_digest: runDigest,
        target_count: 1, verified_targets: 1, planned_copies: '1', deleted_copies: '1',
        residual_copies: '0', failure_code: null, external_manifest: { targetIds: ['target-main'], sourceExportDigest: sourceDigest },
      }] };
      if (sql.includes('FROM saas_tenant_data_erasure_requests')) return { rows: [{
        status: 'VERIFIED', export_bundle_digest: sourceDigest, propagation_run_id: runId, propagation_manifest_digest: runDigest,
        propagation_verified_at: '2027-01-01T00:03:00Z',
      }] };
      if (sql.includes('FROM saas_tenant_external_propagation_receipts')) return { rows: [{
        target_id: 'target-main', store_kind: 'OBJECT_STORAGE', attempt_no: 1, status: 'VERIFIED',
        outcome_code: 'COMPLETED', manifest_kind: 'RESOURCE_IDENTITIES', resource_class: 'OBJECT',
        adapter_version: '1.0.0', planned_copies: '1', deleted_copies: '1', residual_copies: '0',
        manifest_digest: targetDigest, verified_manifest_digest: targetDigest,
        verification_reference: 'verify.ref.complete', provider_receipt_reference: 'provider.ref.complete',
        residual_manifest: [], failure_code: null, policy_versions: {},
        max_page_size: 100, max_batch_size: 50, created_at: '2027-01-01T00:00:00Z',
        completed_at: '2027-01-01T00:01:00Z',
      }] };
      if (sql.includes('FROM saas_tenant_external_propagation_manifests') && sql.includes('GROUP BY m.id')) return { rows: [{
        manifest_id: '16070000-0000-4000-8000-000000000007', target_id: 'target-main',
        store_kind: 'OBJECT_STORAGE', adapter_key: 'object-store.v1', adapter_version: '1.0.0',
        resource_class: 'OBJECT', manifest_digest: targetDigest, resource_count: 1, state: 'SEALED',
        sealed_at: '2027-01-01T00:00:00Z', policy_versions: {}, prepared_count: 0,
        delete_requested_count: 0, deleted_count: 0, verified_count: 1, verified_bound_count: 1,
        blocked_count: 0, retained_count: 0, retryable_count: 0, missing_event_count: 0,
      }] };
      if (sql.includes('FROM saas_tenant_external_propagation_manifests m')
        && sql.includes('i.resource_ordinal') && sql.includes('LIMIT $4 OFFSET $5')) return { rows: [{
          manifest_id: '16070000-0000-4000-8000-000000000007', target_id: 'target-main',
          resource_id: '16080000-0000-4000-8000-000000000007', resource_ordinal: 1,
          resource_kind: 'OBJECT_VERSION', resource_identity_digest: 'f'.repeat(64),
          latest_outcome: 'VERIFIED', latest_attempt_no: 1, latest_event_no: 4,
          residual_count: '0', failure_code: null, last_event_at: '2027-01-01T00:02:00Z',
        }] };
      throw new Error('Unexpected complete-chain evidence query: ' + sql);
    });

    const result = await service.getPropagationRunEvidence(tenant, propagationExecutor, requestId, runId);
    expect(result.verificationSummary).toMatchObject({
      requestStatus: 'VERIFIED', sourceExportBoundToRequest: true, requestBoundToThisRun: true,
      runVerifiedTargetCountMatches: true,
      targetReceiptCoverageComplete: true, perResourceEventCoverageComplete: true,
      runTotalsMatchLatestReceipts: true, aggregatePlannedCopies: '1',
      aggregateDeletedCopies: '1', aggregateResidualCopies: '0', wholeTenantErasureVerified: true,
    });
  });

  it('rejects unbounded propagation evidence pagination before querying tenant data', async () => {
    await expect(service.getPropagationRunEvidence(
      tenant, propagationExecutor, requestId, '16060000-0000-4000-8000-000000000006', '501', '0',
    )).rejects.toBeInstanceOf(BadRequestException);
    expect(database.query).not.toHaveBeenCalled();
    expect(iam.authorize).toHaveBeenCalledWith(propagationExecutor, tenant, 'saas.data_retention.read');
  });

});
