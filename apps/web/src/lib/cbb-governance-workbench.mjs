const EVIDENCE_STATES = Object.freeze([
  "VERIFIED",
  "INFERRED",
  "PROPOSED",
  "CONFLICTING",
  "STALE",
]);
const TARGET_TYPES = Object.freeze([
  "BLUEPRINT",
  "ENTITY",
  "RELATION",
  "PROCESS",
  "PROCESS_STEP",
  "RULE",
  "TERM",
  "EXCEPTION",
]);
const CONFLICT_STATUSES = Object.freeze(["OPEN", "RESOLVED", "DISMISSED"]);
const CHANGE_PROPOSAL_STATUSES = Object.freeze(["PENDING", "APPROVED", "REJECTED", "CANCELLED"]);
const EVIDENCE_LINK_TYPES = Object.freeze(["SUPPORTS", "CONTRADICTS", "SUPERSEDES", "RELATED_TO"]);
const EVIDENCE_VISIBILITIES = Object.freeze(["INTERNAL", "RESTRICTED"]);
const EVIDENCE_REVIEW_DECISIONS = Object.freeze(["ACCEPT", "REJECT", "REQUEST_REVISION"]);
const CONFLICT_ACTIONS = Object.freeze(["RESOLVE", "DISMISS"]);
const STALENESS_ACTIONS = Object.freeze(["MARK_STALE", "DISMISS"]);
const TERMINOLOGY_ALIAS_ACTIONS = Object.freeze(["VERIFY", "MARK_STALE"]);
const IMPACT_SOURCE_TYPES = Object.freeze(["ENTITY", "RELATION", "PROCESS", "PROCESS_STEP", "RULE", "TERM", "EXCEPTION"]);
const IMPACT_TARGET_TYPES = Object.freeze(["PROCESS", "RULE", "TERM", "EXCEPTION", "KPI", "ORDER", "ANALYST_WORKFLOW", "SYSTEM", "OTHER"]);
const IMPACT_RELATION_TYPES = Object.freeze(["DEPENDS_ON", "AFFECTS", "OWNED_BY", "MEASURES", "CONSUMED_BY", "BLOCKS", "RELATED_TO"]);
const FEEDBACK_SUBJECT_TYPES = Object.freeze(["BLUEPRINT", "ENTITY", "RELATION", "PROCESS", "PROCESS_STEP", "RULE", "TERM", "EXCEPTION", "CHANGE_PROPOSAL", "CONFLICT", "EVIDENCE"]);
const FEEDBACK_REVIEW_STATUSES = Object.freeze(["OPEN", "ACKNOWLEDGED", "IN_PROGRESS", "RESOLVED", "DISMISSED"]);
const FEEDBACK_REVIEW_DECISIONS = Object.freeze(["ACKNOWLEDGED", "IN_PROGRESS", "RESOLVED", "DISMISSED"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AUDIT_CATEGORIES = Object.freeze(["ALL","CHANGES","EVIDENCE","CONFLICTS","ACCESS","STALENESS","TERMINOLOGY","IMPACT","ROLLBACK","FEEDBACK"]);

function requiredRequest(request) {
  if (typeof request !== "function") {
    throw new Error("An authenticated, factory-scoped session request function is required.");
  }
  return request;
}

function enumValue(value, allowed, label) {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = String(value).trim().toUpperCase();
  if (!allowed.includes(normalized)) {
    throw new Error(label + " must be one of: " + allowed.join(", ") + ".");
  }
  return normalized;
}

function uuid(value, label) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!UUID_PATTERN.test(normalized)) {
    throw new Error(label + " must be a valid UUID.");
  }
  return normalized;
}

function boundedInteger(value, label, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(label + " must be an integer between " + minimum + " and " + maximum + ".");
  }
  return value;
}

function queryString(entries) {
  const selected = entries.filter((entry) =>
    entry[1] !== undefined && entry[1] !== null && entry[1] !== "");
  return selected.length
    ? "?" + selected.map((entry) =>
      encodeURIComponent(entry[0]) + "=" + encodeURIComponent(String(entry[1]))).join("&")
    : "";
}

function listBounds(limit, offset) {
  return {
    limit: boundedInteger(limit, "Page limit", 1, 200),
    offset: boundedInteger(offset, "Page offset", 0, 100000),
  };
}

export function createCbbGovernanceClient({ request }) {
  const sessionRequest = requiredRequest(request);
  const root = "/v1/business-model";

  return Object.freeze({
    async getBusinessModel() {
      return sessionRequest(root);
    },

    async getBusinessMap() {
      return sessionRequest(root + "/map");
    },

    async getVersionMap({ versionId: versionIdInput } = {}) {
      const versionId = uuid(versionIdInput, "Blueprint version ID");
      return sessionRequest(root + "/versions/" + versionId + "/map");
    },

    async listProcesses() {
      return sessionRequest(root + "/processes");
    },

    async getProcess({ processId: processIdInput } = {}) {
      const processId = uuid(processIdInput, "Process ID");
      return sessionRequest(root + "/processes/" + processId);
    },

    async listVersions() {
      return sessionRequest(root + "/versions");
    },

    async listAccessTargets() {
      return sessionRequest(root + "/access/targets");
    },

    async listImportableResearchDocuments({ limit: limitInput = 50, offset: offsetInput = 0 } = {}) {
      const limit = boundedInteger(limitInput, "Research import page limit", 1, 100);
      const offset = boundedInteger(offsetInput, "Research import offset", 0, 100000);
      return sessionRequest(root + "/evidence/research-sources" + queryString([["limit", limit], ["offset", offset]]));
    },

    async importResearchDocument({
      sourceId: sourceIdInput,
      documentId: documentIdInput,
      targetType: targetTypeInput,
      targetId: targetIdInput,
      linkType: linkTypeInput,
      reason: reasonInput,
    } = {}) {
      const sourceId = uuid(sourceIdInput, "Research source ID");
      const documentId = uuid(documentIdInput, "Research document ID");
      const targetType = enumValue(targetTypeInput, TARGET_TYPES, "Evidence target type");
      if (!targetType) throw new Error("Evidence target type is required.");
      const targetId = uuid(targetIdInput, "Evidence target ID");
      const linkType = enumValue(linkTypeInput, EVIDENCE_LINK_TYPES, "Evidence link type");
      if (!linkType) throw new Error("Evidence link type is required.");
      const reason = reasonInput === undefined || reasonInput === null ? undefined : String(reasonInput).trim();
      if (reason && reason.length > 1000) throw new Error("Research import reason cannot exceed 1000 characters.");
      return sessionRequest(root + "/evidence/research-import", {
        method: "POST",
        body: {
          source_id: sourceId, document_id: documentId, target_type: targetType,
          target_id: targetId, link_type: linkType, ...(reason ? { reason } : {}),
        },
      });
    },

    async reviewEvidence({
      evidenceId: evidenceIdInput,
      decision: decisionInput,
      expectedRevisionNo: expectedRevisionNoInput,
      reason: reasonInput,
    } = {}) {
      const evidenceId = uuid(evidenceIdInput, "Evidence ID");
      const decision = enumValue(decisionInput, EVIDENCE_REVIEW_DECISIONS, "Evidence review decision");
      if (!decision) throw new Error("Evidence review decision is required.");
      const expectedRevisionNo = boundedInteger(expectedRevisionNoInput, "Expected evidence revision", 1, 2147483647);
      const reason = typeof reasonInput === "string" ? reasonInput.trim() : "";
      if (reason.length < 10 || reason.length > 2000) {
        throw new Error("Evidence review reason must contain 10-2000 characters.");
      }
      return sessionRequest(root + "/evidence/" + evidenceId + "/review", {
        method: "POST",
        body: { decision, expected_revision_no: expectedRevisionNo, reason },
      });
    },

    async listEvidence({
      state: stateInput,
      sourceType: sourceTypeInput,
      targetType: targetTypeInput,
      targetId: targetIdInput,
      limit: limitInput = 50,
      offset: offsetInput = 0,
    } = {}) {
      const state = enumValue(stateInput, EVIDENCE_STATES, "Evidence state");
      const sourceType = sourceTypeInput === undefined || sourceTypeInput === null || sourceTypeInput === ""
        ? undefined
        : String(sourceTypeInput).trim().toUpperCase();
      if (sourceType && sourceType.length > 100) throw new Error("Evidence source type cannot exceed 100 characters.");
      const targetType = enumValue(targetTypeInput, TARGET_TYPES, "Evidence target type");
      const targetId = targetIdInput === undefined || targetIdInput === null || targetIdInput === ""
        ? undefined
        : uuid(targetIdInput, "Evidence target ID");
      if ((targetType === undefined) !== (targetId === undefined)) {
        throw new Error("Evidence target type and target ID must be supplied together.");
      }
      const bounds = listBounds(limitInput, offsetInput);
      return sessionRequest(root + "/evidence" + queryString([
        ["state", state],
        ["source_type", sourceType],
        ["target_type", targetType],
        ["target_id", targetId],
        ["limit", bounds.limit],
        ["offset", bounds.offset],
      ]));
    },

    async listConflicts({
      status: statusInput,
      subjectType: subjectTypeInput,
      limit: limitInput = 50,
      offset: offsetInput = 0,
    } = {}) {
      const status = enumValue(statusInput, CONFLICT_STATUSES, "Conflict status");
      const subjectType = enumValue(subjectTypeInput, TARGET_TYPES, "Conflict subject type");
      const bounds = listBounds(limitInput, offsetInput);
      return sessionRequest(root + "/conflicts" + queryString([
        ["status", status],
        ["subject_type", subjectType],
        ["limit", bounds.limit],
        ["offset", bounds.offset],
      ]));
    },

    async listStaleness() {
      return sessionRequest(root + "/staleness");
    },


    async getStalenessReviewHistory({
      reviewId: reviewIdInput,
      limit: limitInput = 50,
      offset: offsetInput = 0,
    } = {}) {
      const reviewId = uuid(reviewIdInput, "Staleness review ID");
      const limit = boundedInteger(limitInput, "Staleness history page limit", 1, 100);
      const offset = boundedInteger(offsetInput, "Staleness history page offset", 0, 10000);
      return sessionRequest(root + "/staleness/" + reviewId + "/history" + queryString([
        ["limit", limit],
        ["offset", offset],
      ]));
    },

    async listStalenessPolicies() {
      return sessionRequest(root + "/staleness/policies");
    },

    async updateStalenessPolicy({ targetType: targetTypeInput, staleAfterDays: staleAfterDaysInput } = {}) {
      const targetType = enumValue(targetTypeInput, TARGET_TYPES.filter((value) => value !== "BLUEPRINT"), "Staleness target type");
      if (!targetType) throw new Error("Staleness target type is required.");
      const staleAfterDays = boundedInteger(staleAfterDaysInput, "Staleness policy days", 1, 3650);
      return sessionRequest(root + "/staleness/policies/" + targetType, {
        method: "PUT",
        body: { stale_after_days: staleAfterDays },
      });
    },

    async listStalenessOwnerInbox() {
      return sessionRequest(root + "/staleness/owner-inbox");
    },


    async listTerminology({ search: searchInput } = {}) {
      const search = searchInput === undefined || searchInput === null
        ? undefined
        : String(searchInput).trim();
      if (search && search.length > 300) {
        throw new Error("Terminology search cannot exceed 300 characters.");
      }
      return sessionRequest(root + "/terminology" + queryString([
        ["search", search],
      ]));
    },


    async listRestrictedEvidence({
      state: stateInput,
      sourceType: sourceTypeInput,
      targetType: targetTypeInput,
      targetId: targetIdInput,
      limit: limitInput = 50,
      offset: offsetInput = 0,
    } = {}) {
      const state = enumValue(stateInput, EVIDENCE_STATES, "Evidence state");
      const sourceType = sourceTypeInput === undefined || sourceTypeInput === null || sourceTypeInput === ""
        ? undefined
        : String(sourceTypeInput).trim().toUpperCase();
      if (sourceType && sourceType.length > 100) throw new Error("Evidence source type cannot exceed 100 characters.");
      const targetType = enumValue(targetTypeInput, TARGET_TYPES, "Evidence target type");
      const targetId = targetIdInput === undefined || targetIdInput === null || targetIdInput === ""
        ? undefined
        : uuid(targetIdInput, "Evidence target ID");
      if ((targetType === undefined) !== (targetId === undefined)) {
        throw new Error("Evidence target type and target ID must be supplied together.");
      }
      const bounds = listBounds(limitInput, offsetInput);
      return sessionRequest(root + "/evidence/restricted" + queryString([
        ["state", state],
        ["source_type", sourceType],
        ["target_type", targetType],
        ["target_id", targetId],
        ["limit", bounds.limit],
        ["offset", bounds.offset],
      ]));
    },

    async getEvidenceHistory({ evidenceId: evidenceIdInput, visibility: visibilityInput = "INTERNAL" } = {}) {
      const evidenceId = uuid(evidenceIdInput, "Evidence ID");
      const visibility = enumValue(visibilityInput, EVIDENCE_VISIBILITIES, "Evidence visibility");
      const path = visibility === "RESTRICTED"
        ? root + "/evidence/restricted/" + evidenceId + "/history"
        : root + "/evidence/" + evidenceId + "/history";
      return sessionRequest(path);
    },

    async createEvidence({
      sourceType: sourceTypeInput,
      sourceRef: sourceRefInput,
      sourceKey: sourceKeyInput,
      sourceSystem: sourceSystemInput,
      sourceRecordId: sourceRecordIdInput,
      sourceVersion: sourceVersionInput,
      sourceUri: sourceUriInput,
      sourceTimestamp: sourceTimestampInput,
      contentHash: contentHashInput,
      evidenceGrade: evidenceGradeInput,
      confidence: confidenceInput,
      state: stateInput = "PROPOSED",
      visibility: visibilityInput = "INTERNAL",
      metadata: metadataInput = {},
      supersedesEvidenceId: supersedesEvidenceIdInput,
    } = {}) {
      const requiredText = (value, label, max) => {
        const text = typeof value === "string" ? value.trim() : "";
        if (!text || text.length > max) throw new Error(label + " must contain 1-" + max + " characters.");
        return text;
      };
      const optionalText = (value, label, max) => {
        if (value === undefined || value === null || value === "") return undefined;
        return requiredText(value, label, max);
      };
      const sourceType = requiredText(sourceTypeInput, "Evidence source type", 100).toUpperCase();
      const sourceRef = requiredText(sourceRefInput, "Evidence source reference", 1000);
      const sourceKey = optionalText(sourceKeyInput, "Evidence source key", 1000);
      const sourceSystem = optionalText(sourceSystemInput, "Source system", 150);
      const sourceRecordId = optionalText(sourceRecordIdInput, "Source record ID", 300);
      const sourceVersion = optionalText(sourceVersionInput, "Source version", 150);
      const sourceUri = optionalText(sourceUriInput, "Source URI", 2000);
      if (sourceUri) {
        let parsed;
        try { parsed = new URL(sourceUri); } catch { throw new Error("Source URI must be a valid HTTP(S) URL."); }
        if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Source URI must use HTTP or HTTPS.");
      }
      const sourceTimestamp = requiredText(sourceTimestampInput, "Source timestamp", 80);
      if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(sourceTimestamp) || !Number.isFinite(Date.parse(sourceTimestamp))) {
        throw new Error("Source timestamp must be ISO-8601 with an explicit timezone.");
      }
      const contentHash = requiredText(contentHashInput, "SHA-256 content hash", 64).toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(contentHash)) throw new Error("SHA-256 content hash must contain exactly 64 hexadecimal characters.");
      const evidenceGrade = optionalText(evidenceGradeInput, "Evidence grade", 50)?.toUpperCase();
      const confidence = confidenceInput === undefined || confidenceInput === null || confidenceInput === ""
        ? undefined
        : Number(confidenceInput);
      if (confidence !== undefined && (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)) {
        throw new Error("Confidence must be between 0 and 1.");
      }
      const state = enumValue(stateInput, EVIDENCE_STATES, "Evidence state");
      const visibility = enumValue(visibilityInput, EVIDENCE_VISIBILITIES, "Evidence visibility");
      const metadata = metadataInput === null || metadataInput === undefined ? {} : metadataInput;
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
        throw new Error("Evidence metadata must be a JSON object.");
      }
      if (new TextEncoder().encode(JSON.stringify(metadata)).length > 16384) {
        throw new Error("Evidence metadata cannot exceed 16 KiB.");
      }
      const supersedesEvidenceId = supersedesEvidenceIdInput
        ? uuid(supersedesEvidenceIdInput, "Superseded evidence ID")
        : undefined;
      return sessionRequest(root + "/evidence", {
        method: "POST",
        body: {
          source_type: sourceType,
          source_ref: sourceRef,
          ...(sourceKey ? { source_key: sourceKey } : {}),
          ...(sourceSystem ? { source_system: sourceSystem } : {}),
          ...(sourceRecordId ? { source_record_id: sourceRecordId } : {}),
          ...(sourceVersion ? { source_version: sourceVersion } : {}),
          ...(sourceUri ? { source_uri: sourceUri } : {}),
          source_timestamp: sourceTimestamp,
          content_hash: contentHash,
          ...(evidenceGrade ? { evidence_grade: evidenceGrade } : {}),
          ...(confidence !== undefined ? { confidence } : {}),
          ...(state ? { state } : {}),
          ...(visibility ? { visibility } : {}),
          metadata,
          ...(supersedesEvidenceId ? { supersedes_evidence_id: supersedesEvidenceId } : {}),
        },
      });
    },

    async createEvidenceLink({
      evidenceId: evidenceIdInput,
      targetType: targetTypeInput,
      targetId: targetIdInput,
      linkType: linkTypeInput,
      reason: reasonInput,
    } = {}) {
      const evidenceId = uuid(evidenceIdInput, "Evidence ID");
      const targetType = enumValue(targetTypeInput, TARGET_TYPES, "Evidence target type");
      if (!targetType) throw new Error("Evidence target type is required.");
      const targetId = uuid(targetIdInput, "Evidence target ID");
      const linkType = enumValue(linkTypeInput, EVIDENCE_LINK_TYPES, "Evidence link type");
      if (!linkType) throw new Error("Evidence link type is required.");
      const reason = reasonInput === undefined || reasonInput === null ? undefined : String(reasonInput).trim();
      if (reason && reason.length > 1000) throw new Error("Evidence link reason cannot exceed 1000 characters.");
      return sessionRequest(root + "/evidence/" + evidenceId + "/links", {
        method: "POST",
        body: {
          target_type: targetType,
          target_id: targetId,
          link_type: linkType,
          ...(reason ? { reason } : {}),
        },
      });
    },



    async listAuditEvents({ category: categoryInput = 'ALL', limit: limitInput = 50, offset: offsetInput = 0 } = {}) {
      const category = enumValue(categoryInput, AUDIT_CATEGORIES, 'CBB audit category') ?? 'ALL';
      const bounds = listBounds(limitInput, offsetInput);
      if (bounds.limit > 100) throw new Error('Audit page limit must be between 1 and 100.');
      if (bounds.offset > 1000) throw new Error('Audit page offset must be between 0 and 1000.');
      return sessionRequest(root + '/audit' + queryString([['category', category], ['limit', bounds.limit], ['offset', bounds.offset]]));
    },

    async listRollbackHistory() {
      return sessionRequest(root + "/rollback-history");
    },

    async listRollbackRequests() {
      return sessionRequest(root + "/versions/rollback-requests");
    },

    async createRollbackRequest({
      sourceVersionId: sourceVersionIdInput,
      expectedCurrentVersionId: expectedCurrentVersionIdInput,
      reason: reasonInput,
      correlationId: correlationIdInput,
    } = {}) {
      const sourceVersionId = uuid(sourceVersionIdInput, "Rollback source version ID");
      const expectedCurrentVersionId = uuid(expectedCurrentVersionIdInput, "Expected current version ID");
      if (sourceVersionId === expectedCurrentVersionId) {
        throw new Error("Rollback source version is already the current version.");
      }
      const reason = typeof reasonInput === "string" ? reasonInput.trim() : "";
      if (reason.length < 10 || reason.length > 2000) {
        throw new Error("Rollback reason must contain 10-2000 characters.");
      }
      const correlationId = correlationIdInput
        ? uuid(correlationIdInput, "Rollback correlation ID")
        : undefined;
      return sessionRequest(root + "/versions/rollback-requests", {
        method: "POST",
        body: {
          source_version_id: sourceVersionId,
          expected_current_version_id: expectedCurrentVersionId,
          reason,
          ...(correlationId ? { correlation_id: correlationId } : {}),
        },
      });
    },

    async decideRollbackRequest({
      requestId: requestIdInput,
      requirementId: requirementIdInput,
      decision: decisionInput,
      expectedVersion: expectedVersionInput,
      reason: reasonInput,
    } = {}) {
      const requestId = uuid(requestIdInput, "Rollback request ID");
      const requirementId = uuid(requirementIdInput, "Rollback owner requirement ID");
      const decision = enumValue(decisionInput, ["APPROVE", "REJECT"], "Rollback owner decision");
      const expectedVersion = boundedInteger(expectedVersionInput, "Rollback request version", 1, 2147483647);
      const reason = typeof reasonInput === "string" ? reasonInput.trim() : "";
      if (reason.length < 10 || reason.length > 2000) {
        throw new Error("Owner decision reason must contain 10-2000 characters.");
      }
      return sessionRequest(root + "/versions/rollback-requests/" + requestId + "/decision", {
        method: "POST",
        body: {
          requirement_id: requirementId,
          decision,
          expected_version: expectedVersion,
          reason,
        },
      });
    },

    async rollbackToVersion({
      approvalRequestId: approvalRequestIdInput,
      sourceVersionId: sourceVersionIdInput,
      expectedCurrentVersionId: expectedCurrentVersionIdInput,
      reason: reasonInput,
      correlationId: correlationIdInput,
    } = {}) {
      const approvalRequestId = uuid(approvalRequestIdInput, "Approved rollback request ID");
      const sourceVersionId = uuid(sourceVersionIdInput, "Rollback source version ID");
      const expectedCurrentVersionId = uuid(expectedCurrentVersionIdInput, "Expected current version ID");
      if (sourceVersionId === expectedCurrentVersionId) {
        throw new Error("Rollback source version is already the current version.");
      }
      const reason = typeof reasonInput === "string" ? reasonInput.trim() : "";
      if (reason.length < 10 || reason.length > 2000) throw new Error("Rollback reason must contain 10-2000 characters.");
      const correlationId = correlationIdInput
        ? uuid(correlationIdInput, "Rollback correlation ID")
        : undefined;
      return sessionRequest(root + "/versions/rollback", {
        method: "POST",
        body: {
          approval_request_id: approvalRequestId,
          source_version_id: sourceVersionId,
          expected_current_version_id: expectedCurrentVersionId,
          reason,
          ...(correlationId ? { correlation_id: correlationId } : {}),
        },
      });
    },

    async listFeedbackReviewInbox({
      status: statusInput = "OPEN",
      limit: limitInput = 50,
      offset: offsetInput = 0,
    } = {}) {
      const status = enumValue(statusInput, FEEDBACK_REVIEW_STATUSES, "Feedback review status") ?? "OPEN";
      const limit = boundedInteger(limitInput, "Feedback review page limit", 1, 100);
      const offset = boundedInteger(offsetInput, "Feedback review page offset", 0, 100000);
      return sessionRequest(root + "/feedback/review-inbox" + queryString([
        ["status", status],
        ["limit", limit],
        ["offset", offset],
      ]));
    },

    async createFeedbackChangeProposal({
      feedbackId: feedbackIdInput,
      proposalType: proposalTypeInput,
      proposedState: proposedStateInput,
      proposedPayload: proposedPayloadInput = {},
      reason: reasonInput,
      supersedesProposalId: supersedesProposalIdInput,
    } = {}) {
      const feedbackId = uuid(feedbackIdInput, "Business feedback ID");
      const proposalType = typeof proposalTypeInput === "string" ? proposalTypeInput.trim() : "";
      if (!proposalType || proposalType.length > 100) {
        throw new Error("Proposal type is required and cannot exceed 100 characters.");
      }
      const proposedState = enumValue(proposedStateInput, EVIDENCE_STATES, "Proposed evidence state");
      if (proposedPayloadInput === null || typeof proposedPayloadInput !== "object" || Array.isArray(proposedPayloadInput)) {
        throw new Error("Proposed payload must be a JSON object.");
      }
      const reason = reasonInput === undefined || reasonInput === null ? undefined : String(reasonInput).trim();
      if (reason !== undefined && (reason.length < 10 || reason.length > 2000)) {
        throw new Error("Feedback proposal reason must contain 10-2000 characters.");
      }
      const supersedesProposalId = supersedesProposalIdInput === undefined || supersedesProposalIdInput === null
        ? undefined
        : uuid(supersedesProposalIdInput, "Predecessor change proposal ID");
      return sessionRequest(root + "/feedback/" + feedbackId + "/change-proposal", {
        method: "POST",
        body: {
          proposal_type: proposalType,
          ...(proposedState ? { proposed_state: proposedState } : {}),
          proposed_payload: proposedPayloadInput,
          ...(reason ? { reason } : {}),
          ...(supersedesProposalId ? { supersedes_proposal_id: supersedesProposalId } : {}),
        },
      });
    },

    async getFeedbackReviewHistory({
      feedbackId: feedbackIdInput,
      limit: limitInput = 50,
      offset: offsetInput = 0,
    } = {}) {
      const feedbackId = uuid(feedbackIdInput, "Business feedback ID");
      const limit = boundedInteger(limitInput, "Feedback review history page limit", 1, 100);
      const offset = boundedInteger(offsetInput, "Feedback review history page offset", 0, 100000);
      return sessionRequest(root + "/feedback/" + feedbackId + "/review-history" + queryString([
        ["limit", limit],
        ["offset", offset],
      ]));
    },

    async decideFeedbackReview({
      feedbackId: feedbackIdInput,
      reviewStatus: reviewStatusInput,
      expectedVersion: expectedVersionInput,
      decisionReason: decisionReasonInput,
      submitterResponse: submitterResponseInput,
    } = {}) {
      const feedbackId = uuid(feedbackIdInput, "Business feedback ID");
      const reviewStatus = enumValue(reviewStatusInput, FEEDBACK_REVIEW_DECISIONS, "Feedback review decision");
      if (!reviewStatus) throw new Error("Feedback review decision is required.");
      const expectedVersion = boundedInteger(expectedVersionInput, "Feedback review version", 0, 2147483646);
      const decisionReason = typeof decisionReasonInput === "string" ? decisionReasonInput.trim() : "";
      if (decisionReason.length < 10 || decisionReason.length > 2000) {
        throw new Error("Feedback decision reason must contain 10-2000 characters.");
      }
      const submitterResponse = submitterResponseInput === undefined || submitterResponseInput === null
        ? undefined
        : String(submitterResponseInput).trim();
      if (submitterResponse !== undefined && (submitterResponse.length < 10 || submitterResponse.length > 2000)) {
        throw new Error("Submitter response must contain 10-2000 characters.");
      }
      if (["RESOLVED", "DISMISSED"].includes(reviewStatus) && !submitterResponse) {
        throw new Error("A submitter response is required to resolve or dismiss feedback.");
      }
      return sessionRequest(root + "/feedback/" + feedbackId + "/decision", {
        method: "POST",
        body: {
          review_status: reviewStatus,
          expected_version: expectedVersion,
          decision_reason: decisionReason,
          ...(submitterResponse ? { submitter_response: submitterResponse } : {}),
        },
      });
    },

    async listOwnFeedback({
      subjectType: subjectTypeInput,
      feedbackType: feedbackTypeInput,
      limit: limitInput = 50,
      offset: offsetInput = 0,
    } = {}) {
      const subjectType = enumValue(subjectTypeInput, FEEDBACK_SUBJECT_TYPES, "Business feedback subject type");
      const feedbackType = feedbackTypeInput === undefined || feedbackTypeInput === null
        ? undefined
        : String(feedbackTypeInput).trim();
      if (feedbackType !== undefined && (!feedbackType || feedbackType.length > 100)) {
        throw new Error("Feedback type filter must contain 1-100 characters.");
      }
      const limit = boundedInteger(limitInput, "Feedback history page limit", 1, 100);
      const offset = boundedInteger(offsetInput, "Feedback history page offset", 0, 100000);
      return sessionRequest(root + "/feedback" + queryString([
        ["subject_type", subjectType],
        ["feedback_type", feedbackType],
        ["limit", limit],
        ["offset", offset],
      ]));
    },

    async createBusinessFeedback({
      subjectType: subjectTypeInput,
      subjectId: subjectIdInput,
      feedbackType: feedbackTypeInput,
      payload: payloadInput = {},
    } = {}) {
      const subjectType = enumValue(subjectTypeInput, FEEDBACK_SUBJECT_TYPES, "Business feedback subject type");
      if (!subjectType) throw new Error("Business feedback subject type is required.");
      const subjectId = uuid(subjectIdInput, "Business feedback subject ID");
      const feedbackType = typeof feedbackTypeInput === "string" ? feedbackTypeInput.trim() : "";
      if (!feedbackType || feedbackType.length > 100) throw new Error("Feedback type must contain 1-100 characters.");
      const payload = payloadInput === null || payloadInput === undefined ? {} : payloadInput;
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("Business feedback payload must be a JSON object.");
      }
      if (new TextEncoder().encode(JSON.stringify(payload)).length > 16384) {
        throw new Error("Business feedback payload cannot exceed 16 KiB.");
      }
      return sessionRequest(root + "/feedback", {
        method: "POST",
        body: {
          subject_type: subjectType,
          subject_id: subjectId,
          feedback_type: feedbackType,
          payload_json: payload,
        },
      });
    },

    async getConflictHistory({ conflictId: conflictIdInput } = {}) {
      const conflictId = uuid(conflictIdInput, "Conflict ID");
      return sessionRequest(root + "/conflicts/" + conflictId + "/history");
    },

    async decideConflict({
      conflictId: conflictIdInput,
      action: actionInput,
      expectedVersion: expectedVersionInput,
      reason: reasonInput,
      resolutionReference: resolutionReferenceInput,
      resolutionEvidenceId: resolutionEvidenceIdInput,
    } = {}) {
      const conflictId = uuid(conflictIdInput, "Conflict ID");
      const action = enumValue(actionInput, CONFLICT_ACTIONS, "Conflict action");
      if (!action) throw new Error("Conflict action is required.");
      const expectedVersion = boundedInteger(expectedVersionInput, "Expected conflict version", 1, 2147483647);
      const reason = typeof reasonInput === "string" ? reasonInput.trim() : "";
      if (reason.length < 10 || reason.length > 2000) throw new Error("Conflict reason must contain 10-2000 characters.");
      const resolutionReference = typeof resolutionReferenceInput === "string" ? resolutionReferenceInput.trim() : "";
      if (resolutionReference.length < 10 || resolutionReference.length > 2000) {
        throw new Error("Resolution reference must contain 10-2000 characters.");
      }
      const resolutionEvidenceId = resolutionEvidenceIdInput
        ? uuid(resolutionEvidenceIdInput, "Resolution evidence ID")
        : undefined;
      if (action === "RESOLVE" && !resolutionEvidenceId) {
        throw new Error("A resolution evidence ID attached to this conflict is required to resolve it.");
      }
      return sessionRequest(root + "/conflicts/" + conflictId + "/decision", {
        method: "POST",
        body: {
          action,
          expected_version: expectedVersion,
          reason,
          resolution_reference: resolutionReference,
          ...(resolutionEvidenceId ? { resolution_evidence_id: resolutionEvidenceId } : {}),
        },
      });
    },

    async scanStaleness() {
      return sessionRequest(root + "/staleness/scan", { method: "POST", body: {} });
    },

    async decideStalenessOwnerTask({
      requestId: requestIdInput,
      action: actionInput,
      expectedRequestVersion: expectedVersionInput,
      reason: reasonInput,
    } = {}) {
      const requestId = uuid(requestIdInput, "Owner reconfirmation request ID");
      const action = enumValue(actionInput, ["RECONFIRM", "MARK_STALE"], "Owner decision");
      if (!action) throw new Error("Owner decision is required.");
      const expectedRequestVersion = boundedInteger(expectedVersionInput, "Expected owner request version", 1, 2147483647);
      const reason = typeof reasonInput === "string" ? reasonInput.trim() : "";
      if (reason.length < 10 || reason.length > 2000) throw new Error("Owner decision reason must contain 10-2000 characters.");
      return sessionRequest(root + "/staleness/owner-inbox/" + requestId + "/decision", {
        method: "POST",
        body: { action, expected_request_version: expectedRequestVersion, reason },
      });
    },

    async decideStaleness({
      reviewId: reviewIdInput,
      action: actionInput,
      expectedVersion: expectedVersionInput,
      reason: reasonInput,
    } = {}) {
      const reviewId = uuid(reviewIdInput, "Staleness review ID");
      const action = enumValue(actionInput, STALENESS_ACTIONS, "Staleness action");
      if (!action) throw new Error("Staleness action is required.");
      const expectedVersion = boundedInteger(expectedVersionInput, "Expected staleness version", 1, 2147483647);
      const reason = typeof reasonInput === "string" ? reasonInput.trim() : "";
      if (reason.length < 10 || reason.length > 2000) throw new Error("Staleness reason must contain 10-2000 characters.");
      return sessionRequest(root + "/staleness/" + reviewId + "/decision", {
        method: "POST",
        body: { action, expected_version: expectedVersion, reason },
      });
    },

    async resolveTerminology({
      term: termInput,
      sourceSystem: sourceSystemInput,
      languageCode: languageCodeInput,
    } = {}) {
      const term = typeof termInput === "string" ? termInput.trim() : "";
      if (!term || term.length > 300) throw new Error("Terminology term is required and cannot exceed 300 characters.");
      const sourceSystem = sourceSystemInput === undefined || sourceSystemInput === null || sourceSystemInput === ""
        ? undefined : String(sourceSystemInput).trim();
      const languageCode = languageCodeInput === undefined || languageCodeInput === null || languageCodeInput === ""
        ? undefined : String(languageCodeInput).trim();
      if (sourceSystem && sourceSystem.length > 150) throw new Error("Source system cannot exceed 150 characters.");
      if (languageCode && languageCode.length > 20) throw new Error("Language code cannot exceed 20 characters.");
      return sessionRequest(root + "/terminology/resolve" + queryString([
        ["term", term],
        ["source_system", sourceSystem],
        ["language_code", languageCode],
      ]));
    },

    async createTerminologyAlias({
      alias: aliasInput,
      canonicalTerm: canonicalTermInput,
      languageCode: languageCodeInput,
      sourceSystem: sourceSystemInput,
      metadata: metadataInput = {},
    } = {}) {
      const alias = typeof aliasInput === "string" ? aliasInput.trim() : "";
      const canonicalTerm = typeof canonicalTermInput === "string" ? canonicalTermInput.trim() : "";
      if (!alias || alias.length > 300) throw new Error("Alias must contain 1-300 characters.");
      if (!canonicalTerm || canonicalTerm.length > 300) throw new Error("Canonical term must contain 1-300 characters.");
      if (alias.normalize("NFKC").toLocaleLowerCase() === canonicalTerm.normalize("NFKC").toLocaleLowerCase()) {
        throw new Error("Alias must differ from its canonical term.");
      }
      const languageCode = languageCodeInput === undefined || languageCodeInput === null || languageCodeInput === ""
        ? undefined : String(languageCodeInput).trim();
      const sourceSystem = sourceSystemInput === undefined || sourceSystemInput === null || sourceSystemInput === ""
        ? undefined : String(sourceSystemInput).trim();
      if (languageCode && languageCode.length > 20) throw new Error("Language code cannot exceed 20 characters.");
      if (sourceSystem && sourceSystem.length > 150) throw new Error("Source system cannot exceed 150 characters.");
      const metadata = metadataInput === null || metadataInput === undefined ? {} : metadataInput;
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) throw new Error("Terminology metadata must be a JSON object.");
      if (new TextEncoder().encode(JSON.stringify(metadata)).length > 8192) throw new Error("Terminology metadata cannot exceed 8 KiB.");
      return sessionRequest(root + "/terminology/aliases", {
        method: "POST",
        body: {
          alias,
          canonical_term: canonicalTerm,
          ...(languageCode ? { language_code: languageCode } : {}),
          ...(sourceSystem ? { source_system: sourceSystem } : {}),
          metadata,
        },
      });
    },

    async decideTerminologyAlias({
      aliasId: aliasIdInput,
      action: actionInput,
      expectedVersion: expectedVersionInput,
      reason: reasonInput,
    } = {}) {
      const aliasId = uuid(aliasIdInput, "Terminology alias ID");
      const action = enumValue(actionInput, TERMINOLOGY_ALIAS_ACTIONS, "Terminology alias action");
      if (!action) throw new Error("Terminology alias action is required.");
      const expectedVersion = boundedInteger(expectedVersionInput, "Expected alias version", 1, 2147483647);
      const reason = typeof reasonInput === "string" ? reasonInput.trim() : "";
      if (reason.length < 10 || reason.length > 2000) throw new Error("Terminology alias reason must contain 10-2000 characters.");
      return sessionRequest(root + "/terminology/aliases/" + aliasId + "/decision", {
        method: "POST",
        body: { action, expected_version: expectedVersion, reason },
      });
    },

    async createImpactLink({
      sourceType: sourceTypeInput,
      sourceId: sourceIdInput,
      impactedType: impactedTypeInput,
      impactedRef: impactedRefInput,
      impactType: impactTypeInput,
      description: descriptionInput,
      metadata: metadataInput = {},
    } = {}) {
      const rawSourceType = String(sourceTypeInput ?? "").trim().toUpperCase();
      if (rawSourceType === "BLUEPRINT") throw new Error("Impact source type cannot be BLUEPRINT.");
      const sourceType = enumValue(rawSourceType, IMPACT_SOURCE_TYPES, "Impact source type");
      if (!sourceType) throw new Error("Impact source type is required.");
      const sourceId = uuid(sourceIdInput, "Impact source ID");
      const impactedType = enumValue(impactedTypeInput, IMPACT_TARGET_TYPES, "Impacted type");
      if (!impactedType) throw new Error("Impacted type is required.");
      const impactedRef = typeof impactedRefInput === "string" ? impactedRefInput.trim() : "";
      if (!impactedRef || impactedRef.length > 300) throw new Error("Impacted reference must contain 1-300 characters.");
      const impactType = enumValue(impactTypeInput, IMPACT_RELATION_TYPES, "Impact relationship type");
      const description = descriptionInput === undefined || descriptionInput === null || descriptionInput === ""
        ? undefined : String(descriptionInput).trim();
      if (description && description.length > 2000) throw new Error("Impact description cannot exceed 2000 characters.");
      const metadata = metadataInput === null || metadataInput === undefined ? {} : metadataInput;
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) throw new Error("Impact metadata must be a JSON object.");
      if (new TextEncoder().encode(JSON.stringify(metadata)).length > 8192) throw new Error("Impact metadata cannot exceed 8 KiB.");
      return sessionRequest(root + "/impact-links", {
        method: "POST",
        body: {
          source_type: sourceType,
          source_id: sourceId,
          impacted_type: impactedType,
          impacted_ref: impactedRef,
          ...(impactType ? { impact_type: impactType } : {}),
          ...(description ? { description } : {}),
          metadata,
        },
      });
    },

    async getImpactTrace({
      targetType: targetTypeInput,
      targetId: targetIdInput,
      depth: depthInput = 3,
    } = {}) {
      const targetType = enumValue(targetTypeInput, TARGET_TYPES, "Impact trace target type");
      if (!targetType || targetType === "BLUEPRINT") {
        throw new Error("Impact trace requires a typed graph target, not BLUEPRINT.");
      }
      const targetId = uuid(targetIdInput, "Impact trace target ID");
      const depth = boundedInteger(depthInput, "Impact trace depth", 1, 5);
      return sessionRequest(root + "/impact/" + targetType + "/" + targetId + queryString([["depth", depth]]));
    },

    async listChangeProposals({
      status: statusInput,
      targetType: targetTypeInput,
      limit: limitInput = 50,
      offset: offsetInput = 0,
    } = {}) {
      const status = enumValue(statusInput, CHANGE_PROPOSAL_STATUSES, "Change proposal status");
      const targetType = enumValue(targetTypeInput, TARGET_TYPES, "Change proposal target type");
      const limit = boundedInteger(limitInput, "Page limit", 1, 100);
      const offset = boundedInteger(offsetInput, "Page offset", 0, 100000);
      return sessionRequest(root + "/changes" + queryString([
        ["status", status],
        ["target_type", targetType],
        ["limit", limit],
        ["offset", offset],
      ]));
    },

    async createChangeProposal({
      targetType: targetTypeInput,
      targetId: targetIdInput,
      proposalType: proposalTypeInput,
      proposedState: proposedStateInput,
      proposedPayload: proposedPayloadInput = {},
      reason: reasonInput,
    } = {}) {
      const targetType = enumValue(targetTypeInput, TARGET_TYPES, "Change proposal target type");
      if (!targetType) throw new Error("Change proposal target type is required.");
      const targetId = targetIdInput === undefined || targetIdInput === null || targetIdInput === ""
        ? undefined
        : uuid(targetIdInput, "Change proposal target ID");
      const proposalType = typeof proposalTypeInput === "string" ? proposalTypeInput.trim() : "";
      if (!proposalType || proposalType.length > 100) {
        throw new Error("Proposal type is required and cannot exceed 100 characters.");
      }
      const proposedState = enumValue(proposedStateInput, EVIDENCE_STATES, "Proposed evidence state");
      if (proposedPayloadInput === null || typeof proposedPayloadInput !== "object" || Array.isArray(proposedPayloadInput)) {
        throw new Error("Proposed payload must be a JSON object.");
      }
      const reason = reasonInput === undefined || reasonInput === null ? undefined : String(reasonInput).trim();
      if (reason && reason.length > 2000) throw new Error("Proposal reason cannot exceed 2000 characters.");
      return sessionRequest(root + "/changes", {
        method: "POST",
        body: {
          target_type: targetType,
          ...(targetId ? { target_id: targetId } : {}),
          proposal_type: proposalType,
          ...(proposedState ? { proposed_state: proposedState } : {}),
          proposed_payload: proposedPayloadInput,
          ...(reason ? { reason } : {}),
        },
      });
    },


    async promoteChangeProposal({ proposalId: proposalIdInput } = {}) {
      const proposalId = uuid(proposalIdInput, "Change proposal ID");
      return sessionRequest(root + "/changes/" + proposalId + "/promote", {
        method: "POST",
      });
    },

    async approveChangeProposal({ proposalId: proposalIdInput, reason: reasonInput } = {}) {
      const proposalId = uuid(proposalIdInput, "Change proposal ID");
      const reason = reasonInput === undefined || reasonInput === null ? undefined : String(reasonInput).trim();
      if (reason && reason.length > 2000) throw new Error("Decision reason cannot exceed 2000 characters.");
      return sessionRequest(root + "/changes/" + proposalId + "/approve", {
        method: "POST",
        body: reason ? { reason } : {},
      });
    },

    async rejectChangeProposal({ proposalId: proposalIdInput, reason: reasonInput } = {}) {
      const proposalId = uuid(proposalIdInput, "Change proposal ID");
      const reason = typeof reasonInput === "string" ? reasonInput.trim() : "";
      if (!reason) throw new Error("A decision reason is required when rejecting a proposal.");
      if (reason.length > 2000) throw new Error("Decision reason cannot exceed 2000 characters.");
      return sessionRequest(root + "/changes/" + proposalId + "/reject", {
        method: "POST",
        body: { reason },
      });
    },

    async cancelChangeProposal({
      proposalId: proposalIdInput,
      expectedStatus: expectedStatusInput,
      reason: reasonInput,
    } = {}) {
      const proposalId = uuid(proposalIdInput, "Change proposal ID");
      const expectedStatus = String(expectedStatusInput ?? "").trim().toUpperCase();
      if (!["PENDING", "APPROVED"].includes(expectedStatus)) {
        throw new Error("Expected change proposal status must be PENDING or APPROVED.");
      }
      const reason = typeof reasonInput === "string" ? reasonInput.trim() : "";
      if (reason.length < 10 || reason.length > 2000) {
        throw new Error("Cancellation reason must contain 10–2000 characters.");
      }
      return sessionRequest(root + "/changes/" + proposalId + "/cancel", {
        method: "POST",
        body: { expected_status: expectedStatus, reason },
      });
    },
  });
}

export const cbbEvidenceStates = EVIDENCE_STATES;
export const cbbTargetTypes = TARGET_TYPES;
export const cbbConflictStatuses = CONFLICT_STATUSES;
export const cbbChangeProposalStatuses = CHANGE_PROPOSAL_STATUSES;

export const cbbEvidenceLinkTypes = EVIDENCE_LINK_TYPES;
export const cbbEvidenceVisibilities = EVIDENCE_VISIBILITIES;

export const cbbConflictActions = CONFLICT_ACTIONS;
export const cbbStalenessActions = STALENESS_ACTIONS;
export const cbbTerminologyAliasActions = TERMINOLOGY_ALIAS_ACTIONS;
export const cbbImpactSourceTypes = IMPACT_SOURCE_TYPES;
export const cbbImpactTargetTypes = IMPACT_TARGET_TYPES;
export const cbbImpactRelationTypes = IMPACT_RELATION_TYPES;

export const cbbFeedbackSubjectTypes = FEEDBACK_SUBJECT_TYPES;

export const cbbFeedbackReviewStatuses = FEEDBACK_REVIEW_STATUSES;
export const cbbFeedbackReviewDecisions = FEEDBACK_REVIEW_DECISIONS;
