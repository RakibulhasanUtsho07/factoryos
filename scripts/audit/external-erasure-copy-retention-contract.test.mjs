import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const RUNBOOK = 'docs/external-erasure-backup-copy-retention-runbook.md';
const CACHE_ADAPTER_DOC = 'docs/tenant-cache-erasure-adapter.md';
const RESOURCE_LEDGER_DOC = 'docs/external-erasure-resource-ledger.md';
const BACKUP_ADAPTER_DOC = 'docs/s3-tenant-backup-erasure-adapter.md';
const BACKUP_ADAPTER_SOURCE = 'services/api/src/saas/s3-tenant-backup-erasure.adapter.ts';

async function readRepoFile(path) {
  return readFile(resolve(ROOT, path), 'utf8');
}

test('backup-copy retention runbook covers required historical and secondary copy classes', async () => {
  const source = await readRepoFile(RUNBOOK);
  const requiredSections = [
    '# External Erasure: Backup and Historical-Copy Retention Runbook',
    '## Copy inventory',
    '## Legal holds and retention policy',
    '## Execution procedure',
    '## Required evidence pack',
    '## Supported adapter boundary',
    '## Go-live checklist',
  ];
  for (const section of requiredSections) assert.ok(source.includes(section), 'missing runbook section: ' + section);

  const requiredCoverage = [
    /AOF backups?/i,
    /RDB snapshots?/i,
    /filesystem snapshots/i,
    /block-volume snapshots/i,
    /replicas/i,
    /backup vault/i,
    /point-in-time recovery/i,
    /search indexes/i,
    /vector stores/i,
    /learning artifacts/i,
    /external providers/i,
    /legacy\/external caches/i,
    /restore.*erasure|erasure.*restore/i,
    /independent(?:ly)? (?:read\/list path|verification|absence check)/i,
  ];
  for (const pattern of requiredCoverage) assert.match(source, pattern, 'missing copy/verification coverage: ' + pattern);
});

test('runbook requires policy approval and fail-closed handling of holds and unsupported copies', async () => {
  const source = await readRepoFile(RUNBOOK);
  assert.match(source, /Do \*\*not\*\* invent a universal retention duration/i);
  assert.match(source, /active legal hold/i);
  assert.match(source, /unresolved or unenumerated class blocks a whole-tenant/i);
  assert.match(source, /the request remains incomplete/i);
  assert.match(source, /AS-137 \/ NFR-PROD-14 must remain \*\*PARTIAL\*\*/i);
  assert.match(source, /CI success alone is not production acceptance/i);
});

test('adapter and resource-ledger docs make the backup-copy boundary discoverable', async () => {
  const runbook = await readRepoFile(RUNBOOK);
  const cacheDoc = await readRepoFile(CACHE_ADAPTER_DOC);
  const ledgerDoc = await readRepoFile(RESOURCE_LEDGER_DOC);
  const backupDoc = await readRepoFile(BACKUP_ADAPTER_DOC);

  assert.match(cacheDoc, /\[external erasure backup-copy retention runbook\]\(external-erasure-backup-copy-retention-runbook\.md\)/i);
  assert.match(runbook, /\[the external-erasure resource ledger\]\(external-erasure-resource-ledger\.md\)/i);
  assert.match(ledgerDoc, /backups lack complete reviewed adapters|backups? require evidence|backup expiry\/immutability/i);
  assert.match(runbook, /\[the S3 tenant backup adapter contract\]\(s3-tenant-backup-erasure-adapter\.md\)/i);
  assert.match(backupDoc, /Object Lock/i);
  assert.match(backupDoc, /does not cover|does not prove|out of scope/i);
  assert.match(backupDoc, /freeze must be acquired|write-freeze mechanism/i);
  assert.match(runbook, /provider\/control-plane fence|provider bucket-policy writer-fence controller/i);
});

test('BACKUP target stays inactive unless runtime writer-fence acceptance gates are complete', async () => {
  const adapter = await readRepoFile(BACKUP_ADAPTER_SOURCE);
  const provider = await readRepoFile(S3_WRITER_FENCE_PROVIDER);
  const doc = await readRepoFile(BACKUP_ADAPTER_DOC);

  assert.match(adapter, /await this\.assertVersioningEnabled\(storage\);[\s\S]*?await this\.assertObjectLockEnabled\(storage\);/);
  assert.match(adapter, /if \(!this\.supportsTarget\(target\) \|\| !this\.writerFenceProvider \|\| !this\.writerInventory \|\| !this\.providerAcceptance\) return false/);
  const activation = adapter.slice(adapter.indexOf('async isConfigured'), adapter.indexOf('async prepare'));
  assert.match(activation, /this\.writerFenceProvider\.getProviderAcceptanceReferences\(\)/);
  assert.match(activation, /requireCurrentAcceptedProviderAcceptance/);
  assert.match(activation, /requireCurrentAcceptedProviderAcceptance[\s\S]*?return true;/);
  assert.match(activation, /catch\s*\{\s*return false/);
  assert.match(provider, /getProviderAcceptanceReferences/);
  assert.match(provider, /FACTORYOS_BACKUP_STORAGE_ERASURE_RUNNER_ENABLED/);
  assert.match(doc, /durable, independently reviewed provider-acceptance (?:record|registry)/i);
});

test('runbook explicitly distinguishes an operational contract from production deletion evidence', async () => {
  const source = await readRepoFile(RUNBOOK);
  assert.match(source, /not a record of a completed production purge/i);
  assert.match(source, /does not assert that production secrets, provider backups, customer copies, or controlled staging have already been tested or erased/i);
  assert.match(source, /Adapter-generated correlation identifiers are not provider-issued receipts/i);
});

const BACKUP_WRITER_FENCE_SERVICE = 'services/api/src/saas/saas-tenant-backup-writer-fence.service.ts';
const S3_WRITER_FENCE_PROVIDER = 'services/api/src/saas/s3-tenant-backup-writer-fence.provider.ts';
const BACKUP_WRITER_FENCE_MIGRATION = 'migrations/222_saas_tenant_backup_writer_fence_ledger.sql';
const BACKUP_WRITER_INVENTORY_SERVICE = 'services/api/src/saas/saas-tenant-backup-writer-inventory.service.ts';
const BACKUP_WRITER_INVENTORY_MIGRATION = 'migrations/223_saas_backup_writer_principal_inventory.sql';
const BACKUP_WRITER_FENCE_COORDINATOR = 'services/api/src/saas/s3-tenant-backup-writer-fence.coordinator.ts';
const BACKUP_WRITER_FENCE_DOC = 'docs/s3-tenant-backup-writer-fence.md';

test('backup writer-fence ledger provides crash-safe drain and database guardrails', async () => {
  const source = await readRepoFile(BACKUP_WRITER_FENCE_SERVICE);
  const migration = await readRepoFile(BACKUP_WRITER_FENCE_MIGRATION);
  const doc = await readRepoFile(BACKUP_WRITER_FENCE_DOC);
  for (const name of ['beginWriteOperation','finalizeWriteOperation','beginErasureFence','advanceAfterDrain',
    'recordProviderFenceInstalled','markErasureStarted','markErasureVerified','requireRecovery',
    'resumeAfterRecovery','releaseAfterTombstoneReplay']) {
    assert.match(source, new RegExp('\\b' + name + '\\s*\\('), 'missing lifecycle method: ' + name);
  }
  assert.match(migration, /CREATE TABLE IF NOT EXISTS saas_tenant_backup_writer_operations/i);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS saas_tenant_backup_writer_fences/i);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/i);
  assert.match(migration, /backup writer operations are retained/i);
  assert.match(migration, /invalid backup writer-fence lifecycle transition/i);
  assert.match(migration, /backup writer operation uses a stale writer epoch/i);
  assert.match(migration, /backup writer fence uses a stale writer epoch/i);
  assert.ok(migration.includes("recovery_attestation_reference !~* '://'"));
  assert.match(migration, /state<>'RELEASED'/i);
  assert.match(doc, /Provider activation, producer integration and actual-provider acceptance remain release blockers/i);
  assert.match(doc, /AS-137 \/ NFR-PROD-14 remain PARTIAL/i);
});

test('backup erasure stays fail-closed while S3 policy and producer acceptance gates are open', async () => {
  const adapter = await readRepoFile(BACKUP_ADAPTER_SOURCE);
  const doc = await readRepoFile(BACKUP_WRITER_FENCE_DOC);
  const provider = await readRepoFile('services/api/src/saas/s3-tenant-backup-writer-fence.provider.ts');
  const coordinator = await readRepoFile('services/api/src/saas/s3-tenant-backup-writer-fence.coordinator.ts');
  const env = await readRepoFile('services/api/.env.example');

  assert.match(adapter, /this\.writerFenceProvider\.getProviderAcceptanceReferences\(\)/);
  assert.ok(provider.includes('FACTORYOS_BACKUP_STORAGE_POLICY_CONTROLLER_ENABLED'));
  assert.ok(provider.includes('FACTORYOS_BACKUP_STORAGE_POLICY_OWNERSHIP_ACKNOWLEDGED'));
  assert.ok(provider.includes("Effect: 'Deny'") && provider.includes("'s3:PutObject'") && provider.includes("'s3:ReplicateObject'") && provider.includes("'s3:ReplicateDelete'"));
  assert.ok(provider.includes('listMultipartUploads'));
  assert.ok(provider.includes('independently read-back'));
  assert.ok(coordinator.includes('recordProviderFenceInstalled'));
  assert.ok(coordinator.includes('releasePolicyDigest'));
  assert.ok(coordinator.includes('this.provider.removeFence'));
  assert.ok(env.includes('FACTORYOS_BACKUP_STORAGE_POLICY_CONTROLLER_ENABLED=false'));
  assert.ok(doc.includes('not an independently verified lock on provider policy changes'));
});
test('backup writer-fence and inventory migrations are in replay and PostgreSQL acceptance coverage', async () => {
  const manifest = await readRepoFile('scripts/audit/migration-manifest.txt');
  const migration = await readRepoFile('migrations/222_saas_tenant_backup_writer_fence_ledger.sql');
  const inventoryMigration = await readRepoFile('migrations/223_saas_backup_writer_principal_inventory.sql');
  const contract = await readRepoFile('services/api/test/saas-tenant-propagation-contract.sql');
  const workflow = await readRepoFile('.github/workflows/api-postgres-ci.yml');

  const manifestEntries = manifest.split(/\r?\n/).map((entry) => entry.trim());
  assert.ok(manifestEntries.includes('migrations/222_saas_tenant_backup_writer_fence_ledger.sql'),
    'writer-fence migration must be included in the canonical PostgreSQL replay');
  assert.ok(manifestEntries.includes('migrations/223_saas_backup_writer_principal_inventory.sql'),
    'writer inventory migration must be included in the canonical PostgreSQL replay');
  assert.match(migration, /tenant_relation_ownership_reviews/i);
  assert.match(migration, /backup writer operation uses a stale writer epoch/i);
  assert.match(inventoryMigration, /saas_tenant_backup_writer_inventory_snapshots/);
  assert.match(inventoryMigration, /saas_tenant_backup_writer_fence_inventory_binding_guard/);
  assert.doesNotMatch(inventoryMigration, /\bAS \$(?:\r?\n)|\bEND \$(?:;|\r?\n)/,
    'inventory migration PL/pgSQL dollar-quote delimiters must be balanced');
  assert.ok(inventoryMigration.trimEnd().endsWith('COMMIT;'),
    'inventory migration must be one closed transaction');
  assert.match(contract, /writer fence advanced while upload outcome remained ACTIVE/);
  assert.match(contract, /backup erasure was verified while residual copies remained/);
  assert.match(contract, /stale writer epoch was accepted after release/);
  assert.match(contract, /Tenant B must not see tenant A backup writer fence/);
  assert.match(workflow, /Reapplying the tenant backup writer-fence ledger/);
  assert.match(workflow, /Reapplying the reviewed backup writer-principal inventory[\s\S]*?migrations\/223_saas_backup_writer_principal_inventory\.sql/);
});


test('S3 writer fence freezes object creation, mutable metadata, delete markers and unsafe retention changes', async () => {
  const provider = await readRepoFile(S3_WRITER_FENCE_PROVIDER);
  const providerSpec = await readRepoFile('services/api/src/saas/s3-tenant-backup-writer-fence.provider.spec.ts');
  const doc = await readRepoFile(BACKUP_WRITER_FENCE_DOC);

  const requiredActions = [
    's3:PutObject',
    's3:PutObjectAcl',
    's3:PutObjectVersionAcl',
    's3:PutObjectTagging',
    's3:PutObjectVersionTagging',
    's3:DeleteObjectTagging',
    's3:DeleteObjectVersionTagging',
    's3:DeleteObject',
    's3:PutObjectRetention',
    's3:BypassGovernanceRetention',
    's3:ReplicateObject',
    's3:ReplicateDelete',
  ];
  const actionBlock = provider.match(/Sid:\s*'FactoryOSBackupWriterFence'[\s\S]*?Action:\s*\[([\s\S]*?)\]/);
  assert.ok(actionBlock, 'the scoped writer-fence Deny action list must exist');
  for (const action of requiredActions) {
    assert.ok(actionBlock[1].includes("'" + action + "'"), 'writer fence must deny ' + action);
    assert.ok(providerSpec.includes("'" + action + "'"), 'provider regression test must cover ' + action);
  }
  assert.equal(actionBlock[1].includes("'s3:DeleteObjectVersion'"), false);
  assert.match(provider, /Action:\s*'s3:PutObjectLegalHold'[\s\S]*?Resource:\s*resource/);
  assert.doesNotMatch(provider, /s3:object-lock-legal-hold/);
  assert.match(providerSpec, /Action: 's3:PutObjectLegalHold'/);
  assert.match(doc, /s3:PutObject.*s3:DeleteObject.*s3:PutObjectRetention.*s3:ReplicateObject.*s3:ReplicateDelete/);
  assert.match(doc, /freezes the single `s3:PutObjectLegalHold` permission entirely, so both setting and clearing legal holds are blocked while fenced/i);
  assert.match(doc, /S3 BACKUP erasure adapter remains fail-closed/i);
});

test('propagation runner acquires the backup fence before any target inventory', async () => {
  const runner = await readRepoFile('services/api/src/saas/saas-tenant-propagation.service.ts');
  const coordinator = await readRepoFile('services/api/src/saas/s3-tenant-backup-writer-fence.coordinator.ts');
  const env = await readRepoFile('services/api/.env.example');
  const migration = await readRepoFile('migrations/222_saas_tenant_backup_writer_fence_ledger.sql');
  const adapterDoc = await readRepoFile('docs/s3-tenant-backup-erasure-adapter.md');
  const runbook = await readRepoFile(RUNBOOK);
  const fenceDoc = await readRepoFile(BACKUP_WRITER_FENCE_DOC);

  assert.match(adapterDoc, /propagation runner is now wired to the coordinator/i);
  assert.match(runbook, /propagation runner now acquires and reads back the fence before any target adapter inventory/i);
  assert.doesNotMatch(runbook, /runtime writer-fence coordinator is implemented/i);
  assert.doesNotMatch(fenceDoc, /until the controller is integrated into the propagation run before inventory/i);
  assert.match(runner, /beginPropagationFence/);
  assert.match(runner, /beginPropagationFence[\s\S]*?for \(const target of prepared\.targets\)/);
  assert.match(runner, /recordPropagationVerification/);
  const runStart = runner.indexOf('beginPropagationFence');
  const targetLoop = runner.indexOf('for (const target of prepared.targets)');
  const firstPrepare = runner.indexOf('plan = await adapter.prepare(context)');
  const firstDelete = runner.indexOf('deletion = await adapter.erase({ ...context, plan })');
  const prepareFenceCheck = runner.indexOf('await this.backupWriterFenceCoordinator.assertFenceHeld', targetLoop);
  const deleteFenceCheck = runner.indexOf('await this.backupWriterFenceCoordinator!.assertFenceHeld', targetLoop);
  assert.ok(runStart >= 0 && runStart < targetLoop && targetLoop < prepareFenceCheck && prepareFenceCheck < firstPrepare);
  assert.ok(deleteFenceCheck > firstPrepare && deleteFenceCheck < firstDelete);
  assert.match(coordinator, /getProviderAcceptanceReferences/);
  assert.match(coordinator, /requireCurrentAcceptedProviderAcceptance/);
  assert.match(coordinator, /PROVIDER_ACCEPTANCE_REVOKED/);
  assert.match(coordinator, /installAndRecordFence[\s\S]*?markErasureStarted/);
  assert.match(migration, /chk_saas_backup_writer_fence_acceptance_references/);
  assert.match(migration, /staging_acceptance_reference IS NOT NULL/);
  assert.ok(migration.trimEnd().endsWith('COMMIT;'), 'writer-fence migration must be one closed transaction');
  assert.match(env, /FACTORYOS_BACKUP_STORAGE_ERASURE_RUNNER_ENABLED=false/);
  assert.match(env, /FACTORYOS_BACKUP_STORAGE_POLICY_OWNERSHIP_REVIEW_REFERENCE=/);
});


test('backup writer fences are bound to the latest independently reviewed inventory snapshot', async () => {
  const service = await readRepoFile(BACKUP_WRITER_INVENTORY_SERVICE);
  const migration = await readRepoFile(BACKUP_WRITER_INVENTORY_MIGRATION);
  const coordinator = await readRepoFile(BACKUP_WRITER_FENCE_COORDINATOR);
  assert.match(service, /requireCurrentAcceptedSnapshot/);
  assert.match(service, /reviewedByUserId/);
  assert.match(service, /this\.hash\(entries\) !== row\.manifest_digest/);
  assert.match(migration, /writer inventory entries may be added only to a pending snapshot/);
  assert.match(migration, /writer inventory review requires the exact sealed entry count/);
  assert.match(migration, /snapshot_digest IS DISTINCT FROM NEW\.writer_inventory_digest/);
  assert.match(migration, /writer_inventory_snapshot_id/);
  assert.match(coordinator, /getProviderAcceptanceReferences/);
  assert.match(coordinator, /requireCurrentAcceptedSnapshot/);
  assert.match(coordinator, /WRITER_INVENTORY_CHANGED/);
  assert.match(coordinator, /requireCurrentAcceptedProviderAcceptance/);
  assert.match(coordinator, /PROVIDER_ACCEPTANCE_REVOKED/);
});


test('next writer epoch remains gated until provider policy removal is durably confirmed', async () => {
  const migration = await readRepoFile('migrations/225_saas_backup_writer_release_confirmation.sql');
  const service = await readRepoFile('services/api/src/saas/saas-tenant-backup-writer-fence.service.ts');
  const coordinator = await readRepoFile('services/api/src/saas/s3-tenant-backup-writer-fence.coordinator.ts');
  const contract = await readRepoFile('services/api/test/saas-tenant-propagation-contract.sql');
  const serviceSpec = await readRepoFile('services/api/src/saas/saas-tenant-backup-writer-fence.service.spec.ts');
  const manifest = await readRepoFile('scripts/audit/migration-manifest.txt');
  const workflow = await readRepoFile('.github/workflows/api-postgres-ci.yml');

  assert.ok(manifest.split(/\r?\n/).map((entry) => entry.trim()).includes('migrations/225_saas_backup_writer_release_confirmation.sql'));
  assert.match(migration, /provider_release_confirmed_at timestamptz/);
  assert.match(migration, /factoryos_guard_saas_backup_writer_release_gate/);
  assert.match(migration, /factoryos_guard_saas_backup_writer_fence_release_gate/);
  assert.match(migration, /provider release confirmation is a one-way fact/);
  assert.match(service, /async confirmProviderFenceReleased/);
  assert.match(service, /provider_release_confirmed_at === null/);
  assert.match(coordinator, /this\.lifecycle\.confirmProviderFenceReleased/);
  const releaseStart = coordinator.indexOf('async releaseAfterTombstoneReplay');
  const policyRemoval = coordinator.indexOf('this.provider.removeFence', releaseStart);
  const releaseConfirm = coordinator.indexOf('this.lifecycle.confirmProviderFenceReleased', releaseStart);
  assert.ok(releaseStart >= 0 && policyRemoval > releaseStart && releaseConfirm > policyRemoval);
  assert.match(contract, /next writer epoch was accepted before provider release confirmation/);
  assert.match(serviceSpec, /blocks the next writer epoch until provider policy removal is confirmed/);
  assert.match(workflow, /Reapplying provider-release confirmation gate[\s\S]*?migrations\/225_saas_backup_writer_release_confirmation\.sql/);
  assert.ok(migration.trimEnd().endsWith('COMMIT;'), 'writer-release confirmation migration must be one closed transaction');
});

test('backup provider activation requires durable, independently reviewed, revocable staging evidence', async () => {
  const adapter = await readRepoFile(BACKUP_ADAPTER_SOURCE);
  const service = await readRepoFile('services/api/src/saas/saas-tenant-backup-provider-acceptance.service.ts');
  const migration = await readRepoFile('migrations/224_saas_backup_provider_acceptance_registry.sql');
  const docs = await readRepoFile('docs/s3-backup-provider-acceptance.md');
  const scenarioDto = await readRepoFile('services/api/src/saas/dto/create-saas-backup-provider-acceptance.dto.ts');
  const requiredScenarios = [
    'POLICY_DENY_READBACK', 'COPY_OBJECT_DURING_FENCE', 'MULTIPART_COMPLETION_DURING_FENCE',
    'REPLICATION_DELETE_MARKER', 'POLICY_DRIFT_DETECTED', 'CRASH_RECOVERY_DENY_PRESERVED',
    'DELAYED_WRITER_REJECTED', 'TOMBSTONE_REPLAY_BEFORE_RELEASE',
    'INDEPENDENT_RESIDUAL_LISTING', 'RESTORE_AFTER_TOMBSTONE_REPLAY',
  ];
  assert.match(service, /SAAS_BACKUP_PROVIDER_ACCEPTANCE_SCENARIOS/);
  assert.match(service, /for \(const required of SAAS_BACKUP_PROVIDER_ACCEPTANCE_SCENARIOS\)/);
  for (const scenario of requiredScenarios) {
    assert.ok(scenarioDto.includes("'" + scenario + "'"), 'DTO is missing provider staging scenario: ' + scenario);
    assert.ok(migration.includes("'" + scenario + "'"), 'database constraint lacks scenario: ' + scenario);
    assert.ok(docs.includes(scenario), 'provider acceptance doc lacks scenario: ' + scenario);
  }
  assert.match(adapter, /requireCurrentAcceptedProviderAcceptance/);
  assert.match(service, /valid_until/);
  assert.match(service, /BACKUP_PROVIDER_ACCEPTANCE_REVOKED/);
  assert.match(service, /policyOwnershipReviewReference/);
  assert.match(service, /stagingAcceptanceReference/);
  assert.match(service, /restoreReplayReference/);
  assert.match(migration, /policy_ownership_review_reference varchar/);
  assert.match(migration, /restore_replay_reference varchar/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /provider acceptance revocations are append-only/);
});

test('backup writer operation registration is bound to the current accepted producer inventory', async () => {
  const source = await readRepoFile('services/api/src/saas/saas-tenant-backup-writer-fence.service.ts');
  assert.match(source, /requireCurrentAcceptedSnapshot\(tenantId, category\)/);
  assert.match(source, /acceptedInventory\.entries\.some\(\(entry\) => entry\.producerId === producerId\)/);
  assert.match(source, /FROM saas_tenant_backup_writer_inventory_snapshots/);
  assert.match(source, /ORDER BY revision DESC LIMIT 1 FOR SHARE/);
  assert.match(source, /Backup writer operations require an independently accepted writer-principal inventory/);
});


test('whole-tenant erasure requires current reviewed evidence for every copy class and category', async () => {
 const migration=await readRepoFile('migrations/226_saas_external_copy_class_coverage.sql');
 const manifest=await readRepoFile('scripts/audit/migration-manifest.txt');
 const workflow=await readRepoFile('.github/workflows/api-postgres-ci.yml');
 const source=await readRepoFile('services/api/src/saas/saas-tenant-propagation.service.ts');
 const coverageService=await readRepoFile('services/api/src/saas/saas-tenant-external-copy-coverage.service.ts');
 const controller=await readRepoFile('services/api/src/saas/saas-tenant-external-copy-coverage.controller.ts');
 const module=await readRepoFile('services/api/src/saas/saas.module.ts');
 const runbook=await readRepoFile(RUNBOOK);
 assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.saas_tenant_external_copy_coverage_decisions'));
 assert.ok(migration.includes('FORCE ROW LEVEL SECURITY'));
 assert.ok(workflow.includes('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO factoryos_app;'));
 assert.ok(migration.includes('external copy-class coverage decisions are immutable'));
 assert.ok(migration.includes('separate reviewer and reason'));
 assert.ok(migration.includes('evidence expired before approval'));
 assert.ok(migration.includes('CREATE TRIGGER saas_tenant_external_copy_coverage_decision_guard'));
 assert.ok(manifest.split(/\r?\n/).includes('migrations/226_saas_external_copy_class_coverage.sql'));
 assert.ok(workflow.includes('Reapplying reviewed external copy-class coverage'));
 assert.ok(workflow.includes('migrations/226_saas_external_copy_class_coverage.sql'));
 for(const disposition of ['SUPPORTED','NOT_APPLICABLE','UNRESOLVED']) assert.ok(source.includes(disposition));
 assert.ok(source.includes('assertCurrentCopyCoverage') && source.includes('adapter.erase'));
 assert.ok(source.includes('assertCurrentCopyCoverage') && source.includes('adapter.verify'));
 assert.ok(source.includes('copyClassCoverageDigest'));
 assert.ok(source.includes('row.required !== true'));
 assert.ok(source.includes('const finalTargetsActive = finalRelevantRows.every((row) => row.status === \'ACTIVE\' && row.required === true)'));
 assert.ok(coverageService.includes('Idempotency-Key was reused for a different copy-class coverage decision'));
 assert.ok(coverageService.includes('submission and review require different actors'));
 assert.ok(controller.includes("RequirePermission('saas.data_retention.approve')"));
 assert.ok(module.includes('SaasTenantExternalCopyCoverageController'));
 assert.ok(runbook.includes('Machine-enforced copy-class coverage'));
 assert.ok(runbook.includes('UNRESOLVED') && runbook.includes('block erasure'));
});


test('copy-class coverage and required target inventory cannot drift while an erasure run is RUNNING', async () => {
 const migration=await readRepoFile('migrations/227_saas_external_copy_coverage_run_fence.sql');
 const manifest=await readRepoFile('scripts/audit/migration-manifest.txt');
 const workflow=await readRepoFile('.github/workflows/api-postgres-ci.yml');
 const runbook=await readRepoFile(RUNBOOK);
 assert.ok(migration.includes('CREATE OR REPLACE FUNCTION public.factoryos_guard_saas_external_copy_coverage_run_fence()'));
 assert.ok(migration.includes('PERFORM 1 FROM public.tenants WHERE id=scope_tenant FOR UPDATE'));
 assert.ok(migration.includes("r.status='RUNNING'"));
 assert.ok(migration.includes('saas_tenant_external_data_targets'));
 assert.ok(migration.includes('BEFORE INSERT OR UPDATE OR DELETE'));
 assert.ok(manifest.split(/\r?\n/).includes('migrations/227_saas_external_copy_coverage_run_fence.sql'));
 assert.ok(workflow.includes('Reapplying external copy-coverage run fence'));
 assert.ok(runbook.includes('A database-level run fence takes the tenant lock') && runbook.includes('while any propagation run is'));
});


test('granular backup copy-class coverage blocks unresolved backup media and binds reviewed evidence', async () => {
 const migration=await readRepoFile('migrations/228_saas_tenant_backup_copy_class_coverage.sql');
 const manifest=await readRepoFile('scripts/audit/migration-manifest.txt');
 const workflow=await readRepoFile('.github/workflows/api-postgres-ci.yml');
 const source=await readRepoFile('services/api/src/saas/saas-tenant-propagation.service.ts');
 const constants=await readRepoFile('services/api/src/saas/backup-copy-class-coverage.constants.ts');
 const coverageService=await readRepoFile('services/api/src/saas/saas-tenant-backup-copy-class-coverage.service.ts');
 const controller=await readRepoFile('services/api/src/saas/saas-tenant-backup-copy-class-coverage.controller.ts');
 const module=await readRepoFile('services/api/src/saas/saas.module.ts');
 const sql=await readRepoFile('services/api/test/saas-tenant-propagation-contract.sql');
 const runbook=await readRepoFile(RUNBOOK);
 assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.saas_tenant_backup_copy_class_coverage_decisions'));
 assert.ok(migration.includes('FORCE ROW LEVEL SECURITY'));
 assert.ok(migration.includes('factoryos_guard_saas_external_copy_coverage_run_fence'));
 assert.ok(migration.includes('backup copy-class evidence and scope are immutable'));
 assert.ok(migration.includes('separate reviewer and reason'));
 assert.ok(manifest.split(/\r?\n/).includes('migrations/228_saas_tenant_backup_copy_class_coverage.sql'));
 assert.ok(workflow.includes('Reapplying granular backup copy-class registry'));
 for(const code of ['POSTGRESQL_BASE_BACKUP','POSTGRESQL_WAL_PITR','REDIS_AOF_BACKUP','REDIS_RDB_BACKUP','FILESYSTEM_SNAPSHOT','BLOCK_VOLUME_SNAPSHOT','MANAGED_BACKUP_VAULT','REPLICA_FAILOVER_COPY','EXTERNAL_DR_COPY']) assert.ok(constants.includes(code));
 assert.ok(source.includes('assertBackupCopyClassCoverage'));
 assert.ok(source.includes('backupCopyClassCoverageDigest'));
 assert.ok(source.includes('Unresolved backup copy class blocks whole-tenant erasure'));
 assert.ok(source.includes('No reviewed erasure adapter is registered for backup copy class'));
 assert.ok(coverageService.includes('submission and review require different actors'));
 assert.ok(controller.includes("RequirePermission('saas.data_retention.approve')"));
 assert.ok(module.includes('SaasTenantBackupCopyClassCoverageController'));
 assert.ok(sql.includes('saas_tenant_backup_copy_class_coverage_decisions'));
 assert.ok(sql.includes('backup copy-class evidence changed while an erasure run was RUNNING'));
 assert.ok(runbook.includes('Granular backup copy-class acceptance'));
});

test('canonical backup copy-class catalog covers documented backup and secondary-copy planes', async () => {
  const constants = await readRepoFile('services/api/src/saas/backup-copy-class-coverage.constants.ts');
  const migration = await readRepoFile('migrations/230_saas_tenant_backup_copy_class_catalog_expansion.sql');
  const manifest = await readRepoFile('scripts/audit/migration-manifest.txt');
  const runbook = await readRepoFile(RUNBOOK);
  const attestationGuide = await readRepoFile('docs/backup-copy-class-evidence-attestation.md');
  const propagation = await readRepoFile('services/api/src/saas/saas-tenant-propagation.service.ts');
  const expected = ["S3_OBJECT_VERSIONS","POSTGRESQL_BASE_BACKUP","POSTGRESQL_WAL_PITR","REDIS_AOF_BACKUP","REDIS_RDB_BACKUP","FILESYSTEM_SNAPSHOT","BLOCK_VOLUME_SNAPSHOT","MANAGED_BACKUP_VAULT","REPLICA_FAILOVER_COPY","EXTERNAL_DR_COPY","SEARCH_INDEX_COPY","VECTOR_STORE_COPY","LEARNING_ARTIFACT_COPY","EXTERNAL_PROVIDER_COPY","EXTERNAL_CACHE_COPY","UNCLASSIFIED_EXTERNAL_COPY"];
  for (const code of expected) {
    assert.ok(constants.includes("'" + code + "'"), 'API catalog is missing ' + code);
    assert.ok(migration.includes("'" + code + "'"), 'PostgreSQL catalog constraint is missing ' + code);
    assert.ok(runbook.includes('`' + code + '`'), 'runbook is missing ' + code);
    assert.ok(attestationGuide.includes('`' + code + '`'), 'attestation guide is missing ' + code);
  }
  assert.ok(manifest.includes('migrations/230_saas_tenant_backup_copy_class_catalog_expansion.sql'),
    'catalog expansion migration must be in the ordered PostgreSQL replay manifest');
  assert.ok(propagation.includes('for (const copyClass of REQUIRED_BACKUP_COPY_CLASSES)'),
    'whole-tenant erasure must iterate the complete API catalog');
  assert.match(propagation, /No reviewed erasure adapter is registered for backup copy class/);
  assert.match(runbook, /NOT_APPLICABLE` decision is valid only when the signed evidence pack proves the relevant inventory scope was exhaustively enumerated/);
  assert.match(runbook, /UNCLASSIFIED_EXTERNAL_COPY/);
});


test('external copy-coverage decisions require trusted signatures and exact source-byte read-back', async () => {
  const migration = await readRepoFile('migrations/231_saas_external_copy_coverage_evidence_attestation.sql');
  const unclassifiedMigration = await readRepoFile('migrations/232_saas_external_copy_coverage_unclassified_store_guard.sql');
  const manifest = await readRepoFile('scripts/audit/migration-manifest.txt');
  const apiWorkflow = await readRepoFile('.github/workflows/api-postgres-ci.yml');
  const sqlContract = await readRepoFile('services/api/test/saas-tenant-propagation-contract.sql');
  const source = await readRepoFile('services/api/src/saas/saas-tenant-external-copy-coverage.service.ts');
  const adapters = await readRepoFile('services/api/src/saas/saas-tenant-propagation.adapters.ts');
  const propagation = await readRepoFile('services/api/src/saas/saas-tenant-propagation.service.ts');
  const policy = await readRepoFile('deploy/security/backup-copy-evidence-readonly-policy.yaml');
  const attestation = await readRepoFile('services/api/src/saas/backup-copy-class-evidence-attestation.ts');
  const dto = await readRepoFile('services/api/src/saas/dto/create-saas-external-copy-coverage.dto.ts');
  const signer = await readRepoFile('scripts/security/sign-external-copy-coverage-evidence.mjs');
  const inventoryManifest = await readRepoFile('services/api/src/saas/external-store-inventory-manifest.ts');
  const inventoryEvidenceDoc = await readRepoFile('docs/external-store-inventory-evidence.md');
  const sourceReceiptSigner = await readRepoFile('scripts/security/sign-external-store-inventory-source-receipt.mjs');
  const sourceReceiptSignerTest = await readRepoFile('scripts/security/sign-external-store-inventory-source-receipt.test.mjs');
  const sourceTrustExample = await readRepoFile('deploy/security/backup-copy-evidence-trust.env.example');
  const runbook = await readRepoFile(RUNBOOK);
  assert.ok(migration.includes('attestation_key_id') && migration.includes('attestation_owner_reference') && migration.includes('attestation_signature'));
  assert.ok(migration.includes('new external copy-class coverage requires signed opaque evidence'));
  assert.ok(migration.includes('unsigned legacy external copy-class evidence cannot be accepted'));
  assert.ok(migration.includes('IS DISTINCT FROM'));
  assert.ok(manifest.split(/\r?\n/).includes('migrations/231_saas_external_copy_coverage_evidence_attestation.sql'));
  assert.ok(manifest.split(/\r?\n/).includes('migrations/232_saas_external_copy_coverage_unclassified_store_guard.sql'));
  assert.ok(apiWorkflow.includes('migrations/231_saas_external_copy_coverage_evidence_attestation.sql'));
  assert.ok(apiWorkflow.includes('migrations/232_saas_external_copy_coverage_unclassified_store_guard.sql'));
  assert.ok(sqlContract.includes('attestation_key_id,attestation_owner_reference,attestation_signature'));
  assert.ok(sqlContract.includes('pending external copy-coverage signature was mutable'));
  assert.ok(migration.includes('attestation_key_id IS NOT NULL') && migration.includes('attestation_signature IS NOT NULL'));
  assert.ok(dto.includes('attestation_signature') && dto.includes('attestation_key_id'));
  assert.ok(source.includes('verifyExternalCopyCoverageEvidenceAttestation'));
  assert.ok(source.includes('evidenceArtifactReader.verifyArtifact'));
  assert.ok(source.includes('validateExternalStoreInventoryManifest'));
  assert.ok(source.includes('readVerifiedArtifact'));
  assert.ok(inventoryManifest.includes('REQUIRED_EXTERNAL_INVENTORY_SOURCE_KINDS'));
  assert.ok(inventoryManifest.includes('pagination_exhausted'));
  assert.ok(inventoryManifest.includes('scope_sha256'));
  assert.ok(inventoryManifest.includes('EXTERNAL_STORE_INVENTORY_SOURCE_RECEIPT_SCHEMA'));
  assert.ok(inventoryManifest.includes('FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON'));
  assert.ok(inventoryManifest.includes('canonicalizeExternalStoreInventorySourceReceipt'));
  assert.ok(sourceReceiptSigner.includes('factoryos.external-store-inventory-source-receipt/v3'));
  assert.ok(sourceReceiptSigner.includes('pagination_exhausted'));
  assert.ok(sourceReceiptSignerTest.includes('valid Ed25519 signature'));
  assert.ok(sourceReceiptSignerTest.includes('rejects incomplete pagination'));
  assert.ok(sourceTrustExample.includes('FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON=[]'));
  assert.ok(inventoryEvidenceDoc.includes('factoryos.external-store-inventory/v5'));
  assert.ok(inventoryEvidenceDoc.includes('Independently trusted source receipts'));
  assert.ok(inventoryEvidenceDoc.includes('does **not** independently call cloud provider APIs'));
  assert.ok(propagation.includes('validateExternalStoreInventoryManifest'));
  assert.ok(propagation.includes('readVerifiedArtifact'));
  assert.ok(source.includes('Unsigned legacy external copy-coverage evidence cannot be accepted'));
  assert.ok(propagation.includes('await this.assertTargetCoverage'));
  assert.ok(propagation.includes('External copy-coverage evidence attestation is invalid'));
  assert.ok(propagation.includes('await this.backupEvidenceArtifactReader.verifyArtifact(decision.evidence_reference, decision.evidence_sha256)'));
  assert.ok(attestation.includes('factoryos.external-copy-coverage-evidence-attestation/v1'));
  assert.ok(signer.includes('store_kind') && signer.includes('evidence_sha256'));
  assert.ok(signer.includes('FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON'));
  assert.ok(signer.includes('source receipt signature does not match its claims'));
  assert.ok(signer.includes('manifest.manifest_id'));
  assert.ok(runbook.includes('Ed25519') && runbook.includes('read-back'));
  assert.ok(unclassifiedMigration.includes('UNCLASSIFIED_EXTERNAL_STORE'));
  assert.ok(unclassifiedMigration.includes("disposition IN ('NOT_APPLICABLE','UNRESOLVED')"));
  assert.ok(adapters.includes('UNCLASSIFIED_EXTERNAL_STORE_KIND'));
  assert.ok(adapters.includes('EXTERNAL_COPY_COVERAGE_STORE_KINDS'));
  assert.ok(propagation.includes('An unclassified external store type was discovered or remains unresolved'));
  assert.ok(policy.includes('Init containers must not attach writable volume mounts'));
});

test('PostgreSQL WAL/PITR diagnostics remain read-only, non-signable and retention-blocked', async () => {
  const collector = await readRepoFile('scripts/security/collect-postgresql-wal-pitr-diagnostics.mjs');
  const collectorTests = await readRepoFile('scripts/security/collect-postgresql-wal-pitr-diagnostics.test.mjs');
  const coverageService = await readRepoFile('services/api/src/saas/saas-tenant-backup-copy-class-coverage.service.ts');
  const coverageTests = await readRepoFile('services/api/src/saas/saas-tenant-backup-copy-class-coverage.service.spec.ts');
  const workflow = await readRepoFile('.github/workflows/external-erasure-copy-retention-contract.yml');
  const runbook = await readRepoFile(RUNBOOK);

  assert.match(collector, /BEGIN READ ONLY/);
  assert.match(collector, /transaction_read_only/);
  assert.match(collector, /rejectUnauthorized:\s*true/);
  assert.match(collector, /rolsuper === true/);
  assert.match(collector, /rolreplication === true/);
  assert.match(collector, /rolbypassrls === true/);
  assert.match(collector, /finally\s*\{[\s\S]*?ROLLBACK/);
  assert.match(collector, /provider_native_inventory_complete:\s*false/);
  assert.match(collector, /source_receipts_signable:\s*false/);
  assert.match(collector, /retention_adapter_registered:\s*false/);
  assert.match(collector, /tenant_scoped_delete_permitted:\s*false/);
  assert.match(collector, /copy_class_disposition:\s*'UNRESOLVED'/);
  assert.doesNotMatch(collector, /process\.env\.FACTORYOS_[A-Z0-9_]*(?:SECRET|PASSWORD|ACCESS_KEY|TOKEN)/);
  assert.match(collectorTests, /runs read-only/);
  assert.match(collectorTests, /rejects privileged identities/);
  assert.match(collectorTests, /requires verified TLS/);
  assert.match(collectorTests, /remain explicitly incomplete/);
  assert.match(coverageService, /copyClass === 'POSTGRESQL_WAL_PITR' && disposition === 'SUPPORTED'/);
  assert.match(coverageService, /input\.decision==='ACCEPT'&&current\.copy_class_code==='POSTGRESQL_WAL_PITR'/);
  assert.match(coverageTests, /blocks SUPPORTED WAL\/PITR coverage before evidence submission/);
  assert.match(coverageTests, /blocks acceptance of a legacy SUPPORTED WAL\/PITR decision/);
  assert.match(workflow, /scripts\/security\/collect-postgresql-wal-pitr-diagnostics\.test\.mjs/);
  assert.match(runbook, /PostgreSQL WAL\/PITR: read-only diagnostics and retention boundary/);
  assert.match(runbook, /WAL segments are cluster-level recovery material and may serve multiple tenants/);
  assert.match(runbook, /POSTGRESQL_WAL_PITR` \*\*UNRESOLVED\*\*/);
});

test('PostgreSQL WAL/PITR retention eligibility is non-destructive and requires complete recovery evidence', async () => {
  const evaluator = await readRepoFile('services/api/src/saas/postgresql-wal-pitr-retention-eligibility.ts');
  const evaluatorTests = await readRepoFile('services/api/src/saas/postgresql-wal-pitr-retention-eligibility.spec.ts');
  const coverageService = await readRepoFile('services/api/src/saas/saas-tenant-backup-copy-class-coverage.service.ts');
  const runbook = await readRepoFile(RUNBOOK);
  assert.match(evaluator, /factoryos\.postgresql-wal-pitr-retention-eligibility\/v1/);
  assert.match(evaluator, /expectedTenantId: string/);
  assert.match(evaluator, /input\.tenant_id\.toLowerCase\(\) === expectedTenantId\.toLowerCase\(\)/);
  assert.match(evaluatorTests, /rejects a complete inventory bound to a different tenant/);
  assert.match(evaluator, /provider_native_read_only_identity_verified === true/);
  assert.match(evaluator, /all_accounts_and_regions_enumerated === true/);
  assert.match(evaluator, /source_receipts_verified === true/);
  assert.match(evaluator, /unclassified_copy_count === 0/);
  assert.match(evaluator, /candidate\.tenant_exclusive === true/);
  assert.match(evaluator, /legal_hold_status === 'NONE'/);
  assert.match(evaluator, /candidateExpiry <= now/);
  assert.match(evaluator, /candidate_dependency === 'NO'/);
  assert.match(evaluator, /restore_rehearsal_status === 'PASS'/);
  assert.match(evaluator, /tombstone_replay_status === 'VERIFIED'/);
  assert.match(evaluator, /destructive_action_permitted: false/);
  assert.match(evaluator, /deletion_authorized: false/);
  assert.match(evaluator, /requires_independent_review: true/);
  assert.match(evaluatorTests, /never authorizes a destructive action/);
  assert.match(evaluatorTests, /blocks active or unknown legal holds/);
  assert.match(evaluatorTests, /blocks a replication path/);
  assert.match(evaluatorTests, /verified tombstone replay/);
  assert.match(coverageService, /copyClass === 'POSTGRESQL_WAL_PITR' && disposition === 'SUPPORTED'/);
  assert.match(coverageService, /class-specific provider retention\/deletion adapter/);
  assert.match(runbook, /non-destructive WAL\/PITR retention eligibility/i);
  assert.match(runbook, /REVIEW_ELIGIBLE/);
  assert.match(runbook, /does not authorize deletion/);
});

test('PostgreSQL WAL/PITR provider capture and independent residual scan fail closed', async () => {
  const providerEvidence = await readRepoFile('services/api/src/saas/postgresql-wal-pitr-provider-evidence.ts');
  const providerTests = await readRepoFile('services/api/src/saas/postgresql-wal-pitr-provider-evidence.spec.ts');
  const runbook = await readRepoFile(RUNBOOK);
  assert.match(providerEvidence, /factoryos\.postgresql-wal-pitr-provider-capture\/v1/);
  assert.match(providerEvidence, /factoryos\.postgresql-wal-pitr-independent-residual-scan\/v1/);
  assert.match(providerEvidence, /all_accounts_discovered !== true/);
  assert.match(providerEvidence, /all_regions_discovered !== true/);
  assert.match(providerEvidence, /read_only_access_verified !== true/);
  assert.match(providerEvidence, /repeated continuation token/);
  assert.match(providerEvidence, /duplicate provider item reference/);
  assert.match(providerEvidence, /sensitive field name/);
  assert.match(providerEvidence, /MAX_TOTAL_ITEMS/);
  assert.match(providerEvidence, /MAX_TOTAL_PAGES/);
  assert.match(providerEvidence, /page\.items\.length > pageSize/);
  assert.match(providerEvidence, /exceeded its total page budget/);
  assert.match(providerTests, /rejects a provider page larger than the requested page size/);
  assert.match(providerTests, /enforces a global page budget across source catalogs and provider scopes/);
  assert.match(providerTests, /enforces a global page budget across independent residual scopes/);
  assert.match(providerEvidence, /provider_native_inventory_complete: false/);
  assert.match(providerEvidence, /source_receipts_signable: false/);
  assert.match(providerEvidence, /manifest_eligible: false/);
  assert.match(providerEvidence, /independent residual scanner reuses an inventory, deletion or archive-writer principal/);
  assert.match(providerEvidence, /exact expected provider\/account\/region scope/);
  assert.match(providerEvidence, /destructive_action_permitted: false/);
  assert.match(providerEvidence, /deletion_authorized: false/);
  assert.match(providerTests, /enumerates all six catalogs across every discovered account\/region/);
  assert.match(providerTests, /rejects reuse of the inventory collector, deletion executor or archive writer principal/);
  assert.match(providerTests, /reports an exact matching immutable object generation as residual/);
assert.match(runbook, /provider gateway enumeration contract/i);
assert.match(runbook, /independent residual gateway/i);
});


test('finance retention is backed by a registered, bounded, read-only ledger inventory adapter', async () => {
  const adapter = await readRepoFile('services/api/src/saas/postgres-finance-retention-inventory.adapter.ts');
  const adapterTests = await readRepoFile('services/api/src/saas/postgres-finance-retention-inventory.adapter.spec.ts');
  const service = await readRepoFile('services/api/src/saas/saas-tenant-finance-retention.service.ts');
  const serviceTests = await readRepoFile('services/api/src/saas/saas-tenant-finance-retention.service.spec.ts');
  const module = await readRepoFile('services/api/src/saas/saas.module.ts');
  const contract = await readRepoFile('services/api/test/saas-data-retention-contract.sql');
  const env = await readRepoFile('services/api/.env.example');
  const database = await readRepoFile('services/api/src/database/database.service.ts');

  assert.match(adapter, /POSTGRES_FINANCE_RETENTION_INVENTORY_ADAPTER_KEY/);
  assert.match(adapter, /saas_usage_events/);
  assert.match(adapter, /saas_provider_cost_events/);
  assert.match(adapter, /saas_billing_provider_webhook_events/);
  assert.match(adapter, /POSTGRES_FINANCE_RETENTION_MAX_ROWS = 100000/);
  assert.match(adapter, /relforcerowsecurity AS rls_forced/);
  assert.match(adapter, /pg_get_triggerdef/);
  assert.match(adapter, /p\.prosrc ILIKE '%RAISE EXCEPTION%'/);
  assert.match(adapter, /isolationLevel: 'REPEATABLE READ', readOnly: true/);
  assert.match(database, /context\?\.readOnly \? beginStatement \+ ' READ ONLY' : beginStatement/);
  assert.match(adapter, /destructiveDeletePermitted: false/);
  assert.match(adapter, /BLOCKED_IMMUTABLE_FINANCE_LEDGER/);
  assert.ok(!adapter.includes('DELETE FROM'));
  assert.match(adapterTests, /independently verifies its digest without deletion/);
  assert.match(adapterTests, /retained residuals when immutable finance rows exist/);
  assert.match(adapterTests, /does not claim a complete inventory when the global row bound is exceeded/);
  assert.match(service, /mode, policyVersion/);
  assert.ok(service.includes('if (result.failureCode)'));
  assert.ok(service.includes("^[A-Z][A-Z0-9_]{1,99}$"));
  assert.match(serviceTests, /explicit retained residuals as BLOCKED/);
  assert.match(module, /useExisting: PostgresFinanceRetentionInventoryAdapter/);
  assert.doesNotMatch(module, /SAAS_TENANT_FINANCE_RETENTION_ADAPTER, useValue: null/);
  assert.match(contract, /immutable DELETE guard is missing for finance ledger relation/);
  assert.match(contract, /p\.prosrc ILIKE '%RAISE EXCEPTION%'/);
  assert.match(env, /FACTORYOS_FINANCE_RETENTION_MODE=INVENTORY_ONLY/);
});


test('external store provider-native capture and independent residual scan remain read-only and unattested', async () => {
  const providerEvidence = await readRepoFile('services/api/src/saas/external-store-inventory-provider-evidence.ts');
  const providerTests = await readRepoFile('services/api/src/saas/external-store-inventory-provider-evidence.spec.ts');
  const manifest = await readRepoFile('services/api/src/saas/external-store-inventory-manifest.ts');
  const paginationProof = await readRepoFile('services/api/src/saas/external-store-inventory-pagination-proof.ts');
  const evidenceDoc = await readRepoFile('docs/external-store-inventory-evidence.md');
  const runbook = await readRepoFile(RUNBOOK);

  assert.ok(providerEvidence.includes('factoryos.external-store-inventory-provider-capture/v1'));
  assert.ok(providerEvidence.includes('factoryos.external-store-inventory-independent-residual-scan/v1'));
  for (const kind of [
    'TENANT_SCOPE_CATALOG', 'RESOURCE_TYPE_CATALOG', 'IAM_WRITER_PRINCIPALS',
    'REPLICATION_AND_DELIVERY', 'SCHEDULED_AND_DELAYED_WRITERS',
    'RESTORE_AND_DR_PATHS', 'SECONDARY_EXTERNAL_STORES',
  ]) assert.ok(providerEvidence.includes("'" + kind + "'"), 'provider capture is missing ' + kind);
  assert.match(providerEvidence, /all_accounts_discovered !== true/);
  assert.match(providerEvidence, /all_projects_discovered !== true/);
  assert.match(providerEvidence, /all_regions_discovered !== true/);
  assert.match(providerEvidence, /write_permissions_absent !== true/);
  assert.match(providerEvidence, /read_only_policy_sha256/);
  assert.match(providerEvidence, /scopes_covered/);
  assert.match(providerEvidence, /every authoritative account\/project\/region scope/);
  assert.match(providerEvidence, /externalInventoryInitialCursorDigest/);
  assert.match(providerEvidence, /pagination_proof_bytes/);
  assert.match(providerEvidence, /MAX_RESULT_ARTIFACT_BYTES/);
  assert.match(providerEvidence, /MAX_PAGINATION_PROOF_PAGES/);
  assert.match(providerEvidence, /before buffering another page/);
  assert.match(providerEvidence, /unsigned_source_receipt/);
  assert.match(providerEvidence, /attestation_key_id/);
  assert.match(providerEvidence, /attestation_owner_reference/);
  assert.match(providerEvidence, /unsignedSourceReceipt/);
  assert.ok(providerEvidence.includes('captured.unsigned_source_receipt.pagination_proof_sha256 = captured.pagination_proof_sha256'));
  assert.match(providerEvidence, /source_receipts_signable: false/);
  assert.match(providerEvidence, /manifest_eligible: false/);
  assert.match(providerEvidence, /destructive_action_permitted: false/);
  assert.match(providerEvidence, /independent residual scanner reuses an inventory, deletion or archive-writer principal/);
  assert.match(providerEvidence, /exact expected provider\/account\/project\/region scope/);
  assert.match(providerEvidence, /requires_independent_review: true/);
  assert.match(providerEvidence, /repeated provider continuation token/);
  assert.match(providerEvidence, /sensitive field name/);
  assert.match(providerEvidence, /exceeded its global item budget/);
  assert.match(providerTests, /enumerates all seven catalogs over every discovered provider\/account\/project\/region scope/);
  assert.match(providerTests, /accepted by the v1 API page-chain validator/);
  assert.match(providerTests, /requires every page to cover declared scopes/);
  assert.match(providerTests, /rejects an independent verifier that reuses inventory, deletion or archive writer identity/);
  assert.match(providerTests, /ZERO_RESIDUALS_OBSERVED/);
  assert.match(manifest, /factoryos.external-store-inventory\/v5/);
  assert.match(paginationProof, /factoryos\.external-store-inventory-pagination-proof\/v1/);
  assert.match(evidenceDoc, /ENUMERATION_COMPLETE_UNATTESTED/);
  assert.match(evidenceDoc, /unsigned_source_receipt/);
  assert.match(evidenceDoc, /has no `attestation_signature`/);
  assert.match(evidenceDoc, /No real provider credentials, provider SDK integration or production gateway is supplied/);
  assert.match(evidenceDoc, /independent residual gateway/);
  assert.match(runbook, /concrete provider gateway must prove effective read-only permissions/);
  assert.match(runbook, /separate identity that is not the inventory collector, deletion executor or archive writer/);
  assert.match(runbook, /ZERO_RESIDUALS_OBSERVED/);

  const bridge = await readRepoFile('services/api/src/saas/external-store-inventory-provider-attestation-bridge.ts');
  const bridgeTests = await readRepoFile('services/api/src/saas/external-store-inventory-provider-attestation-bridge.spec.ts');
  const scopeAttestation = await readRepoFile('services/api/src/saas/external-store-inventory-provider-scope-attestation.ts');
  assert.ok(bridge.includes('factoryos.external-inventory-provider-attestation-package/v1'));
  assert.match(bridge, /validateExternalStoreInventoryPaginationProof/);
  assert.match(bridge, /source collector receipt is not an exact unsigned reflection/);
  assert.match(bridge, /effective permission evidence is incomplete or includes write capability/);
  assert.match(bridge, /provider audit coverage must span all seven source collection windows/);
  assert.match(bridge, /attestation_signatures_present: false/);
  assert.match(bridge, /deletion_authorized: false/);
  assert.ok(scopeAttestation.includes('FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON'));
  assert.match(bridgeTests, /prepares exact unsigned provider-scope claims and four content-addressed evidence artifacts/);
  assert.match(bridgeTests, /rejects source collector identity reuse/);
  assert.match(bridgeTests, /requires provider audit read events for all seven unique collection runs/);
});

test('external inventory source results and pagination page chains are signed and independently read back before erasure acceptance', async () => {
  const manifest = await readRepoFile('services/api/src/saas/external-store-inventory-manifest.ts');
  const manifestTests = await readRepoFile('services/api/src/saas/external-store-inventory-manifest.spec.ts');
  const paginationProof = await readRepoFile('services/api/src/saas/external-store-inventory-pagination-proof.ts');
  const paginationProofTests = await readRepoFile('services/api/src/saas/external-store-inventory-pagination-proof.spec.ts');
  const providerScope = await readRepoFile('services/api/src/saas/external-store-inventory-provider-scope-attestation.ts');
  const providerScopeTests = await readRepoFile('services/api/src/saas/external-store-inventory-manifest.spec.ts');
  const providerScopeSigner = await readRepoFile('scripts/security/sign-external-inventory-provider-scope-attestation.mjs');
  const providerScopeSignerTests = await readRepoFile('scripts/security/sign-external-inventory-provider-scope-attestation.test.mjs');
  const coverage = await readRepoFile('services/api/src/saas/saas-tenant-external-copy-coverage.service.ts');
  const propagation = await readRepoFile('services/api/src/saas/saas-tenant-propagation.service.ts');
  const collectorSigner = await readRepoFile('scripts/security/sign-external-store-inventory-source-receipt.mjs');
  const collectorTests = await readRepoFile('scripts/security/sign-external-store-inventory-source-receipt.test.mjs');
  const ownerSigner = await readRepoFile('scripts/security/sign-external-copy-coverage-evidence.mjs');
  const ownerTests = await readRepoFile('scripts/security/sign-external-copy-coverage-evidence.test.mjs');
  const evidenceDoc = await readRepoFile('docs/external-store-inventory-evidence.md');
  const runbook = await readRepoFile(RUNBOOK);
  const postgresWorkflow = await readRepoFile('.github/workflows/api-postgres-ci.yml');

  assert.ok(manifest.includes('factoryos.external-store-inventory/v5'));
  assert.ok(manifest.includes('factoryos.external-store-inventory-source-receipt/v3'));
  assert.match(manifest, /query_sha256/);
  assert.match(manifest, /pagination_proof_reference/);
  assert.match(manifest, /pagination_proof_sha256/);
  assert.match(manifest, /pagination_proof_size_bytes/);
  assert.ok(manifest.includes('reader.readVerifiedArtifact(artifact.reference, artifact.digest)'));
  assert.match(manifest, /validateExternalStoreInventoryPaginationProof/);
  assert.match(manifest, /validateExternalInventoryProviderScopeAttestations/);
  assert.match(manifest, /verifyExternalInventoryProviderScopeArtifacts/);
  assert.match(manifest, /10,000-page proof limit/);
  assert.match(manifestTests, /independently reads every source result artifact and matches digest and byte count/);
  assert.match(manifestTests, /pagination_proof_reference/);
  assert.ok(paginationProof.includes('factoryos.external-store-inventory-pagination-proof/v1'));
  assert.match(paginationProof, /cursor chain contains a gap, replay or reordered page/);
  assert.match(paginationProof, /final page must have a null next_cursor_sha256/);
  assert.match(paginationProof, /raw continuation tokens are not allowed/);
  assert.match(paginationProofTests, /plaintext cursor\/token fields/);
  assert.match(paginationProof, /page byte ranges must cover the complete result artifact/);
  assert.match(paginationProofTests, /rejects repeated or stalled cursors/);
  assert.match(paginationProofTests, /rejects byte-range gaps, overlap, trailing bytes and page response digest tampering/);
  assert.match(coverage, /await verifyExternalStoreInventorySourceArtifacts/);
  assert.match(propagation, /await verifyExternalStoreInventorySourceArtifacts/);
  const propagationSagaTests = await readRepoFile('services/api/src/saas/saas-tenant-propagation.saga.spec.ts');
  assert.match(propagationSagaTests, /blocks propagation when independently attested provider read-only permission evidence changes after signing/);
  assert.match(collectorSigner, /--result-artifact-file/);
  assert.match(collectorSigner, /--pagination-proof-file/);
  assert.ok(collectorSigner.includes('factoryos.external-store-inventory-source-receipt/v3'));
  assert.match(collectorSigner, /validatePaginationProof/);
  assert.match(collectorSigner, /raw continuation tokens are not allowed/);
  assert.ok(collectorTests.includes('raw continuation tokens are not allowed'));
  assert.match(collectorSigner, /final page must have a null next_cursor_sha256/);
  assert.match(collectorTests, /verifies pagination proof digest and terminal-page semantics before signing/);
  assert.match(collectorTests, /pagination-proof-file has unsafe file permissions/);
  assert.ok(providerScope.includes('factoryos.external-store-inventory-provider-scope-attestation/v1'));
  assert.ok(providerScope.includes('factoryos.external-inventory-read-only-permission-evaluation/v1'));
  assert.ok(providerScope.includes('factoryos.external-inventory-provider-audit-evidence/v1'));
  assert.match(providerScope, /provider-scope attestations do not cover the complete declared account\/project\/region scope/);
  assert.match(providerScope, /effective permission evidence is incomplete or includes write capability/);
  assert.match(providerScope, /provider audit evidence does not cover every signed source collection run/);
  assert.match(providerScopeTests, /requires one separately trusted provider-scope attestation per provider/);
  assert.match(providerScopeTests, /rejects provider-scope attesters that reuse a collector key/);
  assert.match(providerScopeTests, /rejects provider-scope claim tampering and incomplete account\/project\/region coverage/);
  assert.ok(providerScopeSigner.includes('--identity-artifact-file'));
  assert.ok(providerScopeSigner.includes('--permission-artifact-file'));
  assert.ok(providerScopeSigner.includes('--enumeration-artifact-file'));
  assert.ok(providerScopeSigner.includes('--audit-artifact-file'));
  assert.match(providerScopeSigner, /effective permission evidence is incomplete or includes write capability/);
  assert.match(providerScopeSignerTests, /emits a verifiable independent Ed25519 attestation/);
  assert.match(providerScopeSignerTests, /refuses audit evidence that does not cover every source collection run/);
  assert.match(providerScopeSignerTests, /refuses writable artifact files, symlinks and exposed private keys/);
  assert.ok(ownerSigner.includes('factoryos.external-store-inventory/v5'));
  assert.ok(ownerSigner.includes('factoryos.external-store-inventory-source-receipt/v3'));
  assert.match(ownerSigner, /paginationProofReference/);
  assert.match(ownerSigner, /FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON/);
  assert.match(ownerSigner, /provider-scope signer is not independently trusted/);
  assert.ok(ownerSigner.includes('resultArtifactReferences.has(source.pagination_proof_reference)'));
  assert.ok(ownerTests.includes('factoryos.external-store-inventory/v5'));
  assert.match(evidenceDoc, /re-reads all seven source result artifacts, all seven pagination-proof artifacts, and four provider-scope evidence artifacts for each provider/);
  assert.ok(evidenceDoc.includes('factoryos.external-store-inventory-pagination-proof/v1'));
  assert.match(evidenceDoc, /Continuation tokens themselves must never be persisted/);
  assert.match(evidenceDoc, /provider scope attester uses a distinct Ed25519 key/);
  assert.match(evidenceDoc, /FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON/);
  assert.match(evidenceDoc, /effective permission evaluation/i);
  assert.ok(providerScope.includes('factoryos.external-store-inventory-provider-scope-attestation/v1'));
  assert.match(providerScope, /provider-scope attesters must use keys distinct from source collectors/);
  assert.match(providerScope, /effective permission evidence is incomplete or includes write capability/);
  assert.match(providerScopeSigner, /provider audit evidence must include at least one read event for every source collection run/);
  assert.match(providerScopeTests, /requires one separately trusted provider-scope attestation per provider/);
  assert.match(providerScopeTests, /rejects provider-scope claim tampering and incomplete account\/project\/region coverage/);
  assert.match(providerScopeTests, /independently reads every source result artifact and matches digest and byte count/);
  assert.match(providerScopeSigner, /--identity-artifact-file/);
  assert.match(providerScopeSigner, /--permission-artifact-file/);
  assert.match(providerScopeSigner, /--enumeration-artifact-file/);
  assert.match(providerScopeSigner, /--audit-artifact-file/);
  assert.match(providerScopeSigner, /owner-only \(no group\/other access\)/);
  assert.match(providerScopeSignerTests, /hashes exact evidence bytes and emits a verifiable independent Ed25519 attestation/);
  assert.match(providerScopeSignerTests, /refuses audit evidence that does not cover every source collection run/);
  assert.match(evidenceDoc, /Manifest v5 requires four separately persisted evidence files/);
  assert.match(evidenceDoc, /FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON/);
  assert.ok(runbook.includes('API re-reads all seven result artifacts, seven pagination-proof artifacts and all four provider evidence artifacts per provider'));
  assert.ok(runbook.includes('validates their content'));
  assert.ok(runbook.includes('verifiable pagination page-chain proofs'));
  assert.ok(runbook.includes('Source page proofs establish continuity/integrity of collector-declared pages'));
  assert.match(evidenceDoc, /last page must have `next_cursor_sha256: null`/);
  assert.ok(runbook.includes('exactly one independent provider-scope attestation for each provider reference'));
  assert.ok(runbook.includes('FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON'));
  assert.ok(runbook.includes('exactly one independent provider-scope attestation'));
  assert.ok(runbook.includes('FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON'));
  assert.ok(postgresWorkflow.includes('factoryos.dr-erasure-ledger-attestation/v1'));
  assert.match(postgresWorkflow, /FACTORYOS_RESTORE_ERASURE_LEDGER_MANIFEST/);
  assert.match(postgresWorkflow, /FACTORYOS_RESTORE_ERASURE_LEDGER_TRUSTED_KEY_SHA256/);
  assert.match(postgresWorkflow, /coverage_through_utc: generatedAt/);
});
