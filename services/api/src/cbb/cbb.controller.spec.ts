import {
  jest,
} from '@jest/globals';

import {
  UnauthorizedException,
} from '@nestjs/common';

import {
  CbbController,
} from './cbb.controller';

const getBusinessModel =
  jest.fn<
    (
      tenantId: string,
      factoryId: string,
    ) => Promise<unknown>
  >();

const getBusinessMap =
  jest.fn<
    (
      tenantId: string,
      factoryId: string,
    ) => Promise<unknown>
  >();

const listProcesses =
  jest.fn<
    (
      tenantId: string,
      factoryId: string,
    ) => Promise<unknown>
  >();

const getProcess =
  jest.fn<
    (
      tenantId: string,
      factoryId: string,
      processId: string,
    ) => Promise<unknown>
  >();

const createChangeProposal =
  jest.fn<
    (
      ...args: unknown[]
    ) => Promise<unknown>
  >();

const listChangeProposals =
  jest.fn<
    (
      ...args: unknown[]
    ) => Promise<unknown>
  >();

const approveChangeProposal =
  jest.fn<
    (
      ...args: unknown[]
    ) => Promise<unknown>
  >();

const rejectChangeProposal =
  jest.fn<
    (
      ...args: unknown[]
    ) => Promise<unknown>
  >();

const cancelChangeProposal = jest.fn<(...args: unknown[]) => Promise<unknown>>();

const createFeedback =
  jest.fn<
    (
      ...args: unknown[]
    ) => Promise<unknown>
  >();

const listOwnFeedback =
  jest.fn<
    (
      ...args: unknown[]
    ) => Promise<unknown>
  >();

const listFeedbackReviewInbox = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const listFeedbackReviewHistory = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const decideBusinessFeedbackReview = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const getFeedbackProposalTarget = jest.fn<(...args: unknown[]) => Promise<unknown>>();

const promoteApprovedChange =
  jest.fn<
    (
      ...args: unknown[]
    ) => Promise<unknown>
  >();

const listImportableResearchDocuments = jest.fn(async (_scope: unknown, _limit?: number) => ({ items: [], total: 0 }));
const importResearchDocument = jest.fn(async (_scope: unknown, _body: unknown) => ({ evidence: {}, link: {} }));
const reviewEvidence = jest.fn(async (_scope: unknown, _evidenceId: string, _body: unknown) => ({ decision: 'ACCEPT' }));
const createEvidenceLink = jest.fn(async (_scope: unknown, _evidenceId: string, _body: unknown) => ({ replayed: false }));
const listEvidenceReviewTargets = jest.fn(async (_scope: unknown, _evidenceId: string) => [{ target_type: 'ENTITY', target_id: '9fa03a36-4e3e-45ff-8f48-9ce3e2af0004' }]);
const cbbEvidenceService = { listImportableResearchDocuments, importResearchDocument, listEvidenceReviewTargets, reviewEvidence, createEvidenceLink };

const cbbPromotionService = {
  promoteApprovedChange,
};

const cbbService = {
  getBusinessModel,
  getBusinessMap,
  listProcesses,
  getProcess,
};

const cbbChangeService = {
  createChangeProposal,
  listChangeProposals,
  approveChangeProposal,
  rejectChangeProposal,
  cancelChangeProposal,
  createFeedback,
  listOwnFeedback,
  listFeedbackReviewInbox,
  listFeedbackReviewHistory,
  decideBusinessFeedbackReview,
  getFeedbackProposalTarget,
};

const filterBusinessMap = jest.fn(async (_tenantId: string, _factoryId: string, _userId: string, map: unknown) => map);
const filterProcessResult = jest.fn(async (_tenantId: string, _factoryId: string, _userId: string, result: unknown) => result);
const assertTargetWriteAccess = jest.fn(async () => ({ allowed: true }));
const assertProposalWriteAccess = jest.fn(async () => ({ allowed: true }));
const assertConflictWriteAccess = jest.fn(async () => ({ allowed: true }));
const assertConflictReadAccess = jest.fn(async () => ({ allowed: true }));
const assertTargetReadAccess = jest.fn(async () => ({ allowed: true }));
const canReadActiveBlueprint = jest.fn(async () => true);
const filterChangeProposalResult = jest.fn(async (_tenantId: string, _factoryId: string, _userId: string, result: unknown) => result);
const filterConflictResult = jest.fn(async (_tenantId: string, _factoryId: string, _userId: string, result: unknown) => result);
const filterEvidenceResult = jest.fn(async (_tenantId: string, _factoryId: string, _userId: string, result: unknown) => result);
const listStaleness = jest.fn(async () => []);
const listStalenessReviewHistory = jest.fn(async () => ({ items: [], limit: 50, offset: 0, has_more: false }));
const scanStaleness = jest.fn(async () => ({}));
const listStalenessPolicies = jest.fn(async () => []);
const updateStalenessPolicy = jest.fn(async () => ({}));
const listStalenessOwnerInbox = jest.fn(async () => []);
const decideOwnerReconfirmationRequest = jest.fn(async () => ({}));
const listRollbackEvents = jest.fn(async () => []);
const rollbackToVersion = jest.fn(async (_scope: unknown, _dto: unknown) => ({}));
const listRollbackRequests = jest.fn(async () => []);
const createRollbackRequest = jest.fn(async () => ({ status: 'PENDING' }));
const decideRollbackRequest = jest.fn(async () => ({ status: 'APPROVED' }));
const listAuditEvents = jest.fn(async (_scope: unknown, _options: unknown) => ({ items: [], total: 0 }));
const listAccessTargets = jest.fn(async (_scope: unknown) => ({ items: [], total: 0, truncated: false }));
const cbbGovernanceService = {
  filterBusinessMap, filterProcessResult,
  assertTargetWriteAccess, assertTargetReadAccess, assertProposalWriteAccess, assertConflictWriteAccess,
  assertConflictReadAccess, canReadActiveBlueprint, filterChangeProposalResult, filterConflictResult,
  filterEvidenceResult, listStaleness, listStalenessReviewHistory, scanStaleness, listStalenessPolicies, updateStalenessPolicy,
  listStalenessOwnerInbox, decideOwnerReconfirmationRequest,
  listRollbackEvents, rollbackToVersion, listRollbackRequests,
  createRollbackRequest, decideRollbackRequest, listAuditEvents, listAccessTargets,
};

describe(
  'CbbController',
  () => {
    const tenantId =
      'faaab63d-c447-46ce-950d-deebdd7f5f30';

    const userId =
      '5e8d2d2b-4a11-4ac7-8db9-cda1eafaf001';

    const factoryId =
      '6fa03a36-6e3e-45ff-8f48-9ce3e2af0001';

    const processId =
      '9fa03a36-4e3e-45ff-8f48-9ce3e2af0004';

    const proposalId =
      'a0000000-0000-0000-0000-000000000001';

    const request = {
      factoryos: {
        requestId:
          'request-001',

        traceId:
          'trace-001',

        requestedUserId:
          'attacker-user',

        requestedTenantId:
          'attacker-tenant',

        requestedFactoryId:
          'attacker-factory',

        userId,

        tenantId,

        factoryId,
      },
    } as never;

    let controller:
      CbbController;

    beforeEach(
      () => {
        jest.clearAllMocks();

        controller =
          new CbbController(
            cbbService as never,
            cbbChangeService as never,
            cbbEvidenceService as never,
            cbbGovernanceService as never,
            cbbPromotionService as never,
          );
      },
    );

    // ==========================================================
    // READS
    // ==========================================================

    it(
      'uses verified tenant and factory context for business model reads',
      async () => {
        const result = {
          tenantId,
          factoryId,

          blueprint: {
            id:
              'blueprint-001',
          },
        };

        getBusinessModel
          .mockResolvedValue(
            result,
          );

        await expect(
          controller.getBusinessModel(
            request,
          ),
        ).resolves.toBe(
          result,
        );

        expect(
          getBusinessModel,
        ).toHaveBeenCalledWith(
          tenantId,
          factoryId,
        );
      },
    );

    it(
      'does not trust requested tenant or factory headers',
      async () => {
        getBusinessMap
          .mockResolvedValue(
            {},
          );

        await controller.getBusinessMap(
          request,
        );

        expect(
          getBusinessMap,
        ).toHaveBeenCalledWith(
          tenantId,
          factoryId,
        );

        expect(
          getBusinessMap,
        ).not.toHaveBeenCalledWith(
          'attacker-tenant',
          'attacker-factory',
        );
      },
    );

    it(
      'returns process list using verified factory scope',
      async () => {
        listProcesses
          .mockResolvedValue({
            items: [],
            count: 0,
          });

        await controller.listProcesses(
          request,
        );

        expect(
          listProcesses,
        ).toHaveBeenCalledWith(
          tenantId,
          factoryId,
        );
      },
    );

    it(
      'returns process detail using verified factory scope',
      async () => {
        getProcess
          .mockResolvedValue({
            process: {
              id:
                processId,
            },

            steps: [],
          });

        await controller.getProcess(
          request,
          processId,
        );

        expect(
          getProcess,
        ).toHaveBeenCalledWith(
          tenantId,
          factoryId,
          processId,
        );
      },
    );

    // ==========================================================
    // CHANGES
    // ==========================================================

    it(
      'creates a business change using the verified factory context',
      async () => {
        const result = {
          id:
            proposalId,

          status:
            'PENDING',
        };

        createChangeProposal
          .mockResolvedValue(
            result,
          );

        await expect(
          controller.createChange(
            request,
            {
              target_type:
                'ENTITY',

              target_id:
                proposalId,

              proposal_type:
                'UPDATE',

              proposed_state:
                'PROPOSED',

              proposed_payload:
                {},

              reason:
                'Review',
            },
          ),
        ).resolves.toBe(
          result,
        );

        expect(
          createChangeProposal,
        ).toHaveBeenCalledWith(
          tenantId,
          factoryId,
          userId,
          expect.objectContaining({
            targetType:
              'ENTITY',
          }),
        );
      },
    );

    it(
      'lists changes using verified tenant and factory scope',
      async () => {
        listChangeProposals
          .mockResolvedValue({
            items: [],
            limit: 50,
            offset: 0,
            count: 0,
          });

        await controller.listChanges(
          request,
          {
            limit: 50,
            offset: 0,
          },
        );

        expect(
          listChangeProposals,
        ).toHaveBeenCalledWith(
          tenantId,
          factoryId,
          expect.any(
            Object,
          ),
        );
      },
    );

    it(
      'approves a business change using verified identity',
      async () => {
        approveChangeProposal
          .mockResolvedValue({
            status:
              'APPROVED',
          });

        await controller.approveChange(
          request,
          proposalId,
          {
            reason:
              'Approved',
          },
        );

        expect(
          approveChangeProposal,
        ).toHaveBeenCalledWith(
          tenantId,
          factoryId,
          userId,
          proposalId,
          'Approved',
        );
      },
    );

    it(
      'rejects a business change using verified identity',
      async () => {
        rejectChangeProposal
          .mockResolvedValue({
            status:
              'REJECTED',
          });

        await controller.rejectChange(
          request,
          proposalId,
          {
            reason:
              'Insufficient evidence',
          },
        );

        expect(
          rejectChangeProposal,
        ).toHaveBeenCalledWith(
          tenantId,
          factoryId,
          userId,
          proposalId,
          'Insufficient evidence',
        );
      },
    );


    it('cancels an unpromoted business change using verified factory identity without target ACL preflight', async () => {
      const result={id:proposalId,status:'CANCELLED'};
      cancelChangeProposal.mockResolvedValue(result);
      await expect(controller.cancelChange(request,proposalId,{
        expected_status:'APPROVED',
        reason:'The approved proposal is stale after another change advanced the blueprint.',
      })).resolves.toBe(result);
      expect(cancelChangeProposal).toHaveBeenCalledWith(
        tenantId,factoryId,userId,proposalId,'APPROVED',
        'The approved proposal is stale after another change advanced the blueprint.',
      );
      expect(assertProposalWriteAccess).not.toHaveBeenCalled();
    });

    it(
      'promotes an approved business change using verified identity and target ACL',
      async () => {
        const result = {
          proposalId,
          idempotent: false,
          sourceVersion: { id: 'b0000000-0000-0000-0000-000000000001', version: 3 },
          promotedVersion: { id: 'b0000000-0000-0000-0000-000000000002', version: 4 },
          proposal: { status: 'APPROVED' },
        };
        promoteApprovedChange.mockResolvedValue(result);

        await expect(
          controller.promoteChange(request, proposalId),
        ).resolves.toBe(result);

        expect(assertProposalWriteAccess).toHaveBeenCalledWith(
          { tenantId, factoryId, userId },
          proposalId,
        );
        expect(promoteApprovedChange).toHaveBeenCalledWith(
          tenantId,
          factoryId,
          userId,
          proposalId,
        );
      },
    );


    it('delegates evidence linking so target write ACL is checked inside the service transaction', async () => {
      const body = { target_type: 'ENTITY', target_id: processId, link_type: 'SUPPORTS' };
      const result = { replayed: false };
      createEvidenceLink.mockResolvedValue(result);
      await expect(controller.linkEvidence(request, proposalId, body as never)).resolves.toBe(result);
      expect(assertTargetWriteAccess).not.toHaveBeenCalled();
      expect(createEvidenceLink).toHaveBeenCalledWith({ tenantId, factoryId, userId }, proposalId, body);
    });

    it('reviews CBB evidence using the verified factory identity and expected revision DTO', async () => {
      const body = { decision: 'ACCEPT', expected_revision_no: 2, reason: 'Reviewed the current provenance and business claim.' };
      const result = { evidenceId: proposalId, decision: 'ACCEPT', revisionNo: 2, graphStateChanged: false };
      reviewEvidence.mockResolvedValue(result);
      await expect(controller.reviewEvidence(request, proposalId, body as never)).resolves.toBe(result);
      expect(listEvidenceReviewTargets).not.toHaveBeenCalled();
      expect(assertTargetWriteAccess).not.toHaveBeenCalled();
      expect(reviewEvidence).toHaveBeenCalledWith({ tenantId, factoryId, userId }, proposalId, body);
    });

    it('lists eligible Research evidence documents in authenticated factory scope', async () => {
      const result = { items: [{ documentId: '22222222-2222-4222-8222-222222222222' }], total: 1 };
      listImportableResearchDocuments.mockResolvedValue(result);
      await expect(controller.listImportableResearchDocuments(request, { limit: 25 })).resolves.toBe(result);
      expect(listImportableResearchDocuments).toHaveBeenCalledWith({ tenantId, factoryId, userId }, 25, undefined);
    });

    it('delegates Research import so target ACL is rechecked inside the service transaction', async () => {
      const body = {
        source_id: '11111111-1111-4111-8111-111111111111',
        document_id: '22222222-2222-4222-8222-222222222222',
        target_type: 'ENTITY', target_id: processId, link_type: 'SUPPORTS',
      };
      const result = { evidence: { state: 'PROPOSED', visibility: 'RESTRICTED' }, link: {} };
      importResearchDocument.mockResolvedValue(result);
      await expect(controller.importResearchDocument(request, body as never)).resolves.toBe(result);
      expect(assertTargetWriteAccess).not.toHaveBeenCalled();
      expect(importResearchDocument).toHaveBeenCalledWith({ tenantId, factoryId, userId }, body);
    });

    it('lists CBB access targets in authenticated tenant/factory scope', async () => {
      const result = { items: [{ id: 'e0000000-0000-4000-8000-000000000001', targetType: 'TERM', label: 'Purchase Order' }], total: 1, truncated: false };
      listAccessTargets.mockResolvedValue(result);
      await expect(controller.listCbbAccessTargets(request)).resolves.toBe(result);
      expect(listAccessTargets).toHaveBeenCalledWith({ tenantId, factoryId, userId });
    });

    it('exposes per-type staleness policy and owner inbox operations in the authenticated factory scope', async () => {
      const policies = [{ target_type: 'PROCESS', stale_after_days: 180, configured: true }];
      listStalenessPolicies.mockResolvedValue(policies);
      await expect(controller.listCbbStalenessPolicies(request)).resolves.toBe(policies);
      expect(listStalenessPolicies).toHaveBeenCalledWith(tenantId, factoryId, userId);

      const policy = { target_type: 'PROCESS', stale_after_days: 180 };
      updateStalenessPolicy.mockResolvedValue(policy);
      await expect(controller.updateCbbStalenessPolicy(request, 'PROCESS', { stale_after_days: 180 })).resolves.toBe(policy);
      expect(updateStalenessPolicy).toHaveBeenCalledWith({ tenantId, factoryId, userId }, 'PROCESS', 180);

      const inbox = [{ id: 'd0000000-0000-4000-8000-000000000001', status: 'PENDING' }];
      listStalenessOwnerInbox.mockResolvedValue(inbox);
      await expect(controller.listCbbStalenessOwnerInbox(request)).resolves.toBe(inbox);
      expect(listStalenessOwnerInbox).toHaveBeenCalledWith({ tenantId, factoryId, userId });

      const scan = { candidateCount: 2 };
      scanStaleness.mockResolvedValue(scan);
      await expect(controller.scanCbbStaleness(request)).resolves.toBe(scan);
      expect(scanStaleness).toHaveBeenCalledWith({ tenantId, factoryId, userId });
    });


    it('lists staleness review history using the authenticated tenant/factory scope and bounded query', async () => {
      const reviewId = '97000000-0000-4000-8000-000000000001';
      const history = { items: [{ action: 'REFRESHED', review_version: 2 }], limit: 25, offset: 10, has_more: false };
      listStalenessReviewHistory.mockResolvedValue(history);
      await expect(controller.listCbbStalenessReviewHistory(request, reviewId, { limit: 25, offset: 10 })).resolves.toBe(history);
      expect(listStalenessReviewHistory).toHaveBeenCalledWith(
        tenantId, factoryId, userId, reviewId, { limit: 25, offset: 10 },
      );
    });

    it('passes owner reconfirmation decisions through the authenticated factory scope', async () => {
      const body = {
        action: 'RECONFIRM',
        expected_request_version: 1,
        reason: 'Reviewed current operating evidence and confirm the node remains accurate.',
      };
      const result = { status: 'RECONFIRMED' };
      decideOwnerReconfirmationRequest.mockResolvedValue(result);
      await expect(controller.decideCbbOwnerReconfirmation(
        request, 'd0000000-0000-4000-8000-000000000001', body,
      )).resolves.toBe(result);
      expect(decideOwnerReconfirmationRequest).toHaveBeenCalledWith(
        { tenantId, factoryId, userId }, 'd0000000-0000-4000-8000-000000000001', body,
      );
    });

  it('lists rollback approval requests only in authenticated factory context', async () => {
      const result = [{ id: proposalId, status: 'PENDING', requirements: [] }];
      listRollbackRequests.mockResolvedValue(result);
      await expect(controller.listCbbRollbackRequests(request)).resolves.toBe(result);
      expect(listRollbackRequests).toHaveBeenCalledWith(tenantId, factoryId, userId);
    });

    it('creates a rollback approval request in authenticated factory scope', async () => {
      const body = { source_version_id: proposalId, expected_current_version_id: processId,
        reason: 'Restore the approved historical process model.' };
      const result = { id: proposalId, status: 'PENDING', requirementCount: 2 };
      createRollbackRequest.mockResolvedValue(result);
      await expect(controller.createCbbRollbackRequest(request, body as never)).resolves.toBe(result);
      expect(createRollbackRequest).toHaveBeenCalledWith({ tenantId, factoryId, userId }, body);
    });

    it('delegates a process-owner decision with authenticated factory scope', async () => {
      const body = { requirement_id: processId, decision: 'APPROVE', expected_version: 2,
        reason: 'Reviewed and accepted the affected process restoration.' };
      const result = { id: proposalId, status: 'APPROVED', version: 3 };
      decideRollbackRequest.mockResolvedValue(result);
      await expect(controller.decideCbbRollbackRequest(request, proposalId, body as never)).resolves.toBe(result);
      expect(decideRollbackRequest).toHaveBeenCalledWith({ tenantId, factoryId, userId }, proposalId, body);
    });

    it('executes rollback only through the approval-request-bound DTO', async () => {
      const body = { approval_request_id: proposalId, source_version_id: proposalId,
        expected_current_version_id: processId, reason: 'Restore the approved historical process model.' };
      const result = { version: { id: proposalId, number: 4 } };
      rollbackToVersion.mockResolvedValue(result);
      await expect(controller.rollbackCbbVersion(request, body as never)).resolves.toBe(result);
      expect(rollbackToVersion).toHaveBeenCalledWith({ tenantId, factoryId, userId }, body);
    });

    it('lists audit events using authenticated tenant/factory context', async () => {
      const result = { items: [], total: 0 };
      listAuditEvents.mockResolvedValue(result);
      await expect(controller.listCbbAuditEvents(request, { category: 'CHANGES', limit: 25, offset: 50 })).resolves.toBe(result);
      expect(listAuditEvents).toHaveBeenCalledWith({ tenantId, factoryId, userId }, { category: 'CHANGES', limit: 25, offset: 50 });
    });

    // ==========================================================
    // FEEDBACK
    // ==========================================================

    it(
      'creates feedback in the verified factory scope',
      async () => {
        createFeedback
          .mockResolvedValue({
            id:
              'f0000000-0000-0000-0000-000000000001',
          });

        await controller.createFeedback(
          request,
          {
            subject_type:
              'ENTITY',

            subject_id:
              proposalId,

            feedback_type:
              'INCORRECT',

            payload_json:
              {
                note:
                  'Incorrect node',
              },
          },
        );

        expect(
          createFeedback,
        ).toHaveBeenCalledWith(
          tenantId,
          factoryId,
          userId,
          {
            subjectType:
              'ENTITY',

            subjectId:
              proposalId,

            feedbackType:
              'INCORRECT',

            payload: {
              note:
                'Incorrect node',
            },
          },
        );
      },
    );

    it('creates a feedback-linked proposal only after reviewer target lookup and target ACL', async () => {
      const feedbackId = 'f0000000-0000-4000-8000-000000000001';
      const predecessorId = 'f0000000-0000-4000-8000-000000000099';
      const target = { feedbackId, targetType: 'ENTITY', targetId: proposalId, supersedesProposalId: predecessorId };
      const body = {
        proposal_type: 'CORRECT_ENTITY',
        proposed_state: 'PROPOSED',
        proposed_payload: { name: 'Canonical Entity' },
        reason: 'Apply the accepted correction to the current blueprint target.',
        supersedes_proposal_id: predecessorId,
      };
      const proposal = { id: proposalId, status: 'PENDING', sourceFeedbackId: feedbackId };
      getFeedbackProposalTarget.mockResolvedValue(target);
      createChangeProposal.mockResolvedValue(proposal);

      await expect(controller.createFeedbackChangeProposal(request, feedbackId, body as never)).resolves.toBe(proposal);

      expect(getFeedbackProposalTarget).toHaveBeenCalledWith(tenantId, factoryId, userId, feedbackId);
      expect(assertTargetWriteAccess).toHaveBeenCalledWith(
        { tenantId, factoryId, userId }, 'ENTITY', proposalId,
      );
      expect(createChangeProposal).toHaveBeenCalledWith(tenantId, factoryId, userId, {
        targetType: 'ENTITY',
        targetId: proposalId,
        proposalType: 'CORRECT_ENTITY',
        proposedState: 'PROPOSED',
        proposedPayload: { name: 'Canonical Entity' },
        reason: body.reason,
        sourceFeedbackId: feedbackId,
        supersedesProposalId: predecessorId,
      });
    });

    it('lists only the current submitter feedback in authenticated factory scope', async () => {
      const result = { items: [{ id: proposalId }], total: 1, limit: 25, offset: 50, hasMore: false };
      listOwnFeedback.mockResolvedValue(result);
      await expect(controller.listOwnFeedback(request, {
        subject_type: 'ENTITY',
        feedback_type: 'INCORRECT',
        limit: 25,
        offset: 50,
      })).resolves.toBe(result);
      expect(listOwnFeedback).toHaveBeenCalledWith(tenantId, factoryId, userId, {
        subjectType: 'ENTITY',
        feedbackType: 'INCORRECT',
        limit: 25,
        offset: 50,
      });
    });

    it('lists reviewer inbox from authenticated tenant/factory scope and bounded filters', async () => {
      const result = { items: [{ id: proposalId, reviewStatus: 'OPEN' }], total: 1, limit: 25, offset: 50, hasMore: false };
      listFeedbackReviewInbox.mockResolvedValue(result);
      await expect(controller.listFeedbackReviewInbox(request, {
        status: 'OPEN', limit: 25, offset: 50,
      })).resolves.toBe(result);
      expect(listFeedbackReviewInbox).toHaveBeenCalledWith(tenantId, factoryId, userId, {
        status: 'OPEN', limit: 25, offset: 50,
      });
    });

    it('lists immutable feedback decision history using verified factory identity', async () => {
      const result = { items: [{ reviewStatus: 'ACKNOWLEDGED', reviewVersion: 1 }], total: 1 };
      listFeedbackReviewHistory.mockResolvedValue(result);
      await expect(controller.listFeedbackReviewHistory(request, proposalId, {
        limit: 25, offset: 0,
      })).resolves.toBe(result);
      expect(listFeedbackReviewHistory).toHaveBeenCalledWith(
        tenantId, factoryId, userId, proposalId, { limit: 25, offset: 0 },
      );
    });

    it('records a version-fenced feedback decision using the authenticated reviewer identity', async () => {
      const body = {
        review_status: 'RESOLVED',
        expected_version: 2,
        decision_reason: 'The attached process evidence confirms the corrective action was completed.',
        submitter_response: 'We verified the corrected process record and resolved your feedback.',
      };
      const result = { feedbackId: proposalId, reviewStatus: 'RESOLVED', reviewVersion: 3 };
      decideBusinessFeedbackReview.mockResolvedValue(result);
      await expect(controller.decideFeedbackReview(request, proposalId, body as never)).resolves.toBe(result);
      expect(decideBusinessFeedbackReview).toHaveBeenCalledWith(tenantId, factoryId, userId, proposalId, {
        reviewStatus: 'RESOLVED',
        expectedVersion: 2,
        decisionReason: body.decision_reason,
        submitterResponse: body.submitter_response,
      });
    });

    // ==========================================================
    // AUTH CONTEXT
    // ==========================================================

    it(
      'rejects a missing verified factory context',
      async () => {
        await expect(
          controller.getBusinessModel(
            {} as never,
          ),
        ).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      },
    );
  },
);
