export type CbbEvidenceState =
  | "VERIFIED"
  | "INFERRED"
  | "PROPOSED"
  | "CONFLICTING"
  | "STALE";

export type CbbTargetType =
  | "BLUEPRINT"
  | "ENTITY"
  | "RELATION"
  | "PROCESS"
  | "PROCESS_STEP"
  | "RULE"
  | "TERM"
  | "EXCEPTION";

export type CbbConflictStatus = "OPEN" | "RESOLVED" | "DISMISSED";

export interface CbbVersionMapQuery {
  versionId: string;
}

export interface CbbProcessQuery {
  processId: string;
}

export interface CbbEvidenceQuery {
  state?: CbbEvidenceState;
  sourceType?: string;
  targetType?: CbbTargetType;
  targetId?: string;
  limit?: number;
  offset?: number;
}

export interface CbbConflictQuery {
  status?: CbbConflictStatus;
  subjectType?: CbbTargetType;
  limit?: number;
  offset?: number;
}

export interface CbbTerminologyQuery {
  search?: string;
}

export type CbbAuditCategory = 'ALL' | 'CHANGES' | 'EVIDENCE' | 'CONFLICTS' | 'ACCESS' | 'STALENESS' | 'TERMINOLOGY' | 'IMPACT' | 'ROLLBACK' | 'FEEDBACK';
export interface CbbAuditQuery { category?: CbbAuditCategory; limit?: number; offset?: number; }

export interface CbbGovernanceClient {
  getBusinessModel(): Promise<unknown>;
  getBusinessMap(): Promise<unknown>;
  getVersionMap(query: CbbVersionMapQuery): Promise<unknown>;
  listProcesses(): Promise<unknown>;
  getProcess(query: CbbProcessQuery): Promise<unknown>;
  listVersions(): Promise<unknown>;
  listAccessTargets(): Promise<unknown>;
  listImportableResearchDocuments(query?: { limit?: number; offset?: number }): Promise<unknown>;
  importResearchDocument(input: CbbImportResearchEvidenceInput): Promise<unknown>;
  listEvidence(query?: CbbEvidenceQuery): Promise<unknown>;
  listRestrictedEvidence(query?: CbbEvidenceQuery): Promise<unknown>;
  getEvidenceHistory(input: CbbEvidenceHistoryQuery): Promise<unknown>;
  reviewEvidence(input: CbbEvidenceReviewInput): Promise<unknown>;
  createEvidence(input: CbbCreateEvidenceInput): Promise<unknown>;
  createEvidenceLink(input: CbbCreateEvidenceLinkInput): Promise<unknown>;
  listConflicts(query?: CbbConflictQuery): Promise<unknown>;
  listStaleness(): Promise<unknown>;
  getStalenessReviewHistory(input: { reviewId: string; limit?: number; offset?: number }): Promise<unknown>;
  listStalenessPolicies(): Promise<unknown>;
  updateStalenessPolicy(input: CbbUpdateStalenessPolicyInput): Promise<unknown>;
  listStalenessOwnerInbox(): Promise<unknown>;
  listRollbackHistory(): Promise<unknown>;
  listRollbackRequests(): Promise<unknown>;
  createRollbackRequest(input: CbbCreateRollbackRequestInput): Promise<unknown>;
  decideRollbackRequest(input: CbbDecideRollbackRequestInput): Promise<unknown>;
  listAuditEvents(query?: CbbAuditQuery): Promise<unknown>;
  rollbackToVersion(input: CbbRollbackInput): Promise<unknown>;
  createBusinessFeedback(input: CbbCreateBusinessFeedbackInput): Promise<unknown>;
  listOwnFeedback(query?: CbbFeedbackQuery): Promise<unknown>;
  listFeedbackReviewInbox(query?: CbbFeedbackReviewInboxQuery): Promise<unknown>;
  getFeedbackReviewHistory(query: CbbFeedbackReviewHistoryQuery): Promise<unknown>;
  decideFeedbackReview(input: CbbDecideFeedbackReviewInput): Promise<unknown>;
  createFeedbackChangeProposal(input: CbbCreateFeedbackChangeProposalInput): Promise<unknown>;
  getConflictHistory(input: CbbConflictHistoryQuery): Promise<unknown>;
  decideConflict(input: CbbDecideConflictInput): Promise<unknown>;
  scanStaleness(): Promise<unknown>;
  decideStaleness(input: CbbDecideStalenessInput): Promise<unknown>;
  decideStalenessOwnerTask(input: CbbDecideOwnerReconfirmationInput): Promise<unknown>;
  resolveTerminology(input: CbbResolveTerminologyInput): Promise<unknown>;
  createTerminologyAlias(input: CbbCreateTerminologyAliasInput): Promise<unknown>;
  decideTerminologyAlias(input: CbbDecideTerminologyAliasInput): Promise<unknown>;
  createImpactLink(input: CbbCreateImpactLinkInput): Promise<unknown>;
  getImpactTrace(input: CbbImpactTraceQuery): Promise<unknown>;
  listTerminology(query?: CbbTerminologyQuery): Promise<unknown>;
  listChangeProposals(query?: CbbChangeProposalQuery): Promise<unknown>;
  createChangeProposal(input: CbbCreateChangeProposalInput): Promise<unknown>;
  promoteChangeProposal(input: { proposalId: string }): Promise<unknown>;
  approveChangeProposal(input: CbbChangeProposalDecisionInput): Promise<unknown>;
  rejectChangeProposal(input: CbbRejectChangeProposalInput): Promise<unknown>;
  cancelChangeProposal(input: CbbCancelChangeProposalInput): Promise<unknown>;
}

export function createCbbGovernanceClient(options: {
  request: (path: string, options?: {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: unknown;
  }) => Promise<unknown>;
}): CbbGovernanceClient;

export const cbbEvidenceStates: readonly CbbEvidenceState[];
export const cbbTargetTypes: readonly CbbTargetType[];
export const cbbConflictStatuses: readonly CbbConflictStatus[];


export type CbbChangeProposalStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";

export interface CbbChangeProposalQuery {
  status?: CbbChangeProposalStatus;
  targetType?: CbbTargetType;
  limit?: number;
  offset?: number;
}

export interface CbbCreateChangeProposalInput {
  targetType: CbbTargetType;
  targetId?: string;
  proposalType: string;
  proposedState?: CbbEvidenceState;
  proposedPayload?: Record<string, unknown>;
  reason?: string;
}

export interface CbbChangeProposalDecisionInput {
  proposalId: string;
  reason?: string;
}

export interface CbbRejectChangeProposalInput {
  proposalId: string;
  reason: string;
}

export interface CbbCancelChangeProposalInput {
  proposalId: string;
  expectedStatus: "PENDING" | "APPROVED";
  reason: string;
}

export const cbbChangeProposalStatuses: readonly CbbChangeProposalStatus[];


export type CbbEvidenceVisibility = "INTERNAL" | "RESTRICTED";
export type CbbEvidenceReviewDecision = "ACCEPT" | "REJECT" | "REQUEST_REVISION";
export interface CbbEvidenceReviewInput {
  evidenceId: string;
  decision: CbbEvidenceReviewDecision;
  expectedRevisionNo: number;
  reason: string;
}
export type CbbEvidenceLinkType = "SUPPORTS" | "CONTRADICTS" | "SUPERSEDES" | "RELATED_TO";

export interface CbbEvidenceHistoryQuery {
  evidenceId: string;
  visibility?: CbbEvidenceVisibility;
}

export interface CbbCreateEvidenceInput {
  sourceType: string;
  sourceRef: string;
  sourceKey?: string;
  sourceSystem?: string;
  sourceRecordId?: string;
  sourceVersion?: string;
  sourceUri?: string;
  sourceTimestamp: string;
  contentHash: string;
  evidenceGrade?: string;
  confidence?: number;
  state?: CbbEvidenceState;
  visibility?: CbbEvidenceVisibility;
  metadata?: Record<string, unknown>;
  supersedesEvidenceId?: string;
}

export interface CbbCreateEvidenceLinkInput {
  evidenceId: string;
  targetType: CbbTargetType;
  targetId: string;
  linkType: CbbEvidenceLinkType;
  reason?: string;
}

export const cbbEvidenceLinkTypes: readonly CbbEvidenceLinkType[];
export const cbbEvidenceVisibilities: readonly CbbEvidenceVisibility[];


export type CbbConflictAction = "RESOLVE" | "DISMISS";
export type CbbStalenessAction = "MARK_STALE" | "DISMISS";
export type CbbTerminologyAliasAction = "VERIFY" | "MARK_STALE";
export type CbbImpactSourceType = Exclude<CbbTargetType, "BLUEPRINT">;
export type CbbImpactTargetType =
  | "PROCESS" | "RULE" | "TERM" | "EXCEPTION" | "KPI" | "ORDER"
  | "ANALYST_WORKFLOW" | "SYSTEM" | "OTHER";
export type CbbImpactRelationType =
  | "DEPENDS_ON" | "AFFECTS" | "OWNED_BY" | "MEASURES" | "CONSUMED_BY" | "BLOCKS" | "RELATED_TO";

export interface CbbConflictHistoryQuery { conflictId: string }
export interface CbbDecideConflictInput {
  conflictId: string;
  action: CbbConflictAction;
  expectedVersion: number;
  reason: string;
  resolutionReference: string;
  resolutionEvidenceId?: string;
}
export interface CbbUpdateStalenessPolicyInput { targetType: CbbImpactSourceType; staleAfterDays: number }
export interface CbbDecideOwnerReconfirmationInput {
  requestId: string;
  action: "RECONFIRM" | "MARK_STALE";
  expectedRequestVersion: number;
  reason: string;
}
export interface CbbDecideStalenessInput {
  reviewId: string;
  action: CbbStalenessAction;
  expectedVersion: number;
  reason: string;
}
export interface CbbResolveTerminologyInput {
  term: string;
  sourceSystem?: string;
  languageCode?: string;
}
export interface CbbCreateTerminologyAliasInput {
  alias: string;
  canonicalTerm: string;
  languageCode?: string;
  sourceSystem?: string;
  metadata?: Record<string, unknown>;
}
export interface CbbDecideTerminologyAliasInput {
  aliasId: string;
  action: CbbTerminologyAliasAction;
  expectedVersion: number;
  reason: string;
}
export interface CbbCreateImpactLinkInput {
  sourceType: CbbImpactSourceType;
  sourceId: string;
  impactedType: CbbImpactTargetType;
  impactedRef: string;
  impactType?: CbbImpactRelationType;
  description?: string;
  metadata?: Record<string, unknown>;
}
export interface CbbImpactTraceQuery {
  targetType: CbbImpactSourceType;
  targetId: string;
  depth?: number;
}

export const cbbConflictActions: readonly CbbConflictAction[];
export const cbbStalenessActions: readonly CbbStalenessAction[];
export const cbbTerminologyAliasActions: readonly CbbTerminologyAliasAction[];
export const cbbImpactSourceTypes: readonly CbbImpactSourceType[];
export const cbbImpactTargetTypes: readonly CbbImpactTargetType[];
export const cbbImpactRelationTypes: readonly CbbImpactRelationType[];


export type CbbFeedbackSubjectType =
  | "BLUEPRINT" | "ENTITY" | "RELATION" | "PROCESS" | "PROCESS_STEP" | "RULE"
  | "TERM" | "EXCEPTION" | "CHANGE_PROPOSAL" | "CONFLICT" | "EVIDENCE";

export interface CbbCreateRollbackRequestInput {
  sourceVersionId: string;
  expectedCurrentVersionId: string;
  reason: string;
  correlationId?: string;
}

export interface CbbDecideRollbackRequestInput {
  requestId: string;
  requirementId: string;
  decision: "APPROVE" | "REJECT";
  expectedVersion: number;
  reason: string;
}

export interface CbbRollbackInput {
  approvalRequestId: string;
  sourceVersionId: string;
  expectedCurrentVersionId: string;
  reason: string;
  correlationId?: string;
}

export interface CbbFeedbackQuery {
  subjectType?: CbbFeedbackSubjectType;
  feedbackType?: string;
  limit?: number;
  offset?: number;
}

export interface CbbCreateBusinessFeedbackInput {
  subjectType: CbbFeedbackSubjectType;
  subjectId: string;
  feedbackType: string;
  payload?: Record<string, unknown>;
}

export const cbbFeedbackSubjectTypes: readonly CbbFeedbackSubjectType[];

export type CbbFeedbackReviewStatus = "OPEN" | "ACKNOWLEDGED" | "IN_PROGRESS" | "RESOLVED" | "DISMISSED";
export type CbbFeedbackReviewDecision = Exclude<CbbFeedbackReviewStatus, "OPEN">;

export interface CbbFeedbackReviewInboxQuery {
  status?: CbbFeedbackReviewStatus;
  limit?: number;
  offset?: number;
}
export interface CbbFeedbackReviewHistoryQuery {
  feedbackId: string;
  limit?: number;
  offset?: number;
}
export interface CbbDecideFeedbackReviewInput {
  feedbackId: string;
  reviewStatus: CbbFeedbackReviewDecision;
  expectedVersion: number;
  decisionReason: string;
  submitterResponse?: string;
}
export interface CbbCreateFeedbackChangeProposalInput {
  feedbackId: string;
  proposalType: string;
  proposedState?: CbbEvidenceState;
  proposedPayload?: Record<string, unknown>;
  reason?: string;
  /** Exact latest cancelled predecessor; required when the source feedback already has a proposal. */
  supersedesProposalId?: string;
}

export const cbbFeedbackReviewStatuses: readonly CbbFeedbackReviewStatus[];
export const cbbFeedbackReviewDecisions: readonly CbbFeedbackReviewDecision[];

export interface CbbImportResearchEvidenceInput {
  sourceId: string;
  documentId: string;
  targetType: CbbTargetType;
  targetId: string;
  linkType: CbbEvidenceLinkType;
  reason?: string;
}
