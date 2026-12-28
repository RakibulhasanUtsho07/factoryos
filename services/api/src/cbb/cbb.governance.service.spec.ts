import { jest } from '@jest/globals';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { CbbGovernanceService } from './cbb.governance.service';

type TestRow = Record<string, unknown>;
type TestResult = { rows: TestRow[] };
type QueryFn = (sql: string, values?: unknown[]) => Promise<TestResult>;

const query = jest.fn<QueryFn>();
const client = { query } as unknown as PoolClient;
const transaction = jest.fn(async (_context: unknown, callback: (client: PoolClient) => Promise<unknown>) => callback(client));
const database = { query, transaction };
const recordWithClient = jest.fn<(client: PoolClient, input: unknown) => Promise<string>>();
const auditService = { recordWithClient };
const assertCurrentAcceptedSupportingEvidence = jest.fn<(...args: unknown[]) => Promise<void>>();
const evidenceAdmissibilityService = { assertCurrentAcceptedSupportingEvidence };

describe('CbbGovernanceService', () => {
  const tenantId = 'faaab63d-c447-46ce-950d-deebdd7f5f30';
  const factoryId = '6fa03a36-6e3e-45ff-8f48-9ce3e2af0001';
  const userId = '5e8d2d2b-4a11-4ac7-8db9-cda1eafaf001';
  const blueprintId = 'b0000000-0000-4000-8000-000000000001';
  const versionId = 'c0000000-0000-4000-8000-000000000001';
  const priorVersionId = 'c0000000-0000-4000-8000-000000000002';
  const aclId = 'd0000000-0000-4000-8000-000000000001';
  const entityId = 'e0000000-0000-4000-8000-000000000001';
  const secondEntityId = 'e0000000-0000-4000-8000-000000000002';
  const edgeId = 'f0000000-0000-4000-8000-000000000001';
  const roleId = 'a0000000-0000-4000-8000-000000000001';
  const rollbackRequestId = 'b1000000-0000-4000-8000-000000000001';
  const rollbackRequirementId = 'b2000000-0000-4000-8000-000000000001';
  let service: CbbGovernanceService;

  beforeEach(() => {
    query.mockReset();
    transaction.mockReset();
    transaction.mockImplementation(async (_context: unknown, callback: (client: PoolClient) => Promise<unknown>) => callback(client));
    recordWithClient.mockReset();
    recordWithClient.mockResolvedValue('audit-event-id');
    assertCurrentAcceptedSupportingEvidence.mockReset();
    assertCurrentAcceptedSupportingEvidence.mockResolvedValue();
    service = new CbbGovernanceService(database as never, auditService as never, evidenceAdmissibilityService as never);
  });

  const queue = (...results: TestResult[]) => {
    for (const result of results) query.mockResolvedValueOnce(result);
  };

  it('hides ACL-protected graph nodes from roles without a matching grant and removes dangling edges', async () => {
    queue(
      { rows: [{ blueprint_id: blueprintId }] }, // version-to-blueprint lookup
      { rows: [] }, // user roles for blueprint
      { rows: [] }, // no blueprint ACL
      { rows: [] }, // user roles for nodes
      { rows: [{ target_id: entityId, target_type: 'ENTITY', role_id: roleId, field_name: null, access_level: 'READ' }] },
      { rows: [] }, // user roles for edges
      { rows: [] }, // ACL grants for edges
    );
    const result = await service.filterBusinessMap(tenantId, factoryId, userId, {
      nodes: [
        { id: entityId, name: 'Restricted node', state: 'VERIFIED' },
        { id: secondEntityId, name: 'Public node', state: 'VERIFIED' },
      ],
      edges: [{ id: edgeId, fromEntityId: entityId, toEntityId: secondEntityId }],
      version: { id: versionId },
    }) as { nodes: Array<{ id: string }>; edges: unknown[]; accessControl: { enforced: boolean } };

    expect(result.nodes.map((node) => node.id)).toEqual([secondEntityId]);
    expect(result.edges).toEqual([]);
    expect(result.accessControl.enforced).toBe(true);
  });

  it('redacts field-restricted attributes without hiding an otherwise visible target', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3')) {
        return { rows: [{ target_id: entityId, target_type: 'ENTITY', role_id: roleId, field_name: 'description', access_level: 'READ' }] };
      }
      throw new Error('Unexpected SQL in field-redaction test: ' + sql);
    });
    const result = await service.filterBusinessMap(tenantId, factoryId, userId, {
      nodes: [{ id: entityId, name: 'Visible term', description: 'sensitive details' }],
      edges: [],
    }) as { nodes: Array<Record<string, unknown>>; edges: unknown[] };

    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0]?.name).toBe('Visible term');
    expect(result.nodes[0]).not.toHaveProperty('description');
  });

  it('validates and requires a meaningful rollback reason before touching the database', async () => {
    await expect(service.rollbackToVersion(
      { tenantId, factoryId, userId },
      { approval_request_id: rollbackRequestId, source_version_id: priorVersionId, expected_current_version_id: versionId, reason: 'no' },
    )).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects a stale expected current version before creating any rollback rows', async () => {
    queue(
      { rows: [{ id: blueprintId, current_version_id: priorVersionId }] },
      { rows: [{ id: rollbackRequestId, status: 'STALE', version: 2 }] },
    );
    await expect(service.rollbackToVersion(
      { tenantId, factoryId, userId },
      { approval_request_id: rollbackRequestId, source_version_id: versionId, expected_current_version_id: versionId, reason: 'Restore a reviewed earlier CBB version' },
    )).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CBB_ROLLBACK_REQUEST_STALE' }),
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1]?.[0]).toContain("status IN ('PENDING','APPROVED')");
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'OWNER_APPROVAL_REQUEST_STALE',
      resourceId: rollbackRequestId,
    }));
  });

  it('lists approval requests to a process owner without requiring blueprint-wide READ ACL', async () => {
    queue(
      { rows: [{
        id: rollbackRequestId, blueprint_id: blueprintId, from_version_id: versionId,
        restore_version_id: priorVersionId, reason: 'Restore the reviewed historical process model',
        correlation_id: null, status: 'PENDING', version: 2,
        requested_at: '2026-12-21T10:00:00Z', requirement_count: 1, approved_count: 0,
      }] },
      { rows: [{
        id: rollbackRequirementId, request_id: rollbackRequestId, process_id: entityId,
        process_version_id: versionId, process_name: 'Purchase workflow', role_id: roleId,
        role_code: 'PURCHASE_OWNER', decision: null, decision_reason: null, decided_at: null,
        can_approve: true,
      }] },
    );

    const result = await service.listRollbackRequests(tenantId, factoryId, userId) as Array<{
      id: string; status: string; requirements: Array<{ id: string; canApprove: boolean }>;
    }>;

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual(expect.objectContaining({
      id: rollbackRequestId, status: 'PENDING',
      requirements: [expect.objectContaining({ id: rollbackRequirementId, canApprove: true })],
    }));
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0]?.[0]).toContain('r.requested_by=$3 OR EXISTS');
    expect(query.mock.calls[1]?.[0]).toContain('own_acl.access_level=\'OWNER\'');
    expect(query.mock.calls[1]?.[0]).toContain('decision_request.requested_by<>tm.user_id');
  });

  it('fails closed when any affected process lacks an active OWNER role assignment', async () => {
    const processId = 'e1000000-0000-4000-8000-000000000001';
    queue(
      { rows: [{ id: blueprintId, current_version_id: versionId }] },
      { rows: [{ id: priorVersionId, version: 1 }] },
      { rows: [] }, // blueprint ACL advisory lock
      { rows: [] }, // caller roles
      { rows: [] }, // blueprint ACL grants
      { rows: [{ id: processId }] }, // affected process IDs
      { rows: [] }, // process ACL advisory lock
      { rows: [{ process_id: processId, process_version_id: versionId, process_name: 'Purchase workflow',
        role_id: null, role_code: null, independent_owner_members: 0 }] },
    );
    await expect(service.createRollbackRequest(
      { tenantId, factoryId, userId },
      { source_version_id: priorVersionId, expected_current_version_id: versionId,
        reason: 'Restore the approved historical workflow snapshot' },
    )).rejects.toBeInstanceOf(ConflictException);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_cbb_rollback_requests'))).toBe(false);
  });

  it('fails closed when the requester is the only active member of an affected process OWNER role', async () => {
    const processId = 'e1000000-0000-4000-8000-000000000002';
    queue(
      { rows: [{ id: blueprintId, current_version_id: versionId }] },
      { rows: [{ id: priorVersionId, version: 1 }] },
      { rows: [] }, // blueprint ACL advisory lock
      { rows: [] }, // caller roles
      { rows: [] }, // blueprint ACL grants
      { rows: [{ id: processId }] }, // affected process IDs
      { rows: [] }, // process ACL advisory lock
      { rows: [{
        process_id: processId, process_version_id: versionId, process_name: 'Purchase workflow',
        role_id: roleId, role_code: 'PURCHASE_OWNER', independent_owner_members: 0,
      }] },
    );

    await expect(service.createRollbackRequest(
      { tenantId, factoryId, userId },
      { source_version_id: priorVersionId, expected_current_version_id: versionId,
        reason: 'Restore the approved historical workflow snapshot' },
    )).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CBB_ROLLBACK_PROCESS_OWNER_UNASSIGNED' }),
    });

    expect(query.mock.calls[7]?.[0]).toContain('u.id IS DISTINCT FROM $4::uuid');
    expect(query.mock.calls[7]?.[1]?.[3]).toBe(userId);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_cbb_rollback_requests'))).toBe(false);
  });

  it('prevents the rollback requester from approving or rejecting their own request', async () => {
    queue(
      { rows: [{ id: blueprintId, current_version_id: versionId }] },
      { rows: [{
        id: rollbackRequestId, blueprint_id: blueprintId, from_version_id: versionId,
        restore_version_id: priorVersionId, status: 'PENDING', version: 1, requested_by: userId,
      }] },
    );

    await expect(service.decideRollbackRequest(
      { tenantId, factoryId, userId }, rollbackRequestId,
      { requirement_id: rollbackRequirementId, decision: 'APPROVE', expected_version: 1,
        reason: 'Reviewed the process restoration impact and approve.' },
    )).rejects.toBeInstanceOf(ForbiddenException);

    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1]?.[0]).toContain('requested_by::text AS requested_by');
    expect(recordWithClient).not.toHaveBeenCalled();
  });

  it('does not allow a user outside the assigned process OWNER role to approve a rollback', async () => {
    queue(
      { rows: [{ id: blueprintId, current_version_id: versionId }] }, // active blueprint lock first
      { rows: [{ id: rollbackRequestId, blueprint_id: blueprintId, from_version_id: versionId,
        restore_version_id: priorVersionId, status: 'PENDING', version: 1 }] },
      { rows: [{ id: entityId }] }, // affected process row
      { rows: [] }, // sorted process ACL lock
      { rows: [{ process_id: entityId, process_version_id: versionId, role_id: roleId }] }, // current OWNER set
      { rows: [{ requirement_id: rollbackRequirementId, process_id: entityId,
        process_version_id: versionId, role_id: roleId }] }, // matching immutable owner requirement
      { rows: [{ id: rollbackRequirementId, process_id: entityId, role_id: roleId, process_name: 'Purchase workflow' }] },
      { rows: [] }, // process ACL advisory lock
      { rows: [] }, // no active member/OWNER grant for caller
    );
    await expect(service.decideRollbackRequest(
      { tenantId, factoryId, userId }, rollbackRequestId,
      { requirement_id: rollbackRequirementId, decision: 'APPROVE', expected_version: 1,
        reason: 'Reviewed the process restoration impact and approve.' },
    )).rejects.toBeInstanceOf(ForbiddenException);
    expect(recordWithClient).not.toHaveBeenCalled();
  });

  it('marks an approved rollback request STALE when process OWNER assignments change before execution', async () => {
    const processId = 'e1000000-0000-4000-8000-000000000001';
    queue(
      { rows: [{ id: blueprintId, current_version_id: versionId }] },
      { rows: [{ id: priorVersionId, version: 1, graph_hash: 'snapshot-hash', evidence_count: 0, readiness_score: null }] },
      { rows: [] }, // blueprint ACL advisory lock
      { rows: [] }, // active caller roles
      { rows: [] }, // no blueprint ACL
      { rows: [{ id: rollbackRequestId, status: 'APPROVED', version: 2,
        from_version_id: versionId, restore_version_id: priorVersionId,
        reason: 'Restore the reviewed and approved historical business model', correlation_id: null }] },
      { rows: [{ id: processId }] }, // affected process rows
      { rows: [] }, // process ACL advisory lock
      { rows: [{ process_id: processId, process_version_id: versionId, role_id: roleId }] }, // live OWNER grant
      { rows: [] }, // approval request had no matching snapshotted owner requirement
      { rows: [{ id: rollbackRequestId, status: 'STALE', version: 3 }] }, // consume approved request as stale
    );
    await expect(service.rollbackToVersion(
      { tenantId, factoryId, userId },
      {
        approval_request_id: rollbackRequestId, source_version_id: priorVersionId,
        expected_current_version_id: versionId,
        reason: 'Restore the reviewed and approved historical business model',
      },
    )).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CBB_ROLLBACK_OWNER_ASSIGNMENTS_CHANGED' }),
    });
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'OWNER_ASSIGNMENTS_CHANGED_ROLLBACK_STALE',
      resourceId: rollbackRequestId,
    }));
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_blueprint_versions'))).toBe(false);
  });

  it('requires an approved, version-matched owner request before creating a rollback version', async () => {
    queue(
      { rows: [{ id: blueprintId, current_version_id: versionId }] },
      { rows: [{ id: priorVersionId, version: 1, graph_hash: 'snapshot-hash', evidence_count: 0, readiness_score: null }] },
      { rows: [] }, // blueprint ACL advisory lock
      { rows: [] }, // active caller roles
      { rows: [] }, // no blueprint ACL
      { rows: [{ id: rollbackRequestId, status: 'PENDING', from_version_id: versionId,
        restore_version_id: priorVersionId, reason: 'Restore the reviewed historical business model', correlation_id: null }] },
    );
    await expect(service.rollbackToVersion(
      { tenantId, factoryId, userId },
      { approval_request_id: rollbackRequestId, source_version_id: priorVersionId,
        expected_current_version_id: versionId, reason: 'Restore the reviewed historical business model' },
    )).rejects.toBeInstanceOf(ConflictException);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_blueprint_versions'))).toBe(false);
  });

  it('marks an already-approved rollback request STALE when the active version advanced before execution', async () => {
    queue(
      { rows: [{ id: blueprintId, current_version_id: priorVersionId }] }, // new active blueprint version
      { rows: [{ id: rollbackRequestId, status: 'STALE', version: 3 }] }, // stale request transition
    );
    await expect(service.rollbackToVersion(
      { tenantId, factoryId, userId },
      {
        approval_request_id: rollbackRequestId,
        source_version_id: priorVersionId,
        expected_current_version_id: versionId,
        reason: 'Restore the reviewed and approved historical business model',
      },
    )).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CBB_ROLLBACK_REQUEST_STALE' }),
    });
    expect(query.mock.calls[1]?.[0]).toContain("status IN ('PENDING','APPROVED')");
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'OWNER_APPROVAL_REQUEST_STALE',
      resourceId: rollbackRequestId,
    }));
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_blueprint_versions'))).toBe(false);
  });

  it('reopens a MARKED_STALE target only after newer accepted SUPPORTS evidence and binds one versioned owner outbox event', async () => {
    const eventId = 'd0000000-0000-4000-8000-000000000008';
    const requestId = 'd0000000-0000-4000-8000-000000000009';
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT id::text AS id,current_version_id::text AS current_version_id')
          && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('SELECT role_id::text AS role_id,field_name,access_level')) return { rows: [] };
      if (sql.includes('SELECT role_id::text AS role_id FROM business_acl')) return { rows: [] };
      if (sql.includes('WITH targets AS')) {
        return { rows: [{
          target_type: 'ENTITY', target_id: entityId, target_state: 'STALE',
          created_at: '2025-11-01T00:00:00Z',
          last_evidence_at: '2026-12-20T00:00:00Z',
          stale_threshold_days: 90, policy_version: 0,
          prior_review_id: aclId, prior_review_status: 'MARKED_STALE',
          prior_review_version: 4, prior_review_evidence_at: '2026-11-01T00:00:00Z',
          last_reconfirmed_at: null, prior_notification_event_id: null,
          prior_notification_status: 'NOT_REQUESTED', owner_role_ids: [],
        }] };
      }
      if (sql.includes('INSERT INTO business_cbb_staleness_reviews')) {
        return { rows: [{
          id: aclId, review_status: 'OPEN', review_version: 5,
          owner_notification_event_id: null, owner_notification_status: 'PENDING',
        }] };
      }
      if (sql.includes('SELECT owner_role_id::text AS owner_role_id')) {
        return { rows: [{ owner_role_id: null }] };
      }
      if (sql.includes('UPDATE business_cbb_owner_reconfirmation_requests')) return { rows: [] };
      if (sql.includes('INSERT INTO business_cbb_owner_reconfirmation_requests')) {
        return { rows: [{ id: requestId, status: 'UNASSIGNED', request_version: 1 }] };
      }
      if (sql.includes('INSERT INTO business_cbb_owner_reconfirmation_events')) return { rows: [] };
      if (sql.includes('INSERT INTO outbox_events')) return { rows: [{ event_id: eventId }] };
      if (sql.includes('UPDATE business_cbb_staleness_reviews')
          && sql.includes('owner_notification_event_id=$1::uuid')) return { rows: [{ id: aclId }] };
      if (sql.includes('SELECT id::text AS id FROM business_blueprints')
          && sql.includes("status='ACTIVE'")) return { rows: [{ id: blueprintId }] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('SELECT role_id::text AS role_id,field_name,access_level')) return { rows: [] };
      if (sql.includes('SELECT role_id::text AS role_id,field_name,access_level')) return { rows: [] };
      if (sql.includes('SELECT role_id::text AS role_id,target_type,target_id::text AS target_id')) return { rows: [] };
      throw new Error('Unexpected SQL in stale target reopen/notification scan test: ' + sql);
    });

    const result = await service.scanStaleness({ tenantId, factoryId, userId });

    expect(result.candidateCount).toBe(1);
    expect(result.refreshedCount).toBe(1);
    expect(result.ownerRequestCount).toBe(1);
    expect(result.unassignedCount).toBe(1);
    expect(result.notificationRequestCount).toBe(1);
    const candidateSql = query.mock.calls.find(([sql]) => String(sql).includes('WITH targets AS'))?.[0] as string;
    expect(candidateSql).toContain("state IN ('VERIFIED','INFERRED','STALE')");
    expect(candidateSql).toContain("t.target_state='STALE'");
    expect(candidateSql).toContain("r.review_status='MARKED_STALE'");
    expect(candidateSql).toContain('a.last_evidence_at > COALESCE(r.last_evidence_at,t.created_at)');
    expect(candidateSql).toContain("l.link_type='SUPPORTS'");
    expect(candidateSql).toContain("rd.decision='ACCEPT'");
    expect(candidateSql).toContain("COALESCE(e.source_timestamp,e.created_at)<=NOW()+INTERVAL '5 minutes'");
    expect(candidateSql).toContain("rd.source_origin=CASE WHEN e.source_type='RESEARCH_DOCUMENT'");
    expect(candidateSql).toContain('JOIN users active_owner ON active_owner.id=tm.user_id AND active_owner.status=\'ACTIVE\'');
    expect(candidateSql).toContain('NOT EXISTS (');
    const outboxCall = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO outbox_events'));
    expect(outboxCall?.[0]).toContain("'CBB.STALENESS_RECONFIRM_REQUESTED'");
    const outboxPayload = JSON.parse(String(outboxCall?.[1]?.[3]));
    expect(outboxPayload).toEqual(expect.objectContaining({
      staleness_review_id: aclId,
      review_version: 5,
      target_id: entityId,
    }));
    const bindingCall = query.mock.calls.find(([sql]) => String(sql).includes('owner_notification_event_id=$1::uuid'));
    expect(bindingCall?.[1]).toEqual([eventId, aclId, tenantId, factoryId, 5]);
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'SCAN_STALE_EVIDENCE',
      payload: expect.objectContaining({ candidateCount: 1, refreshedCount: 1, ownerRequestCount: 1, notificationRequestCount: 1 }),
    }));
  });

  it('does not create reviews, owner requests or outbox events when the active Blueprint is hidden by ACL', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT id::text AS id,current_version_id::text AS current_version_id')
          && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('SELECT role_id::text AS role_id FROM business_acl')) {
        return { rows: [{ role_id: 'a1000000-0000-4000-8000-000000000009' }] };
      }
      throw new Error('Unexpected SQL in hidden Blueprint scan test: ' + sql);
    });
    await expect(service.scanStaleness({ tenantId, factoryId, userId })).rejects.toBeInstanceOf(NotFoundException);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('WITH targets AS'))).toBe(false);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_cbb_staleness_reviews'))).toBe(false);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_cbb_owner_reconfirmation_requests'))).toBe(false);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO outbox_events'))).toBe(false);
  });

  it('does not create staleness work or notifications for a target hidden by object ACL', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT id::text AS id,current_version_id::text AS current_version_id')
          && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('SELECT role_id::text AS role_id FROM business_acl')) return { rows: [] };
      if (sql.includes('WITH targets AS')) {
        return { rows: [{
          target_type: 'ENTITY', target_id: entityId, target_state: 'STALE',
          created_at: '2025-11-01T00:00:00Z',last_evidence_at: '2026-12-20T00:00:00Z',
          stale_threshold_days: 90,policy_version: 0,
          prior_review_id: aclId,prior_review_status: 'MARKED_STALE',prior_review_version: 4,
          prior_review_evidence_at: '2026-11-01T00:00:00Z',last_reconfirmed_at: null,
          prior_notification_event_id: null,prior_notification_status: 'NOT_REQUESTED',
          owner_role_ids: [],
        }] };
      }
      if (sql.includes('SELECT role_id::text AS role_id,field_name,access_level')) {
        return { rows: [{ role_id: 'a1000000-0000-4000-8000-000000000099',
          field_name: null, access_level: 'OWNER' }] };
      }
      if (sql.includes('SELECT role_id::text AS role_id FROM business_acl')) return { rows: [] };
      if (sql.includes('SELECT id::text AS id FROM business_blueprints') && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId }] };
      }
      if (sql.includes('SELECT ur.role_id::text AS role_id') && sql.includes('FROM tenant_memberships tm')) {
        return { rows: [{ role_id: roleId }] };
      }
      if (sql.includes('SELECT role_id::text AS role_id,target_type,target_id::text AS target_id')) {
        return { rows: [] };
      }
      throw new Error('Unexpected SQL in hidden target scan test: ' + sql);
    });
    const result=await service.scanStaleness({tenantId,factoryId,userId});
    expect(result.candidateCount).toBe(0);
    expect(query.mock.calls.some(([sql])=>String(sql).includes('INSERT INTO business_cbb_staleness_reviews'))).toBe(false);
    expect(query.mock.calls.some(([sql])=>String(sql).includes('INSERT INTO business_cbb_owner_reconfirmation_requests'))).toBe(false);
    expect(query.mock.calls.some(([sql])=>String(sql).includes('INSERT INTO outbox_events'))).toBe(false);
  });

  it('allows only an explicit active Blueprint OWNER to configure a node freshness window', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM business_blueprints") && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('FROM tenant_memberships tm JOIN user_roles ur')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('FROM business_acl') && sql.includes("target_type='BLUEPRINT'")) return { rows: [{ role_id: roleId }] };
      if (sql.includes('INSERT INTO business_cbb_staleness_policies')) {
        return { rows: [{ target_type: 'PROCESS', stale_after_days: 180, policy_version: 1, updated_at: '2026-12-21T00:00:00Z' }] };
      }
      if (sql.includes("UPDATE business_cbb_staleness_reviews") && sql.includes("review_status='DISMISSED'")) return { rows: [] };
      throw new Error('Unexpected SQL in policy update test: ' + sql);
    });
    const result = await service.updateStalenessPolicy({ tenantId, factoryId, userId }, 'PROCESS', 180);
    expect(result).toEqual(expect.objectContaining({ target_type: 'PROCESS', stale_after_days: 180, policy_version: 1 }));
    const policyUpsert = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO business_cbb_staleness_policies'));
    expect(policyUpsert?.[0]).toContain('EXCLUDED.stale_after_days');
    expect(policyUpsert?.[0]).not.toContain('EXCLUDED.stale_threshold_days');
    expect(policyUpsert?.[1]).toEqual([tenantId, factoryId, 'PROCESS', 180, userId]);
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'UPDATE_STALENESS_POLICY',
      payload: expect.objectContaining({ targetType: 'PROCESS', staleAfterDays: 180 }),
    }));
  });

  it('supersedes open owner tasks and notification bindings when a freshness policy version changes', async () => {
    const reviewId='93000000-0000-4000-8000-000000000001';
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM business_blueprints") && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('FROM tenant_memberships tm JOIN user_roles ur')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('FROM business_acl') && sql.includes("target_type='BLUEPRINT'")) return { rows: [{ role_id: roleId }] };
      if (sql.includes('INSERT INTO business_cbb_staleness_policies')) {
        return { rows: [{ target_type: 'PROCESS', stale_after_days: 365, policy_version: 2, updated_at: '2026-12-27T00:00:00Z' }] };
      }
      if (sql.includes("UPDATE business_cbb_staleness_reviews") && sql.includes("review_status='DISMISSED'")) {
        return { rows: [{ id: reviewId }] };
      }
      if (sql.includes('UPDATE business_cbb_owner_reconfirmation_requests') && sql.includes("status IN ('PENDING','UNASSIGNED')")) {
        return { rows: [{ id: aclId }] };
      }
      if (sql.includes('INSERT INTO business_cbb_owner_reconfirmation_events')) return { rows: [] };
      throw new Error('Unexpected SQL in policy supersession test: ' + sql);
    });
    const result=await service.updateStalenessPolicy({tenantId,factoryId,userId},'PROCESS',365);
    expect(result).toEqual(expect.objectContaining({
      target_type:'PROCESS',stale_after_days:365,policy_version:2,supersededOpenReviewCount:1,
    }));
    const closeReview=query.mock.calls.find(([sql])=>String(sql).includes("review_status='DISMISSED'"));
    expect(closeReview?.[0]).toContain('review_version=review_version+1');
    expect(closeReview?.[0]).toContain('owner_notification_event_id=NULL');
    expect(closeReview?.[0]).toContain("owner_notification_status='NOT_REQUESTED'");
    expect(query.mock.calls.some(([sql])=>String(sql).includes("status IN ('PENDING','UNASSIGNED')"))).toBe(true);
    expect(recordWithClient).toHaveBeenCalledWith(client,expect.objectContaining({
      action:'UPDATE_STALENESS_POLICY',
      payload:expect.objectContaining({supersededOpenReviewCount:1}),
    }));
  });

  it('rejects policy changes when the caller has no active explicit Blueprint OWNER grant', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM business_blueprints") && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('FROM tenant_memberships tm JOIN user_roles ur')) return { rows: [] };
      throw new Error('Unexpected SQL in missing owner policy test: ' + sql);
    });
    await expect(service.updateStalenessPolicy({ tenantId, factoryId, userId }, 'PROCESS', 180))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('requires current independently accepted supporting evidence before exact target OWNER reconfirmation', async () => {
    const evidenceId = '91000000-0000-4000-8000-000000000001';
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM business_blueprints") && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('FROM business_cbb_owner_reconfirmation_requests') && sql.includes('FOR UPDATE')) {
        return { rows: [{
          id: aclId, blueprint_id: blueprintId, blueprint_version_id: versionId,
          staleness_review_id: edgeId, target_type: 'PROCESS', target_id: entityId,
          owner_role_id: roleId, requested_by: 'b0000000-0000-4000-8000-000000000009',
          status: 'PENDING', request_version: 1, last_evidence_at: '2026-01-01T00:00:00Z',
          stale_after_days: 90,
        }] };
      }
      if (sql.includes('SELECT id FROM business_processes')) return { rows: [{ id: entityId }] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('FROM tenant_memberships tm JOIN user_roles ur')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('FROM business_acl') && sql.includes('field_name IS NULL')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('FROM business_cbb_staleness_reviews') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: edgeId, review_status: 'OPEN', review_version: 2, last_evidence_at: '2026-01-01T00:00:00Z' }] };
      }
      if (sql.includes('SELECT state,created_at::text AS created_at')) {
        return { rows: [{ state: 'VERIFIED', created_at: '2025-11-01T00:00:00Z' }] };
      }
      if (sql.includes('FROM business_evidence_links l')) {
        return { rows: [{ evidence_id: evidenceId, evidence_at: '2026-12-20T00:00:00Z' }] };
      }
      if (sql.includes('UPDATE business_cbb_staleness_reviews')) {
        return { rows: [{ id: edgeId, review_status: 'RECONFIRMED', review_version: 3,
          last_reconfirmed_at: '2026-12-27T00:00:00Z', reconfirmed_evidence_id: evidenceId }] };
      }
      if (sql.includes('UPDATE business_cbb_owner_reconfirmation_requests') && sql.includes("status='PENDING'")) {
        return { rows: [{ id: aclId, status: 'RECONFIRMED', request_version: 2 }] };
      }
      if (sql.includes('UPDATE business_cbb_owner_reconfirmation_requests')) return { rows: [] };
      if (sql.includes('INSERT INTO business_cbb_owner_reconfirmation_events')) return { rows: [] };
      throw new Error('Unexpected SQL in owner reconfirmation test: ' + sql);
    });
    const result = await service.decideOwnerReconfirmationRequest(
      { tenantId, factoryId, userId }, aclId,
      { action: 'RECONFIRM', expected_request_version: 1, reason: 'The process was reviewed against current operating evidence.' },
    );
    expect(result).toEqual(expect.objectContaining({ status: 'RECONFIRMED' }));
    expect(assertCurrentAcceptedSupportingEvidence).toHaveBeenCalledWith(client, expect.objectContaining({
      tenantId, factoryId, blueprintId, blueprintVersionId: versionId, targetType: 'PROCESS', targetId: entityId,
    }));
    expect(query.mock.calls.some(([sql]) => sql.includes("rd.decision='ACCEPT'"))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.includes('COALESCE(e.source_timestamp,e.created_at)'))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.includes('NOT EXISTS ('))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.includes("access_level='OWNER'"))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.includes('reconfirmed_evidence_id=CASE WHEN'))).toBe(true);
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'OWNER_RECONFIRMED',
      resourceType: 'CBB_OWNER_RECONFIRMATION_REQUEST',
      payload: expect.objectContaining({ evidenceId, evidenceAt: '2026-12-20T00:00:00Z' }),
    }));
  });

  it('rejects owner reconfirmation when there is no newer latest accepted SUPPORTS revision', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM business_blueprints") && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('FROM business_cbb_owner_reconfirmation_requests') && sql.includes('FOR UPDATE')) {
        return { rows: [{
          id: aclId, blueprint_id: blueprintId, blueprint_version_id: versionId,
          staleness_review_id: edgeId, target_type: 'ENTITY', target_id: entityId,
          owner_role_id: roleId, requested_by: 'b0000000-0000-4000-8000-000000000009',
          status: 'PENDING', request_version: 1, last_evidence_at: '2026-12-01T00:00:00Z',
          stale_after_days: 30,
        }] };
      }
      if (sql.includes('SELECT id FROM business_entities')) return { rows: [{ id: entityId }] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('FROM tenant_memberships tm JOIN user_roles ur')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('FROM business_acl') && sql.includes('field_name IS NULL')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('FROM business_cbb_staleness_reviews') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: edgeId, review_status: 'OPEN', review_version: 2, last_evidence_at: '2026-12-01T00:00:00Z' }] };
      }
      if (sql.includes('SELECT state,created_at::text AS created_at')) {
        return { rows: [{ state: 'VERIFIED', created_at: '2025-11-01T00:00:00Z' }] };
      }
      if (sql.includes('FROM business_evidence_links l')) return { rows: [] };
      throw new Error('Unexpected SQL in missing support test: ' + sql);
    });
    await expect(service.decideOwnerReconfirmationRequest(
      { tenantId, factoryId, userId }, aclId,
      { action: 'RECONFIRM', expected_request_version: 1, reason: 'The process was reviewed against current operating evidence.' },
    )).rejects.toMatchObject({ response: expect.objectContaining({
      code: 'CBB_STALENESS_RECONFIRM_REQUIRES_NEW_ACCEPTED_SUPPORT',
    }) });
    expect(assertCurrentAcceptedSupportingEvidence).toHaveBeenCalledTimes(1);
    expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE business_cbb_staleness_reviews'))).toBe(false);
    expect(recordWithClient).not.toHaveBeenCalled();
  });

  it('creates a versioned VERIFIED proposal rather than mutating a STALE graph target during owner reconfirmation', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM business_blueprints") && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('FROM business_cbb_owner_reconfirmation_requests') && sql.includes('FOR UPDATE')) {
        return { rows: [{
          id: aclId, blueprint_id: blueprintId, blueprint_version_id: versionId,
          staleness_review_id: edgeId, target_type: 'ENTITY', target_id: entityId,
          owner_role_id: roleId, requested_by: 'b0000000-0000-4000-8000-000000000009',
          status: 'PENDING', request_version: 1, last_evidence_at: '2026-11-01T00:00:00Z',
          stale_after_days: 90,
        }] };
      }
      if (sql.includes('SELECT id FROM business_entities')) return { rows: [{ id: entityId }] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('FROM tenant_memberships tm JOIN user_roles ur')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('FROM business_acl') && sql.includes('field_name IS NULL')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('FROM business_cbb_staleness_reviews') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: edgeId, review_status: 'OPEN', review_version: 4, last_evidence_at: '2026-11-01T00:00:00Z' }] };
      }
      if (sql.includes('SELECT state,created_at::text AS created_at')) {
        return { rows: [{ state: 'STALE', created_at: '2025-11-01T00:00:00Z' }] };
      }
      if (sql.includes('FROM business_evidence_links l')) {
        return { rows: [{ evidence_id: '91000000-0000-4000-8000-000000000002', source_timestamp: '2026-12-20T00:00:00Z' }] };
      }
      if (sql.includes('INSERT INTO business_change_proposals')) {
        return { rows: [{ id: '92000000-0000-4000-8000-000000000001' }] };
      }
      if (sql.includes('UPDATE business_cbb_staleness_reviews')) {
        return { rows: [{ id: edgeId, review_status: 'RECONFIRMED', review_version: 5,
          last_reconfirmed_at: '2026-12-27T00:00:00Z' }] };
      }
      if (sql.includes('UPDATE business_cbb_owner_reconfirmation_requests') && sql.includes("status='PENDING'")) {
        return { rows: [{ id: aclId, status: 'RECONFIRMED', request_version: 2 }] };
      }
      if (sql.includes('UPDATE business_cbb_owner_reconfirmation_requests')) return { rows: [] };
      if (sql.includes('INSERT INTO business_cbb_owner_reconfirmation_events')) return { rows: [] };
      throw new Error('Unexpected SQL in stale-target reconfirmation test: ' + sql);
    });
    const result = await service.decideOwnerReconfirmationRequest(
      { tenantId, factoryId, userId }, aclId,
      { action: 'RECONFIRM', expected_request_version: 1, reason: 'New accepted evidence now supports this formerly stale target.' },
    );
    expect(result).toEqual(expect.objectContaining({ status: 'RECONFIRMED', proposalId: '92000000-0000-4000-8000-000000000001' }));
    const proposalCall = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO business_change_proposals'));
    expect(proposalCall?.[0]).toContain("'SET_STATE','VERIFIED'");
    expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE business_entities'))).toBe(false);
  });

  it('converts a confirmed stale finding into a versioned SET_STATE proposal, not an in-place graph mutation', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM business_cbb_staleness_reviews WHERE id=$1')) {
        return { rows: [{ id: aclId, blueprint_id: blueprintId, blueprint_version_id: versionId,
          target_type: 'ENTITY', target_id: entityId, review_status: 'OPEN',
          review_version: 2, last_evidence_at: '2026-01-01T00:00:00Z' }] };
      }
      if (sql.includes('SELECT id::text AS id,current_version_id::text AS current_version_id')
          && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('SELECT role_id::text AS role_id,field_name,access_level')) return { rows: [] };
      if (sql.includes('SELECT role_id::text AS role_id FROM business_acl')) return { rows: [] };
      if (sql.includes('SELECT role_id::text AS role_id,field_name,access_level')) return { rows: [] };
      if (sql.includes('INSERT INTO business_change_proposals')) {
        return { rows: [{ id: '90000000-0000-4000-8000-000000000001' }] };
      }
      if (sql.includes('UPDATE business_cbb_staleness_reviews')) {
        return { rows: [{ id: aclId, review_status: 'MARKED_STALE', review_version: 3,
          reviewed_at: '2026-10-19T00:00:00Z' }] };
      }
      if (sql.includes('UPDATE business_cbb_owner_reconfirmation_requests')) return { rows: [] };
      throw new Error('Unexpected SQL in stale review decision test: ' + sql);
    });
    const result = await service.decideStaleness(
      { tenantId, factoryId, userId },
      aclId,
      { action: 'MARK_STALE', expected_version: 2, reason: 'No recent authoritative evidence was found' },
    );

    expect(result.review_status).toBe('MARKED_STALE');
    expect(result.proposalId).toBe('90000000-0000-4000-8000-000000000001');
    const proposalCall = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO business_change_proposals'));
    expect(proposalCall?.[0]).toContain("'SET_STATE','STALE'");
    expect(proposalCall?.[1]).toContain(JSON.stringify({
      state: 'STALE', stalenessReviewId: aclId, lastEvidenceAt: '2026-01-01T00:00:00Z',
    }));
    expect(query.mock.calls.some(([sql]) => String(sql).includes('owner_notification_event_id=CASE WHEN owner_notification_status='))).toBe(true);
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'MARK_STALE',
      payload: expect.objectContaining({ proposalId: result.proposalId }),
    }));
  });

  it('does not allow ambiguous aliases to bypass the tenant/factory canonical dictionary', async () => {
    queue(
      { rows: [{ id: blueprintId, current_version_id: versionId }] },
      { rows: [] },
    );
    await expect(service.createTerminologyAlias(
      { tenantId, factoryId, userId },
      { alias: 'PO', canonical_term: 'Purchase Order' },
    )).rejects.toThrow('Canonical term must exist in the current CBB dictionary');
    expect(recordWithClient).not.toHaveBeenCalled();
  });

  it('requires reviewer permission context for explicit impact trace of protected nodes', async () => {
    queue(
      { rows: [] }, // current user's roles
      { rows: [{ target_id: entityId, target_type: 'ENTITY', role_id: roleId, field_name: null, access_level: 'OWNER' }] },
    );
    await expect(service.getImpactTrace(tenantId, factoryId, userId, 'ENTITY', entityId, 3))
      .rejects.toThrow('not visible to this role');
  });

  it('filters conflicts whose subject is hidden by the active role ACL', async () => {
    queue(
      { rows: [{ id: blueprintId }] }, // active blueprint
      { rows: [] }, // caller roles for blueprint
      { rows: [] }, // no blueprint-level restriction
      { rows: [] }, // caller roles for subject
      { rows: [{ target_id: entityId, role_id: roleId, field_name: null, access_level: 'READ' }] },
    );

    const result = await service.filterConflictResult(tenantId, factoryId, userId, {
      items: [{ id: aclId, subjectType: 'ENTITY', subjectId: entityId, status: 'OPEN' }],
      total: 1,
      limit: 50,
      offset: 0,
    }) as { items: unknown[]; total: number };

    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
  });

  it('resolves terminology with source-system and language constraints while enforcing term ACL', async () => {
    const termId = 'e0000000-0000-4000-8000-000000000003';
    queue(
      { rows: [{ blueprint_id: blueprintId, version_id: versionId }] },
      { rows: [] }, // caller roles for blueprint
      { rows: [] }, // no blueprint ACL
      { rows: [{
        id: termId, term: 'Purchase Order', canonical_term: 'Purchase Order',
        language_code: 'en', source_system: 'ERP', state: 'VERIFIED', confidence: 0.98,
      }] },
      { rows: [] }, // caller roles for term
      { rows: [] }, // no term ACL
    );

    const result = await service.resolveTerminology(
      tenantId, factoryId, userId, 'Purchase Order', 'ERP', 'en',
    );

    expect(result.matchedBy).toBe('CBB_TERM');
    expect(result.match).toEqual(expect.objectContaining({ id: termId, state: 'VERIFIED' }));
    expect(query.mock.calls[3]?.[0]).toContain('AND ($5::text IS NULL OR source_system IS NULL OR lower(source_system)=lower($5))');
    expect(query.mock.calls[3]?.[0]).toContain('AND ($6::text IS NULL OR language_code IS NULL OR lower(language_code)=lower($6))');
    expect(query.mock.calls[3]?.[1]).toEqual([tenantId, factoryId, versionId, 'Purchase Order', 'ERP', 'en']);
  });

  it('marks a pending rollback request STALE when its process OWNER role set changes during review', async () => {
    const processId = 'e1000000-0000-4000-8000-000000000001';
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM business_blueprints WHERE tenant_id=$1 AND factory_id=$2 AND status=\'ACTIVE\' FOR SHARE')) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('FROM business_cbb_rollback_requests') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: rollbackRequestId, blueprint_id: blueprintId, from_version_id: versionId,
          restore_version_id: priorVersionId, status: 'PENDING', version: 1 }] };
      }
      if (sql.includes('SELECT id::text AS id FROM business_processes')) return { rows: [{ id: processId }] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT p.id::text AS process_id')) {
        return { rows: [{ process_id: processId, process_version_id: versionId, role_id: roleId }] };
      }
      if (sql.includes('FROM business_cbb_rollback_owner_requirements')) return { rows: [] };
      if (sql.includes('UPDATE business_cbb_rollback_requests SET status=\'STALE\'')) {
        return { rows: [{ id: rollbackRequestId, status: 'STALE', version: 2 }] };
      }
      throw new Error('Unexpected SQL in changed-owner assignment test: ' + sql);
    });

    const result = await service.decideRollbackRequest(
      { tenantId, factoryId, userId }, rollbackRequestId,
      { requirement_id: rollbackRequirementId, decision: 'APPROVE', expected_version: 1,
        reason: 'Reviewed the process restoration impact and approve.' },
    );

    expect(result).toEqual(expect.objectContaining({ id: rollbackRequestId, status: 'STALE', version: 2 }));
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'OWNER_ASSIGNMENTS_CHANGED_REQUEST_STALE',
      resourceId: rollbackRequestId,
    }));
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO business_cbb_rollback_approvals'))).toBe(false);
  });

  it('records the final valid process-owner approval and advances the request to APPROVED', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM business_blueprints WHERE tenant_id=$1 AND factory_id=$2 AND status=\'ACTIVE\' FOR SHARE')) {
        return { rows: [{ id: blueprintId, current_version_id: versionId }] };
      }
      if (sql.includes('SELECT id::text AS id FROM business_processes')) return { rows: [{ id: entityId }] };
      if (sql.includes('SELECT p.id::text AS process_id')) {
        return { rows: [{ process_id: entityId, process_version_id: versionId, role_id: roleId }] };
      }
      if (sql.includes('SELECT requirement_id::text AS requirement_id,decision')) return { rows: [] };
      if (sql.includes('FROM business_cbb_rollback_requests') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: rollbackRequestId, blueprint_id: blueprintId, from_version_id: versionId,
          restore_version_id: priorVersionId, status: 'PENDING', version: 1 }] };
      }
      if (sql.includes('SELECT') && sql.includes('required_count')) {
        return { rows: [{ required_count: 1, approved_count: 1, rejected_count: 0 }] };
      }
      if (sql.includes('FROM business_cbb_rollback_owner_requirements')) {
        return { rows: [{ id: rollbackRequirementId, process_id: entityId, process_version_id: versionId,
          role_id: roleId, process_name: 'Purchase workflow' }] };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('FROM tenant_memberships tm') && sql.includes('JOIN business_acl a')) return { rows: [{ allowed: 1 }] };
      if (sql.includes('FROM business_cbb_rollback_approvals') && sql.includes('SELECT id')) return { rows: [] };
      if (sql.includes('INSERT INTO business_cbb_rollback_approvals')) {
        return { rows: [{ id: 'b3000000-0000-4000-8000-000000000001', decision: 'APPROVE', decided_at: '2026-12-21T10:00:00Z' }] };
      }
      if (sql.includes('UPDATE business_cbb_rollback_requests SET status=$1')) {
        return { rows: [{ id: rollbackRequestId, status: 'APPROVED', version: 2 }] };
      }
      throw new Error('Unexpected SQL in process-owner approval test: ' + sql);
    });

    const result = await service.decideRollbackRequest(
      { tenantId, factoryId, userId }, rollbackRequestId,
      { requirement_id: rollbackRequirementId, decision: 'APPROVE', expected_version: 1,
        reason: 'Reviewed the process restoration impact and approve.' },
    );

    expect(result).toEqual(expect.objectContaining({
      id: rollbackRequestId, status: 'APPROVED', version: 2,
      approvedRequirementCount: 1, requirementCount: 1,
    }));
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'APPROVE_ROLLBACK_AS_PROCESS_OWNER',
      resourceId: rollbackRequestId,
    }));
  });

  it('creates a new immutable snapshot and records rollback receipt plus audit in one transaction', async () => {
    const rollbackEventId = 'f0000000-0000-4000-8000-000000000002';
    const newVersionId = 'c0000000-0000-4000-8000-000000000003';
    queue(
      { rows: [{ id: blueprintId, current_version_id: versionId }] }, // locked active blueprint
      { rows: [{ id: priorVersionId, version: 1, graph_hash: 'snapshot-hash', evidence_count: 0, readiness_score: null }] },
      { rows: [] }, // target ACL advisory lock
      { rows: [] }, // active caller roles
      { rows: [] }, // no blueprint ACL
      { rows: [{ id: rollbackRequestId, status: 'APPROVED', version: 1,
        from_version_id: versionId, restore_version_id: priorVersionId,
        reason: 'Restore the reviewed and approved historical business model',
        correlation_id: 'f0000000-0000-4000-8000-000000000003' }] },
      { rows: [] }, // affected process IDs in the two immutable snapshots
      { rows: [] }, // current owner ACL set
      { rows: [] }, // snapshotted owner requirements
      { rows: [] }, // immutable owner approval decisions
      { rows: [{ next_version: 3 }] },
      { rows: [{ id: newVersionId, version: 3 }] },
      { rows: [] }, // entities
      { rows: [] }, // relations
      { rows: [] }, // processes
      { rows: [] }, // process steps
      { rows: [] }, // rules
      { rows: [] }, // terms
      { rows: [] }, // exceptions
      { rows: [{ id: blueprintId }] }, // advance current-version pointer
      { rows: [] }, // evidence links
      { rows: [] }, // impact links
      { rows: [] }, // retained ACL grants
      { rows: [] }, // open conflicts
      { rows: [{ id: rollbackRequestId, status: 'EXECUTED', version: 2 }] }, // consume the approved request
      { rows: [{ id: rollbackEventId, created_at: '2026-10-19T08:00:00.000Z' }] },
    );

    const result = await service.rollbackToVersion(
      { tenantId, factoryId, userId },
      {
        approval_request_id: rollbackRequestId,
        source_version_id: priorVersionId,
        expected_current_version_id: versionId,
        reason: 'Restore the reviewed and approved historical business model',
        correlation_id: 'f0000000-0000-4000-8000-000000000003',
      },
    );

    expect(result.rollbackEventId).toBe(rollbackEventId);
    expect(result.fromVersionId).toBe(versionId);
    expect(result.restoredFromVersionId).toBe(priorVersionId);
    expect(result.version).toEqual({ id: newVersionId, number: 3 });
    expect(query.mock.calls[19]?.[0]).toContain('UPDATE business_blueprints SET current_version_id=$1');
    expect(query.mock.calls[24]?.[0]).toContain('SET status=\'EXECUTED\'');
    expect(query.mock.calls[25]?.[0]).toContain('INSERT INTO business_cbb_rollback_events');
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      eventType: 'BUSINESS_MODEL_ROLLBACK',
      action: 'ROLLBACK_TO_VERSION',
      resourceId: newVersionId,
      correlationId: 'f0000000-0000-4000-8000-000000000003',
      payload: expect.objectContaining({
        rollbackEventId,
        fromVersionId: versionId,
        restoredFromVersionId: priorVersionId,
        toVersionId: newVersionId,
      }),
    }));
  });

  it('removes ACL-hidden graph targets from evidence link metadata', async () => {
    const evidenceId = '90000000-0000-4000-8000-000000000001';
    queue(
      { rows: [{ id: blueprintId }] }, // active blueprint
      { rows: [] }, // caller roles for blueprint
      { rows: [] }, // no blueprint restriction
      { rows: [] }, // caller roles for evidence-linked entity
      { rows: [{ target_id: entityId, role_id: roleId, field_name: null, access_level: 'READ' }] },
    );

    const result = await service.filterEvidenceResult(tenantId, factoryId, userId, {
      items: [{
        id: evidenceId,
        sourceType: 'ERP',
        links: [{
          evidence_id: evidenceId,
          target_type: 'ENTITY',
          target_id: entityId,
          link_type: 'SUPPORTS',
        }],
      }],
      total: 1,
      limit: 50,
      offset: 0,
    }) as { items: Array<{ id: string; links: unknown[] }>; total: number };

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.id).toBe(evidenceId);
    expect(result.items[0]?.links).toEqual([]);
    expect(result.total).toBe(1);
  });

  it('does not allow a reviewer without canonical-term edit access to verify an alias', async () => {
    queue(
      { rows: [{
        id: aclId, state: 'PROPOSED', version: 1, alias: 'PO',
        canonical_term: 'Purchase Order', canonical_term_id: entityId, blueprint_id: blueprintId,
      }] }, // current alias and canonical CBB term
      { rows: [] }, // target ACL advisory lock
      { rows: [] }, // caller has no matching role
      { rows: [{ target_id: entityId, role_id: roleId, field_name: 'canonical_term', access_level: 'READ' }] },
    );

    await expect(service.decideTerminologyAlias(
      { tenantId, factoryId, userId },
      aclId,
      { action: 'VERIFY', expected_version: 1, reason: 'Reviewed and confirmed the ERP alias mapping' },
    )).rejects.toThrow('read-only or restricted');

    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[0]?.[0]).toContain('FOR UPDATE OF a');
    expect(recordWithClient).not.toHaveBeenCalled();
  });

  it('does not traverse impact edges or entities hidden by role ACLs', async () => {
    queue(
      { rows: [{ id: blueprintId }] }, // active blueprint visibility
      { rows: [] }, // roles for blueprint
      { rows: [] }, // no blueprint restriction
      { rows: [] }, // roles for requested root target
      { rows: [] }, // root target not restricted
      { rows: [{ blueprint_id: blueprintId, version_id: versionId }] }, // active version
      { rows: [{ id: entityId, entity_type: 'PROCESS', name: 'Visible start', state: 'VERIFIED', confidence: 0.9, depth: 0 }] },
      { rows: [] }, // roles for trace nodes
      { rows: [] }, // no node restrictions
      { rows: [] }, // external impact links
    );

    const result = await service.getImpactTrace(
      tenantId, factoryId, userId, 'ENTITY', entityId, 3,
    );

    expect(result.graph).toHaveLength(1);
    expect(query.mock.calls[6]?.[0]).toContain("relation_acl.target_type='RELATION'");
    expect(query.mock.calls[6]?.[0]).toContain("entity_acl.target_type='ENTITY'");
    expect(query.mock.calls[6]?.[1]).toEqual([
      tenantId, factoryId, versionId, 3, entityId, blueprintId, userId,
    ]);
  });

  it('enforces field-level edit grants before an approved description proposal can be promoted', async () => {
    queue(
      { rows: [{
        target_type: 'ENTITY',
        target_id: entityId,
        proposal_type: 'UPDATE_DESCRIPTION',
        proposed_state: null,
        proposed_payload: { description: 'Updated entity description' },
      }] },
      { rows: [] }, // ACL transaction advisory lock
      { rows: [] }, // caller roles do not include the grantee
      { rows: [{ target_id: entityId, role_id: roleId, field_name: 'description', access_level: 'READ' }] },
    );

    await expect(service.assertProposalWriteAccess(
      { tenantId, factoryId, userId },
      aclId,
    )).rejects.toThrow('CBB field description is read-only or restricted for this role');

    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[0]?.[0]).toContain('proposed_payload');
    expect(query.mock.calls[3]?.[1]).toEqual([tenantId, factoryId, 'ENTITY', entityId]);
  });

  it('lists an alias when only the alias matches the search and its canonical term is readable', async () => {
    const canonicalTermId = '70000000-0000-4000-8000-000000000001';
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT b.id::text AS blueprint_id,b.current_version_id::text AS version_id')) {
        return { rows: [{ blueprint_id: blueprintId, version_id: versionId }] };
      }
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3 AND target_id=ANY($4::uuid[])')) {
        return { rows: [] };
      }
      if (sql.includes('lower(canonical_term)=ANY($4::text[])')) {
        return { rows: [{ id: canonicalTermId, canonical_term: 'Purchase Order', term: 'Purchase Order', state: 'VERIFIED' }] };
      }
      if (sql.includes('FROM business_terms WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3')) {
        return { rows: [] };
      }
      if (sql.includes('FROM business_terminology_aliases WHERE tenant_id=$1 AND factory_id=$2')) {
        return { rows: [{
          id: '71000000-0000-4000-8000-000000000001',
          alias: 'PO',
          canonical_term: 'Purchase Order',
          language_code: 'en-us',
          source_system: 'ERP',
          state: 'VERIFIED',
          version: 2,
        }] };
      }
      throw new Error('Unexpected SQL in alias-only terminology search: ' + sql);
    });

    const result = await service.listTerminology(tenantId, factoryId, userId, 'PO');

    expect(result.canonicalTerms).toEqual([]);
    expect(result.aliases).toHaveLength(1);
    expect(result.aliases[0]).toMatchObject({ alias: 'PO', canonical_term: 'Purchase Order' });
  });

  it('does not list aliases whose canonical CBB term is hidden by the active role ACL', async () => {
    const canonicalTermId = '70000000-0000-4000-8000-000000000001';
    query.mockImplementation(async (sql: string, values: unknown[] = []) => {
      if (sql.includes('SELECT b.id::text AS blueprint_id,b.current_version_id::text AS version_id')) {
        return { rows: [{ blueprint_id: blueprintId, version_id: versionId }] };
      }
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3 AND target_id=ANY($4::uuid[])')) {
        if (values[2] === 'TERM') {
          return { rows: [{
            target_id: canonicalTermId,
            target_type: 'TERM',
            role_id: roleId,
            field_name: null,
            access_level: 'READ',
          }] };
        }
        return { rows: [] };
      }
      if (sql.includes('lower(canonical_term)=ANY($4::text[])')) {
        return { rows: [{ id: canonicalTermId, canonical_term: 'Purchase Order', term: 'Purchase Order', state: 'VERIFIED' }] };
      }
      if (sql.includes('FROM business_terms WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3')) return { rows: [] };
      if (sql.includes('FROM business_terminology_aliases WHERE tenant_id=$1 AND factory_id=$2')) {
        return { rows: [{
          id: '71000000-0000-4000-8000-000000000001',
          alias: 'PO',
          canonical_term: 'Purchase Order',
          language_code: 'en-us',
          source_system: 'ERP',
          state: 'VERIFIED',
          version: 2,
        }] };
      }
      throw new Error('Unexpected SQL in hidden-canonical alias test: ' + sql);
    });

    const result = await service.listTerminology(tenantId, factoryId, userId, 'PO');

    expect(result.canonicalTerms).toEqual([]);
    expect(result.aliases).toEqual([]);
  });

  it('creates the same alias spelling independently for a source-language context and audits the write', async () => {
    const canonicalTermId = '70000000-0000-4000-8000-000000000001';
    const aliasId = '71000000-0000-4000-8000-000000000001';
    queue(
      { rows: [{ id: blueprintId, current_version_id: versionId }] }, // active CBB
      { rows: [{ id: canonicalTermId, canonical_term: 'Purchase Order' }] }, // trusted canonical term
      { rows: [] }, // target ACL advisory lock
      { rows: [] }, // active user's roles
      { rows: [] }, // no restricted canonical-term grants
      { rows: [] }, // no conflicting canonical term in this source/language context
      { rows: [] }, // exact alias-context advisory lock
      { rows: [] }, // no duplicate in this exact context
      { rows: [{
        id: aliasId, alias: 'PO', canonical_term: 'Purchase Order', language_code: 'en-us',
        source_system: 'ERP', state: 'PROPOSED', version: 1, created_at: '2026-10-19T00:00:00Z',
      }] },
    );

    const result = await service.createTerminologyAlias(
      { tenantId, factoryId, userId },
      { alias: 'PO', canonical_term: 'Purchase Order', language_code: 'EN-US', source_system: 'ERP' },
    );

    expect(result).toMatchObject({ id: aliasId, alias: 'PO', language_code: 'en-us', source_system: 'ERP' });
    expect(query.mock.calls[7]?.[1]).toEqual([tenantId, factoryId, 'PO', 'en-us', 'ERP']);
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: 'CREATE_ALIAS',
      payload: expect.objectContaining({ alias: 'PO', languageCode: 'en-us', sourceSystem: 'ERP' }),
    }));
  });

  it('uses the most specific source and language terminology match rather than a generic alias', async () => {
    const canonicalTermId = '70000000-0000-4000-8000-000000000001';
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT id::text AS blueprint_id,current_version_id::text AS version_id FROM business_blueprints')) {
        return { rows: [{ blueprint_id: blueprintId, version_id: versionId }] };
      }
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3 AND target_id=ANY($4::uuid[])')) {
        return { rows: [] };
      }
      if (sql.includes('FROM business_terms WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3')) {
        return { rows: [] };
      }
      if (sql.includes('SELECT a.id::text AS alias_id')) {
        return { rows: [{
          alias_id: '71000000-0000-4000-8000-000000000001',
          alias: 'PO',
          canonical_term: 'Purchase Order',
          language_code: 'en-us',
          source_system: 'ERP',
          state: 'VERIFIED',
          version: 1,
          canonical_term_id: canonicalTermId,
          context_specificity: 2,
        }] };
      }
      throw new Error('Unexpected SQL in context-specific terminology resolution: ' + sql);
    });

    const result = await service.resolveTerminology(tenantId, factoryId, userId, 'PO', 'ERP', 'EN-US');

    expect(result.matchedBy).toBe('ALIAS');
    expect(result).not.toHaveProperty('ambiguous', true);
    expect(result.match).toMatchObject({ alias: 'PO', canonical_term: 'Purchase Order' });
    expect(query.mock.calls[3]?.[1]).toEqual([tenantId, factoryId, versionId, 'PO', 'ERP', 'en-us']);
    expect(query.mock.calls[4]?.[0]).toContain('MAX(context_specificity)');
    expect(query.mock.calls[4]?.[1]).toEqual([tenantId, factoryId, 'PO', versionId, 'ERP', 'en-us']);
  });


  it('lists all active CBB access target types after active-blueprint and object ACL filtering', async () => {
    const relationId = 'e1000000-0000-4000-8000-000000000001';
    const secondEntityId = 'e0000000-0000-4000-8000-000000000002';
    const processId = 'e2000000-0000-4000-8000-000000000001';
    const stepId = 'e3000000-0000-4000-8000-000000000001';
    const ruleId = 'e4000000-0000-4000-8000-000000000001';
    const termId = 'e5000000-0000-4000-8000-000000000001';
    const exceptionId = 'e6000000-0000-4000-8000-000000000001';
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM business_blueprints')) return { rows: [{ id: blueprintId, version_id: versionId }] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3 AND target_id=ANY($4::uuid[])')) return { rows: [] };
      if (sql.includes('FROM business_entities e')) return { rows: [
        { id: entityId, name: 'Supplier', entity_type: 'VENDOR', state: 'VERIFIED', target_type: 'ENTITY' },
        { id: secondEntityId, name: 'Buyer', entity_type: 'CUSTOMER', state: 'VERIFIED', target_type: 'ENTITY' },
      ] };
      if (sql.includes('FROM business_relations r')) return { rows: [{ id: relationId, relation_type: 'SUPPLIES', from_entity_id: entityId, to_entity_id: secondEntityId, state: 'VERIFIED', target_type: 'RELATION' }] };
      if (sql.includes('FROM business_processes p')) return { rows: [{ id: processId, name: 'Purchase approval', state: 'VERIFIED', target_type: 'PROCESS' }] };
      if (sql.includes('FROM business_process_steps ps')) return { rows: [{ id: stepId, name: 'Review supplier', sequence_no: 2, state: 'INFERRED', target_type: 'PROCESS_STEP' }] };
      if (sql.includes('FROM business_rules r')) return { rows: [{ id: ruleId, name: 'PO limit', rule_type: 'THRESHOLD', state: 'VERIFIED', target_type: 'RULE' }] };
      if (sql.includes('FROM business_terms t')) return { rows: [{ id: termId, term: 'PO', canonical_term: 'Purchase Order', state: 'VERIFIED', target_type: 'TERM' }] };
      if (sql.includes('FROM business_exceptions e')) return { rows: [{ id: exceptionId, name: 'Urgent purchase', state: 'INFERRED', target_type: 'EXCEPTION' }] };
      throw new Error('Unexpected SQL in access target directory: ' + sql);
    });

    const result = await service.listAccessTargets({ tenantId, factoryId, userId });
    expect(result.items.map((item) => item.targetType)).toEqual([
      'BLUEPRINT', 'ENTITY', 'ENTITY', 'EXCEPTION', 'PROCESS', 'PROCESS_STEP', 'RELATION', 'RULE', 'TERM',
    ]);
    expect(result.items.find((item) => item.targetType === 'PROCESS_STEP')).toMatchObject({
      id: stepId, label: 'Step 2 · Review supplier', detail: 'Sequence 2',
    });
    expect(result.items.find((item) => item.targetType === 'TERM')).toMatchObject({
      id: termId, label: 'PO', detail: 'Purchase Order',
    });
    expect(result.truncated).toBe(false);
    expect(query.mock.calls.some(([sql]) => String(sql).includes("c.status='OPEN'"))).toBe(true);
  });


  it('does not expose a relation target when either endpoint entity is hidden', async () => {
    const relationId = 'e1000000-0000-4000-8000-000000000001';
    const hiddenEndpointId = 'e0000000-0000-4000-8000-000000000099';
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM business_blueprints')) return { rows: [{ id: blueprintId, version_id: versionId }] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3 AND target_id=ANY($4::uuid[])')) return { rows: [] };
      if (sql.includes('FROM business_entities e')) return { rows: [{
        id: entityId, name: 'Visible supplier', entity_type: 'VENDOR', state: 'VERIFIED',
      }] };
      if (sql.includes('FROM business_relations r')) return { rows: [{
        id: relationId, relation_type: 'SUPPLIES', from_entity_id: entityId,
        to_entity_id: hiddenEndpointId, state: 'VERIFIED',
      }] };
      if (sql.includes('FROM business_processes p') || sql.includes('FROM business_rules r')
        || sql.includes('FROM business_terms t') || sql.includes('FROM business_exceptions e')) return { rows: [] };
      throw new Error('Unexpected SQL in relation endpoint ACL test: ' + sql);
    });
    const result = await service.listAccessTargets({ tenantId, factoryId, userId });
    expect(result.items.some((item) => item.id === relationId)).toBe(false);
  });

  it('does not enumerate child targets when the active blueprint is hidden by blueprint ACL', async () => {
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('FROM business_blueprints')) return { rows: [{ id: blueprintId, version_id: versionId }] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3 AND target_id=ANY($4::uuid[])')) {
        return values?.[2] === 'BLUEPRINT' ? { rows: [{
          role_id: roleId, target_type: 'BLUEPRINT', target_id: blueprintId, field_name: null, access_level: 'READ',
        }] } : { rows: [] };
      }
      throw new Error('Child targets must not be queried when the blueprint is hidden');
    });
    const result = await service.listAccessTargets({ tenantId, factoryId, userId });
    expect(result).toEqual({ items: [], total: 0, truncated: false });
    expect(query.mock.calls.some(([sql]) => String(sql).includes('FROM business_entities e'))).toBe(false);
  });

  it('redacts field-scoped target labels and hides objects with unmatched explicit ACL grants', async () => {
    const termId = 'e5000000-0000-4000-8000-000000000001';
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('FROM business_blueprints')) return { rows: [{ id: blueprintId, version_id: versionId }] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3 AND target_id=ANY($4::uuid[])')) {
        if (values?.[2] === 'ENTITY') return { rows: [{
          role_id: roleId, target_type: 'ENTITY', target_id: entityId, field_name: null, access_level: 'READ',
        }] };
        if (values?.[2] === 'TERM') return { rows: [{
          role_id: roleId, target_type: 'TERM', target_id: termId, field_name: 'canonical_term', access_level: 'READ',
        }] };
        return { rows: [] };
      }
      if (sql.includes('FROM business_entities e')) return { rows: [{ id: entityId, name: 'Hidden supplier', entity_type: 'VENDOR', state: 'VERIFIED' }] };
      if (sql.includes('FROM business_terms t')) return { rows: [{ id: termId, term: 'PO', canonical_term: 'Purchase Order', state: 'VERIFIED' }] };
      if (sql.includes('FROM business_relations r') || sql.includes('FROM business_processes p')
        || sql.includes('FROM business_rules r') || sql.includes('FROM business_exceptions e')) return { rows: [] };
      throw new Error('Unexpected SQL in access target ACL projection test: ' + sql);
    });
    const result = await service.listAccessTargets({ tenantId, factoryId, userId });
    expect(result.items.some((item) => item.id === entityId)).toBe(false);
    expect(result.items.find((item) => item.id === termId)).toMatchObject({ label: 'PO' });
    expect(result.items.find((item) => item.id === termId)).not.toHaveProperty('detail');
  });

  it('returns allow-listed INTERNAL and reviewer-scoped RESTRICTED review events without raw payloads', async () => {
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('FROM business_blueprints')) return { rows: [{ id: blueprintId }] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3')) return { rows: [] };
      if (sql.includes('FROM audit_events')) {
        expect(values?.[0]).toBe(tenantId);
        expect(values?.[1]).toBe(factoryId);
        expect(values?.[2]).toEqual(['BUSINESS_MODEL_ROLLBACK']);
        expect(sql).toContain("payload->>'factoryId'");
        expect(sql).toContain("data_class='INTERNAL'");
        expect(sql).toContain("data_class='RESTRICTED'");
        expect(sql).toContain("action IN ('REVIEW_ACCEPT','REVIEW_REJECT','REVIEW_REQUEST_REVISION')");
        return { rows: [{
          id: '82000000-0000-4000-8000-000000000001', actor_user_id: userId,
          event_type: 'BUSINESS_MODEL_ROLLBACK', action: 'ROLLBACK_TO_VERSION',
          resource_type: 'CBB_BLUEPRINT_VERSION', resource_id: versionId,
          correlation_id: null, request_id: null, created_at: '2026-12-18T01:00:00.000Z',
          payload: { factoryId, reason: 'Restore the reviewed baseline.', restoredVersionNumber: 3,
            graphHash: 'private-graph-hash', contentHash: 'private-content-hash', sourceKey: 'private-source-key' },
        }] };
      }
      throw new Error('Unexpected SQL in audit projection test: ' + sql);
    });
    const result = await service.listAuditEvents({ tenantId, factoryId, userId }, { category: 'ROLLBACK', limit: 20 });
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({ eventType: 'BUSINESS_MODEL_ROLLBACK',
      action: 'ROLLBACK_TO_VERSION', actorUserId: userId,
      details: { reason: 'Restore the reviewed baseline.', restoredVersionNumber: 3 } });
    expect(result.items[0]).not.toHaveProperty('payload');
    expect(JSON.stringify(result)).not.toContain('private-');
  });

  it('filters target-specific audit events through active user object ACL', async () => {
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('FROM business_blueprints')) return { rows: [{ id: blueprintId }] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3')) {
        return values?.[2] === 'ENTITY' ? { rows: [{
          role_id: roleId, target_type: 'ENTITY', target_id: entityId, field_name: null, access_level: 'READ',
        }] } : { rows: [] };
      }
      if (sql.includes('FROM audit_events')) return { rows: [{
        id: '84000000-0000-4000-8000-000000000001', actor_user_id: userId,
        event_type: 'BUSINESS_MODEL_CHANGE', action: 'APPROVE_PROPOSAL',
        resource_type: 'BUSINESS_CHANGE_PROPOSAL', resource_id: '83000000-0000-4000-8000-000000000001',
        correlation_id: null, request_id: null, created_at: '2026-12-18T01:00:00.000Z',
        payload: { targetType: 'ENTITY', targetId: entityId, reason: 'Hidden action' },
      }] };
      if (sql.includes('FROM business_change_proposals')) return { rows: [] };
      throw new Error('Unexpected SQL in ACL audit test: ' + sql);
    });
    const result = await service.listAuditEvents({ tenantId, factoryId, userId }, { category: 'CHANGES' });
    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
  });


  it('projects useful access and terminology fields without returning the raw ACL payload', async () => {
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('FROM business_blueprints')) return { rows: [{ id: blueprintId }] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3')) return { rows: [] };
      if (sql.includes('FROM audit_events')) return { rows: [{
        id: '85000000-0000-4000-8000-000000000001', actor_user_id: userId,
        event_type: 'CBB_ACCESS_CONTROL', action: 'GRANT_ACCESS',
        resource_type: 'BUSINESS_ACL', resource_id: '86000000-0000-4000-8000-000000000001',
        correlation_id: null, request_id: null, created_at: '2026-12-18T01:00:00.000Z',
        payload: { targetType: 'ENTITY', targetId: entityId, accessLevel: 'EDIT', fieldName: 'status', roleId, secret: 'must-not-appear' },
      }] };
      throw new Error('Unexpected SQL in access audit projection test: ' + sql);
    });
    const result = await service.listAuditEvents({ tenantId, factoryId, userId }, { category: 'ACCESS' });
    expect(result.items[0]?.details).toMatchObject({ accessLevel: 'EDIT', fieldName: 'status' });
    expect(JSON.stringify(result)).not.toContain(roleId);
    expect(JSON.stringify(result)).not.toContain('must-not-appear');
  });

  it('rejects invalid audit filters and pagination bounds without querying', async () => {
    await expect(service.listAuditEvents({ tenantId, factoryId, userId }, { category: 'SECRET' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.listAuditEvents({ tenantId, factoryId, userId }, { limit: 101 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.listAuditEvents({ tenantId, factoryId, userId }, { offset: 1001 })).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });


  it('serializes ACL revocation on the target lock before locking and deleting the grant', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT target_type, target_id::text AS target_id FROM business_acl')) {
        return { rows: [{ target_type: 'ENTITY', target_id: entityId }] };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT id::text AS id, role_id::text AS role_id, target_type, target_id::text AS target_id')) {
        return { rows: [{
          id: aclId, role_id: roleId, target_type: 'ENTITY', target_id: entityId,
          field_name: null, access_level: 'EDIT',
        }] };
      }
      if (sql.includes('DELETE FROM business_acl')) return { rows: [] };
      throw new Error('Unexpected SQL in ACL revoke serialization test: ' + sql);
    });

    await expect(service.revokeAccess({ tenantId, factoryId, userId }, aclId))
      .resolves.toEqual({ id: aclId, revoked: true });

    const statements = query.mock.calls.map(([sql]) => String(sql));
    expect(statements[0]).toContain('SELECT target_type, target_id::text AS target_id FROM business_acl');
    expect(statements[1]).toContain('pg_advisory_xact_lock');
    expect(query.mock.calls[1]?.[1]).toEqual([
      `cbb-acl-target:${tenantId}:${factoryId}:ENTITY:${entityId}`,
    ]);
    expect(statements[2]).toContain('FOR UPDATE');
    expect(statements[3]).toContain('DELETE FROM business_acl');
    expect(recordWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      eventType: 'CBB_ACCESS_CONTROL',
      action: 'REVOKE_ACCESS',
      resourceId: aclId,
    }));
    expect(transaction).toHaveBeenCalledTimes(1);
  });


  it('lists only visible current-version owner reconfirmation tasks and preserves non-actionable UNASSIGNED work', async () => {
    const ownerRequestId = '94000000-0000-4000-8000-000000000001';
    const unassignedRequestId = '94000000-0000-4000-8000-000000000002';
    const requesterId = '94000000-0000-4000-8000-000000000003';
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes("SELECT id::text AS id FROM business_blueprints") && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId }] };
      }
      if (sql.includes('SELECT ur.role_id::text AS role_id')) {
        return { rows: [{ role_id: roleId }] };
      }
      if (sql.includes('SELECT role_id::text AS role_id,target_type,target_id::text AS target_id,field_name,access_level')) {
        if (values?.[2] === 'BLUEPRINT') {
          return { rows: [{ role_id: roleId, target_type: 'BLUEPRINT', target_id: blueprintId,
            field_name: null, access_level: 'OWNER' }] };
        }
        if (values?.[2] === 'PROCESS') {
          return { rows: [
            { role_id: roleId, target_type: 'PROCESS', target_id: entityId, field_name: null, access_level: 'OWNER' },
            { role_id: roleId, target_type: 'PROCESS', target_id: secondEntityId, field_name: null, access_level: 'OWNER' },
          ] };
        }
        return { rows: [] };
      }
      if (sql.includes('FROM business_cbb_owner_reconfirmation_requests req')) {
        return { rows: [
          {
            id: ownerRequestId, target_type: 'PROCESS', target_id: entityId,
            status: 'PENDING', request_version: 1, owner_role_id: roleId,
            requested_by: requesterId, can_decide: true,
          },
          {
            id: unassignedRequestId, target_type: 'PROCESS', target_id: secondEntityId,
            status: 'UNASSIGNED', request_version: 1, owner_role_id: null,
            requested_by: requesterId, can_decide: false,
          },
        ] };
      }
      throw new Error('Unexpected SQL in CBB owner inbox listing test: ' + sql);
    });

    const items = await service.listStalenessOwnerInbox({ tenantId, factoryId, userId });

    expect(items.map((item) => ({ id: item.id, status: item.status, can_decide: item.can_decide }))).toEqual([
      { id: ownerRequestId, status: 'PENDING', can_decide: true },
      { id: unassignedRequestId, status: 'UNASSIGNED', can_decide: false },
    ]);
    const inboxSql = query.mock.calls.find(([sql]) => String(sql).includes('FROM business_cbb_owner_reconfirmation_requests req'))?.[0] as string;
    expect(inboxSql).toContain('b.current_version_id=req.blueprint_version_id');
    expect(inboxSql).toContain("sr.review_status='OPEN'");
    expect(inboxSql).toContain("req.requested_by<>$3");
    expect(inboxSql).toContain('ur.role_id=req.owner_role_id');
    expect(inboxSql).toContain("acl.access_level='OWNER'");
    expect(inboxSql).toContain("req.status='UNASSIGNED'");
    expect(inboxSql).toContain('LIMIT 200');
  });

  it('fails closed and does not query owner reconfirmation requests when the active Blueprint is hidden', async () => {
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes("SELECT id::text AS id FROM business_blueprints") && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId }] };
      }
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [] };
      if (sql.includes('SELECT role_id::text AS role_id,target_type,target_id::text AS target_id,field_name,access_level')) {
        if (values?.[2] === 'BLUEPRINT') return { rows: [{
          role_id: 'a1000000-0000-4000-8000-000000000099',
          target_type: 'BLUEPRINT',
          target_id: blueprintId,
          field_name: null,
          access_level: 'OWNER',
        }] };
        return { rows: [] };
      }
      throw new Error('Unexpected SQL in hidden Blueprint owner inbox test: ' + sql);
    });

    await expect(service.listStalenessOwnerInbox({ tenantId, factoryId, userId })).resolves.toEqual([]);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('FROM business_cbb_owner_reconfirmation_requests req'))).toBe(false);
  });



  it('lists allow-listed, paginated staleness review history for a visible target in the active blueprint', async () => {
    const reviewId = '97000000-0000-4000-8000-000000000001';
    const historyRows = [
      {
        id: '97100000-0000-4000-8000-000000000002', review_id: reviewId,
        review_version: 2, action: 'REFRESHED', from_status: 'OPEN', to_status: 'OPEN',
        target_type: 'PROCESS', target_id: entityId, actor_user_id: userId,
        reason: 'Freshness policy was refreshed without changing the review status.',
        created_at: '2026-12-28T10:00:00.000Z', last_evidence_at: '2026-12-27T10:00:00.000Z',
        stale_threshold_days: '90', last_policy_version: '2', last_reconfirmed_at: null,
      },
      {
        id: '97100000-0000-4000-8000-000000000001', review_id: reviewId,
        review_version: 1, action: 'OPENED', from_status: null, to_status: 'OPEN',
        target_type: 'PROCESS', target_id: entityId, actor_user_id: userId,
        reason: 'Initial freshness review.',
        created_at: '2026-12-27T10:00:00.000Z', last_evidence_at: null,
        stale_threshold_days: '90', last_policy_version: '1', last_reconfirmed_at: null,
      },
    ];
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM business_blueprints") && sql.includes("status='ACTIVE'")) {
        return { rows: [{ id: blueprintId }] };
      }
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3')) {
        return { rows: [] };
      }
      if (sql.includes('FROM business_cbb_staleness_reviews sr')) {
        expect(sql).toContain("b.status='ACTIVE'");
        return { rows: [{ id: reviewId, blueprint_id: blueprintId,
          blueprint_version_id: versionId, target_type: 'PROCESS', target_id: entityId }] };
      }
      if (sql.includes('FROM business_cbb_staleness_review_history h')) {
        expect(sql).toContain("h.snapshot->>'last_evidence_at'");
        expect(sql).toContain('ORDER BY h.review_version DESC');
        return { rows: historyRows };
      }
      throw new Error('Unexpected SQL in staleness review history listing test: ' + sql);
    });
    const result = await service.listStalenessReviewHistory(
      tenantId, factoryId, userId, reviewId, { limit: 1, offset: 0 },
    );
    expect(result).toMatchObject({ limit: 1, offset: 0, has_more: true });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      action: 'REFRESHED', review_version: 2, from_status: 'OPEN', to_status: 'OPEN',
      target_type: 'PROCESS', target_id: entityId, last_policy_version: '2',
    });
    expect(result.items[0]).not.toHaveProperty('snapshot');
    const historyCall = query.mock.calls.find(([sql]) =>
      String(sql).includes('FROM business_cbb_staleness_review_history h'));
    expect(historyCall?.[1]).toEqual([tenantId, factoryId, reviewId, 2, 0]);
  });

  it('does not query staleness history when its target is hidden by an explicit object ACL', async () => {
    const reviewId = '97000000-0000-4000-8000-000000000001';
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes("FROM business_blueprints") && sql.includes("status='ACTIVE'")) return { rows: [{ id: blueprintId }] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3')) {
        if (values?.[2] === 'PROCESS') return { rows: [{ target_id: entityId, target_type: 'PROCESS',
          role_id: 'a0000000-0000-0000-0000-000000000099', field_name: null, access_level: 'READ' }] };
        return { rows: [] };
      }
      if (sql.includes('FROM business_cbb_staleness_reviews sr')) return { rows: [{
        id: reviewId, blueprint_id: blueprintId, blueprint_version_id: versionId,
        target_type: 'PROCESS', target_id: entityId,
      }] };
      throw new Error('History must not be read for a hidden target: ' + sql);
    });
    await expect(service.listStalenessReviewHistory(tenantId, factoryId, userId, reviewId))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(query.mock.calls.some(([sql]) =>
      String(sql).includes('FROM business_cbb_staleness_review_history h'))).toBe(false);
  });

  it('validates staleness history UUID and pagination before database access', async () => {
    const reviewId = '97000000-0000-4000-8000-000000000001';
    await expect(service.listStalenessReviewHistory(tenantId, factoryId, userId, 'not-a-uuid'))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.listStalenessReviewHistory(tenantId, factoryId, userId, reviewId, { limit: 101 }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.listStalenessReviewHistory(tenantId, factoryId, userId, reviewId, { offset: 10001 }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });



  it('does not query staleness history when its Blueprint is hidden even if its target is readable', async () => {
    const reviewId = '97000000-0000-4000-8000-000000000001';
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('FROM business_cbb_staleness_reviews sr')) return { rows: [{
        id: reviewId, blueprint_id: blueprintId, blueprint_version_id: versionId,
        target_type: 'PROCESS', target_id: entityId,
      }] };
      if (sql.includes('SELECT ur.role_id::text AS role_id')) return { rows: [{ role_id: roleId }] };
      if (sql.includes('FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3')) {
        if (values?.[2] === 'BLUEPRINT') return { rows: [{
          target_id: blueprintId, target_type: 'BLUEPRINT',
          role_id: 'a0000000-0000-0000-0000-000000000099',
          field_name: null, access_level: 'READ',
        }] };
        return { rows: [] };
      }
      throw new Error('History must not be read for a hidden Blueprint: ' + sql);
    });
    await expect(service.listStalenessReviewHistory(tenantId, factoryId, userId, reviewId))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(query.mock.calls.some(([sql]) =>
      String(sql).includes('FROM business_cbb_staleness_review_history h'))).toBe(false);
  });


});
