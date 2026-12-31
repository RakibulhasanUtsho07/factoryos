import { randomUUID, createHash } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { CbbChangeService } from './cbb.change.service';
import { CbbGovernanceService } from './cbb.governance.service';
import { CbbPromotionService } from './cbb.promotion.service';

const postgresDescribe = process.env.TEST_APP_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL
  ? describe
  : describe.skip;

postgresDescribe('CBB feedback review workflow (PostgreSQL RLS integration)', () => {
  let adminPool: Pool;
  let appPool: Pool;
  let database: DatabaseService;
  let service: CbbChangeService;
  let promotionService: CbbPromotionService;
  let tenantId: string;
  let factoryId: string;
  let reviewerId: string;
  let submitterId: string;
  let reviewerIdWithoutPermission: string;
  let feedbackSubjectId: string;
  let reviewerRoleId: string;
  let erasureExecutorRoleId: string;
  let exportAttesterId: string;
  let erasurePendingFeedbackId: string;
  let erasureApprovedFeedbackId: string;
  let feedbackId: string;
  let directFeedbackId: string;
  let directSubjectId: string;
  let proposalBlueprintId: string;
  let proposalVersionId: string;
  let proposalFeedbackId: string;
  let openProposalFeedbackId: string;
  let readOnlyProposalFeedbackId: string;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL });
    appPool = new Pool({ connectionString: process.env.TEST_APP_DATABASE_URL, max: 2, connectionTimeoutMillis: 5000 });
    const role = await appPool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user',
    );
    if (!role.rows[0] || role.rows[0].rolsuper || role.rows[0].rolbypassrls) {
      throw new Error('TEST_APP_DATABASE_URL must use a non-superuser role without BYPASSRLS');
    }

    const config = {
      get: (key: string) => key === 'DATABASE_URL' ? process.env.TEST_APP_DATABASE_URL : undefined,
    } as ConfigService;
    database = new DatabaseService(config);
    await database.onModuleInit();
    const auditService = new AuditService(database);
    const governanceService = new CbbGovernanceService(database, auditService, {} as never);
    service = new CbbChangeService(database, auditService, {} as never, governanceService);
    promotionService = new CbbPromotionService(database, auditService, {} as never);

    tenantId = randomUUID();
    factoryId = randomUUID();
    reviewerId = randomUUID();
    submitterId = randomUUID();
    reviewerIdWithoutPermission = randomUUID();
    feedbackSubjectId = randomUUID();
    reviewerRoleId = randomUUID();
    erasureExecutorRoleId = randomUUID();
    exportAttesterId = randomUUID();
    erasurePendingFeedbackId = randomUUID();
    erasureApprovedFeedbackId = randomUUID();
    feedbackId = randomUUID();
    directFeedbackId = randomUUID();
    directSubjectId = randomUUID();
    proposalBlueprintId = randomUUID();
    proposalVersionId = randomUUID();
    proposalFeedbackId = randomUUID();
    openProposalFeedbackId = randomUUID();
    readOnlyProposalFeedbackId = randomUUID();

    await adminPool.query(
      'INSERT INTO tenants (id,slug,name,status,timezone,default_locale) VALUES ($1,$2,$3,\'ACTIVE\',\'Asia/Dhaka\',\'en-BD\')',
      [tenantId, 'cbb-feedback-review-' + tenantId.slice(0, 8), 'CBB Feedback Review Integration'],
    );
    await adminPool.query(
`INSERT INTO users (id,external_subject,email,display_name,status)
       VALUES
        ($1,$2,$3,'CBB Review Submitter','ACTIVE'),
        ($4,$5,$6,'CBB Review Actor','ACTIVE'),
        ($7,$8,$9,'CBB Non-Reviewer','ACTIVE'),
        ($10,$11,$12,'CBB Erasure Export Attester','ACTIVE')`,
      [
        submitterId, 'cbb-feedback-review-submitter-' + submitterId,
        'cbb-feedback-submitter-' + submitterId + '@factoryos.test',
        reviewerId, 'cbb-feedback-reviewer-' + reviewerId,
        'cbb-feedback-reviewer-' + reviewerId + '@factoryos.test',
        reviewerIdWithoutPermission, 'cbb-feedback-nonreviewer-' + reviewerIdWithoutPermission,
        'cbb-feedback-nonreviewer-' + reviewerIdWithoutPermission + '@factoryos.test',
        exportAttesterId, 'cbb-feedback-erasure-attester-' + exportAttesterId,
        'cbb-feedback-erasure-attester-' + exportAttesterId + '@factoryos.test',
      ],
    );
    await adminPool.query(
      `INSERT INTO factories (id,tenant_id,legal_entity_id,code,name,status,timezone)
       VALUES ($1,$2,NULL,$3,'CBB Feedback Review Factory','ACTIVE','Asia/Dhaka')`,
      [factoryId, tenantId, 'CBB-FR-' + factoryId.slice(0, 8)],
    );
    await adminPool.query(
      `INSERT INTO tenant_memberships (tenant_id,user_id,status)
       VALUES ($1,$2,'ACTIVE'),($1,$3,'ACTIVE'),($1,$4,'ACTIVE'),($1,$5,'ACTIVE')`,
      [tenantId, reviewerId, reviewerIdWithoutPermission, submitterId, exportAttesterId],
    );
    await adminPool.query(
      `INSERT INTO roles (id,tenant_id,code,name,is_system)
       VALUES ($1,$2,$3,'CBB Feedback Reviewer',false),($4,$2,$5,'CBB Erasure Executor',false)`,
      [reviewerRoleId, tenantId, 'CBB_REVIEWER_' + reviewerRoleId.slice(0, 8),
        erasureExecutorRoleId, 'CBB_ERASURE_EXECUTOR_' + erasureExecutorRoleId.slice(0, 8)],
    );
    await adminPool.query(
      `INSERT INTO role_permissions (role_id,permission_id)
       SELECT $1,p.id FROM permissions p WHERE p.code IN ('ai.business.review','saas.data_retention.approve')`,
      [reviewerRoleId],
    );
    await adminPool.query(
      `INSERT INTO role_permissions (role_id,permission_id)
       SELECT $1,p.id FROM permissions p WHERE p.code='saas.data_retention.execute'`,
      [erasureExecutorRoleId],
    );
    await adminPool.query(
      `INSERT INTO user_roles (membership_id,role_id,factory_id)
       SELECT tm.id,$2,$3 FROM tenant_memberships tm
       WHERE tm.tenant_id=$1 AND tm.user_id=$4`,
      [tenantId, reviewerRoleId, factoryId, reviewerId],
    );
    await adminPool.query(
      `INSERT INTO user_roles (membership_id,role_id,factory_id)
       SELECT tm.id,$2,$3 FROM tenant_memberships tm
       WHERE tm.tenant_id=$1 AND tm.user_id=$4`,
      [tenantId, erasureExecutorRoleId, factoryId, reviewerIdWithoutPermission],
    );
    await adminPool.query(
      `INSERT INTO business_blueprints (id,tenant_id,factory_id,status)
       VALUES ($1,$2,$3,'ACTIVE')`,
      [proposalBlueprintId, tenantId, factoryId],
    );
    await adminPool.query(
      `INSERT INTO business_blueprint_versions
       (id,tenant_id,factory_id,blueprint_id,version,status,created_by)
       VALUES ($1,$2,$3,$4,1,'ACTIVE',$5)`,
      [proposalVersionId, tenantId, factoryId, proposalBlueprintId, reviewerId],
    );
    await adminPool.query(
      'UPDATE business_blueprints SET current_version_id=$1 WHERE id=$2 AND tenant_id=$3 AND factory_id=$4',
      [proposalVersionId, proposalBlueprintId, tenantId, factoryId],
    );
    await adminPool.query(
      `INSERT INTO business_feedback
       (id,tenant_id,factory_id,subject_type,subject_id,feedback_type,payload_json,created_by)
       VALUES
       ($1,$2,$3,'ENTITY',$4,'INCORRECT', '{"note":"Incorrect entity name"}'::jsonb,$5),
       ($6,$2,$3,'ENTITY',$7,'DIRECT_SQL', '{"note":"Direct SQL transition fixture"}'::jsonb,$5),
       ($8,$2,$3,'BLUEPRINT',$9,'CORRECTION', '{"note":"Reviewed blueprint correction"}'::jsonb,$5),
       ($10,$2,$3,'BLUEPRINT',$9,'CORRECTION', '{"note":"Open blueprint feedback"}'::jsonb,$5),
       ($11,$2,$3,'BLUEPRINT',$9,'CORRECTION', '{"note":"Read-only ACL feedback"}'::jsonb,$5),
       ($12,$2,$3,'BLUEPRINT',$9,'CORRECTION', '{"note":"Pending proposal for erasure promotion fence"}'::jsonb,$5),
       ($13,$2,$3,'BLUEPRINT',$9,'CORRECTION', '{"note":"Approved proposal for erasure promotion fence"}'::jsonb,$5)`,
      [feedbackId, tenantId, factoryId, feedbackSubjectId, submitterId,
        directFeedbackId, directSubjectId, proposalFeedbackId, proposalBlueprintId,
        openProposalFeedbackId, readOnlyProposalFeedbackId, erasurePendingFeedbackId, erasureApprovedFeedbackId],
    );
  }, 60000);

  afterAll(async () => {
    try {
      if (adminPool && tenantId) {
        await adminPool.query('ALTER TABLE audit_events DISABLE TRIGGER cbb_feedback_review_event_append_only');
        await adminPool.query('ALTER TABLE audit_events DISABLE TRIGGER cbb_feedback_review_event_insert_guard');
        await adminPool.query('ALTER TABLE business_feedback DISABLE TRIGGER business_feedback_append_only');
        // The fixture owns one disposable blueprint snapshot. Disable only its
        // immutable-version trigger during teardown; production immutability is
        // untouched and the trigger is restored even when cleanup fails.
        await adminPool.query('ALTER TABLE business_blueprint_versions DISABLE TRIGGER business_blueprint_versions_immutable_version');
        for (const table of [
          'saas_tenant_data_erasure_runs',
          'saas_tenant_data_erasure_requests',
          'saas_tenant_data_export_preservation_attestations',
          'saas_tenant_data_transfers',
        ]) {
          await adminPool.query(`ALTER TABLE ${table} DISABLE TRIGGER ALL`);
        }
        try {
          await adminPool.query('DELETE FROM saas_tenant_data_erasure_runs WHERE tenant_id=$1', [tenantId]);
          await adminPool.query('DELETE FROM saas_tenant_data_erasure_requests WHERE tenant_id=$1', [tenantId]);
          await adminPool.query('DELETE FROM saas_tenant_data_export_preservation_attestations WHERE tenant_id=$1', [tenantId]);
          await adminPool.query('DELETE FROM saas_tenant_data_transfers WHERE tenant_id=$1', [tenantId]);
          await adminPool.query('DELETE FROM audit_events WHERE tenant_id=$1', [tenantId]);
          await adminPool.query('DELETE FROM business_change_proposals WHERE tenant_id=$1', [tenantId]);
          // Keep ACL history append-only; remove the live fixture grant before its target is deleted.
          await adminPool.query('DELETE FROM business_acl WHERE tenant_id=$1 AND factory_id=$2', [tenantId, factoryId]);
          await adminPool.query('DELETE FROM business_blueprints WHERE tenant_id=$1', [tenantId]);
          await adminPool.query('DELETE FROM business_feedback WHERE tenant_id=$1', [tenantId]);
          await adminPool.query('DELETE FROM user_roles WHERE membership_id IN (SELECT id FROM tenant_memberships WHERE tenant_id=$1)', [tenantId]);
          await adminPool.query('DELETE FROM role_permissions WHERE role_id=ANY($1::uuid[])', [[reviewerRoleId,erasureExecutorRoleId]]);
          await adminPool.query('DELETE FROM roles WHERE id=ANY($1::uuid[])', [[reviewerRoleId,erasureExecutorRoleId]]);
          await adminPool.query('DELETE FROM tenant_memberships WHERE tenant_id=$1', [tenantId]);
          await adminPool.query('ALTER TABLE inventory_locations DISABLE TRIGGER USER');
          try {
            await adminPool.query('DELETE FROM inventory_locations WHERE factory_id=$1 AND tenant_id=$2', [factoryId, tenantId]);
          } finally {
            await adminPool.query('ALTER TABLE inventory_locations ENABLE TRIGGER USER');
          }
          await adminPool.query('DELETE FROM factories WHERE id=$1', [factoryId]);
          await adminPool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[submitterId, reviewerId, reviewerIdWithoutPermission, exportAttesterId]]);
          await adminPool.query('DELETE FROM tenants WHERE id=$1', [tenantId]);
        } finally {
          await adminPool.query('ALTER TABLE audit_events ENABLE TRIGGER cbb_feedback_review_event_insert_guard');
          await adminPool.query('ALTER TABLE audit_events ENABLE TRIGGER cbb_feedback_review_event_append_only');
          await adminPool.query('ALTER TABLE business_feedback ENABLE TRIGGER business_feedback_append_only');
          await adminPool.query('ALTER TABLE business_blueprint_versions ENABLE TRIGGER business_blueprint_versions_immutable_version');
          for (const table of [
            'saas_tenant_data_erasure_runs',
            'saas_tenant_data_erasure_requests',
            'saas_tenant_data_export_preservation_attestations',
            'saas_tenant_data_transfers',
          ]) {
            await adminPool.query(`ALTER TABLE ${table} ENABLE TRIGGER ALL`);
          }
        }
      }
    } finally {
      if (database) await database.onModuleDestroy();
      if (appPool) await appPool.end();
      if (adminPool) await adminPool.end();
    }
  }, 60000);

  it('enforces reviewer permission, serializes transitions and keeps internal reasons out of submitter history', async () => {
    const first = await service.decideBusinessFeedbackReview(
      tenantId, factoryId, reviewerId, feedbackId,
      {
        reviewStatus: 'ACKNOWLEDGED',
        expectedVersion: 0,
        decisionReason: 'The review confirms the issue requires a controlled follow-up.',
        submitterResponse: 'Your report is acknowledged and is now under review.',
      },
    );
    expect(first).toEqual(expect.objectContaining({
      feedbackId, reviewStatus: 'ACKNOWLEDGED', reviewVersion: 1, replayed: false,
    }));

    const replay = await service.decideBusinessFeedbackReview(
      tenantId, factoryId, reviewerId, feedbackId,
      {
        reviewStatus: 'ACKNOWLEDGED',
        expectedVersion: 0,
        decisionReason: 'The review confirms the issue requires a controlled follow-up.',
        submitterResponse: 'Your report is acknowledged and is now under review.',
      },
    );
    expect(replay).toEqual(expect.objectContaining({ reviewStatus: 'ACKNOWLEDGED', reviewVersion: 1, replayed: true }));

    await expect(service.decideBusinessFeedbackReview(
      tenantId, factoryId, reviewerId, feedbackId,
      {
        reviewStatus: 'IN_PROGRESS',
        expectedVersion: 0,
        decisionReason: 'A stale decision must not advance the version twice.',
      },
    )).rejects.toThrow('Feedback review version is stale');

    await service.decideBusinessFeedbackReview(
      tenantId, factoryId, reviewerId, feedbackId,
      {
        reviewStatus: 'RESOLVED',
        expectedVersion: 1,
        decisionReason: 'Verified the corrective action against the updated operating record.',
        submitterResponse: 'We verified the corrected process record and resolved your feedback.',
      },
    );

    const ownHistory = await service.listOwnFeedback(tenantId, factoryId, submitterId, { feedbackType: 'INCORRECT' });
    expect(ownHistory.items).toEqual([expect.objectContaining({
      id: feedbackId,
      reviewStatus: 'RESOLVED',
      reviewVersion: 2,
      submitterResponse: 'We verified the corrected process record and resolved your feedback.',
    })]);
    expect(JSON.stringify(ownHistory.items)).not.toContain('Verified the corrective action');

    const reviewerInbox = await service.listFeedbackReviewInbox(
      tenantId, factoryId, reviewerId, { status: 'RESOLVED' },
    );
    expect(reviewerInbox.items).toEqual([expect.objectContaining({
      id: feedbackId,
      reviewStatus: 'RESOLVED',
      reviewVersion: 2,
      decisionReason: 'Verified the corrective action against the updated operating record.',
    })]);

    const history = await service.listFeedbackReviewHistory(tenantId, factoryId, reviewerId, feedbackId);
    expect(history.items.map((item) => item.reviewStatus)).toEqual(['ACKNOWLEDGED', 'RESOLVED']);
    expect(history.items[1]?.decisionReason).toBe('Verified the corrective action against the updated operating record.');

    await expect(service.decideBusinessFeedbackReview(
      tenantId, factoryId, submitterId, feedbackId,
      {
        reviewStatus: 'DISMISSED',
        expectedVersion: 2,
        decisionReason: 'The submitter must not make their own reviewer decision.',
        submitterResponse: 'This response must not be accepted from the submitter.',
      },
    )).rejects.toThrow('A feedback submitter cannot review their own submission');

    await expect(service.decideBusinessFeedbackReview(
      tenantId, factoryId, reviewerId, feedbackId,
      {
        reviewStatus: 'IN_PROGRESS',
        expectedVersion: 2,
        decisionReason: 'Terminal review states cannot be reopened.',
      },
    )).rejects.toThrow('Feedback review cannot transition');
  }, 30000);

  it('creates one immutable feedback-linked proposal and blocks premature feedback closure and direct SQL bypass', async () => {
    await expect(service.getFeedbackProposalTarget(
      tenantId, factoryId, reviewerId, proposalFeedbackId,
    )).rejects.toThrow('Feedback must be ACKNOWLEDGED or IN_PROGRESS');

    await service.decideBusinessFeedbackReview(
      tenantId, factoryId, reviewerId, proposalFeedbackId,
      {
        reviewStatus: 'ACKNOWLEDGED',
        expectedVersion: 0,
        decisionReason: 'The reported blueprint correction is valid and needs a governed proposal.',
        submitterResponse: 'Your blueprint correction was acknowledged for controlled change review.',
      },
    );

    const target = await service.getFeedbackProposalTarget(
      tenantId, factoryId, reviewerId, proposalFeedbackId,
    );
    expect(target).toEqual({
      feedbackId: proposalFeedbackId,
      targetType: 'BLUEPRINT',
      targetId: proposalBlueprintId,
    });

    const proposal = await service.createChangeProposal(
      tenantId, factoryId, reviewerId,
      {
        targetType: 'BLUEPRINT',
        targetId: proposalBlueprintId,
        proposalType: 'CORRECTION_FROM_FEEDBACK',
        proposedState: 'PROPOSED',
        proposedPayload: { correction: 'Review the blueprint source definition.' },
        reason: 'Apply the reviewed feedback through the normal evidence-gated proposal workflow.',
        sourceFeedbackId: proposalFeedbackId,
      },
    );
    expect(proposal).toEqual(expect.objectContaining({
      sourceFeedbackId: proposalFeedbackId,
      targetType: 'BLUEPRINT',
      targetId: proposalBlueprintId,
      status: 'PENDING',
    }));

    const ownHistory = await service.listOwnFeedback(tenantId, factoryId, submitterId, {
      feedbackType: 'CORRECTION',
    });
    expect(ownHistory.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: proposalFeedbackId,
        reviewStatus: 'ACKNOWLEDGED',
        changeProposalId: proposal.id,
        changeProposalStatus: 'PENDING',
      }),
    ]));

    const inbox = await service.listFeedbackReviewInbox(
      tenantId, factoryId, reviewerId, { status: 'ACKNOWLEDGED' },
    );
    expect(inbox.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: proposalFeedbackId,
        changeProposalId: proposal.id,
        changeProposalStatus: 'PENDING',
      }),
    ]));

    const original = await adminPool.query(
      `SELECT subject_type,subject_id::text AS subject_id,feedback_type,payload_json,created_by::text AS created_by
       FROM business_feedback WHERE id=$1 AND tenant_id=$2 AND factory_id=$3`,
      [proposalFeedbackId, tenantId, factoryId],
    );
    expect(original.rows[0]).toEqual({
      subject_type: 'BLUEPRINT',
      subject_id: proposalBlueprintId,
      feedback_type: 'CORRECTION',
      payload_json: { note: 'Reviewed blueprint correction' },
      created_by: submitterId,
    });

    await expect(service.createChangeProposal(
      tenantId, factoryId, reviewerId,
      {
        targetType: 'BLUEPRINT',
        targetId: proposalBlueprintId,
        proposalType: 'DUPLICATE_FROM_FEEDBACK',
        proposedState: 'PROPOSED',
        proposedPayload: {},
        reason: 'A second proposal from the same feedback must be rejected.',
        sourceFeedbackId: proposalFeedbackId,
      },
    )).rejects.toThrow('Only the latest cancelled, unpromoted proposal for the same feedback target can be explicitly replaced');

    await expect(service.decideBusinessFeedbackReview(
      tenantId, factoryId, reviewerId, proposalFeedbackId,
      {
        reviewStatus: 'RESOLVED',
        expectedVersion: 1,
        decisionReason: 'Cannot resolve while its linked change proposal remains pending.',
        submitterResponse: 'This feedback cannot close until its linked change proposal is completed.',
      },
    )).rejects.toThrow('CBB_FEEDBACK_CANNOT_CLOSE_BEFORE_LATEST_LINKED_PROPOSAL_IS_PROMOTED_REJECTED_OR_CANCELLED');

    await expect(database.transaction(async (client) => {
      await client.query(
        `INSERT INTO business_change_proposals
         (tenant_id,factory_id,blueprint_id,source_version_id,target_type,target_id,proposal_type,
          proposed_state,proposed_payload,status,reason,requested_by,source_feedback_id)
         VALUES ($1,$2,$3,$4,'BLUEPRINT',$5,'DIRECT_SQL_BYPASS','PROPOSED','{}'::jsonb,
          'PENDING','Direct SQL bypass test must fail closed.',$6,$7)`,
        [tenantId, factoryId, proposalBlueprintId, proposalVersionId,
          proposalBlueprintId, reviewerId, openProposalFeedbackId],
      );
    }, { tenantId, userId: reviewerId })).rejects.toThrow(
      'CBB_FEEDBACK_CHANGE_PROPOSAL_REQUIRES_ACKNOWLEDGED_OR_IN_PROGRESS_FEEDBACK',
    );

    await expect(database.transaction(async (client) => {
      await client.query(
        "SELECT set_config('app.business_feedback_erasure_request_id',$1,true)",
        [randomUUID()],
      );
      await client.query(
        'UPDATE business_change_proposals SET source_feedback_id=NULL WHERE id=$1',
        [proposal.id],
      );
    }, { tenantId, userId: reviewerId })).rejects.toThrow(
      'CBB_FEEDBACK_CHANGE_PROPOSAL_ERASURE_CONTEXT_INVALID',
    );

    await expect(adminPool.query(
      "UPDATE business_change_proposals SET source_feedback_digest=repeat('0',64) WHERE id=$1",
      [proposal.id],
    )).rejects.toThrow('CBB_FEEDBACK_CHANGE_PROPOSAL_ERASURE_TOMBSTONE_IS_IMMUTABLE');

    const linkIntegrity = await adminPool.query(
      `SELECT source_feedback_id::text AS source_feedback_id,
              source_feedback_digest,
              encode(sha256(convert_to(source_feedback_id::text, 'UTF8')), 'hex') AS expected_digest,
              source_feedback_erased_at,
              source_feedback_erasure_request_id
       FROM business_change_proposals WHERE id=$1`,
      [proposal.id],
    );
    expect(linkIntegrity.rows[0]).toEqual(expect.objectContaining({
      source_feedback_id: proposalFeedbackId,
      expected_digest: linkIntegrity.rows[0].source_feedback_digest,
      source_feedback_erased_at: null,
      source_feedback_erasure_request_id: null,
    }));

    await service.decideBusinessFeedbackReview(
      tenantId, factoryId, reviewerId, readOnlyProposalFeedbackId,
      {
        reviewStatus: 'ACKNOWLEDGED',
        expectedVersion: 0,
        decisionReason: 'This feedback is acknowledged but its target is read-only for this reviewer.',
        submitterResponse: 'The feedback was acknowledged; target access does not permit a governed proposal.',
      },
    );
    await adminPool.query(
      `INSERT INTO business_acl
       (tenant_id,factory_id,role_id,target_type,target_id,field_name,access_level,created_by)
       VALUES ($1,$2,$3,'BLUEPRINT',$4,NULL,'READ',$5)`,
      [tenantId, factoryId, reviewerRoleId, proposalBlueprintId, reviewerId],
    );

    await expect(service.createChangeProposal(
      tenantId, factoryId, reviewerId,
      {
        targetType: 'BLUEPRINT',
        targetId: proposalBlueprintId,
        proposalType: 'READ_ONLY_TARGET_PROPOSAL',
        proposedState: 'PROPOSED',
        proposedPayload: {},
        reason: 'A read-only target must reject the proposal in the same transaction.',
        sourceFeedbackId: readOnlyProposalFeedbackId,
      },
    )).rejects.toThrow('CBB target is read-only or restricted for this role');

    await expect(database.transaction(async (client) => {
      await client.query(
        `INSERT INTO business_change_proposals
         (tenant_id,factory_id,blueprint_id,source_version_id,target_type,target_id,proposal_type,
          proposed_state,proposed_payload,status,reason,requested_by,source_feedback_id)
         VALUES ($1,$2,$3,$4,'BLUEPRINT',$5,'READ_ONLY_DIRECT_SQL','PROPOSED','{}'::jsonb,
          'PENDING','The database must independently enforce target write ACL.',$6,$7)`,
        [tenantId, factoryId, proposalBlueprintId, proposalVersionId,
          proposalBlueprintId, reviewerId, readOnlyProposalFeedbackId],
      );
    }, { tenantId, userId: reviewerId })).rejects.toThrow(
      'CBB_FEEDBACK_CHANGE_PROPOSAL_TARGET_WRITE_ACCESS_REQUIRED',
    );

    const deniedProposal = await adminPool.query(
      `SELECT COUNT(*)::int AS count FROM business_change_proposals
       WHERE tenant_id=$1 AND factory_id=$2 AND source_feedback_id=$3`,
      [tenantId, factoryId, readOnlyProposalFeedbackId],
    );
    expect(deniedProposal.rows[0]?.count).toBe(0);

    await service.approveChangeProposal(
      tenantId,factoryId,reviewerId,proposal.id,
      'The reviewer approved the correction after its evidence gate.',
    );
    const advancedVersionId=randomUUID();
    await adminPool.query(
      `INSERT INTO business_blueprint_versions
       (id,tenant_id,factory_id,blueprint_id,version,status,created_by)
       VALUES ($1,$2,$3,$4,2,'ACTIVE',$5)`,
      [advancedVersionId,tenantId,factoryId,proposalBlueprintId,reviewerId],
    );
    await adminPool.query(
      'UPDATE business_blueprints SET current_version_id=$1 WHERE id=$2 AND tenant_id=$3 AND factory_id=$4',
      [advancedVersionId,proposalBlueprintId,tenantId,factoryId],
    );

    await expect(promotionService.promoteApprovedChange(
      tenantId,factoryId,reviewerId,proposal.id,
    )).rejects.toThrow('Business change proposal is stale because the factory business model has already advanced');

    await expect(database.transaction(async (client)=>{
      await client.query(
        `UPDATE business_change_proposals
         SET status='CANCELLED',decided_by=$1,decided_at=clock_timestamp(),
             decision_reason='Unauthorized direct SQL cancellation must fail closed.'
         WHERE id=$2 AND tenant_id=$3 AND factory_id=$4 AND status='APPROVED'`,
        [reviewerIdWithoutPermission,proposal.id,tenantId,factoryId],
      );
    },{tenantId,userId:reviewerIdWithoutPermission})).rejects.toThrow(
      'CBB_CHANGE_PROPOSAL_CANCEL_REQUIRES_ACTIVE_FACTORY_REVIEW_PERMISSION',
    );

    const cancelled=await service.cancelChangeProposal(
      tenantId,factoryId,reviewerId,proposal.id,'APPROVED',
      'The approved proposal became stale after another proposal advanced the active blueprint.',
    );
    expect(cancelled).toEqual(expect.objectContaining({
      id:proposal.id,status:'CANCELLED',staleAtCancellation:true,
    }));

    const cancellationAudit=await adminPool.query(
      `SELECT action,payload FROM audit_events
       WHERE tenant_id=$1 AND factory_id=$2 AND event_type='BUSINESS_MODEL_CHANGE'
         AND resource_type='BUSINESS_CHANGE_PROPOSAL' AND resource_id=$3
       ORDER BY created_at DESC,id DESC LIMIT 1`,
      [tenantId,factoryId,proposal.id],
    );
    expect(cancellationAudit.rows[0]?.action).toBe('CANCEL_PROPOSAL');
    expect(cancellationAudit.rows[0]?.payload).toEqual(expect.objectContaining({
      previousStatus:'APPROVED',status:'CANCELLED',staleAtCancellation:true,
    }));

    // Remove the earlier read-only negative-path fixture grant. The normal
    // no-explicit-ACL default applies again; replacement still checks target ACL.
    await adminPool.query(
      `DELETE FROM business_acl
       WHERE tenant_id=$1 AND factory_id=$2 AND role_id=$3
         AND target_type='BLUEPRINT' AND target_id=$4 AND field_name IS NULL AND access_level='READ'`,
      [tenantId,factoryId,reviewerRoleId,proposalBlueprintId],
    );
    const replacementTarget=await service.getFeedbackProposalTarget(
      tenantId,factoryId,reviewerId,proposalFeedbackId,
    );
    expect(replacementTarget).toEqual({
      feedbackId:proposalFeedbackId,targetType:'BLUEPRINT',targetId:proposalBlueprintId,
      supersedesProposalId:proposal.id,
    });
    await expect(database.transaction(async (client)=>{
      await client.query(
        `INSERT INTO business_change_proposals
         (tenant_id,factory_id,blueprint_id,source_version_id,target_type,target_id,proposal_type,
          proposed_state,proposed_payload,status,reason,requested_by,source_feedback_id,supersedes_proposal_id)
         VALUES ($1,$2,$3,$4,'BLUEPRINT',$5,'WRONG_PREDECESSOR','PROPOSED','{}'::jsonb,
          'PENDING','A forged predecessor reference must be rejected by the database.',$6,$7,$8)`,
        [tenantId,factoryId,proposalBlueprintId,advancedVersionId,proposalBlueprintId,
          reviewerId,proposalFeedbackId,randomUUID()],
      );
    },{tenantId,userId:reviewerId})).rejects.toThrow(
      'CBB_FEEDBACK_PROPOSAL_REPLACEMENT_PREDECESSOR_INVALID',
    );
    const replacement=await service.createChangeProposal(
      tenantId,factoryId,reviewerId,{
        targetType:'BLUEPRINT',targetId:proposalBlueprintId,
        proposalType:'CORRECTION_FROM_FEEDBACK_REPLACEMENT',proposedState:'PROPOSED',
        proposedPayload:{correction:'Rebased against the latest blueprint version.'},
        reason:'Recreate the cancelled correction against the current immutable blueprint version.',
        sourceFeedbackId:proposalFeedbackId,supersedesProposalId:proposal.id,
      },
    );
    expect(replacement).toEqual(expect.objectContaining({
      status:'PENDING',sourceFeedbackId:proposalFeedbackId,supersedesProposalId:proposal.id,
      sourceVersionId:advancedVersionId,targetType:'BLUEPRINT',targetId:proposalBlueprintId,
    }));
    const replacementAudit=await adminPool.query(
      `SELECT action,payload FROM audit_events
       WHERE tenant_id=$1 AND factory_id=$2 AND event_type='BUSINESS_MODEL_CHANGE'
         AND resource_type='BUSINESS_CHANGE_PROPOSAL' AND resource_id=$3
       ORDER BY created_at DESC,id DESC LIMIT 1`,
      [tenantId,factoryId,replacement.id],
    );
    expect(replacementAudit.rows[0]?.action).toBe('CREATE_REPLACEMENT_PROPOSAL');
    expect(replacementAudit.rows[0]?.payload).toEqual(expect.objectContaining({
      sourceFeedbackId:proposalFeedbackId,supersedesProposalId:proposal.id,result:'REPLACEMENT_CREATED',
    }));
    await expect(service.decideBusinessFeedbackReview(
      tenantId,factoryId,reviewerId,proposalFeedbackId,{
        reviewStatus:'RESOLVED',expectedVersion:1,
        decisionReason:'A replacement proposal is still pending and must remain linked to feedback.',
        submitterResponse:'The replacement proposal is being reviewed before this feedback can close.',
      },
    )).rejects.toThrow('CBB_FEEDBACK_CANNOT_CLOSE_BEFORE_LATEST_LINKED_PROPOSAL_IS_PROMOTED_REJECTED_OR_CANCELLED');

    await service.cancelChangeProposal(
      tenantId,factoryId,reviewerId,replacement.id,'PENDING',
      'The replacement proposal is being closed after validating the current-version recovery path.',
    );

    const resolved=await service.decideBusinessFeedbackReview(
      tenantId,factoryId,reviewerId,proposalFeedbackId,{
        reviewStatus:'RESOLVED',
        expectedVersion:1,
        decisionReason:'The linked approved proposal was formally cancelled after source-version drift.',
        submitterResponse:'The proposal was cancelled because its source version became stale; this feedback is now closed.',
      },
    );
    expect(resolved.reviewStatus).toBe('RESOLVED');
    const finalHistory=await service.listOwnFeedback(tenantId,factoryId,submitterId,{feedbackType:'CORRECTION'});
    expect(finalHistory.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id:proposalFeedbackId,reviewStatus:'RESOLVED',
        changeProposalId:replacement.id,changeProposalStatus:'CANCELLED',
      }),
    ]));
  },30000);

  it('blocks a direct audit decision when the actor has no ai.business.review permission', async () => {
    await expect(database.transaction(async (client) => {
      await client.query(
        `INSERT INTO audit_events
         (tenant_id,factory_id,actor_user_id,event_type,action,resource_type,resource_id,data_class,payload)
         VALUES ($1,$2,$3,'BUSINESS_MODEL_FEEDBACK','ACKNOWLEDGED','BUSINESS_FEEDBACK',$4,'INTERNAL',$5::jsonb)`,
        [tenantId, factoryId, reviewerIdWithoutPermission, feedbackId, JSON.stringify({
          factoryId,
          subjectType: 'ENTITY',
          subjectId: feedbackSubjectId,
          feedbackType: 'DIRECT_SQL',
          status: 'ACKNOWLEDGED',
          reviewVersion: 1,
          decisionReason: 'Unauthorized direct insert must fail at the database boundary.',
          submitterResponse: 'This unauthorized acknowledgement must not be stored.',
          idempotencyKey: `feedback-review:${feedbackId}:${reviewerIdWithoutPermission}:0:ACKNOWLEDGED`,
          requestHash: createHash('sha256').update('unauthorized-reviewer-fixture').digest('hex'),
          result: 'REVIEWED',
        })],
      );
    }, { tenantId, userId: reviewerIdWithoutPermission })).rejects.toThrow(
      'CBB_FEEDBACK_REVIEWER_REQUIRES_ACTIVE_FACTORY_REVIEW_PERMISSION',
    );
  }, 30000);

  it('revokes approval and promotion authority after a fully reviewed BUSINESS_DATA feedback erasure while allowing cancellation', async () => {
    for (const feedbackIdValue of [erasurePendingFeedbackId, erasureApprovedFeedbackId]) {
      await service.decideBusinessFeedbackReview(
        tenantId, factoryId, reviewerId, feedbackIdValue,
        {
          reviewStatus: 'ACKNOWLEDGED',
          expectedVersion: 0,
          decisionReason: 'The source feedback has been acknowledged for a governed correction.',
          submitterResponse: 'Your feedback is acknowledged and will be handled through controlled review.',
        },
      );
    }

    const pendingProposal = await service.createChangeProposal(
      tenantId, factoryId, reviewerId,
      {
        targetType: 'BLUEPRINT',
        targetId: proposalBlueprintId,
        proposalType: 'ERASURE_FENCE_PENDING',
        proposedState: 'PROPOSED',
        proposedPayload: { correction: 'Pending source erasure fence' },
        reason: 'Pending proposal must lose approval authority after source feedback erasure.',
        sourceFeedbackId: erasurePendingFeedbackId,
      },
    );
    const approvedProposal = await service.createChangeProposal(
      tenantId, factoryId, reviewerId,
      {
        targetType: 'BLUEPRINT',
        targetId: proposalBlueprintId,
        proposalType: 'ERASURE_FENCE_APPROVED',
        proposedState: 'PROPOSED',
        proposedPayload: { correction: 'Approved source erasure fence' },
        reason: 'Approved proposal must lose promotion authority after source feedback erasure.',
        sourceFeedbackId: erasureApprovedFeedbackId,
      },
    );
    await service.approveChangeProposal(
      tenantId, factoryId, reviewerId, approvedProposal.id,
      'Approved before the independently reviewed feedback erasure was executed.',
    );

    // Create a completed preserved export and a fourth, independent read-back attestation.
    // The four roles are: feedback requester, erasure reviewer/export actor,
    // PostgreSQL executor, and preservation attester.
    const transferId = randomUUID();
    const erasureRequestId = randomUUID();
    const exportDigest = createHash('sha256').update('cbb-feedback-erasure-export-' + transferId).digest('hex');
    const exportCategories = ['BUSINESS_DATA', 'AUDIT_LOG', 'EVIDENCE', 'APPROVALS', 'EFFECTIVE_DATED_MASTER_DATA'];
    await adminPool.query(
      `INSERT INTO saas_tenant_data_transfers
       (tenant_id,transfer_id,version,operation_type,status,source_schema_version,required_categories,
        reason,idempotency_key,request_hash,actor_user_id)
       VALUES ($1,$2,1,'EXPORT','REQUESTED','1.0.0',$3::jsonb,
        'Initial export request for CBB erasure promotion fence acceptance.',$4,$5,$6)`,
      [tenantId,transferId,JSON.stringify(exportCategories),
        'cbb-erasure-export-v1-' + transferId,createHash('sha256').update('export-v1-' + transferId).digest('hex'),reviewerId],
    );
    await adminPool.query(
      `INSERT INTO saas_tenant_data_transfers
       (tenant_id,transfer_id,version,operation_type,status,source_schema_version,required_categories,
        source_bundle_reference,source_bundle_digest,source_manifest,preservation_verified,
        reason,idempotency_key,request_hash,actor_user_id)
       VALUES ($1,$2,2,'EXPORT','COMPLETED','1.0.0',$3::jsonb,$4,$5,$6::jsonb,true,
        'Completed export artifact for the reviewed CBB feedback erasure.',$7,$8,$9)`,
      [tenantId,transferId,JSON.stringify(exportCategories),'cbb-erasure-export-fixture-' + transferId,
        exportDigest,JSON.stringify({schema:'factoryos.tenant-export/v1',categories:exportCategories,fixture:true}),
        'cbb-erasure-export-v2-' + transferId,createHash('sha256').update('export-v2-' + transferId).digest('hex'),reviewerId],
    );
    await adminPool.query(
      `INSERT INTO saas_tenant_data_export_preservation_attestations
       (tenant_id,transfer_id,transfer_version,bundle_digest,verification_method,verification_reference,
        reason,idempotency_key,request_hash,verified_by_user_id)
       VALUES ($1,$2,2,$3,'READ_BACK_HASH',$4,
        'Independent read-back verified the exact preserved feedback export.',$5,$6,$7)`,
      [tenantId,transferId,exportDigest,'cbb-erasure-readback-' + transferId,
        'cbb-erasure-attestation-' + transferId,createHash('sha256').update('attestation-' + transferId).digest('hex'),exportAttesterId],
    );

    await adminPool.query(
      `INSERT INTO saas_tenant_data_erasure_requests
       (tenant_id,request_id,version,status,categories,export_transfer_id,export_transfer_version,
        export_bundle_digest,reason,requested_by_user_id,idempotency_key,request_hash,row_version)
       VALUES ($1,$2,1,'REQUESTED','["BUSINESS_DATA"]'::jsonb,$3,2,$4,
        'Reviewed erasure of feedback sources whose unpromoted CBB proposals must be fenced.',$5,$6,$7,1)`,
      [tenantId,erasureRequestId,transferId,exportDigest,submitterId,
        'cbb-feedback-erasure-request-' + erasureRequestId,
        createHash('sha256').update('erasure-request-' + erasureRequestId).digest('hex')],
    );
    await adminPool.query(
      `UPDATE saas_tenant_data_erasure_requests
       SET status='APPROVED',reviewed_by_user_id=$1,reviewed_at=clock_timestamp(),
           review_reason='Independent reviewer approved the preserved BUSINESS_DATA erasure.',row_version=2
       WHERE tenant_id=$2 AND request_id=$3 AND status='REQUESTED'`,
      [reviewerId,tenantId,erasureRequestId],
    );
    await adminPool.query(
      `UPDATE saas_tenant_data_erasure_requests
       SET status='EXECUTING',execution_started_by_user_id=$1,execution_started_at=clock_timestamp(),
           row_version=3
       WHERE tenant_id=$2 AND request_id=$3 AND status='APPROVED'`,
      [reviewerIdWithoutPermission,tenantId,erasureRequestId],
    );

    const deleted = await database.transaction(async (client) => {
      await client.query(
        "SELECT set_config('app.business_feedback_erasure_request_id',$1,true)",
        [erasureRequestId],
      );
      const result = await client.query<{ id: string }>(
        `DELETE FROM business_feedback
         WHERE tenant_id=$1 AND id=ANY($2::uuid[])
         RETURNING id::text AS id`,
        [tenantId,[erasurePendingFeedbackId,erasureApprovedFeedbackId]],
      );
      return result.rows.map((row) => row.id);
    }, { tenantId, userId: reviewerIdWithoutPermission });
    expect(deleted.sort()).toEqual([erasurePendingFeedbackId,erasureApprovedFeedbackId].sort());

    const erasedProposals = await adminPool.query(
      `SELECT id::text AS id,status,source_feedback_id::text AS source_feedback_id,
              source_feedback_digest,source_feedback_erased_at,
              source_feedback_erasure_request_id::text AS source_feedback_erasure_request_id
       FROM business_change_proposals
       WHERE tenant_id=$1 AND id=ANY($2::uuid[])`,
      [tenantId,[pendingProposal.id,approvedProposal.id]],
    );
    expect(erasedProposals.rows).toHaveLength(2);
    for (const proposal of erasedProposals.rows) {
      expect(proposal.source_feedback_id).toBeNull();
      expect(proposal.source_feedback_digest).toMatch(/^[a-f0-9]{64}$/);
      expect(proposal.source_feedback_erased_at).toBeTruthy();
      expect(proposal.source_feedback_erasure_request_id).toBe(erasureRequestId);
    }

    await expect(service.approveChangeProposal(
      tenantId,factoryId,reviewerId,pendingProposal.id,
      'This approval must fail because its source feedback was erased.',
    )).rejects.toThrow(
      'Business change proposal cannot be approved because its originating feedback has been erased',
    );
    await expect(promotionService.promoteApprovedChange(
      tenantId,factoryId,reviewerId,approvedProposal.id,
    )).rejects.toThrow(
      'Business change proposal cannot be promoted because its originating feedback has been erased',
    );

    // Prove the PostgreSQL trigger independently blocks direct SQL state changes.
    await expect(database.transaction(async (client) => {
      await client.query(
        `UPDATE business_change_proposals
         SET status='APPROVED',decided_by=$1,decided_at=clock_timestamp(),
             decision_reason='Direct SQL approval must be fenced after feedback erasure.'
         WHERE id=$2 AND tenant_id=$3`,
        [reviewerId,pendingProposal.id,tenantId],
      );
    }, { tenantId, userId: reviewerId })).rejects.toThrow(
      'CBB_FEEDBACK_ERASED_PROPOSAL_CANNOT_BE_APPROVED',
    );
    await expect(database.transaction(async (client) => {
      await client.query(
        `UPDATE business_change_proposals
         SET promoted_version_id=$1,promoted_at=clock_timestamp()
         WHERE id=$2 AND tenant_id=$3`,
        [proposalVersionId,approvedProposal.id,tenantId],
      );
    }, { tenantId, userId: reviewerId })).rejects.toThrow(
      'CBB_FEEDBACK_ERASED_PROPOSAL_CANNOT_BE_PROMOTED',
    );

    // Existing reviewer closure is allowed: the fence blocks new authority,
    // not append-only rejection/cancellation of an already-retained proposal.
    const cancelledPending = await service.cancelChangeProposal(
      tenantId,factoryId,reviewerId,pendingProposal.id,'PENDING',
      'Close the pending proposal because its reviewed source feedback was erased.',
    );
    const cancelledApproved = await service.cancelChangeProposal(
      tenantId,factoryId,reviewerId,approvedProposal.id,'APPROVED',
      'Close the approved but unpromoted proposal because its source was erased.',
    );
    expect(cancelledPending.status).toBe('CANCELLED');
    expect(cancelledApproved.status).toBe('CANCELLED');

    const runId = randomUUID();
    const erasureManifest = { business_feedback: 2, source_proposal_tombstones: 2 };
    const erasureManifestDigest = createHash('sha256').update(JSON.stringify(erasureManifest)).digest('hex');
    await adminPool.query(
      `INSERT INTO saas_tenant_data_erasure_runs
       (tenant_id,run_id,request_id,request_version,status,receipt_scope,categories,deleted_rows,table_manifest,
        manifest_digest,source_export_digest,executor_user_id,reason,idempotency_key,request_hash)
       VALUES ($1,$2,$3,1,'COMPLETED','POSTGRESQL_ONLY','["BUSINESS_DATA"]'::jsonb,2,$4::jsonb,$5,$6,$7,
        'Completed the approved PostgreSQL BUSINESS_DATA feedback erasure.',$8,$9)`,
      [tenantId,runId,erasureRequestId,JSON.stringify(erasureManifest),erasureManifestDigest,
        exportDigest,reviewerIdWithoutPermission,'cbb-feedback-erasure-run-' + runId,
        createHash('sha256').update('erasure-run-' + runId).digest('hex')],
    );
    await adminPool.query(
      `UPDATE saas_tenant_data_erasure_requests
       SET status='PROPAGATION_PENDING',execution_completed_at=clock_timestamp(),execution_run_id=$1,
           execution_manifest_digest=$2,row_version=4
       WHERE tenant_id=$3 AND request_id=$4 AND status='EXECUTING'`,
      [runId,erasureManifestDigest,tenantId,erasureRequestId],
    );
    const erasureReceipt = await adminPool.query(
      `SELECT status,execution_manifest_digest FROM saas_tenant_data_erasure_requests
       WHERE tenant_id=$1 AND request_id=$2`,
      [tenantId,erasureRequestId],
    );
    expect(erasureReceipt.rows[0]).toEqual(expect.objectContaining({
      status:'PROPAGATION_PENDING',execution_manifest_digest:erasureManifestDigest,
    }));
    // The PostgreSQL-only receipt is durable; external stores are not reported VERIFIED here.
  }, 60000);

  it('blocks a direct app-role audit insert that skips the OPEN transition', async () => {
    const payload = {
      factoryId,
      subjectType: 'ENTITY',
      subjectId: directSubjectId,
      feedbackType: 'DIRECT_SQL',
      status: 'IN_PROGRESS',
      reviewVersion: 1,
      decisionReason: 'This direct event intentionally skips ACKNOWLEDGED.',
      submitterResponse: null,
      idempotencyKey: `feedback-review:${directFeedbackId}:${reviewerId}:0:IN_PROGRESS`,
      requestHash: createHash('sha256').update('invalid-transition-fixture').digest('hex'),
      result: 'REVIEWED',
    };

    await expect(database.transaction(async (client) => {
      await client.query(
        `INSERT INTO audit_events
         (tenant_id,factory_id,actor_user_id,event_type,action,resource_type,resource_id,data_class,payload)
         VALUES ($1,$2,$3,'BUSINESS_MODEL_FEEDBACK','IN_PROGRESS','BUSINESS_FEEDBACK',$4,'INTERNAL',$5::jsonb)`,
        [tenantId, factoryId, reviewerId, directFeedbackId, JSON.stringify(payload)],
      );
    }, { tenantId, userId: reviewerId })).rejects.toThrow('CBB_FEEDBACK_REVIEW_INVALID_STATE_TRANSITION');

    const stored = await adminPool.query(
      `SELECT COUNT(*)::int AS count FROM audit_events
       WHERE tenant_id=$1 AND resource_id=$2 AND event_type='BUSINESS_MODEL_FEEDBACK'`,
      [tenantId, directFeedbackId],
    );
    expect(stored.rows[0].count).toBe(0);
  }, 30000);

  it('blocks reviewer event UPDATE and DELETE at the database trigger', async () => {
    const result = await service.decideBusinessFeedbackReview(
      tenantId, factoryId, reviewerId, directFeedbackId,
      {
        reviewStatus: 'ACKNOWLEDGED',
        expectedVersion: 0,
        decisionReason: 'Initial reviewer acknowledgment for append-only mutation test.',
        submitterResponse: 'Your report has been acknowledged for review.',
      },
    );

    const rejectPrivilegedMutation = async (statement: string) => {
      const client = await adminPool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          "SELECT set_config('app.tenant_id',$1,true),set_config('app.user_id',$2,true)",
          [tenantId, reviewerId],
        );
        await expect(client.query(statement, [result.id]))
          .rejects.toThrow('CBB_FEEDBACK_REVIEW_EVENTS_ARE_APPEND_ONLY');
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    };
    await rejectPrivilegedMutation('DELETE FROM audit_events WHERE id=$1');
    await rejectPrivilegedMutation(`UPDATE audit_events SET payload=payload || '{"tampered":true}'::jsonb WHERE id=$1`);
  }, 30000);
});
