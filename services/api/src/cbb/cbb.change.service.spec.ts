import {
  jest,
} from '@jest/globals';

import {
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import type {
  DatabaseContext,
} from '../database/database.service';

import type {
  PoolClient,
  QueryResultRow,
} from 'pg';

import {
  CbbChangeService,
} from './cbb.change.service';

type TestQueryResult = {
  rows: QueryResultRow[];
};

type TestQueryMock = jest.MockedFunction<
  (
    text: string,
    values?: unknown[],
  ) => Promise<TestQueryResult>
>;

interface TestClient {
  query: PoolClient['query'];
}

type TestTransactionImplementation = <
  T,
>(
  callback: (
    client: TestClient,
  ) => Promise<T>,
  context?: DatabaseContext,
) => Promise<T>;

type TestTransactionMock =
  jest.MockedFunction<
    TestTransactionImplementation
  >;

const queryMock =
  jest.fn<
    (
      text: string,
      values?: unknown[],
    ) => Promise<TestQueryResult>
  >() as TestQueryMock;

const transactionMock =
  jest.fn(
    async function <
      T,
    >(
      callback: (
        client: TestClient,
      ) => Promise<T>,
      _context?: DatabaseContext,
    ): Promise<T> {
      const client: TestClient = {
        query:
          queryMock as unknown as PoolClient['query'],
      };

      return callback(
        client,
      );
    },
  ) as TestTransactionMock;

const database = {
  query:
    queryMock,

  transaction:
    transactionMock,
};

const auditRecordMock =
  jest.fn<
    (
      input: unknown,
    ) => Promise<void>
  >();

const auditRecordWithClientMock = jest.fn(async (_client: unknown, _input: unknown) => 'audit-event-id');

const auditService = {
  record:
    auditRecordMock,
  recordWithClient:
    auditRecordWithClientMock,
};

const evidenceAdmissibilityService = {
  assertCurrentAcceptedSupportingEvidence: jest.fn(async () => undefined),
  assertNoOpenConflict: jest.fn(async () => undefined),
};

const cbbGovernanceService = {
  assertTargetWriteAccessInTransaction: jest.fn(async () => undefined),
};

describe(
  'CbbChangeService',
  () => {
    const tenantId =
      'faaab63d-c447-46ce-950d-deebdd7f5f30';

    const factoryId =
      '6fa03a36-6e3e-45ff-8f48-9ce3e2af0001';

    const userId =
      '5e8d2d2b-4a11-4ac7-8db9-cda1eafaf001';

    const blueprintId =
      'b0000000-0000-4000-8000-000000000001';

    const versionId =
      'c0000000-0000-4000-8000-000000000001';

    const entityId =
      'e0000000-0000-4000-8000-000000000001';

    const proposalId =
      'a0000000-0000-4000-8000-000000000001';

    const promotedVersionId =
      'd0000000-0000-4000-8000-000000000001';

    const feedbackId =
      'f0000000-0000-4000-8000-000000000001';

    let service:
      CbbChangeService;

    beforeEach(
      () => {
        jest.clearAllMocks();
        queryMock.mockReset();

        service =
          new CbbChangeService(
            database as never,
            auditService as never,
            evidenceAdmissibilityService as never,
            cbbGovernanceService as never,
          );
      },
    );

    // ==========================================================
    // CREATE
    // ==========================================================

    it(
      'creates a pending business change proposal pinned to the current blueprint version',
      async () => {
        queryMock
          .mockResolvedValueOnce({
            rows: [
              {
                id:
                  blueprintId,

                current_version_id:
                  versionId,
              },
            ],
          })

          .mockResolvedValueOnce({
            rows: [
              {
                id:
                  entityId,
              },
            ],
          })

          .mockResolvedValueOnce({
            rows: [
              {
                id:
                  proposalId,

                tenant_id:
                  tenantId,

                factory_id:
                  factoryId,

                blueprint_id:
                  blueprintId,

                source_version_id:
                  versionId,

                promoted_version_id:
                  null,

                promoted_at:
                  null,

                target_type:
                  'ENTITY',

                target_id:
                  entityId,

                proposal_type:
                  'UPDATE_DESCRIPTION',

                proposed_state:
                  'PROPOSED',

                proposed_payload:
                  {
                    description:
                      'Updated',
                  },

                status:
                  'PENDING',

                reason:
                  'Business review',

                requested_by:
                  userId,

                decided_by:
                  null,

                requested_at:
                  '2026-10-06T00:00:00.000Z',

                decided_at:
                  null,

                decision_reason:
                  null,
              },
            ],
          });

        const result =
          await service.createChangeProposal(
            tenantId,
            factoryId,
            userId,
            {
              targetType:
                'ENTITY',

              targetId:
                entityId,

              proposalType:
                'UPDATE_DESCRIPTION',

              proposedState:
                'PROPOSED',

              proposedPayload:
                {
                  description:
                    'Updated',
                },

              reason:
                'Business review',
            },
          );

        expect(
          result.status,
        ).toBe(
          'PENDING',
        );

        expect(
          result.targetType,
        ).toBe(
          'ENTITY',
        );

        expect(
          result.targetId,
        ).toBe(
          entityId,
        );

        expect(
          result.tenantId,
        ).toBe(
          tenantId,
        );

        expect(
          result.factoryId,
        ).toBe(
          factoryId,
        );

        expect(
          result.sourceVersionId,
        ).toBe(
          versionId,
        );

        expect(
          result.promotedVersionId,
        ).toBeNull();

        expect(
          result.promotedAt,
        ).toBeNull();

        expect(
          transactionMock,
        ).toHaveBeenCalledTimes(
          1,
        );

        expect(
          auditRecordMock,
        ).toHaveBeenCalledTimes(
          1,
        );

        expect(
          auditRecordMock.mock.calls[0]?.[0],
        ).toEqual(
          expect.objectContaining({
            tenantId,
            factoryId,
            actorUserId:
              userId,
            eventType:
              'BUSINESS_MODEL_CHANGE',
            action:
              'CREATE_PROPOSAL',
            resourceType:
              'BUSINESS_CHANGE_PROPOSAL',
            resourceId:
              proposalId,
            payload:
              expect.objectContaining({
                sourceVersionId:
                  versionId,
              }),
          }),
        );
      },
    );

    it('creates a replacement only from the latest cancelled predecessor and pins it to the current version', async () => {
      const predecessorId='a0000000-0000-4000-8000-000000000099';
      const replacementId='a0000000-0000-4000-8000-000000000098';
      const currentVersionId='c0000000-0000-4000-8000-000000000099';
      queryMock
        .mockResolvedValueOnce({rows:[{id:blueprintId,current_version_id:currentVersionId}]})
        .mockResolvedValueOnce({rows:[]}) // source-feedback advisory lock
        .mockResolvedValueOnce({rows:[{
          subject_type:'ENTITY',subject_id:entityId,created_by:'a0000000-0000-4000-8000-000000000077',
          review_status:'IN_PROGRESS',
        }]})
        .mockResolvedValueOnce({rows:[{
          id:predecessorId,status:'CANCELLED',blueprint_id:blueprintId,target_type:'ENTITY',
          target_id:entityId,promoted_version_id:null,promoted_at:null,
        }]})
        .mockResolvedValueOnce({rows:[{id:entityId}]})
        .mockResolvedValueOnce({rows:[{
          id:replacementId,tenant_id:tenantId,factory_id:factoryId,source_feedback_id:feedbackId,
          supersedes_proposal_id:predecessorId,blueprint_id:blueprintId,source_version_id:currentVersionId,
          promoted_version_id:null,promoted_at:null,target_type:'ENTITY',target_id:entityId,
          proposal_type:'CORRECTION_FROM_FEEDBACK_REPLACEMENT',proposed_state:'PROPOSED',
          proposed_payload:{name:'Corrected'},status:'PENDING',
          reason:'Rebase the reviewed correction against the current blueprint version.',
          requested_by:userId,decided_by:null,requested_at:'2026-12-31T00:00:00.000Z',
          decided_at:null,decision_reason:null,
        }]});

      const result=await service.createChangeProposal(tenantId,factoryId,userId,{
        targetType:'ENTITY',targetId:entityId,proposalType:'CORRECTION_FROM_FEEDBACK_REPLACEMENT',
        proposedState:'PROPOSED',proposedPayload:{name:'Corrected'},
        reason:'Rebase the reviewed correction against the current blueprint version.',
        sourceFeedbackId:feedbackId,supersedesProposalId:predecessorId,
      });

      expect(result).toEqual(expect.objectContaining({
        id:replacementId,status:'PENDING',sourceVersionId:currentVersionId,
        sourceFeedbackId:feedbackId,supersedesProposalId:predecessorId,
      }));
      expect(String(queryMock.mock.calls[3]?.[0])).toContain('ORDER BY cp.requested_at DESC,cp.id DESC');
      expect(String(queryMock.mock.calls[5]?.[0])).toContain('supersedes_proposal_id');
      expect(queryMock.mock.calls[5]?.[1]?.[12]).toBe(predecessorId);
      expect(auditRecordMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
        action:'CREATE_REPLACEMENT_PROPOSAL',
        resourceId:replacementId,
        payload:expect.objectContaining({
          sourceFeedbackId:feedbackId,supersedesProposalId:predecessorId,result:'REPLACEMENT_CREATED',
        }),
      }));
    });

    it('rejects replacement when the latest linked proposal is not cancelled or predecessor ID differs', async () => {
      const predecessorId='a0000000-0000-4000-8000-000000000099';
      queryMock
        .mockResolvedValueOnce({rows:[{id:blueprintId,current_version_id:versionId}]})
        .mockResolvedValueOnce({rows:[]})
        .mockResolvedValueOnce({rows:[{
          subject_type:'ENTITY',subject_id:entityId,created_by:'a0000000-0000-4000-8000-000000000077',
          review_status:'ACKNOWLEDGED',
        }]})
        .mockResolvedValueOnce({rows:[{
          id:predecessorId,status:'APPROVED',blueprint_id:blueprintId,target_type:'ENTITY',
          target_id:entityId,promoted_version_id:null,promoted_at:null,
        }]});

      await expect(service.createChangeProposal(tenantId,factoryId,userId,{
        targetType:'ENTITY',targetId:entityId,proposalType:'REPLACEMENT',
        proposedState:'PROPOSED',proposedPayload:{},
        reason:'Attempt to replace an approved proposal must be denied.',
        sourceFeedbackId:feedbackId,supersedesProposalId:predecessorId,
      })).rejects.toThrow('Only the latest cancelled, unpromoted proposal for the same feedback target can be explicitly replaced');
      expect(queryMock).toHaveBeenCalledTimes(4);
      expect(auditRecordMock).not.toHaveBeenCalled();
    });

    // ==========================================================
    // TARGET SCOPE
    // ==========================================================

    it(
      'rejects a target outside the current factory business model',
      async () => {
        queryMock
          .mockResolvedValueOnce({
            rows: [
              {
                id:
                  blueprintId,

                current_version_id:
                  versionId,
              },
            ],
          })

          .mockResolvedValueOnce({
            rows: [],
          });

        await expect(
          service.createChangeProposal(
            tenantId,
            factoryId,
            userId,
            {
              targetType:
                'ENTITY',

              targetId:
                'e0000000-0000-4000-8000-000000000099',

              proposalType:
                'UPDATE',

              proposedState:
                'PROPOSED',

              proposedPayload:
                {},

              reason:
                null,
            },
          ),
        ).rejects.toBeInstanceOf(
          NotFoundException,
        );

        expect(
          transactionMock,
        ).toHaveBeenCalledTimes(
          1,
        );

        expect(
          auditRecordMock,
        ).not.toHaveBeenCalled();
      },
    );

    // ==========================================================
    // APPROVE
    // ==========================================================

    it(
      'blocks approval when the linked feedback has been erased',
      async () => {
        queryMock.mockResolvedValueOnce({
          rows: [{
            id:proposalId,blueprint_id:blueprintId,source_version_id:versionId,
            source_feedback_id:feedbackId,supersedes_proposal_id:null,
            source_feedback_erased_at:'2026-12-31T12:00:00.000Z',
            target_type:'ENTITY',target_id:entityId,proposed_state:'PROPOSED',
            proposed_payload:{},status:'PENDING',
          }],
        });

        await expect(service.approveChangeProposal(
          tenantId,factoryId,userId,proposalId,'Reviewer approval after erasure',
        )).rejects.toThrow(
          'Business change proposal cannot be approved because its originating feedback has been erased',
        );

        expect(queryMock).toHaveBeenCalledTimes(1);
        expect(evidenceAdmissibilityService.assertCurrentAcceptedSupportingEvidence).not.toHaveBeenCalled();
        expect(evidenceAdmissibilityService.assertNoOpenConflict).not.toHaveBeenCalled();
        expect(auditRecordMock).not.toHaveBeenCalled();
      },
    );

    it(
      'approves a pending proposal without mutating the blueprint graph',
      async () => {
        queryMock.mockResolvedValueOnce({
          rows: [
            {
              id:
                proposalId,

              tenant_id:
                tenantId,

              factory_id:
                factoryId,

              blueprint_id:
                blueprintId,

              source_version_id:
                versionId,

              promoted_version_id:
                null,

              promoted_at:
                null,

              target_type:
                'ENTITY',

              target_id:
                entityId,

              proposal_type:
                'UPDATE',

              proposed_state:
                'VERIFIED',

              proposed_payload:
                {},

              status:
                'PENDING',

              reason:
                null,

              requested_by:
                userId,

              decided_by:
                userId,

              requested_at:
                '2026-10-06T00:00:00.000Z',

              decided_at:
                '2026-10-06T01:00:00.000Z',

              decision_reason:
                'Reviewed',
            },
          ],
        });
        queryMock.mockResolvedValueOnce({
          rows: [{ id:blueprintId,current_version_id:versionId }],
        });
        queryMock.mockResolvedValueOnce({
          rows: [{
            id:proposalId,tenant_id:tenantId,factory_id:factoryId,blueprint_id:blueprintId,
            source_version_id:versionId,promoted_version_id:null,promoted_at:null,
            target_type:'ENTITY',target_id:entityId,proposal_type:'UPDATE',proposed_state:'PROPOSED',
            proposed_payload:{},status:'APPROVED',reason:null,requested_by:userId,decided_by:userId,
            requested_at:'2026-10-06T00:00:00.000Z',decided_at:'2026-10-06T01:00:00.000Z',
            decision_reason:'Reviewed',
          }],
        });

        const result =
          await service.approveChangeProposal(
            tenantId,
            factoryId,
            userId,
            proposalId,
            'Reviewed',
          );

        expect(
          result.status,
        ).toBe(
          'APPROVED',
        );
        expect(evidenceAdmissibilityService.assertCurrentAcceptedSupportingEvidence).toHaveBeenCalledTimes(1);
        expect(evidenceAdmissibilityService.assertNoOpenConflict).toHaveBeenCalledTimes(1);

        expect(
          result.decidedBy,
        ).toBe(
          userId,
        );

        expect(
          result.decisionReason,
        ).toBe(
          'Reviewed',
        );

        expect(
          result.sourceVersionId,
        ).toBe(
          versionId,
        );

        expect(
          result.promotedVersionId,
        ).toBeNull();

        expect(
          result.promotedAt,
        ).toBeNull();

        expect(
          auditRecordMock,
        ).toHaveBeenCalledTimes(
          1,
        );

        expect(
          auditRecordMock.mock.calls[0]?.[0],
        ).toEqual(
          expect.objectContaining({
            payload:
              expect.objectContaining({
                sourceVersionId:
                  versionId,
              }),
          }),
        );
      },
    );

    it(
      'blocks VERIFIED proposal approval when the evidence admissibility gate rejects the current support set',
      async () => {
        queryMock.mockResolvedValueOnce({
          rows: [{
            id:proposalId,blueprint_id:blueprintId,source_version_id:versionId,
            target_type:'ENTITY',target_id:entityId,proposed_state:'VERIFIED',
            proposed_payload:{},status:'PENDING',
          }],
        });
        evidenceAdmissibilityService.assertCurrentAcceptedSupportingEvidence.mockRejectedValueOnce(
          new ConflictException('accepted current support evidence is required'),
        );

        await expect(service.approveChangeProposal(
          tenantId,factoryId,userId,proposalId,'Reviewer decision',
        )).rejects.toThrow('accepted current support evidence is required');

        expect(evidenceAdmissibilityService.assertCurrentAcceptedSupportingEvidence).toHaveBeenCalledTimes(1);
        expect(queryMock).toHaveBeenCalledTimes(1);
        expect(auditRecordMock).not.toHaveBeenCalled();
      },
    );

    it(
      'checks accepted support and open conflicts before committing a VERIFIED approval',
      async () => {
        queryMock
          .mockResolvedValueOnce({
            rows: [{
              id:proposalId,blueprint_id:blueprintId,source_version_id:versionId,
              target_type:'ENTITY',target_id:entityId,proposed_state:'VERIFIED',
              proposed_payload:{},status:'PENDING',
            }],
          })
          .mockResolvedValueOnce({
            rows:[{id:blueprintId,current_version_id:versionId}],
          })
          .mockResolvedValueOnce({
            rows:[{
              id:proposalId,tenant_id:tenantId,factory_id:factoryId,blueprint_id:blueprintId,
              source_version_id:versionId,promoted_version_id:null,promoted_at:null,
              target_type:'ENTITY',target_id:entityId,proposal_type:'SET_STATE',proposed_state:'VERIFIED',
              proposed_payload:{},status:'APPROVED',reason:'Verified after review',requested_by:userId,
              decided_by:userId,requested_at:'2026-10-06T00:00:00.000Z',decided_at:'2026-10-06T01:00:00.000Z',
              decision_reason:'Reviewer decision',
            }],
          });

        const result = await service.approveChangeProposal(
          tenantId,factoryId,userId,proposalId,'Reviewer decision',
        );
        expect(result.status).toBe('APPROVED');
        expect(evidenceAdmissibilityService.assertCurrentAcceptedSupportingEvidence).toHaveBeenCalledTimes(1);
        expect(evidenceAdmissibilityService.assertNoOpenConflict).toHaveBeenCalledTimes(1);
        expect(queryMock.mock.calls[1]?.[0]).toContain('FROM business_blueprints');
        expect(queryMock.mock.calls[1]?.[0]).toContain('FOR UPDATE');
        expect(queryMock.mock.calls[2]?.[0]).toContain("status='PENDING'");
        expect(auditRecordMock).toHaveBeenCalledTimes(1);
      },
    );

    // ==========================================================
    // REJECT VALIDATION
    // ==========================================================

    it(
      'requires a reason when rejecting a proposal',
      async () => {
        await expect(
          service.rejectChangeProposal(
            tenantId,
            factoryId,
            userId,
            proposalId,
            null,
          ),
        ).rejects.toThrow(
          'reason is required when rejecting a change proposal',
        );

        expect(
          queryMock,
        ).not.toHaveBeenCalled();

        expect(
          transactionMock,
        ).not.toHaveBeenCalled();

        expect(
          auditRecordMock,
        ).not.toHaveBeenCalled();
      },
    );

    // ==========================================================
    // REJECT
    // ==========================================================

    it(
      'rejects a pending proposal',
      async () => {
        queryMock.mockResolvedValueOnce({
          rows: [
            {
              id:
                proposalId,

              tenant_id:
                tenantId,

              factory_id:
                factoryId,

              blueprint_id:
                blueprintId,

              source_version_id:
                versionId,

              promoted_version_id:
                null,

              promoted_at:
                null,

              target_type:
                'ENTITY',

              target_id:
                entityId,

              proposal_type:
                'UPDATE',

              proposed_state:
                'PROPOSED',

              proposed_payload:
                {},

              status:
                'REJECTED',

              reason:
                'Review required',

              requested_by:
                userId,

              decided_by:
                userId,

              requested_at:
                '2026-10-06T00:00:00.000Z',

              decided_at:
                '2026-10-06T01:00:00.000Z',

              decision_reason:
                'Insufficient evidence',
            },
          ],
        });

        const result =
          await service.rejectChangeProposal(
            tenantId,
            factoryId,
            userId,
            proposalId,
            'Insufficient evidence',
          );

        expect(
          result.status,
        ).toBe(
          'REJECTED',
        );

        expect(
          result.decisionReason,
        ).toBe(
          'Insufficient evidence',
        );

        expect(
          result.decidedBy,
        ).toBe(
          userId,
        );

        expect(
          result.sourceVersionId,
        ).toBe(
          versionId,
        );

        expect(
          result.promotedVersionId,
        ).toBeNull();

        expect(
          result.promotedAt,
        ).toBeNull();

        expect(
          auditRecordMock,
        ).toHaveBeenCalledTimes(
          1,
        );
      },
    );

    // ==========================================================
    // TERMINAL STATE
    // ==========================================================

    it(
      'throws conflict when an already decided proposal is updated',
      async () => {
        queryMock.mockResolvedValueOnce({
          rows: [
            {
              id:proposalId,
              blueprint_id:blueprintId,
              source_version_id:versionId,
              target_type:'ENTITY',
              target_id:entityId,
              proposed_state:'PROPOSED',
              proposed_payload:{},
              status:'APPROVED',
            },
          ],
        });

        await expect(
          service.approveChangeProposal(
            tenantId,
            factoryId,
            userId,
            proposalId,
            null,
          ),
        ).rejects.toBeInstanceOf(
          ConflictException,
        );

        expect(
          auditRecordMock,
        ).not.toHaveBeenCalled();
      },
    );

    // ==========================================================
    // FEEDBACK
    // ==========================================================

    it(
      'creates feedback in the factory scope',
      async () => {
        queryMock.mockResolvedValueOnce({
          rows: [
            {
              id:
                feedbackId,

              tenant_id:
                tenantId,

              factory_id:
                factoryId,

              subject_type:
                'ENTITY',

              subject_id:
                entityId,

              feedback_type:
                'INCORRECT',

              payload_json:
                {
                  note:
                    'Wrong name',
                },

              created_by:
                userId,

              created_at:
                '2026-10-06T00:00:00.000Z',
            },
          ],
        });

        const result =
          await service.createFeedback(
            tenantId,
            factoryId,
            userId,
            {
              subjectType:
                'ENTITY',

              subjectId:
                entityId,

              feedbackType:
                'INCORRECT',

              payload:
                {
                  note:
                    'Wrong name',
                },
            },
          );

        expect(
          result.id,
        ).toBe(
          feedbackId,
        );

        expect(
          result.feedbackType,
        ).toBe(
          'INCORRECT',
        );

        expect(
          result.payload,
        ).toEqual({
          note:
            'Wrong name',
        });

        expect(
          result.tenantId,
        ).toBe(
          tenantId,
        );

        expect(
          result.factoryId,
        ).toBe(
          factoryId,
        );

        expect(
          auditRecordMock,
        ).toHaveBeenCalledTimes(
          1,
        );
      },
    );

    // ==========================================================
    // CANCEL UNPROMOTED PROPOSAL
    // ==========================================================

    it('cancels an approved unpromoted proposal with a status fence and atomic audit', async () => {
      const selected = {
        id:proposalId,tenant_id:tenantId,factory_id:factoryId,source_feedback_id:feedbackId,
        blueprint_id:blueprintId,source_version_id:versionId,promoted_version_id:null,promoted_at:null,
        target_type:'BLUEPRINT',target_id:blueprintId,proposal_type:'CORRECTION',proposed_state:'PROPOSED',
        proposed_payload:{},status:'APPROVED',reason:'Original request',requested_by:userId,decided_by:userId,
        requested_at:'2026-12-01T00:00:00.000Z',decided_at:'2026-12-01T01:00:00.000Z',
        decision_reason:'Approved for review',
      };
      const cancelled={...selected,status:'CANCELLED',decided_at:'2026-12-31T00:00:00.000Z',
        decision_reason:'The source version became stale after another proposal was promoted.'};
      queryMock.mockResolvedValueOnce({rows:[selected]})
        .mockResolvedValueOnce({rows:[{current_version_id:'d0000000-0000-4000-8000-000000000001'}]})
        .mockResolvedValueOnce({rows:[cancelled]});
      const result=await service.cancelChangeProposal(
        tenantId,factoryId,userId,proposalId,'APPROVED',
        'The source version became stale after another proposal was promoted.',
      );
      expect(result).toEqual(expect.objectContaining({
        id:proposalId,status:'CANCELLED',decisionReason:cancelled.decision_reason,
        sourceFeedbackId:feedbackId,promotedVersionId:null,staleAtCancellation:true,
      }));
      expect(transactionMock).toHaveBeenCalledTimes(1);
      expect(String(queryMock.mock.calls[0]?.[0])).toContain('FOR UPDATE');
      expect(String(queryMock.mock.calls[2]?.[0])).toContain('status=$6');
      expect(String(queryMock.mock.calls[2]?.[0])).toContain('promoted_version_id IS NULL');
      expect(auditRecordWithClientMock).toHaveBeenCalledTimes(1);
      expect(auditRecordWithClientMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
        tenantId,factoryId,actorUserId:userId,eventType:'BUSINESS_MODEL_CHANGE',action:'CANCEL_PROPOSAL',
        resourceType:'BUSINESS_CHANGE_PROPOSAL',resourceId:proposalId,
        payload:expect.objectContaining({sourceFeedbackId:feedbackId,previousStatus:'APPROVED',status:'CANCELLED',staleAtCancellation:true}),
      }));
      expect(auditRecordMock).not.toHaveBeenCalled();
    });

    it('rejects stale cancellation requests and already-promoted proposals without audit', async () => {
      queryMock.mockResolvedValueOnce({rows:[{
        id:proposalId,tenant_id:tenantId,factory_id:factoryId,source_feedback_id:feedbackId,
        blueprint_id:blueprintId,source_version_id:versionId,promoted_version_id:promotedVersionId,
        promoted_at:'2026-12-31T00:00:00.000Z',target_type:'BLUEPRINT',target_id:blueprintId,
        proposal_type:'CORRECTION',proposed_state:'PROPOSED',proposed_payload:{},status:'APPROVED',
        reason:'Original request',requested_by:userId,decided_by:userId,
        requested_at:'2026-12-01T00:00:00.000Z',decided_at:'2026-12-01T01:00:00.000Z',decision_reason:'Approved',
      }]});
      await expect(service.cancelChangeProposal(tenantId,factoryId,userId,proposalId,'APPROVED',
        'Attempted to cancel an already promoted change proposal.',
      )).rejects.toThrow('A promoted change proposal cannot be cancelled');
      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(auditRecordWithClientMock).not.toHaveBeenCalled();

      queryMock.mockReset();
      queryMock.mockResolvedValueOnce({rows:[{
        id:proposalId,tenant_id:tenantId,factory_id:factoryId,source_feedback_id:feedbackId,
        blueprint_id:blueprintId,source_version_id:versionId,promoted_version_id:null,promoted_at:null,
        target_type:'BLUEPRINT',target_id:blueprintId,proposal_type:'CORRECTION',proposed_state:'PROPOSED',
        proposed_payload:{},status:'PENDING',reason:'Original request',requested_by:userId,
        decided_by:null,requested_at:'2026-12-01T00:00:00.000Z',decided_at:null,decision_reason:null,
      }]});
      await expect(service.cancelChangeProposal(tenantId,factoryId,userId,proposalId,'APPROVED',
        'The status fence must reject outdated cancellation requests.',
      )).rejects.toMatchObject({
        response:expect.objectContaining({code:'CBB_CHANGE_PROPOSAL_STATUS_VERSION_CONFLICT'}),
      });
      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(auditRecordWithClientMock).not.toHaveBeenCalled();
    });

    it('validates cancellation identity, expected status and rationale before database access', async () => {
      await expect(service.cancelChangeProposal(tenantId,factoryId,userId,'bad','APPROVED',
        'The source version became stale and needs a governed cancellation.',
      )).rejects.toThrow('proposalId must be a valid UUID');
      await expect(service.cancelChangeProposal(tenantId,factoryId,userId,proposalId,'REJECTED' as never,
        'The source version became stale and needs a governed cancellation.',
      )).rejects.toThrow('expectedStatus must be PENDING or APPROVED');
      await expect(service.cancelChangeProposal(tenantId,factoryId,userId,proposalId,'APPROVED','short'))
        .rejects.toThrow('Cancellation reason must contain 10–2000 characters');
      expect(queryMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    });

    // ==========================================================
    // OWN FEEDBACK HISTORY
    // ==========================================================

    it(
      'lists only the authenticated creator feedback in bounded factory scope',
      async () => {
        queryMock.mockResolvedValueOnce({
          rows: [{
            id: feedbackId,
            subject_type: 'ENTITY',
            subject_id: entityId,
            feedback_type: 'INCORRECT',
            payload_json: { note: 'Wrong name' },
            created_at: '2026-10-06T00:00:00.000Z',
            total_count: '2',
          }],
        });

        const result = await service.listOwnFeedback(
          tenantId,
          factoryId,
          userId,
          { subjectType: 'ENTITY', feedbackType: 'INCORRECT', limit: 1, offset: 0 },
        );

        expect(queryMock.mock.calls[0]?.[0]).toContain('f.created_by = $3');
        expect(queryMock.mock.calls[0]?.[0]).toContain('f.tenant_id = $1');
        expect(queryMock.mock.calls[0]?.[0]).toContain('f.factory_id = $2');
        expect(queryMock.mock.calls[0]?.[1]).toEqual([
          tenantId, factoryId, userId, 'ENTITY', 'INCORRECT', 1, 0,
          ['ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED'],
        ]);
        expect(result).toEqual({
          items: [{
            id: feedbackId,
            subjectType: 'ENTITY',
            subjectId: entityId,
            feedbackType: 'INCORRECT',
            payload: { note: 'Wrong name' },
            createdAt: '2026-10-06T00:00:00.000Z',
            reviewStatus: 'OPEN',
            reviewVersion: 0,
            submitterResponse: null,
            changeProposalId: null,
            changeProposalStatus: null,
          }],
          total: 2,
          limit: 1,
          offset: 0,
          hasMore: true,
        });
      },
    );

    it('returns an empty page with its total and rejects offsets beyond the bounded ceiling', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [{ id: null, total_count: '3' }],
      });

      const result = await service.listOwnFeedback(
        tenantId, factoryId, userId, { limit: 25, offset: 100 },
      );
      expect(result).toEqual({
        items: [], total: 3, limit: 25, offset: 100, hasMore: false,
      });

      await expect(
        service.listOwnFeedback(tenantId, factoryId, userId, { offset: 100001 }),
      ).rejects.toThrow('Feedback history offset must not exceed 100000');
      expect(queryMock).toHaveBeenCalledTimes(1);
    });

    it('lists the authenticated factory feedback review inbox with OPEN as the default state and hides reviewer own submissions', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [{
          id: feedbackId,
          subject_type: 'ENTITY',
          subject_id: entityId,
          feedback_type: 'INCORRECT',
          payload_json: { note: 'Wrong name' },
          created_by: 'a0000000-0000-4000-8000-000000000099',
          created_at: '2026-10-06T00:00:00.000Z',
          review_status: 'OPEN',
          review_version: 0,
          reviewer_user_id: null,
          reviewed_at: null,
          decision_reason: null,
          submitter_response: null,
          total_count: '1',
        }],
      });

      const result = await service.listFeedbackReviewInbox(tenantId, factoryId, userId);
      const sql = String(queryMock.mock.calls[0]?.[0]);
      expect(sql).toContain('f.tenant_id = $1');
      expect(sql).toContain('f.factory_id = $2');
      expect(sql).toContain("f.created_by IS NULL OR f.created_by <> $7::uuid");
      expect(queryMock.mock.calls[0]?.[1]).toEqual([
        tenantId, factoryId, 'OPEN', ['ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED'], 50, 0, userId,
      ]);
      expect(result.items).toEqual([expect.objectContaining({
        id: feedbackId, reviewStatus: 'OPEN', reviewVersion: 0, decisionReason: null,
      })]);
      expect(result).toEqual(expect.objectContaining({ total: 1, limit: 50, offset: 0, hasMore: false }));
    });

    it('rejects unsupported reviewer inbox statuses before database access', async () => {
      await expect(service.listFeedbackReviewInbox(tenantId, factoryId, userId, { status: 'PENDING' }))
        .rejects.toThrow('Feedback review status is invalid');
      expect(queryMock).not.toHaveBeenCalled();
    });

    it('lists append-only review history only after confirming the feedback is in the requested factory', async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [{ id: feedbackId }] })
        .mockResolvedValueOnce({ rows: [{
          id: 'd0000000-0000-4000-8000-000000000001',
          action: 'ACKNOWLEDGED',
          actor_user_id: 'a0000000-0000-4000-8000-000000000099',
          created_at: '2026-10-07T00:00:00.000Z',
          payload: { reviewVersion: 1, decisionReason: 'Reviewed the reported issue in the process context.', submitterResponse: 'We acknowledged your report and started review.' },
          total_count: '1',
        }] });

      const result = await service.listFeedbackReviewHistory(tenantId, factoryId, userId, feedbackId, { limit: 25, offset: 0 });
      expect(queryMock.mock.calls[0]?.[1]).toEqual([tenantId, factoryId, feedbackId]);
      expect(queryMock.mock.calls[1]?.[1]).toEqual([
        tenantId, factoryId, feedbackId, ['ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED'], 25, 0,
      ]);
      expect(result.items).toEqual([expect.objectContaining({
        reviewStatus: 'ACKNOWLEDGED', reviewVersion: 1,
        decisionReason: 'Reviewed the reported issue in the process context.',
        submitterResponse: 'We acknowledged your report and started review.',
      })]);
    });

    it('rejects reviewer history lookup outside the selected tenant/factory scope', async () => {
      queryMock.mockResolvedValueOnce({ rows: [] });
      await expect(service.listFeedbackReviewHistory(tenantId, factoryId, userId, feedbackId))
        .rejects.toBeInstanceOf(NotFoundException);
      expect(queryMock).toHaveBeenCalledTimes(1);
    });

    it('rejects feedback review by the original submitter', async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{
            id: feedbackId, tenant_id: tenantId, factory_id: factoryId,
            subject_type: 'ENTITY', subject_id: entityId, feedback_type: 'INCORRECT',
            payload_json: {}, created_by: userId, created_at: '2026-10-06T00:00:00.000Z',
          }],
        });
      await expect(service.decideBusinessFeedbackReview(tenantId, factoryId, userId, feedbackId, {
        reviewStatus: 'ACKNOWLEDGED', expectedVersion: 0,
        decisionReason: 'Reviewed the reported issue in the process context.',
      })).rejects.toThrow('A feedback submitter cannot review their own submission');
      expect(queryMock).toHaveBeenCalledTimes(2);
      expect(auditRecordWithClientMock).not.toHaveBeenCalled();
    });

    it('appends an initial ACKNOWLEDGED decision transactionally with version and public response', async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{
            id: feedbackId, tenant_id: tenantId, factory_id: factoryId,
            subject_type: 'ENTITY', subject_id: entityId, feedback_type: 'INCORRECT',
            payload_json: { note: 'Wrong name' }, created_by: 'a0000000-0000-4000-8000-000000000099',
            created_at: '2026-10-06T00:00:00.000Z',
          }],
        })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      const result = await service.decideBusinessFeedbackReview(tenantId, factoryId, userId, feedbackId, {
        reviewStatus: 'ACKNOWLEDGED',
        expectedVersion: 0,
        decisionReason: 'Reviewed the reported issue and confirmed it needs follow-up.',
        submitterResponse: 'Your report is acknowledged and has entered the review queue.',
      });

      expect(transactionMock).toHaveBeenCalledTimes(1);
      expect(String(queryMock.mock.calls[0]?.[0])).toContain('pg_advisory_xact_lock');
      expect(String(queryMock.mock.calls[1]?.[0])).toContain('FROM business_feedback');
      expect(auditRecordWithClientMock).toHaveBeenCalledTimes(1);
      expect(auditRecordWithClientMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
        tenantId, factoryId, actorUserId: userId,
        eventType: 'BUSINESS_MODEL_FEEDBACK',
        action: 'ACKNOWLEDGED',
        resourceType: 'BUSINESS_FEEDBACK',
        resourceId: feedbackId,
        dataClass: 'INTERNAL',
        payload: expect.objectContaining({
          reviewVersion: 1,
          decisionReason: 'Reviewed the reported issue and confirmed it needs follow-up.',
          submitterResponse: 'Your report is acknowledged and has entered the review queue.',
          result: 'REVIEWED',
        }),
      }));
      expect(result).toEqual(expect.objectContaining({
        id: 'audit-event-id', feedbackId, reviewStatus: 'ACKNOWLEDGED', reviewVersion: 1, replayed: false,
      }));
    });

    it('rejects stale review versions and does not append a decision event', async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{
            id: feedbackId, tenant_id: tenantId, factory_id: factoryId,
            subject_type: 'ENTITY', subject_id: entityId, feedback_type: 'INCORRECT',
            payload_json: {}, created_by: 'a0000000-0000-4000-8000-000000000099',
            created_at: '2026-10-06T00:00:00.000Z',
          }],
        })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{
          id: 'd0000000-0000-4000-8000-000000000001',
          action: 'ACKNOWLEDGED', actor_user_id: userId,
          created_at: '2026-10-07T00:00:00.000Z', payload: { reviewVersion: 2 },
        }] });

      await expect(service.decideBusinessFeedbackReview(tenantId, factoryId, userId, feedbackId, {
        reviewStatus: 'IN_PROGRESS', expectedVersion: 1,
        decisionReason: 'The review is being progressed after validating the source record.',
      })).rejects.toThrow('Feedback review version is stale');
      expect(auditRecordWithClientMock).not.toHaveBeenCalled();
    });

    it('replays an identical review decision without appending a duplicate audit event', async () => {
      const decision = {
        reviewStatus: 'ACKNOWLEDGED',
        expectedVersion: 0,
        decisionReason: 'Reviewed the reported issue and confirmed it needs follow-up.',
        submitterResponse: 'Your report is acknowledged and has entered the review queue.',
      };
      const crypto = await import('node:crypto');
      const requestHash = crypto.createHash('sha256').update(JSON.stringify({
        tenantId, factoryId, actorUserId: userId, feedbackId,
        reviewStatus: decision.reviewStatus, expectedVersion: decision.expectedVersion,
        decisionReason: decision.decisionReason, submitterResponse: decision.submitterResponse,
      })).digest('hex');
      const idempotencyKey = `feedback-review:${feedbackId}:${userId}:0:ACKNOWLEDGED`;
      queryMock
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{
            id: feedbackId, tenant_id: tenantId, factory_id: factoryId,
            subject_type: 'ENTITY', subject_id: entityId, feedback_type: 'INCORRECT',
            payload_json: {}, created_by: 'a0000000-0000-4000-8000-000000000099',
            created_at: '2026-10-06T00:00:00.000Z',
          }],
        })
        .mockResolvedValueOnce({ rows: [{
          id: 'd0000000-0000-4000-8000-000000000001',
          action: 'ACKNOWLEDGED', actor_user_id: userId, created_at: '2026-10-07T00:00:00.000Z',
          payload: { idempotencyKey, requestHash, reviewVersion: 1 },
        }] });

      const result = await service.decideBusinessFeedbackReview(tenantId, factoryId, userId, feedbackId, decision);
      expect(result).toEqual(expect.objectContaining({ reviewStatus: 'ACKNOWLEDGED', reviewVersion: 1, replayed: true }));
      expect(queryMock).toHaveBeenCalledTimes(3);
      expect(auditRecordWithClientMock).not.toHaveBeenCalled();
    });

    it('requires a public response when resolving or dismissing feedback', async () => {
      await expect(service.decideBusinessFeedbackReview(tenantId, factoryId, userId, feedbackId, {
        reviewStatus: 'RESOLVED',
        expectedVersion: 0,
        decisionReason: 'Reviewed the issue and confirmed the corrective action.',
      })).rejects.toThrow('A submitterResponse of at least 10 characters is required');
      expect(transactionMock).not.toHaveBeenCalled();
    });

    // ==========================================================
    // INVALID UUID
    // ==========================================================

    it(
      'rejects an invalid proposal UUID',
      async () => {
        await expect(
          service.approveChangeProposal(
            tenantId,
            factoryId,
            userId,
            'not-a-uuid',
            null,
          ),
        ).rejects.toThrow(
          'proposalId must be a valid UUID',
        );

        expect(
          queryMock,
        ).not.toHaveBeenCalled();

        expect(
          transactionMock,
        ).not.toHaveBeenCalled();
      },
    );
  },
);
