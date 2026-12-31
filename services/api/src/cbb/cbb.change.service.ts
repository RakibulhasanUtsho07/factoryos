import { createHash } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  isUUID,
} from 'class-validator';

import type {
  PoolClient,
  QueryResultRow,
} from 'pg';

import {
  BusinessChangeState,
  BusinessChangeTargetType,
} from './dto/create-business-change.dto';

import {
  BusinessChangeStatus,
} from './dto/list-business-changes.dto';

import {
  DatabaseService,
} from '../database/database.service';

import {
  AuditService,
} from '../audit/audit.service';

import {
  CbbEvidenceAdmissibilityService,
} from './cbb-evidence-admissibility.service';

import {
  CbbGovernanceService,
} from './cbb.governance.service';

interface ChangeProposalRow
  extends QueryResultRow {
  id: string;

  tenant_id: string;

  factory_id: string;

  source_feedback_id: string | null;

  supersedes_proposal_id?: string | null;

  source_feedback_erased_at?: string | null;

  blueprint_id: string;

  source_version_id:
    | string
    | null;

  promoted_version_id:
    | string
    | null;

  promoted_at:
    | string
    | null;

  target_type:
    BusinessChangeTargetType;

  target_id:
    | string
    | null;

  proposal_type: string;

  proposed_state:
    | BusinessChangeState
    | null;

  proposed_payload:
    Record<string, unknown>;

  status:
    BusinessChangeStatus;

  reason:
    | string
    | null;

  requested_by:
    | string
    | null;

  decided_by:
    | string
    | null;

  requested_at: string;

  decided_at:
    | string
    | null;

  decision_reason:
    | string
    | null;
}

interface BlueprintScopeRow
  extends QueryResultRow {
  id: string;

  current_version_id:
    string;
}

interface FeedbackRow
  extends QueryResultRow {
  id: string;

  tenant_id: string;

  factory_id: string;

  subject_type: string;

  subject_id: string;

  feedback_type: string;

  payload_json:
    Record<string, unknown>;

  created_by:
    | string
    | null;

  created_at: string;
}

interface OwnFeedbackHistoryRow extends QueryResultRow {
  id: string | null;
  subject_type: string | null;
  subject_id: string | null;
  feedback_type: string | null;
  payload_json: Record<string, unknown> | null;
  created_at: string | null;
  review_status: string | null;
  review_version: string | number | null;
  submitter_response: string | null;
  change_proposal_id: string | null;
  change_proposal_status: string | null;
  total_count: string | number;
}

interface FeedbackReviewInboxRow extends QueryResultRow {
  id: string | null;
  subject_type: string | null;
  subject_id: string | null;
  feedback_type: string | null;
  payload_json: Record<string, unknown> | null;
  created_by: string | null;
  created_at: string | null;
  review_status: string | null;
  review_version: string | number | null;
  reviewer_user_id: string | null;
  reviewed_at: string | null;
  decision_reason: string | null;
  submitter_response: string | null;
  change_proposal_id: string | null;
  change_proposal_status: string | null;
  total_count: string | number;
}

interface FeedbackReviewAuditRow extends QueryResultRow {
  id: string | null;
  action: string;
  actor_user_id: string | null;
  created_at: string;
  payload: Record<string, unknown> | string;
}

const FEEDBACK_REVIEW_STATUSES = [
  'ACKNOWLEDGED',
  'IN_PROGRESS',
  'RESOLVED',
  'DISMISSED',
] as const;

const FEEDBACK_REVIEW_TRANSITIONS: Record<string, readonly string[]> = {
  OPEN: ['ACKNOWLEDGED', 'DISMISSED'],
  ACKNOWLEDGED: ['IN_PROGRESS', 'RESOLVED', 'DISMISSED'],
  IN_PROGRESS: ['RESOLVED', 'DISMISSED'],
  RESOLVED: [],
  DISMISSED: [],
};

@Injectable()
export class CbbChangeService {
  constructor(
    private readonly database:
      DatabaseService,

    private readonly auditService:
      AuditService,

    private readonly evidenceAdmissibilityService:
      CbbEvidenceAdmissibilityService,

    private readonly cbbGovernanceService:
      CbbGovernanceService,
  ) {}

  // ============================================================
  // CREATE CHANGE PROPOSAL
  // ============================================================

  async createChangeProposal(
    tenantId: string,
    factoryId: string,
    actorUserId: string,
    input: {
      targetType:
        BusinessChangeTargetType;

      targetId:
        | string
        | null;

      proposalType: string;

      proposedState:
        | BusinessChangeState
        | null;

      proposedPayload:
        Record<string, unknown>;

      reason:
        | string
        | null;

      sourceFeedbackId?: string | null;
      supersedesProposalId?: string | null;
    },
  ) {
    this.validateScope(
      tenantId,
      factoryId,
    );

    this.validateUuid(
      actorUserId,
      'actorUserId',
    );

    const sourceFeedbackId = input.sourceFeedbackId
      ? input.sourceFeedbackId.toLowerCase()
      : null;
    if (sourceFeedbackId) this.validateUuid(sourceFeedbackId, 'sourceFeedbackId');
    const supersedesProposalId = input.supersedesProposalId
      ? input.supersedesProposalId.toLowerCase()
      : null;
    if (supersedesProposalId) this.validateUuid(supersedesProposalId, 'supersedesProposalId');
    if (supersedesProposalId && !sourceFeedbackId) {
      throw new BadRequestException('A replacement proposal must retain its originating feedback link');
    }

    const normalized =
      this.normalizeCreateInput(
        input,
      );
    if (sourceFeedbackId && (!normalized.reason || normalized.reason.length < 10)) {
      throw new BadRequestException('A feedback-linked proposal reason must contain at least 10 characters');
    }

    let created: ChangeProposalRow;
    try {
      created =
      await this.database.transaction<
        ChangeProposalRow
      >(
        async (
          client: PoolClient,
        ) => {
          const blueprintResult =
            await client.query<BlueprintScopeRow>(
              `
              SELECT
                b.id::text AS id,

                b.current_version_id::text
                  AS current_version_id

              FROM business_blueprints b

              WHERE
                b.tenant_id = $1

                AND b.factory_id = $2

                AND b.status = 'ACTIVE'

              LIMIT 1
              FOR SHARE
              `,
              [
                tenantId,
                factoryId,
              ],
            );

          const blueprint =
            blueprintResult.rows[0];

          if (!blueprint) {
            throw new NotFoundException(
              'Business blueprint not found for this factory',
            );
          }

          if (
            !blueprint.current_version_id
          ) {
            throw new ConflictException(
              'Business blueprint has no current version',
            );
          }

          if (sourceFeedbackId) {
            await client.query(
              'SELECT pg_advisory_xact_lock(hashtextextended($1,252))',
              [tenantId + ':' + factoryId + ':' + sourceFeedbackId],
            );
            const sourceResult = await client.query<{
              subject_type: string;
              subject_id: string;
              created_by: string | null;
              review_status: string;
            }>(
              `SELECT f.subject_type,
                      f.subject_id::text AS subject_id,
                      f.created_by::text AS created_by,
                      COALESCE(review.action, 'OPEN') AS review_status
                 FROM business_feedback f
                 LEFT JOIN LATERAL (
                   SELECT e.action
                   FROM audit_events e
                   WHERE e.tenant_id=f.tenant_id
                     AND e.factory_id=f.factory_id
                     AND e.event_type='BUSINESS_MODEL_FEEDBACK'
                     AND e.resource_type='BUSINESS_FEEDBACK'
                     AND e.resource_id=f.id
                     AND e.action=ANY($4::text[])
                   ORDER BY COALESCE(NULLIF(e.payload->>'reviewVersion','')::integer,0) DESC,
                            e.created_at DESC,e.id DESC
                   LIMIT 1
                 ) review ON TRUE
                 WHERE f.tenant_id=$1 AND f.factory_id=$2 AND f.id=$3
`,
              [tenantId, factoryId, sourceFeedbackId, FEEDBACK_REVIEW_STATUSES],
            );
            const source = sourceResult.rows[0];
            if (!source) throw new NotFoundException('Business feedback was not found in this factory');
            if (source.created_by && source.created_by.toLowerCase() === actorUserId.toLowerCase()) {
              throw new ConflictException('A feedback submitter cannot create a change proposal from their own submission');
            }
            if (!['ACKNOWLEDGED', 'IN_PROGRESS'].includes(source.review_status)) {
              throw new ConflictException('Feedback must be ACKNOWLEDGED or IN_PROGRESS before it can create a change proposal');
            }
            if (source.subject_type !== normalized.targetType || source.subject_id !== normalized.targetId) {
              throw new ConflictException('Change proposal target must match the source feedback subject');
            }
            const linked = await client.query<{
              id: string; status: string; blueprint_id: string; target_type: string;
              target_id: string | null; promoted_version_id: string | null; promoted_at: string | null;
            }>(
              `SELECT id::text AS id,status,blueprint_id::text AS blueprint_id,target_type,
                      target_id::text AS target_id,promoted_version_id::text AS promoted_version_id,
                      promoted_at::text AS promoted_at
                 FROM business_change_proposals cp
                WHERE cp.tenant_id=$1 AND cp.factory_id=$2 AND cp.source_feedback_id=$3
                  AND NOT EXISTS (
                    SELECT 1 FROM business_change_proposals successor
                    WHERE successor.tenant_id=cp.tenant_id AND successor.factory_id=cp.factory_id
                      AND successor.supersedes_proposal_id=cp.id
                  )
                ORDER BY cp.requested_at DESC,cp.id DESC
                LIMIT 1 FOR UPDATE`,
              [tenantId, factoryId, sourceFeedbackId],
            );
            const predecessor = linked.rows[0];
            if (!predecessor && supersedesProposalId) {
              throw new ConflictException('A replacement proposal cannot reference a predecessor outside this feedback lineage');
            }
            if (predecessor && (!supersedesProposalId
              || predecessor.id !== supersedesProposalId
              || predecessor.status !== 'CANCELLED'
              || predecessor.promoted_version_id !== null
              || predecessor.promoted_at !== null
              || predecessor.blueprint_id !== blueprint.id
              || predecessor.target_type !== normalized.targetType
              || predecessor.target_id !== normalized.targetId)) {
              throw new ConflictException('Only the latest cancelled, unpromoted proposal for the same feedback target can be explicitly replaced');
            }

            if (!normalized.targetId) {
              throw new ConflictException('A feedback-linked proposal requires a fixed graph target');
            }

            // Serialize against target ACL grant/revoke and re-check the live grant
            // using this proposal transaction; controller preflight alone can race.
            await this.cbbGovernanceService.assertTargetWriteAccessInTransaction(
              client,
              { tenantId, factoryId, userId: actorUserId },
              normalized.targetType,
              normalized.targetId,
            );
          }

          await this.validateTarget(
            client,
            tenantId,
            factoryId,
            blueprint.current_version_id,
            normalized.targetType,
            normalized.targetId,
          );

          const result =
            await client.query<ChangeProposalRow>(
              `
              INSERT INTO business_change_proposals (
                tenant_id,
                factory_id,
                blueprint_id,
                source_version_id,
                target_type,
                target_id,
                proposal_type,
                proposed_state,
                proposed_payload,
                status,
                reason,
                requested_by,
                source_feedback_id,
                supersedes_proposal_id
              )

              VALUES (
                $1,
                $2,
                $3,
                $4,
                $5,
                $6,
                $7,
                $8,
                $9::jsonb,
                'PENDING',
                $10,
                $11,
                $12,
                $13
              )

              RETURNING
                id::text AS id,

                tenant_id::text
                  AS tenant_id,

                factory_id::text
                  AS factory_id,

                source_feedback_id::text
                  AS source_feedback_id,

                supersedes_proposal_id::text AS supersedes_proposal_id,

                blueprint_id::text
                  AS blueprint_id,

                source_version_id::text
                  AS source_version_id,

                promoted_version_id::text
                  AS promoted_version_id,

                promoted_at::text
                  AS promoted_at,

                target_type,

                target_id::text
                  AS target_id,

                proposal_type,

                proposed_state,

                proposed_payload,

                status,

                reason,

                requested_by::text
                  AS requested_by,

                decided_by::text
                  AS decided_by,

                requested_at::text
                  AS requested_at,

                decided_at::text
                  AS decided_at,

                decision_reason
              `,
              [
                tenantId,
                factoryId,
                blueprint.id,
                blueprint.current_version_id,
                normalized.targetType,
                normalized.targetId,
                normalized.proposalType,
                normalized.proposedState,
                JSON.stringify(
                  normalized.proposedPayload,
                ),
                normalized.reason,
                actorUserId,
                sourceFeedbackId,
                supersedesProposalId,
              ],
            );

          const row =
            result.rows[0];

          if (!row) {
            throw new Error(
              'BUSINESS_CHANGE_PROPOSAL_INSERT_FAILED',
            );
          }

          return row;
        },
        {
          tenantId,
          userId:
            actorUserId,
        },
      );
    } catch (error) {
      const dbError = error as { code?: string; constraint?: string; message?: string };
      const message = dbError.message ?? '';
      if (sourceFeedbackId && (
        (dbError.code === '23505' && ['uq_business_change_proposals_source_feedback','uq_business_change_proposals_supersedes_proposal'].includes(dbError.constraint ?? ''))
        || (dbError.code === '23514' && message.includes('CBB_FEEDBACK_CHANGE_PROPOSAL_'))
        || (dbError.code === '42501' && message.includes('CBB_FEEDBACK_CHANGE_PROPOSAL_'))
      )) {
        throw new ConflictException('The feedback is no longer eligible for this proposal or its replacement lineage has changed');
      }
      throw error;
    }

    await this.recordAuditSafely({
      tenantId,
      factoryId: created.factory_id,
      actorUserId,
      eventType:
        'BUSINESS_MODEL_CHANGE',
      action:
        supersedesProposalId ? 'CREATE_REPLACEMENT_PROPOSAL' : 'CREATE_PROPOSAL',
      resourceType:
        'BUSINESS_CHANGE_PROPOSAL',
      resourceId:
        created.id,
      payload: {
        factoryId:
          created.factory_id,

        blueprintId:
          created.blueprint_id,

        sourceVersionId:
          created.source_version_id,

        targetType:
          created.target_type,

        targetId:
          created.target_id,

        proposalType:
          created.proposal_type,

        proposedState:
          created.proposed_state,

        status:
          created.status,

        reason:
          created.reason,

        sourceFeedbackId,

        supersedesProposalId,

        result:
          supersedesProposalId ? 'REPLACEMENT_CREATED' : 'CREATED',
      },
    });

    return this.mapChangeProposal(
      created,
    );
  }

  // ============================================================
  // LIST CHANGE PROPOSALS
  // ============================================================

  async listChangeProposals(
    tenantId: string,
    factoryId: string,
    options: {
      status?:
        BusinessChangeStatus;

      targetType?:
        BusinessChangeTargetType;

      limit?:
        number;

      offset?:
        number;
    } = {},
  ) {
    this.validateScope(
      tenantId,
      factoryId,
    );

    const limit =
      this.normalizeLimit(
        options.limit,
      );

    const offset =
      this.normalizeOffset(
        options.offset,
      );

    const values: unknown[] = [
      tenantId,
      factoryId,
    ];

    const conditions = [
      'cp.tenant_id = $1',
      'cp.factory_id = $2',
    ];

    if (
      options.status !==
      undefined
    ) {
      const status =
        this.normalizeStatus(
          options.status,
        );

      values.push(
        status,
      );

      conditions.push(
        `cp.status = $${values.length}`,
      );
    }

    if (
      options.targetType !==
      undefined
    ) {
      const targetType =
        this.normalizeTargetType(
          options.targetType,
        );

      values.push(
        targetType,
      );

      conditions.push(
        `cp.target_type = $${values.length}`,
      );
    }

    const limitParameter =
      values.length + 1;

    const offsetParameter =
      values.length + 2;

    values.push(
      limit,
      offset,
    );

    const result =
      await this.database.query<ChangeProposalRow>(
        `
        SELECT
          cp.id::text AS id,

          cp.tenant_id::text
            AS tenant_id,

          cp.factory_id::text
            AS factory_id,

          cp.source_feedback_id::text
            AS source_feedback_id,

          cp.supersedes_proposal_id::text AS supersedes_proposal_id,

          cp.source_feedback_erased_at::text AS source_feedback_erased_at,

          cp.blueprint_id::text
            AS blueprint_id,

          cp.source_version_id::text
            AS source_version_id,

          cp.promoted_version_id::text
            AS promoted_version_id,

          cp.promoted_at::text
            AS promoted_at,

          cp.target_type,

          cp.target_id::text
            AS target_id,

          cp.proposal_type,

          cp.proposed_state,

          cp.proposed_payload,

          cp.status,

          cp.reason,

          cp.requested_by::text
            AS requested_by,

          cp.decided_by::text
            AS decided_by,

          cp.requested_at::text
            AS requested_at,

          cp.decided_at::text
            AS decided_at,

          cp.decision_reason

        FROM business_change_proposals cp

        WHERE
          ${conditions.join(
            '\n          AND ',
          )}

        ORDER BY
          CASE
            WHEN cp.status = 'PENDING'
              THEN 0
            ELSE 1
          END,

          cp.requested_at DESC

        LIMIT $${limitParameter}

        OFFSET $${offsetParameter}
        `,
        values,
        {
          tenantId,
        },
      );

    return {
      items:
        result.rows.map(
          (
            row: ChangeProposalRow,
          ) =>
            this.mapChangeProposal(
              row,
            ),
        ),

      limit,

      offset,

      count:
        result.rows.length,
    };
  }

  // ============================================================
  // APPROVE
  // ============================================================

  async approveChangeProposal(
    tenantId: string,
    factoryId: string,
    actorUserId: string,
    proposalId: string,
    reason?:
      | string
      | null,
  ) {
    return this.decideChangeProposal(
      tenantId,
      factoryId,
      actorUserId,
      proposalId,
      'APPROVED',
      reason,
    );
  }

  // ============================================================
  // REJECT
  // ============================================================

  async rejectChangeProposal(
    tenantId: string,
    factoryId: string,
    actorUserId: string,
    proposalId: string,
    reason:
      | string
      | null,
  ) {
    return this.decideChangeProposal(
      tenantId,
      factoryId,
      actorUserId,
      proposalId,
      'REJECTED',
      reason,
    );
  }

  // ============================================================
  // CANCEL UNPROMOTED CHANGE PROPOSAL
  // ============================================================

  async cancelChangeProposal(
    tenantId: string, factoryId: string, actorUserId: string, proposalId: string,
    expectedStatus: 'PENDING' | 'APPROVED', reason: string,
  ) {
    this.validateScope(tenantId, factoryId);
    this.validateUuid(actorUserId, 'actorUserId');
    this.validateUuid(proposalId, 'proposalId');
    if (!['PENDING', 'APPROVED'].includes(expectedStatus)) {
      throw new BadRequestException('expectedStatus must be PENDING or APPROVED');
    }
    const normalizedReason = typeof reason === 'string' ? reason.trim() : '';
    if (normalizedReason.length < 10 || normalizedReason.length > 2000) {
      throw new BadRequestException('Cancellation reason must contain 10–2000 characters');
    }

    return this.database.transaction(async (client: PoolClient) => {
      const selected = await client.query<ChangeProposalRow>(
        `SELECT id::text AS id,tenant_id::text AS tenant_id,factory_id::text AS factory_id,
           source_feedback_id::text AS source_feedback_id,supersedes_proposal_id::text AS supersedes_proposal_id,
           source_feedback_erased_at::text AS source_feedback_erased_at,
           blueprint_id::text AS blueprint_id,
           source_version_id::text AS source_version_id,promoted_version_id::text AS promoted_version_id,
           promoted_at::text AS promoted_at,target_type,target_id::text AS target_id,proposal_type,
           proposed_state,proposed_payload,status,reason,requested_by::text AS requested_by,
           decided_by::text AS decided_by,requested_at::text AS requested_at,
           decided_at::text AS decided_at,decision_reason
         FROM business_change_proposals
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 FOR UPDATE`,
        [proposalId,tenantId,factoryId],
      );
      const proposal=selected.rows[0];
      if(!proposal) throw new NotFoundException('Business change proposal not found for this factory');
      if(proposal.status!==expectedStatus) throw new ConflictException({
        code:'CBB_CHANGE_PROPOSAL_STATUS_VERSION_CONFLICT',expectedStatus,currentStatus:proposal.status,
      });
      if(!['PENDING','APPROVED'].includes(proposal.status)) {
        throw new ConflictException('Only pending or approved unpromoted proposals can be cancelled');
      }
      if(proposal.promoted_version_id||proposal.promoted_at) {
        throw new ConflictException('A promoted change proposal cannot be cancelled');
      }
      const blueprint=await client.query<{current_version_id:string|null}>(
        `SELECT current_version_id::text AS current_version_id FROM business_blueprints
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND status='ACTIVE' FOR SHARE`,
        [proposal.blueprint_id,tenantId,factoryId],
      );
      const activeVersionId=blueprint.rows[0]?.current_version_id??null;
      const staleAtCancellation=!activeVersionId||activeVersionId!==proposal.source_version_id;
      const updated=await client.query<ChangeProposalRow>(
        `UPDATE business_change_proposals
         SET status='CANCELLED',decided_by=$1,decided_at=clock_timestamp(),decision_reason=$2
         WHERE id=$3 AND tenant_id=$4 AND factory_id=$5 AND status=$6
           AND promoted_version_id IS NULL AND promoted_at IS NULL
         RETURNING id::text AS id,tenant_id::text AS tenant_id,factory_id::text AS factory_id,
           source_feedback_id::text AS source_feedback_id,supersedes_proposal_id::text AS supersedes_proposal_id,
           blueprint_id::text AS blueprint_id,
           source_version_id::text AS source_version_id,promoted_version_id::text AS promoted_version_id,
           promoted_at::text AS promoted_at,target_type,target_id::text AS target_id,proposal_type,
           proposed_state,proposed_payload,status,reason,requested_by::text AS requested_by,
           decided_by::text AS decided_by,requested_at::text AS requested_at,
           decided_at::text AS decided_at,decision_reason`,
        [actorUserId,normalizedReason,proposalId,tenantId,factoryId,expectedStatus],
      );
      const row=updated.rows[0];
      if(!row) throw new ConflictException('Change proposal changed before cancellation could be committed');
      await this.auditService.recordWithClient(client,{
        tenantId,factoryId,actorUserId,eventType:'BUSINESS_MODEL_CHANGE',action:'CANCEL_PROPOSAL',
        resourceType:'BUSINESS_CHANGE_PROPOSAL',resourceId:row.id,dataClass:'INTERNAL',
        payload:{
          blueprintId:row.blueprint_id,sourceVersionId:row.source_version_id,
          sourceFeedbackId:row.source_feedback_id,targetType:row.target_type,targetId:row.target_id,
          previousStatus:expectedStatus,status:'CANCELLED',staleAtCancellation,
          decisionReason:normalizedReason,promotedVersionId:null,
        },
      });
      return {...this.mapChangeProposal(row),staleAtCancellation};
    },{tenantId,userId:actorUserId});
  }

  // ============================================================
  // FEEDBACK
  // ============================================================

  async getFeedbackProposalTarget(
    tenantId: string,
    factoryId: string,
    actorUserId: string,
    feedbackIdValue: string,
  ): Promise<{ feedbackId: string; targetType: BusinessChangeTargetType; targetId: string; supersedesProposalId?: string }> {
    this.validateScope(tenantId, factoryId);
    this.validateUuid(actorUserId, 'actorUserId');
    this.validateUuid(feedbackIdValue, 'feedbackId');

    const result = await this.database.query<{
      subject_type: string;
      subject_id: string;
      created_by: string | null;
      review_status: string;
      linked_proposal_id: string | null;
      linked_proposal_status: string | null;
      linked_promoted_version_id: string | null;
      linked_promoted_at: string | null;
    }>(
      `SELECT f.subject_type,
              f.subject_id::text AS subject_id,
              f.created_by::text AS created_by,
              COALESCE(review.action, 'OPEN') AS review_status,
              linked.id::text AS linked_proposal_id,
              linked.status AS linked_proposal_status,
              linked.promoted_version_id::text AS linked_promoted_version_id,
              linked.promoted_at::text AS linked_promoted_at
         FROM business_feedback f
         LEFT JOIN LATERAL (
           SELECT e.action
           FROM audit_events e
           WHERE e.tenant_id=f.tenant_id
             AND e.factory_id=f.factory_id
             AND e.event_type='BUSINESS_MODEL_FEEDBACK'
             AND e.resource_type='BUSINESS_FEEDBACK'
             AND e.resource_id=f.id
             AND e.action=ANY($4::text[])
           ORDER BY COALESCE(NULLIF(e.payload->>'reviewVersion','')::integer,0) DESC,
                    e.created_at DESC,e.id DESC
           LIMIT 1
         ) review ON TRUE
         LEFT JOIN LATERAL (
           SELECT cp.id,cp.status,cp.promoted_version_id,cp.promoted_at
           FROM business_change_proposals cp
           WHERE cp.tenant_id=f.tenant_id
             AND cp.factory_id=f.factory_id
             AND cp.source_feedback_id=f.id
           AND NOT EXISTS (
             SELECT 1 FROM business_change_proposals successor
             WHERE successor.tenant_id=cp.tenant_id AND successor.factory_id=cp.factory_id
               AND successor.supersedes_proposal_id=cp.id
           )
           ORDER BY cp.requested_at DESC,cp.id DESC
           LIMIT 1
         ) linked ON TRUE
         WHERE f.tenant_id=$1 AND f.factory_id=$2 AND f.id=$3`,
      [tenantId, factoryId, feedbackIdValue, FEEDBACK_REVIEW_STATUSES],
      { tenantId, userId: actorUserId },
    );

    const source = result.rows[0];
    if (!source) throw new NotFoundException('Business feedback was not found in this factory');
    if (source.created_by && source.created_by.toLowerCase() === actorUserId.toLowerCase()) {
      throw new ConflictException('A feedback submitter cannot create a change proposal from their own submission');
    }
    if (!['ACKNOWLEDGED', 'IN_PROGRESS'].includes(source.review_status)) {
      throw new ConflictException('Feedback must be ACKNOWLEDGED or IN_PROGRESS before it can create a change proposal');
    }
    if (source.linked_proposal_id && (source.linked_proposal_status !== 'CANCELLED'
      || source.linked_promoted_version_id || source.linked_promoted_at)) {
      throw new ConflictException('Only a cancelled, unpromoted proposal can be replaced from this feedback');
    }
    const allowedTargets: readonly string[] = [
      'BLUEPRINT', 'ENTITY', 'RELATION', 'PROCESS', 'PROCESS_STEP', 'RULE', 'TERM', 'EXCEPTION',
    ];
    if (!allowedTargets.includes(source.subject_type)) {
      throw new ConflictException('Only feedback about a CBB graph target can create a change proposal');
    }

    return {
      feedbackId: feedbackIdValue.toLowerCase(),
      targetType: source.subject_type as BusinessChangeTargetType,
      targetId: source.subject_id,
      ...(source.linked_proposal_id ? { supersedesProposalId: source.linked_proposal_id } : {}),
    };
  }

  async listOwnFeedback(
    tenantId: string,
    factoryId: string,
    actorUserId: string,
    options: {
      subjectType?: string;
      feedbackType?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    this.validateScope(tenantId, factoryId);
    this.validateUuid(actorUserId, 'actorUserId');

    const subjectType = options.subjectType === undefined
      ? null
      : this.normalizeSubjectType(options.subjectType);
    const feedbackType = options.feedbackType === undefined
      ? null
      : this.normalizeRequiredString(options.feedbackType, 'feedbackType', 100);
    const limit = this.normalizeLimit(options.limit);
    const offset = this.normalizeOffset(options.offset);

    if (offset > 100000) {
      throw new BadRequestException('Feedback history offset must not exceed 100000');
    }

    const result = await this.database.query<OwnFeedbackHistoryRow>(
      `
      WITH scoped AS MATERIALIZED (
        SELECT
          f.id,
          f.subject_type,
          f.subject_id,
          f.feedback_type,
          f.payload_json,
          f.created_at,
          linked_proposal.id AS change_proposal_id,
          linked_proposal.status AS change_proposal_status,
          COALESCE(review.action, 'OPEN') AS review_status,
          COALESCE(NULLIF(review.payload->>'reviewVersion', '')::integer, 0) AS review_version,
          response.submitter_response
        FROM business_feedback f
        LEFT JOIN LATERAL (
          SELECT cp.id::text AS id, cp.status
          FROM business_change_proposals cp
          WHERE cp.tenant_id=f.tenant_id
            AND cp.factory_id=f.factory_id
            AND cp.source_feedback_id=f.id
          AND NOT EXISTS (
            SELECT 1 FROM business_change_proposals successor
            WHERE successor.tenant_id=cp.tenant_id AND successor.factory_id=cp.factory_id
              AND successor.supersedes_proposal_id=cp.id
          )
          ORDER BY cp.requested_at DESC,cp.id DESC
          LIMIT 1
        ) linked_proposal ON TRUE
        LEFT JOIN LATERAL (
          SELECT e.action, e.payload
          FROM audit_events e
          WHERE e.tenant_id = f.tenant_id
            AND e.factory_id = f.factory_id
            AND e.event_type = 'BUSINESS_MODEL_FEEDBACK'
            AND e.resource_type = 'BUSINESS_FEEDBACK'
            AND e.resource_id = f.id
            AND e.action = ANY($8::text[])
          ORDER BY (e.payload->>'reviewVersion')::integer DESC, e.created_at DESC, e.id DESC
          LIMIT 1
        ) review ON TRUE
        LEFT JOIN LATERAL (
          SELECT e.payload->>'submitterResponse' AS submitter_response
          FROM audit_events e
          WHERE e.tenant_id = f.tenant_id
            AND e.factory_id = f.factory_id
            AND e.event_type = 'BUSINESS_MODEL_FEEDBACK'
            AND e.resource_type = 'BUSINESS_FEEDBACK'
            AND e.resource_id = f.id
            AND e.action = ANY($8::text[])
            AND NULLIF(e.payload->>'submitterResponse', '') IS NOT NULL
          ORDER BY (e.payload->>'reviewVersion')::integer DESC, e.created_at DESC, e.id DESC
          LIMIT 1
        ) response ON TRUE
        WHERE f.tenant_id = $1
          AND f.factory_id = $2
          AND f.created_by = $3
          AND ($4::varchar IS NULL OR f.subject_type = $4)
          AND ($5::varchar IS NULL OR f.feedback_type = $5)
      ),
      page AS (
        SELECT *
        FROM scoped
        ORDER BY created_at DESC, id DESC
        LIMIT $6
        OFFSET $7
      ),
      totals AS (
        SELECT COUNT(*)::bigint AS total_count
        FROM scoped
      )
      SELECT
        page.id::text AS id,
        page.subject_type,
        page.subject_id::text AS subject_id,
        page.feedback_type,
        page.payload_json,
        page.created_at::text AS created_at,
        page.change_proposal_id,
        page.change_proposal_status,
        page.review_status,
        page.review_version,
        page.submitter_response,
        totals.total_count::text AS total_count
      FROM totals
      LEFT JOIN page ON TRUE
      ORDER BY page.created_at DESC NULLS LAST, page.id DESC NULLS LAST
      `,
      [tenantId, factoryId, actorUserId, subjectType, feedbackType, limit, offset, FEEDBACK_REVIEW_STATUSES],
      { tenantId, userId: actorUserId },
    );

    const total = Number(result.rows[0]?.total_count ?? 0);
    const items = result.rows
      .filter((row) => row.id !== null)
      .map((row) => ({
        id: row.id as string,
        subjectType: row.subject_type as string,
        subjectId: row.subject_id as string,
        feedbackType: row.feedback_type as string,
        payload: row.payload_json ?? {},
        createdAt: row.created_at as string,
        reviewStatus: row.review_status ?? 'OPEN',
        reviewVersion: Number(row.review_version ?? 0),
        submitterResponse: row.submitter_response ?? null,
        changeProposalId: row.change_proposal_id ?? null,
        changeProposalStatus: row.change_proposal_status ?? null,
      }));

    return {
      items,
      total,
      limit,
      offset,
      hasMore: offset + items.length < total,
    };
  }

  async listFeedbackReviewInbox(
    tenantId: string,
    factoryId: string,
    actorUserId: string,
    options: { status?: string; limit?: number; offset?: number } = {},
  ) {
    this.validateScope(tenantId, factoryId);
    this.validateUuid(actorUserId, 'actorUserId');

    const status = options.status === undefined || options.status === null || options.status === ''
      ? 'OPEN'
      : this.normalizeRequiredString(options.status, 'status', 20).toUpperCase();
    if (status !== null && !['OPEN', ...FEEDBACK_REVIEW_STATUSES].includes(status)) {
      throw new BadRequestException('Feedback review status is invalid');
    }
    const limit = this.normalizeLimit(options.limit);
    const offset = this.normalizeOffset(options.offset);
    if (offset > 100000) {
      throw new BadRequestException('Feedback review inbox offset must not exceed 100000');
    }

    const result = await this.database.query<FeedbackReviewInboxRow>(
      `
      WITH scoped AS MATERIALIZED (
        SELECT
          f.id,
          f.subject_type,
          f.subject_id,
          f.feedback_type,
          f.payload_json,
          f.created_by::text AS created_by,
          f.created_at,
          linked_proposal.id AS change_proposal_id,
          linked_proposal.status AS change_proposal_status,
          COALESCE(review.action, 'OPEN') AS review_status,
          COALESCE(NULLIF(review.payload->>'reviewVersion', '')::integer, 0) AS review_version,
          review.actor_user_id::text AS reviewer_user_id,
          review.created_at::text AS reviewed_at,
          review.payload->>'decisionReason' AS decision_reason,
          response.submitter_response
        FROM business_feedback f
        LEFT JOIN LATERAL (
          SELECT cp.id::text AS id, cp.status
          FROM business_change_proposals cp
          WHERE cp.tenant_id=f.tenant_id
            AND cp.factory_id=f.factory_id
            AND cp.source_feedback_id=f.id
          AND NOT EXISTS (
            SELECT 1 FROM business_change_proposals successor
            WHERE successor.tenant_id=cp.tenant_id AND successor.factory_id=cp.factory_id
              AND successor.supersedes_proposal_id=cp.id
          )
          ORDER BY cp.requested_at DESC,cp.id DESC
          LIMIT 1
        ) linked_proposal ON TRUE
        LEFT JOIN LATERAL (
          SELECT e.action, e.actor_user_id, e.created_at, e.payload
          FROM audit_events e
          WHERE e.tenant_id = f.tenant_id
            AND e.factory_id = f.factory_id
            AND e.event_type = 'BUSINESS_MODEL_FEEDBACK'
            AND e.resource_type = 'BUSINESS_FEEDBACK'
            AND e.resource_id = f.id
            AND e.action = ANY($4::text[])
          ORDER BY e.created_at DESC, e.id DESC
          LIMIT 1
        ) review ON TRUE
        LEFT JOIN LATERAL (
          SELECT e.payload->>'submitterResponse' AS submitter_response
          FROM audit_events e
          WHERE e.tenant_id = f.tenant_id
            AND e.factory_id = f.factory_id
            AND e.event_type = 'BUSINESS_MODEL_FEEDBACK'
            AND e.resource_type = 'BUSINESS_FEEDBACK'
            AND e.resource_id = f.id
            AND e.action = ANY($4::text[])
            AND NULLIF(e.payload->>'submitterResponse', '') IS NOT NULL
          ORDER BY e.created_at DESC, e.id DESC
          LIMIT 1
        ) response ON TRUE
        WHERE f.tenant_id = $1
          AND f.factory_id = $2
          AND (f.created_by IS NULL OR f.created_by <> $7::uuid)
          AND ($3::varchar IS NULL OR COALESCE(review.action, 'OPEN') = $3)
      ),
      page AS (
        SELECT * FROM scoped
        ORDER BY created_at DESC, id DESC
        LIMIT $5 OFFSET $6
      ),
      totals AS (
        SELECT COUNT(*)::bigint AS total_count FROM scoped
      )
      SELECT
        page.id::text AS id,
        page.subject_type,
        page.subject_id::text AS subject_id,
        page.feedback_type,
        page.payload_json,
        page.created_by,
        page.created_at::text AS created_at,
        page.review_status,
        page.review_version,
        page.reviewer_user_id,
        page.reviewed_at,
        page.decision_reason,
        page.submitter_response,
        page.change_proposal_id,
        page.change_proposal_status,
        totals.total_count::text AS total_count
      FROM totals
      LEFT JOIN page ON TRUE
      ORDER BY page.created_at DESC NULLS LAST, page.id DESC NULLS LAST
      `,
      [tenantId, factoryId, status, FEEDBACK_REVIEW_STATUSES, limit, offset, actorUserId],
      { tenantId, userId: actorUserId },
    );

    const total = Number(result.rows[0]?.total_count ?? 0);
    const items = result.rows
      .filter((row) => row.id !== null)
      .map((row) => ({
        id: row.id as string,
        subjectType: row.subject_type as string,
        subjectId: row.subject_id as string,
        feedbackType: row.feedback_type as string,
        payload: row.payload_json ?? {},
        submitterUserId: row.created_by,
        createdAt: row.created_at as string,
        reviewStatus: row.review_status ?? 'OPEN',
        reviewVersion: Number(row.review_version ?? 0),
        reviewerUserId: row.reviewer_user_id,
        reviewedAt: row.reviewed_at,
        decisionReason: row.decision_reason,
        submitterResponse: row.submitter_response,
        changeProposalId: row.change_proposal_id,
        changeProposalStatus: row.change_proposal_status,
      }));

    return {
      items,
      total,
      limit,
      offset,
      hasMore: offset + items.length < total,
    };
  }

  async listFeedbackReviewHistory(
    tenantId: string,
    factoryId: string,
    actorUserId: string,
    feedbackIdValue: string,
    options: { limit?: number; offset?: number } = {},
  ) {
    this.validateScope(tenantId, factoryId);
    this.validateUuid(actorUserId, 'actorUserId');
    this.validateUuid(feedbackIdValue, 'feedbackId');

    const limit = this.normalizeLimit(options.limit);
    const offset = this.normalizeOffset(options.offset);
    if (offset > 100000) {
      throw new BadRequestException('Feedback review history offset must not exceed 100000');
    }

    const feedback = await this.database.query<{ id: string }>(
      'SELECT id::text AS id FROM business_feedback WHERE tenant_id=$1 AND factory_id=$2 AND id=$3 LIMIT 1',
      [tenantId, factoryId, feedbackIdValue],
      { tenantId, userId: actorUserId },
    );
    if (!feedback.rows[0]) throw new NotFoundException('Business feedback was not found in this factory');

    const result = await this.database.query<FeedbackReviewAuditRow & { total_count: string | number }>(
      `
      WITH scoped AS MATERIALIZED (
        SELECT
          e.id::text AS id,
          e.action,
          e.actor_user_id::text AS actor_user_id,
          e.created_at::text AS created_at,
          e.payload,
          e.created_at AS sort_created_at
        FROM audit_events e
        WHERE e.tenant_id=$1
          AND e.factory_id=$2
          AND e.event_type='BUSINESS_MODEL_FEEDBACK'
          AND e.resource_type='BUSINESS_FEEDBACK'
          AND e.resource_id=$3::uuid
          AND e.action=ANY($4::text[])
      ),
      page AS (
        SELECT * FROM scoped ORDER BY (payload->>'reviewVersion')::integer ASC, sort_created_at ASC, id ASC LIMIT $5 OFFSET $6
      ),
      totals AS (SELECT COUNT(*)::bigint AS total_count FROM scoped)
      SELECT page.id,page.action,page.actor_user_id,page.created_at,page.payload,
        totals.total_count::text AS total_count
      FROM totals LEFT JOIN page ON TRUE
      ORDER BY (page.payload->>'reviewVersion')::integer ASC NULLS LAST, page.sort_created_at ASC NULLS LAST, page.id ASC NULLS LAST
      `,
      [tenantId, factoryId, feedbackIdValue, FEEDBACK_REVIEW_STATUSES, limit, offset],
      { tenantId, userId: actorUserId },
    );

    const total = Number(result.rows[0]?.total_count ?? 0);
    const items = result.rows.filter((row) => row.id !== null).map((row) => {
      const payload = typeof row.payload === 'string'
        ? (() => { try { return JSON.parse(row.payload) as Record<string, unknown>; } catch { return {}; } })()
        : row.payload ?? {};
      return {
        id: row.id,
        reviewStatus: row.action,
        reviewVersion: Number(payload.reviewVersion ?? 0),
        reviewerUserId: row.actor_user_id,
        decisionReason: String(payload.decisionReason ?? ''),
        submitterResponse: payload.submitterResponse ? String(payload.submitterResponse) : null,
        reviewedAt: row.created_at,
      };
    });

    return { items, total, limit, offset, hasMore: offset + items.length < total };
  }

  async decideBusinessFeedbackReview(
    tenantId: string,
    factoryId: string,
    actorUserId: string,
    feedbackIdValue: string,
    input: {
      reviewStatus: string;
      expectedVersion: number;
      decisionReason: string;
      submitterResponse?: string;
    },
  ) {
    this.validateScope(tenantId, factoryId);
    this.validateUuid(actorUserId, 'actorUserId');
    this.validateUuid(feedbackIdValue, 'feedbackId');
    tenantId = tenantId.toLowerCase();
    factoryId = factoryId.toLowerCase();
    actorUserId = actorUserId.toLowerCase();
    feedbackIdValue = feedbackIdValue.toLowerCase();

    const reviewStatus = this.normalizeRequiredString(input?.reviewStatus, 'reviewStatus', 20).toUpperCase();
    if (!(FEEDBACK_REVIEW_STATUSES as readonly string[]).includes(reviewStatus)) {
      throw new BadRequestException('Feedback review status is invalid');
    }
    const expectedVersion = input?.expectedVersion;
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0 || expectedVersion > 2147483646) {
      throw new BadRequestException('expectedVersion must be an integer between 0 and 2147483646');
    }
    const decisionReason = this.normalizeRequiredString(input?.decisionReason, 'decisionReason', 2000);
    if (decisionReason.length < 10) {
      throw new BadRequestException('decisionReason must contain at least 10 characters');
    }
    const submitterResponse = input?.submitterResponse === undefined || input?.submitterResponse === null
      ? null
      : this.normalizeRequiredString(input.submitterResponse, 'submitterResponse', 2000);
    if (submitterResponse !== null && submitterResponse.length < 10) {
      throw new BadRequestException('submitterResponse must contain at least 10 characters');
    }
    if (['RESOLVED', 'DISMISSED'].includes(reviewStatus) && submitterResponse === null) {
      throw new BadRequestException('A submitterResponse of at least 10 characters is required to close feedback');
    }

    const idempotencyKey = `feedback-review:${feedbackIdValue}:${actorUserId}:${expectedVersion}:${reviewStatus}`;
    const requestHash = createHash('sha256').update(JSON.stringify({
      tenantId, factoryId, actorUserId, feedbackId: feedbackIdValue,
      reviewStatus, expectedVersion, decisionReason, submitterResponse,
    })).digest('hex');

    const outcome = await this.database.transaction(async (client: PoolClient) => {
      // Use the same tenant/factory/resource advisory lock in the database
      // trigger. SELECT FOR UPDATE would require UPDATE privilege on the
      // append-only business_feedback source row.
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1,252))',
        [tenantId + ':' + factoryId + ':' + feedbackIdValue],
      );
      const feedback = await client.query<FeedbackRow>(
        `SELECT id::text AS id,tenant_id::text AS tenant_id,factory_id::text AS factory_id,
           subject_type,subject_id::text AS subject_id,feedback_type,payload_json,
           created_by::text AS created_by,created_at::text AS created_at
         FROM business_feedback
         WHERE tenant_id=$1 AND factory_id=$2 AND id=$3`,
        [tenantId, factoryId, feedbackIdValue],
      );
      const source = feedback.rows[0];
      if (!source) throw new NotFoundException('Business feedback was not found in this factory');
      if (source.created_by && source.created_by === actorUserId) {
        throw new ConflictException('A feedback submitter cannot review their own submission');
      }

      const replay = await client.query<FeedbackReviewAuditRow>(
        `SELECT id::text AS id,action,actor_user_id::text AS actor_user_id,
           created_at::text AS created_at,payload
         FROM audit_events
         WHERE tenant_id=$1 AND factory_id=$2
           AND event_type='BUSINESS_MODEL_FEEDBACK'
           AND resource_type='BUSINESS_FEEDBACK'
           AND resource_id=$3::uuid
           AND payload->>'idempotencyKey'=$4
         ORDER BY created_at DESC,id DESC
         LIMIT 1`,
        [tenantId, factoryId, feedbackIdValue, idempotencyKey],
      );
      if (replay.rows[0]) {
        const payload = typeof replay.rows[0].payload === 'string'
          ? (() => { try { return JSON.parse(replay.rows[0].payload) as Record<string, unknown>; } catch { return {}; } })()
          : replay.rows[0].payload ?? {};
        if (payload.requestHash !== requestHash) {
          throw new ConflictException('Feedback review idempotency key was reused with a different decision');
        }
        return {
          id: replay.rows[0].id,
          feedbackId: feedbackIdValue,
          reviewStatus: replay.rows[0].action,
          reviewVersion: Number(payload.reviewVersion ?? expectedVersion + 1),
          reviewedAt: replay.rows[0].created_at,
          replayed: true,
        };
      }

      const latest = await client.query<FeedbackReviewAuditRow>(
        `SELECT id::text AS id,action,actor_user_id::text AS actor_user_id,
           created_at::text AS created_at,payload
         FROM audit_events
         WHERE tenant_id=$1 AND factory_id=$2
           AND event_type='BUSINESS_MODEL_FEEDBACK'
           AND resource_type='BUSINESS_FEEDBACK'
           AND resource_id=$3::uuid
           AND action=ANY($4::text[])
         ORDER BY (payload->>'reviewVersion')::integer DESC, created_at DESC,id DESC
         LIMIT 1`,
        [tenantId, factoryId, feedbackIdValue, FEEDBACK_REVIEW_STATUSES],
      );
      const latestPayload = latest.rows[0]
        ? (typeof latest.rows[0].payload === 'string'
          ? (() => { try { return JSON.parse(latest.rows[0].payload) as Record<string, unknown>; } catch { return {}; } })()
          : latest.rows[0].payload ?? {})
        : {};
      const currentVersion = Number(latestPayload.reviewVersion ?? 0);
      const currentStatus = latest.rows[0]?.action ?? 'OPEN';

      if (currentVersion !== expectedVersion) {
        throw new ConflictException('Feedback review version is stale; refresh the inbox and retry');
      }
      if (!(FEEDBACK_REVIEW_TRANSITIONS[currentStatus] ?? []).includes(reviewStatus)) {
        throw new ConflictException(`Feedback review cannot transition from ${currentStatus} to ${reviewStatus}`);
      }

      const eventId = await this.auditService.recordWithClient(client, {
        tenantId,
        factoryId,
        actorUserId,
        eventType: 'BUSINESS_MODEL_FEEDBACK',
        action: reviewStatus,
        resourceType: 'BUSINESS_FEEDBACK',
        resourceId: feedbackIdValue,
        dataClass: 'INTERNAL',
        payload: {
          factoryId,
          subjectType: source.subject_type,
          subjectId: source.subject_id,
          feedbackType: source.feedback_type,
          status: reviewStatus,
          reviewVersion: expectedVersion + 1,
          decisionReason,
          submitterResponse,
          idempotencyKey,
          requestHash,
          result: 'REVIEWED',
        },
      });

      return {
        id: eventId,
        feedbackId: feedbackIdValue,
        reviewStatus,
        reviewVersion: expectedVersion + 1,
        reviewedAt: new Date().toISOString(),
        replayed: false,
      };
    }, { tenantId, userId: actorUserId });

    return outcome;
  }

  async createFeedback(
    tenantId: string,
    factoryId: string,
    actorUserId: string,
    input: {
      subjectType: string;

      subjectId: string;

      feedbackType: string;

      payload:
        Record<string, unknown>;
    },
  ) {
    this.validateScope(
      tenantId,
      factoryId,
    );

    this.validateUuid(
      actorUserId,
      'actorUserId',
    );

    this.validateUuid(
      input.subjectId,
      'subjectId',
    );

    const subjectType =
      this.normalizeSubjectType(
        input.subjectType,
      );

    const feedbackType =
      this.normalizeRequiredString(
        input.feedbackType,
        'feedbackType',
        100,
      );

    const payload =
      this.normalizeObject(
        input.payload,
        'payload',
      );

    const result =
      await this.database.query<FeedbackRow>(
        `
        INSERT INTO business_feedback (
          tenant_id,
          factory_id,
          subject_type,
          subject_id,
          feedback_type,
          payload_json,
          created_by
        )

        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6::jsonb,
          $7
        )

        RETURNING
          id::text AS id,

          tenant_id::text
            AS tenant_id,

          factory_id::text
            AS factory_id,

          subject_type,

          subject_id::text
            AS subject_id,

          feedback_type,

          payload_json,

          created_by::text
            AS created_by,

          created_at::text
            AS created_at
        `,
        [
          tenantId,
          factoryId,
          subjectType,
          input.subjectId,
          feedbackType,
          JSON.stringify(
            payload,
          ),
          actorUserId,
        ],
        {
          tenantId,
          userId:
            actorUserId,
        },
      );

    const row =
      result.rows[0];

    if (!row) {
      throw new Error(
        'BUSINESS_FEEDBACK_INSERT_FAILED',
      );
    }

    await this.recordAuditSafely({
      tenantId,
      factoryId: row.factory_id,
      actorUserId,
      eventType:
        'BUSINESS_MODEL_FEEDBACK',
      action:
        'CREATE',
      resourceType:
        'BUSINESS_FEEDBACK',
      resourceId:
        row.id,
      payload: {
        factoryId:
          row.factory_id,

        subjectType:
          row.subject_type,

        subjectId:
          row.subject_id,

        feedbackType:
          row.feedback_type,

        result:
          'CREATED',
      },
    });

    return {
      id:
        row.id,

      tenantId:
        row.tenant_id,

      factoryId:
        row.factory_id,

      subjectType:
        row.subject_type,

      subjectId:
        row.subject_id,

      feedbackType:
        row.feedback_type,

      payload:
        row.payload_json,

      createdBy:
        row.created_by,

      createdAt:
        row.created_at,
    };
  }

  // ============================================================
  // DECISION CORE
  // ============================================================

  private async decideChangeProposal(
    tenantId: string,
    factoryId: string,
    actorUserId: string,
    proposalId: string,
    status:
      | 'APPROVED'
      | 'REJECTED',
    reason?:
      | string
      | null,
  ) {
    this.validateScope(
      tenantId,
      factoryId,
    );

    this.validateUuid(
      actorUserId,
      'actorUserId',
    );

    this.validateUuid(
      proposalId,
      'proposalId',
    );

    const normalizedReason =
      reason === null ||
      reason === undefined
        ? null
        : reason.trim();

    if (
      normalizedReason &&
      normalizedReason.length >
        2000
    ) {
      throw new BadRequestException(
        'reason must not exceed 2000 characters',
      );
    }

    if (
      status === 'REJECTED' &&
      !normalizedReason
    ) {
      throw new BadRequestException(
        'reason is required when rejecting a change proposal',
      );
    }

    const updateValues = [status,actorUserId,normalizedReason,proposalId,tenantId,factoryId];
    const result = status === 'APPROVED'
      ? await this.database.transaction(
          async (client: PoolClient) => {
            const pendingResult = await client.query<ChangeProposalRow>(
              `SELECT id::text AS id,source_feedback_id::text AS source_feedback_id,
                  supersedes_proposal_id::text AS supersedes_proposal_id,
                  source_feedback_erased_at::text AS source_feedback_erased_at,
                  blueprint_id::text AS blueprint_id,source_version_id::text AS source_version_id,target_type,
                  target_id::text AS target_id,proposed_state,proposed_payload,status
               FROM business_change_proposals
               WHERE id=$1 AND tenant_id=$2 AND factory_id=$3
               FOR UPDATE`,
              [proposalId,tenantId,factoryId],
            );
            const pending = pendingResult.rows[0];
            if (!pending) throw new NotFoundException('Business change proposal not found for this factory');
            if (pending.status !== 'PENDING') {
              throw new ConflictException(`Business change proposal is already ${String(pending.status).toLowerCase()}`);
            }
            if (pending.source_feedback_erased_at) {
              throw new ConflictException(
                'Business change proposal cannot be approved because its originating feedback has been erased',
              );
            }
            const payload = pending.proposed_payload ?? {};
            const requestedState = String(pending.proposed_state ?? payload.state ?? '').trim().toUpperCase();
            const gateScope = {
              tenantId,factoryId,blueprintId:pending.blueprint_id,
              blueprintVersionId:pending.source_version_id ?? '',
              targetType:pending.target_type,targetId:pending.target_id,
            };
            if (pending.target_type !== 'BLUEPRINT' && requestedState === 'VERIFIED') {
              if (!pending.source_version_id) {
                throw new ConflictException('A VERIFIED proposal must reference its exact source blueprint version');
              }
              await this.evidenceAdmissibilityService.assertCurrentAcceptedSupportingEvidence(client,gateScope);
              const blueprintResult = await client.query<{ id: string; current_version_id: string }>(
                `SELECT id::text AS id,current_version_id::text AS current_version_id
                 FROM business_blueprints
                 WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND status='ACTIVE'
                 FOR UPDATE`,
                [pending.blueprint_id,tenantId,factoryId],
              );
              const blueprint = blueprintResult.rows[0];
              if (!blueprint) throw new NotFoundException('Business blueprint not found for this factory');
              if (blueprint.current_version_id !== pending.source_version_id) {
                throw new ConflictException('The VERIFIED change proposal is stale because the factory business model has already advanced');
              }
              await this.evidenceAdmissibilityService.assertNoOpenConflict(client,gateScope);
            }
            return client.query<ChangeProposalRow>(`        UPDATE business_change_proposals
        SET status=$1,decided_by=$2,decided_at=NOW(),decision_reason=$3
        WHERE id=$4 AND tenant_id=$5 AND factory_id=$6 AND status='PENDING'
        RETURNING
          id::text AS id,
          tenant_id::text AS tenant_id,
          factory_id::text AS factory_id,
          source_feedback_id::text AS source_feedback_id,
          supersedes_proposal_id::text AS supersedes_proposal_id,
          source_feedback_erased_at::text AS source_feedback_erased_at,
          blueprint_id::text AS blueprint_id,
          source_version_id::text AS source_version_id,
          promoted_version_id::text AS promoted_version_id,
          promoted_at::text AS promoted_at,
          target_type,
          target_id::text AS target_id,
          proposal_type,
          proposed_state,
          proposed_payload,
          status,
          reason,
          requested_by::text AS requested_by,
          decided_by::text AS decided_by,
          requested_at::text AS requested_at,
          decided_at::text AS decided_at,
          decision_reason`,updateValues);
          },
          { tenantId,userId:actorUserId },
        )
      : await this.database.query<ChangeProposalRow>(
          `        UPDATE business_change_proposals
        SET status=$1,decided_by=$2,decided_at=NOW(),decision_reason=$3
        WHERE id=$4 AND tenant_id=$5 AND factory_id=$6 AND status='PENDING'
        RETURNING
          id::text AS id,
          tenant_id::text AS tenant_id,
          factory_id::text AS factory_id,
          source_feedback_id::text AS source_feedback_id,
          supersedes_proposal_id::text AS supersedes_proposal_id,
          source_feedback_erased_at::text AS source_feedback_erased_at,
          blueprint_id::text AS blueprint_id,
          source_version_id::text AS source_version_id,
          promoted_version_id::text AS promoted_version_id,
          promoted_at::text AS promoted_at,
          target_type,
          target_id::text AS target_id,
          proposal_type,
          proposed_state,
          proposed_payload,
          status,
          reason,
          requested_by::text AS requested_by,
          decided_by::text AS decided_by,
          requested_at::text AS requested_at,
          decided_at::text AS decided_at,
          decision_reason`,
          updateValues,
          { tenantId,userId:actorUserId },
        );

    const row =
      result.rows[0];

    if (!row) {
      const existing =
        await this.getChangeProposalById(
          tenantId,
          factoryId,
          proposalId,
        );

      if (!existing) {
        throw new NotFoundException(
          'Business change proposal not found for this factory',
        );
      }

      throw new ConflictException(
        `Business change proposal is already ${existing.status.toLowerCase()}`,
      );
    }

    /*
     * IMPORTANT:
     *
     * Approval changes workflow state only.
     *
     * Immutable CBB graph/version rows are NOT modified here.
     *
     * A later promotion slice will create a new immutable
     * blueprint version.
     */
    await this.recordAuditSafely({
      tenantId,
      factoryId: row.factory_id,
      actorUserId,
      eventType:
        'BUSINESS_MODEL_CHANGE',
      action:
        status === 'APPROVED'
          ? 'APPROVE_PROPOSAL'
          : 'REJECT_PROPOSAL',
      resourceType:
        'BUSINESS_CHANGE_PROPOSAL',
      resourceId:
        row.id,
      payload: {
        factoryId:
          row.factory_id,

        blueprintId:
          row.blueprint_id,

        sourceVersionId:
          row.source_version_id,

        targetType:
          row.target_type,

        targetId:
          row.target_id,

        proposalType:
          row.proposal_type,

        status:
          row.status,

        requestedBy:
          row.requested_by,

        decidedBy:
          row.decided_by,

        decisionReason:
          row.decision_reason,

        result:
          status,
      },
    });

    return this.mapChangeProposal(
      row,
    );
  }

  // ============================================================
  // TARGET VALIDATION
  // ============================================================

  private async validateTarget(
    client: PoolClient,
    tenantId: string,
    factoryId: string,
    versionId: string,
    targetType:
      BusinessChangeTargetType,
    targetId:
      | string
      | null,
  ): Promise<void> {
    /*
     * NULL target_id is valid for a proposal that creates a new
     * business-model object.
     */
    if (!targetId) {
      return;
    }

    let exists =
      false;

    switch (
      targetType
    ) {
      case 'BLUEPRINT': {
        const result =
          await client.query<{ id: string }>(
            `
            SELECT
              id::text AS id

            FROM business_blueprints

            WHERE
              id = $1

              AND tenant_id = $2

              AND factory_id = $3

            LIMIT 1
            `,
            [
              targetId,
              tenantId,
              factoryId,
            ],
          );

        exists =
          result.rows.length >
          0;

        break;
      }

      case 'ENTITY': {
        const result =
          await client.query<{ id: string }>(
            `
            SELECT
              id::text AS id

            FROM business_entities

            WHERE
              id = $1

              AND tenant_id = $2

              AND factory_id = $3

              AND blueprint_version_id = $4

            LIMIT 1
            `,
            [
              targetId,
              tenantId,
              factoryId,
              versionId,
            ],
          );

        exists =
          result.rows.length >
          0;

        break;
      }

      case 'RELATION': {
        const result =
          await client.query<{ id: string }>(
            `
            SELECT
              id::text AS id

            FROM business_relations

            WHERE
              id = $1

              AND tenant_id = $2

              AND factory_id = $3

              AND blueprint_version_id = $4

            LIMIT 1
            `,
            [
              targetId,
              tenantId,
              factoryId,
              versionId,
            ],
          );

        exists =
          result.rows.length >
          0;

        break;
      }

      case 'PROCESS': {
        const result =
          await client.query<{ id: string }>(
            `
            SELECT
              id::text AS id

            FROM business_processes

            WHERE
              id = $1

              AND tenant_id = $2

              AND factory_id = $3

              AND blueprint_version_id = $4

            LIMIT 1
            `,
            [
              targetId,
              tenantId,
              factoryId,
              versionId,
            ],
          );

        exists =
          result.rows.length >
          0;

        break;
      }

      case 'PROCESS_STEP': {
        const result =
          await client.query<{ id: string }>(
            `
            SELECT
              id::text AS id

            FROM business_process_steps

            WHERE
              id = $1

              AND tenant_id = $2

              AND factory_id = $3

              AND blueprint_version_id = $4

            LIMIT 1
            `,
            [
              targetId,
              tenantId,
              factoryId,
              versionId,
            ],
          );

        exists =
          result.rows.length >
          0;

        break;
      }

      case 'RULE': {
        const result =
          await client.query<{ id: string }>(
            `
            SELECT
              id::text AS id

            FROM business_rules

            WHERE
              id = $1

              AND tenant_id = $2

              AND factory_id = $3

              AND blueprint_version_id = $4

            LIMIT 1
            `,
            [
              targetId,
              tenantId,
              factoryId,
              versionId,
            ],
          );

        exists =
          result.rows.length >
          0;

        break;
      }

      case 'TERM': {
        const result =
          await client.query<{ id: string }>(
            `
            SELECT
              id::text AS id

            FROM business_terms

            WHERE
              id = $1

              AND tenant_id = $2

              AND factory_id = $3

              AND blueprint_version_id = $4

            LIMIT 1
            `,
            [
              targetId,
              tenantId,
              factoryId,
              versionId,
            ],
          );

        exists =
          result.rows.length >
          0;

        break;
      }

      case 'EXCEPTION': {
        const result =
          await client.query<{ id: string }>(
            `
            SELECT
              id::text AS id

            FROM business_exceptions

            WHERE
              id = $1

              AND tenant_id = $2

              AND factory_id = $3

              AND blueprint_version_id = $4

            LIMIT 1
            `,
            [
              targetId,
              tenantId,
              factoryId,
              versionId,
            ],
          );

        exists =
          result.rows.length >
          0;

        break;
      }
    }

    if (!exists) {
      throw new NotFoundException(
        `${targetType} target was not found in the current factory business model`,
      );
    }
  }

  // ============================================================
  // SINGLE LOOKUP
  // ============================================================

  private async getChangeProposalById(
    tenantId: string,
    factoryId: string,
    proposalId: string,
  ) {
    const result =
      await this.database.query<ChangeProposalRow>(
        `
        SELECT
          cp.id::text AS id,

          cp.tenant_id::text
            AS tenant_id,

          cp.factory_id::text
            AS factory_id,

          cp.source_feedback_id::text
            AS source_feedback_id,

          cp.supersedes_proposal_id::text AS supersedes_proposal_id,

          cp.source_feedback_erased_at::text AS source_feedback_erased_at,

          cp.blueprint_id::text
            AS blueprint_id,

          cp.source_version_id::text
            AS source_version_id,

          cp.promoted_version_id::text
            AS promoted_version_id,

          cp.promoted_at::text
            AS promoted_at,

          cp.target_type,

          cp.target_id::text
            AS target_id,

          cp.proposal_type,

          cp.proposed_state,

          cp.proposed_payload,

          cp.status,

          cp.reason,

          cp.requested_by::text
            AS requested_by,

          cp.decided_by::text
            AS decided_by,

          cp.requested_at::text
            AS requested_at,

          cp.decided_at::text
            AS decided_at,

          cp.decision_reason

        FROM business_change_proposals cp

        WHERE
          cp.id = $1

          AND cp.tenant_id = $2

          AND cp.factory_id = $3

        LIMIT 1
        `,
        [
          proposalId,
          tenantId,
          factoryId,
        ],
        {
          tenantId,
        },
      );

    const row =
      result.rows[0];

    return row
      ? this.mapChangeProposal(
          row,
        )
      : null;
  }

  // ============================================================
  // MAPPER
  // ============================================================

  private mapChangeProposal(
    row: ChangeProposalRow,
  ) {
    return {
      id:
        row.id,

      tenantId:
        row.tenant_id,

      factoryId:
        row.factory_id,

      sourceFeedbackId:
        row.source_feedback_id ?? null,

      supersedesProposalId:
        row.supersedes_proposal_id ?? null,

      sourceFeedbackErasedAt:
        row.source_feedback_erased_at ?? null,

      blueprintId:
        row.blueprint_id,

      sourceVersionId:
        row.source_version_id,

      promotedVersionId:
        row.promoted_version_id,

      promotedAt:
        row.promoted_at,

      targetType:
        row.target_type,

      targetId:
        row.target_id,

      proposalType:
        row.proposal_type,

      proposedState:
        row.proposed_state,

      proposedPayload:
        row.proposed_payload,

      status:
        row.status,

      reason:
        row.reason,

      requestedBy:
        row.requested_by,

      decidedBy:
        row.decided_by,

      requestedAt:
        row.requested_at,

      decidedAt:
        row.decided_at,

      decisionReason:
        row.decision_reason,
    };
  }

  // ============================================================
  // NORMALIZE CREATE INPUT
  // ============================================================

  private normalizeCreateInput(
    input: {
      targetType:
        BusinessChangeTargetType;

      targetId:
        | string
        | null;

      proposalType: string;

      proposedState:
        | BusinessChangeState
        | null;

      proposedPayload:
        Record<string, unknown>;

      reason:
        | string
        | null;
    },
  ) {
    const targetType =
      this.normalizeTargetType(
        input.targetType,
      );

    const targetId =
      input.targetId === null ||
      input.targetId === undefined
        ? null
        : input.targetId;

    if (targetId) {
      this.validateUuid(
        targetId,
        'targetId',
      );
    }

    const proposalType =
      this.normalizeRequiredString(
        input.proposalType,
        'proposalType',
        100,
      );

    const proposedState =
      input.proposedState === null ||
      input.proposedState === undefined
        ? null
        : this.normalizeState(
            input.proposedState,
          );

    const proposedPayload =
      this.normalizeObject(
        input.proposedPayload,
        'proposedPayload',
      );

    const reason =
      input.reason === null ||
      input.reason === undefined
        ? null
        : input.reason.trim();

    if (
      reason &&
      reason.length >
        2000
    ) {
      throw new BadRequestException(
        'reason must not exceed 2000 characters',
      );
    }

    return {
      targetType,
      targetId,
      proposalType,
      proposedState,
      proposedPayload,
      reason,
    };
  }

  // ============================================================
  // NORMALIZERS
  // ============================================================

  private normalizeTargetType(
    value: string,
  ): BusinessChangeTargetType {
    const normalized =
      value.trim().toUpperCase();

    const allowed = [
      'BLUEPRINT',
      'ENTITY',
      'RELATION',
      'PROCESS',
      'PROCESS_STEP',
      'RULE',
      'TERM',
      'EXCEPTION',
    ];

    if (
      !allowed.includes(
        normalized,
      )
    ) {
      throw new BadRequestException(
        `Unsupported business change target type: ${value}`,
      );
    }

    return normalized as BusinessChangeTargetType;
  }

  private normalizeSubjectType(
    value: string,
  ): string {
    const normalized =
      value.trim().toUpperCase();

    const allowed = [
      'BLUEPRINT',
      'ENTITY',
      'RELATION',
      'PROCESS',
      'PROCESS_STEP',
      'RULE',
      'TERM',
      'EXCEPTION',
      'CHANGE_PROPOSAL',
      'CONFLICT',
      'EVIDENCE',
    ];

    if (
      !allowed.includes(
        normalized,
      )
    ) {
      throw new BadRequestException(
        `Unsupported business feedback subject type: ${value}`,
      );
    }

    return normalized;
  }

  private normalizeStatus(
    value: string,
  ): BusinessChangeStatus {
    const normalized =
      value.trim().toUpperCase();

    const allowed = [
      'PENDING',
      'APPROVED',
      'REJECTED',
      'CANCELLED',
    ];

    if (
      !allowed.includes(
        normalized,
      )
    ) {
      throw new BadRequestException(
        `Unsupported business change status: ${value}`,
      );
    }

    return normalized as BusinessChangeStatus;
  }

  private normalizeState(
    value: string,
  ): BusinessChangeState {
    const normalized =
      value.trim().toUpperCase();

    const allowed = [
      'VERIFIED',
      'INFERRED',
      'PROPOSED',
      'CONFLICTING',
      'STALE',
    ];

    if (
      !allowed.includes(
        normalized,
      )
    ) {
      throw new BadRequestException(
        `Unsupported business change state: ${value}`,
      );
    }

    return normalized as BusinessChangeState;
  }

  private normalizeRequiredString(
    value: string,
    field: string,
    maxLength: number,
  ): string {
    const normalized =
      value.trim();

    if (!normalized) {
      throw new BadRequestException(
        `${field} is required`,
      );
    }

    if (
      normalized.length >
      maxLength
    ) {
      throw new BadRequestException(
        `${field} must not exceed ${maxLength} characters`,
      );
    }

    return normalized;
  }

  private normalizeObject(
    value:
      | Record<string, unknown>
      | undefined,
    field: string,
  ): Record<string, unknown> {
    if (
      value === undefined ||
      value === null
    ) {
      return {};
    }

    if (
      typeof value !== 'object' ||
      Array.isArray(value)
    ) {
      throw new BadRequestException(
        `${field} must be an object`,
      );
    }

    return value;
  }

  private normalizeLimit(
    value?: number,
  ): number {
    if (
      value === undefined ||
      Number.isNaN(value)
    ) {
      return 50;
    }

    return Math.min(
      Math.max(
        Math.trunc(value),
        1,
      ),
      100,
    );
  }

  private normalizeOffset(
    value?: number,
  ): number {
    if (
      value === undefined ||
      Number.isNaN(value)
    ) {
      return 0;
    }

    return Math.max(
      Math.trunc(value),
      0,
    );
  }

  // ============================================================
  // UUID
  // ============================================================

  private validateScope(
    tenantId: string,
    factoryId: string,
  ): void {
    this.validateUuid(
      tenantId,
      'tenantId',
    );

    this.validateUuid(
      factoryId,
      'factoryId',
    );
  }

  private validateUuid(
    value: string,
    field: string,
  ): void {
    if (
      !isUUID(value)
    ) {
      throw new BadRequestException(
        `${field} must be a valid UUID`,
      );
    }
  }

  // ============================================================
  // AUDIT
  // ============================================================

  private async recordAuditSafely(
    input: {
      tenantId: string;

      factoryId: string;

      actorUserId:
        | string
        | null;

      eventType: string;

      action: string;

      resourceType: string;

      resourceId: string;

      payload:
        Record<string, unknown>;
    },
  ): Promise<void> {
    try {
      await this.auditService.record({
        tenantId:
          input.tenantId,

        factoryId:
          input.factoryId,

        actorUserId:
          input.actorUserId,

        eventType:
          input.eventType,

        action:
          input.action,

        resourceType:
          input.resourceType,

        resourceId:
          input.resourceId,

        dataClass:
          'INTERNAL',

        payload:
          input.payload,
      });
    } catch {
      /*
       * Audit failure must not replace a successful workflow
       * transition with an unrelated audit/database error.
       */
    }
  }
}
