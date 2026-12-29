import { randomUUID, createHash } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { CbbChangeService } from './cbb.change.service';

const postgresDescribe = process.env.TEST_APP_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL
  ? describe
  : describe.skip;

postgresDescribe('CBB feedback review workflow (PostgreSQL RLS integration)', () => {
  let adminPool: Pool;
  let appPool: Pool;
  let database: DatabaseService;
  let service: CbbChangeService;
  let tenantId: string;
  let factoryId: string;
  let reviewerId: string;
  let submitterId: string;
  let reviewerIdWithoutPermission: string;
  let feedbackSubjectId: string;
  let reviewerRoleId: string;
  let feedbackId: string;
  let directFeedbackId: string;
  let directSubjectId: string;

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
    service = new CbbChangeService(database, new AuditService(database), {} as never);

    tenantId = randomUUID();
    factoryId = randomUUID();
    reviewerId = randomUUID();
    submitterId = randomUUID();
    reviewerIdWithoutPermission = randomUUID();
    feedbackSubjectId = randomUUID();
    reviewerRoleId = randomUUID();
    feedbackId = randomUUID();
    directFeedbackId = randomUUID();
    directSubjectId = randomUUID();

    await adminPool.query(
      'INSERT INTO tenants (id,slug,name,status,timezone,default_locale) VALUES ($1,$2,$3,\'ACTIVE\',\'Asia/Dhaka\',\'en-BD\')',
      [tenantId, 'cbb-feedback-review-' + tenantId.slice(0, 8), 'CBB Feedback Review Integration'],
    );
    await adminPool.query(
`INSERT INTO users (id,external_subject,email,display_name,status)
       VALUES
        ($1,$2,$3,'CBB Review Submitter','ACTIVE'),
        ($4,$5,$6,'CBB Review Actor','ACTIVE'),
        ($7,$8,$9,'CBB Non-Reviewer','ACTIVE')`,
      [
        submitterId, 'cbb-feedback-review-submitter-' + submitterId,
        'cbb-feedback-submitter-' + submitterId + '@factoryos.test',
        reviewerId, 'cbb-feedback-reviewer-' + reviewerId,
        'cbb-feedback-reviewer-' + reviewerId + '@factoryos.test',
        reviewerIdWithoutPermission, 'cbb-feedback-nonreviewer-' + reviewerIdWithoutPermission,
        'cbb-feedback-nonreviewer-' + reviewerIdWithoutPermission + '@factoryos.test',
      ],
    );
    await adminPool.query(
      `INSERT INTO factories (id,tenant_id,legal_entity_id,code,name,status,timezone)
       VALUES ($1,$2,NULL,$3,'CBB Feedback Review Factory','ACTIVE','Asia/Dhaka')`,
      [factoryId, tenantId, 'CBB-FR-' + factoryId.slice(0, 8)],
    );
    await adminPool.query(
      `INSERT INTO tenant_memberships (tenant_id,user_id,status)
       VALUES ($1,$2,'ACTIVE')`,
      [tenantId, reviewerId],
    );
    await adminPool.query(
      `INSERT INTO roles (id,tenant_id,code,name,is_system)
       VALUES ($1,$2,$3,'CBB Feedback Reviewer',false)`,
      [reviewerRoleId, tenantId, 'CBB_REVIEWER_' + reviewerRoleId.slice(0, 8)],
    );
    await adminPool.query(
      `INSERT INTO role_permissions (role_id,permission_id)
       SELECT $1,p.id FROM permissions p WHERE p.code='ai.business.review'`,
      [reviewerRoleId],
    );
    await adminPool.query(
      `INSERT INTO user_roles (membership_id,role_id,factory_id)
       SELECT tm.id,$2,$3 FROM tenant_memberships tm
       WHERE tm.tenant_id=$1 AND tm.user_id=$4`,
      [tenantId, reviewerRoleId, factoryId, reviewerId],
    );
    await adminPool.query(
      `INSERT INTO business_feedback
       (id,tenant_id,factory_id,subject_type,subject_id,feedback_type,payload_json,created_by)
       VALUES
       ($1,$2,$3,'ENTITY',$4,'INCORRECT', '{"note":"Incorrect entity name"}'::jsonb,$5),
       ($6,$2,$3,'ENTITY',$7,'DIRECT_SQL', '{"note":"Direct SQL transition fixture"}'::jsonb,$5)`,
      [feedbackId, tenantId, factoryId, feedbackSubjectId, submitterId,
        directFeedbackId, directSubjectId],
    );
  }, 60000);

  afterAll(async () => {
    try {
      if (adminPool && tenantId) {
        await adminPool.query('ALTER TABLE audit_events DISABLE TRIGGER cbb_feedback_review_event_append_only');
        await adminPool.query('ALTER TABLE audit_events DISABLE TRIGGER cbb_feedback_review_event_insert_guard');
        await adminPool.query('ALTER TABLE business_feedback DISABLE TRIGGER business_feedback_append_only');
        try {
          await adminPool.query('DELETE FROM audit_events WHERE tenant_id=$1', [tenantId]);
          await adminPool.query('DELETE FROM business_feedback WHERE tenant_id=$1', [tenantId]);
          await adminPool.query('DELETE FROM user_roles WHERE membership_id IN (SELECT id FROM tenant_memberships WHERE tenant_id=$1)', [tenantId]);
          await adminPool.query('DELETE FROM role_permissions WHERE role_id=$1', [reviewerRoleId]);
          await adminPool.query('DELETE FROM roles WHERE id=$1', [reviewerRoleId]);
          await adminPool.query('DELETE FROM tenant_memberships WHERE tenant_id=$1', [tenantId]);
          await adminPool.query('ALTER TABLE inventory_locations DISABLE TRIGGER USER');
          try {
            await adminPool.query('DELETE FROM inventory_locations WHERE factory_id=$1 AND tenant_id=$2', [factoryId, tenantId]);
          } finally {
            await adminPool.query('ALTER TABLE inventory_locations ENABLE TRIGGER USER');
          }
          await adminPool.query('DELETE FROM factories WHERE id=$1', [factoryId]);
          await adminPool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[submitterId, reviewerId, reviewerIdWithoutPermission]]);
          await adminPool.query('DELETE FROM tenants WHERE id=$1', [tenantId]);
        } finally {
          await adminPool.query('ALTER TABLE audit_events ENABLE TRIGGER cbb_feedback_review_event_insert_guard');
          await adminPool.query('ALTER TABLE audit_events ENABLE TRIGGER cbb_feedback_review_event_append_only');
          await adminPool.query('ALTER TABLE business_feedback ENABLE TRIGGER business_feedback_append_only');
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
