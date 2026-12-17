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
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
  });
}

export const cbbEvidenceStates = EVIDENCE_STATES;
export const cbbTargetTypes = TARGET_TYPES;
export const cbbConflictStatuses = CONFLICT_STATUSES;
export const cbbChangeProposalStatuses = CHANGE_PROPOSAL_STATUSES;

export const cbbEvidenceLinkTypes = EVIDENCE_LINK_TYPES;
export const cbbEvidenceVisibilities = EVIDENCE_VISIBILITIES;
