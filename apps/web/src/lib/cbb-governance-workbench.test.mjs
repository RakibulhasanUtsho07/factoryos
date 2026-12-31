import assert from "node:assert/strict";
import test from "node:test";

import {
  createCbbGovernanceClient,
  cbbConflictStatuses,
  cbbEvidenceStates,
  cbbTargetTypes,
} from "./cbb-governance-workbench.mjs";

const VERSION_ID = "123e4567-e89b-42d3-a456-426614174000";
const PROCESS_ID = "123e4567-e89b-42d3-a456-426614174001";
const TARGET_ID = "123e4567-e89b-42d3-a456-426614174002";

function createClient() {
  const calls = [];
  const client = createCbbGovernanceClient({
    request: async (path, options = {}) => {
      calls.push({ path, options });
      return { accepted: true };
    },
  });
  return { client, calls };
}

test("business model, business map, current processes and versions use exact read routes", async () => {
  const { client, calls } = createClient();
  await client.getBusinessModel();
  await client.getBusinessMap();
  await client.listProcesses();
  await client.listVersions();

  assert.deepEqual(calls, [
    { path: "/v1/business-model", options: {} },
    { path: "/v1/business-model/map", options: {} },
    { path: "/v1/business-model/processes", options: {} },
    { path: "/v1/business-model/versions", options: {} },
  ]);
});

test("historical map and process detail validate UUIDs before requesting", async () => {
  const { client, calls } = createClient();
  await client.getVersionMap({ versionId: VERSION_ID.toUpperCase() });
  await client.getProcess({ processId: PROCESS_ID });

  assert.deepEqual(calls, [
    { path: "/v1/business-model/versions/" + VERSION_ID + "/map", options: {} },
    { path: "/v1/business-model/processes/" + PROCESS_ID, options: {} },
  ]);
});

test("internal evidence query uses backend filters and bounded pagination", async () => {
  const { client, calls } = createClient();
  await client.listEvidence({
    state: "verified",
    targetType: "entity",
    targetId: TARGET_ID,
    limit: 75,
    offset: 150,
  });

  assert.equal(
    calls[0].path,
    "/v1/business-model/evidence?state=VERIFIED&target_type=ENTITY&target_id="
      + TARGET_ID + "&limit=75&offset=150",
  );
  assert.deepEqual(calls[0].options, {});
  assert.deepEqual(cbbEvidenceStates, ["VERIFIED", "INFERRED", "PROPOSED", "CONFLICTING", "STALE"]);
});

test("evidence review posts a version-fenced decision with a meaningful reason", async () => {
  const { client, calls } = createClient();
  await client.reviewEvidence({
    evidenceId: TARGET_ID.toUpperCase(),
    decision: "accept",
    expectedRevisionNo: 3,
    reason: "Reviewed the current evidence provenance and claim.",
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/evidence/" + TARGET_ID + "/review",
    options: {
      method: "POST",
      body: {
        decision: "ACCEPT",
        expected_revision_no: 3,
        reason: "Reviewed the current evidence provenance and claim.",
      },
    },
  }]);
});

test("evidence review rejects invalid decisions, identifiers, revisions and reasons before requesting", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.reviewEvidence({ evidenceId: "bad", decision: "ACCEPT", expectedRevisionNo: 1, reason: "Reviewed current evidence." }), /Evidence ID/i);
  await assert.rejects(client.reviewEvidence({ evidenceId: TARGET_ID, decision: "VERIFY", expectedRevisionNo: 1, reason: "Reviewed current evidence." }), /review decision/i);
  await assert.rejects(client.reviewEvidence({ evidenceId: TARGET_ID, decision: "ACCEPT", expectedRevisionNo: 0, reason: "Reviewed current evidence." }), /Expected evidence revision/i);
  await assert.rejects(client.reviewEvidence({ evidenceId: TARGET_ID, decision: "ACCEPT", expectedRevisionNo: 1, reason: "short" }), /10-2000 characters/i);
  await assert.rejects(client.reviewEvidence({ evidenceId: TARGET_ID, decision: "ACCEPT", expectedRevisionNo: 1, reason: "x".repeat(2001) }), /10-2000 characters/i);
  assert.equal(calls.length, 0);
});

test("evidence target type and target ID must be supplied as a pair", async () => {
  const { client, calls } = createClient();

  await assert.rejects(
    client.listEvidence({ targetType: "ENTITY" }),
    /must be supplied together/i,
  );
  await assert.rejects(
    client.listEvidence({ targetId: TARGET_ID }),
    /must be supplied together/i,
  );
  assert.equal(calls.length, 0);
});

test("evidence rejects invalid states, target types and pagination before requesting", async () => {
  const { client, calls } = createClient();

  await assert.rejects(client.listEvidence({ state: "UNKNOWN" }), /Evidence state/i);
  await assert.rejects(client.listEvidence({ targetType: "CUSTOMER" }), /target type/i);
  await assert.rejects(client.listEvidence({ limit: 201 }), /between 1 and 200/i);
  await assert.rejects(client.listEvidence({ offset: 100001 }), /between 0 and 100000/i);
  assert.equal(calls.length, 0);
});

test("conflict query supports only backend status and subject filters", async () => {
  const { client, calls } = createClient();
  await client.listConflicts({
    status: "open",
    subjectType: "process_step",
    limit: 20,
    offset: 40,
  });

  assert.deepEqual(calls, [{
    path: "/v1/business-model/conflicts?status=OPEN&subject_type=PROCESS_STEP&limit=20&offset=40",
    options: {},
  }]);
  assert.deepEqual(cbbConflictStatuses, ["OPEN", "RESOLVED", "DISMISSED"]);
  assert.ok(cbbTargetTypes.includes("PROCESS_STEP"));
});

test("conflict query rejects unsupported statuses and pagination", async () => {
  const { client, calls } = createClient();

  await assert.rejects(client.listConflicts({ status: "PENDING" }), /Conflict status/i);
  await assert.rejects(client.listConflicts({ limit: 0 }), /between 1 and 200/i);
  await assert.rejects(client.listConflicts({ offset: -1 }), /between 0 and 100000/i);
  assert.equal(calls.length, 0);
});

test("staleness and terminology use read-only endpoints with bounded search", async () => {
  const { client, calls } = createClient();
  await client.listStaleness();
  await client.listTerminology({ search: "purchase order" });

  assert.deepEqual(calls, [
    { path: "/v1/business-model/staleness", options: {} },
    { path: "/v1/business-model/terminology?search=purchase%20order", options: {} },
  ]);
  await assert.rejects(client.listTerminology({ search: "x".repeat(301) }), /300 characters/i);
  assert.equal(calls.length, 2);
});

test("governance client requires the shared authenticated session request", () => {
  assert.throws(
    () => createCbbGovernanceClient({ request: null }),
    /authenticated.*session/i,
  );
});


test("change proposal listing applies backend filters and bounded pagination", async () => {
  const { client, calls } = createClient();
  await client.listChangeProposals({
    status: "pending",
    targetType: "entity",
    limit: 25,
    offset: 50,
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/changes?status=PENDING&target_type=ENTITY&limit=25&offset=50",
    options: {},
  }]);
});

test("change proposal listing rejects unsupported filters and out-of-range pagination", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.listChangeProposals({ status: "IN_REVIEW" }), /Change proposal status/i);
  await assert.rejects(client.listChangeProposals({ targetType: "CUSTOMER" }), /target type/i);
  await assert.rejects(client.listChangeProposals({ limit: 101 }), /between 1 and 100/i);
  await assert.rejects(client.listChangeProposals({ offset: 100001 }), /between 0 and 100000/i);
  assert.equal(calls.length, 0);
});

test("change proposal creation serializes the exact backend DTO", async () => {
  const { client, calls } = createClient();
  await client.createChangeProposal({
    targetType: "entity",
    targetId: TARGET_ID.toUpperCase(),
    proposalType: "UPDATE_ATTRIBUTE",
    proposedState: "proposed",
    proposedPayload: { attribute: "name", value: "Finished Goods" },
    reason: "Align the canonical label with the approved process glossary.",
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/changes",
    options: {
      method: "POST",
      body: {
        target_type: "ENTITY",
        target_id: TARGET_ID,
        proposal_type: "UPDATE_ATTRIBUTE",
        proposed_state: "PROPOSED",
        proposed_payload: { attribute: "name", value: "Finished Goods" },
        reason: "Align the canonical label with the approved process glossary.",
      },
    },
  }]);
});

test("change proposal creation permits a null target for a new blueprint object", async () => {
  const { client, calls } = createClient();
  await client.createChangeProposal({
    targetType: "ENTITY",
    proposalType: "CREATE_ENTITY",
    proposedPayload: { name: "Finished Goods", code: "FG" },
  });
  assert.deepEqual(calls[0].options.body, {
    target_type: "ENTITY",
    proposal_type: "CREATE_ENTITY",
    proposed_payload: { name: "Finished Goods", code: "FG" },
  });
});

test("change proposal creation rejects invalid target, state, type, payload and reason", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.createChangeProposal({
    targetType: "ENTITY", proposalType: "CREATE", targetId: "not-a-uuid",
  }), /target ID/i);
  await assert.rejects(client.createChangeProposal({
    targetType: "ENTITY", proposalType: "CREATE", proposedState: "UNKNOWN",
  }), /Proposed evidence state/i);
  await assert.rejects(client.createChangeProposal({
    targetType: "ENTITY", proposalType: " ",
  }), /Proposal type is required/i);
  await assert.rejects(client.createChangeProposal({
    targetType: "ENTITY", proposalType: "x".repeat(101),
  }), /100 characters/i);
  await assert.rejects(client.createChangeProposal({
    targetType: "ENTITY", proposalType: "CREATE", proposedPayload: [],
  }), /JSON object/i);
  await assert.rejects(client.createChangeProposal({
    targetType: "ENTITY", proposalType: "CREATE", reason: "x".repeat(2001),
  }), /2000 characters/i);
  assert.equal(calls.length, 0);
});

test("reviewed feedback creates a proposal through its feedback-bound route and exact DTO", async () => {
  const { client, calls } = createClient();
  await client.createFeedbackChangeProposal({
    feedbackId: TARGET_ID.toUpperCase(),
    proposalType: "CORRECT_ENTITY",
    proposedState: "proposed",
    proposedPayload: { name: "Canonical Entity" },
    reason: "Apply the accepted correction to the active blueprint target.",
    supersedesProposalId: VERSION_ID,
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/feedback/" + TARGET_ID + "/change-proposal",
    options: {
      method: "POST",
      body: {
        proposal_type: "CORRECT_ENTITY",
        proposed_state: "PROPOSED",
        proposed_payload: { name: "Canonical Entity" },
        reason: "Apply the accepted correction to the active blueprint target.",
        supersedes_proposal_id: VERSION_ID,
      },
    },
  }]);
});

test("feedback proposal client rejects invalid feedback IDs, proposal values and reasons before requesting", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.createFeedbackChangeProposal({
    feedbackId: "bad", proposalType: "CORRECT_ENTITY",
  }), /Business feedback ID/i);
  await assert.rejects(client.createFeedbackChangeProposal({
    feedbackId: TARGET_ID, proposalType: " ",
  }), /Proposal type is required/i);
  await assert.rejects(client.createFeedbackChangeProposal({
    feedbackId: TARGET_ID, proposalType: "x".repeat(101),
  }), /100 characters/i);
  await assert.rejects(client.createFeedbackChangeProposal({
    feedbackId: TARGET_ID, proposalType: "CORRECT_ENTITY", proposedState: "UNKNOWN",
  }), /Proposed evidence state/i);
  await assert.rejects(client.createFeedbackChangeProposal({
    feedbackId: TARGET_ID, proposalType: "CORRECT_ENTITY", proposedPayload: [],
  }), /JSON object/i);
  await assert.rejects(client.createFeedbackChangeProposal({
    feedbackId: TARGET_ID, proposalType: "CORRECT_ENTITY", supersedesProposalId: "not-a-uuid",
  }), /Predecessor change proposal ID/i);
  await assert.rejects(client.createFeedbackChangeProposal({
    feedbackId: TARGET_ID, proposalType: "CORRECT_ENTITY", reason: "short",
  }), /10-2000 characters/i);
  await assert.rejects(client.createFeedbackChangeProposal({
    feedbackId: TARGET_ID, proposalType: "CORRECT_ENTITY", reason: "x".repeat(2001),
  }), /10-2000 characters/i);
  assert.equal(calls.length, 0);
});

test("change proposal approval uses UUID-normalized endpoint and optional decision reason", async () => {
  const { client, calls } = createClient();
  await client.approveChangeProposal({
    proposalId: VERSION_ID.toUpperCase(),
    reason: "Evidence and target ownership verified.",
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/changes/" + VERSION_ID + "/approve",
    options: { method: "POST", body: { reason: "Evidence and target ownership verified." } },
  }]);
});

test("change proposal rejection requires a bounded reason", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.rejectChangeProposal({ proposalId: VERSION_ID, reason: " " }), /reason is required/i);
  await assert.rejects(client.rejectChangeProposal({ proposalId: VERSION_ID, reason: "x".repeat(2001) }), /2000 characters/i);
  await client.rejectChangeProposal({ proposalId: VERSION_ID, reason: "Target evidence is insufficient." });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/changes/" + VERSION_ID + "/reject",
    options: { method: "POST", body: { reason: "Target evidence is insufficient." } },
  }]);
});


test("restricted evidence uses its dedicated backend route and the same bounded filters", async () => {
  const { client, calls } = createClient();
  await client.listRestrictedEvidence({
    state: "stale",
    sourceType: "document",
    targetType: "entity",
    targetId: TARGET_ID,
    limit: 25,
    offset: 50,
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/evidence/restricted?state=STALE&source_type=DOCUMENT&target_type=ENTITY&target_id="
      + TARGET_ID + "&limit=25&offset=50",
    options: {},
  }]);
});

test("restricted evidence rejects a partial target filter and invalid source type", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.listRestrictedEvidence({ targetType: "ENTITY" }), /supplied together/i);
  await assert.rejects(client.listRestrictedEvidence({ sourceType: "x".repeat(101) }), /100 characters/i);
  assert.equal(calls.length, 0);
});

test("evidence history routes by visibility and validates UUID", async () => {
  const { client, calls } = createClient();
  await client.getEvidenceHistory({ evidenceId: TARGET_ID, visibility: "INTERNAL" });
  await client.getEvidenceHistory({ evidenceId: PROCESS_ID, visibility: "RESTRICTED" });
  assert.deepEqual(calls, [
    { path: "/v1/business-model/evidence/" + TARGET_ID + "/history", options: {} },
    { path: "/v1/business-model/evidence/restricted/" + PROCESS_ID + "/history", options: {} },
  ]);
  await assert.rejects(client.getEvidenceHistory({ evidenceId: "not-a-uuid" }), /Evidence ID/i);
});

test("evidence intake maps the exact DTO and normalizes validated fields", async () => {
  const { client, calls } = createClient();
  await client.createEvidence({
    sourceType: "document",
    sourceRef: "SOP:RECEIVING:REV-3",
    sourceKey: "SOP:RECEIVING",
    sourceSystem: "QMS",
    sourceRecordId: "DOC-102",
    sourceVersion: "3",
    sourceUri: "https://example.com/sop/receiving",
    sourceTimestamp: "2026-12-17T10:00:00Z",
    contentHash: "A".repeat(64),
    evidenceGrade: "primary",
    confidence: 0.9,
    state: "verified",
    visibility: "restricted",
    metadata: { department: "Quality" },
    supersedesEvidenceId: VERSION_ID,
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/evidence",
    options: {
      method: "POST",
      body: {
        source_type: "DOCUMENT",
        source_ref: "SOP:RECEIVING:REV-3",
        source_key: "SOP:RECEIVING",
        source_system: "QMS",
        source_record_id: "DOC-102",
        source_version: "3",
        source_uri: "https://example.com/sop/receiving",
        source_timestamp: "2026-12-17T10:00:00Z",
        content_hash: "a".repeat(64),
        evidence_grade: "PRIMARY",
        confidence: 0.9,
        state: "VERIFIED",
        visibility: "RESTRICTED",
        metadata: { department: "Quality" },
        supersedes_evidence_id: VERSION_ID,
      },
    },
  }]);
});

test("evidence intake validates timezone, digest, confidence, metadata, visibility and superseded ID", async () => {
  const { client, calls } = createClient();
  const base = { sourceType: "DOC", sourceRef: "DOC-1", sourceTimestamp: "2026-12-17T10:00:00Z", contentHash: "a".repeat(64) };
  await assert.rejects(client.createEvidence({ ...base, sourceTimestamp: "2026-12-17T10:00:00" }), /explicit timezone/i);
  await assert.rejects(client.createEvidence({ ...base, contentHash: "abc" }), /64 hexadecimal/i);
  await assert.rejects(client.createEvidence({ ...base, confidence: 1.1 }), /between 0 and 1/i);
  await assert.rejects(client.createEvidence({ ...base, visibility: "PUBLIC" }), /Evidence visibility/i);
  await assert.rejects(client.createEvidence({ ...base, metadata: [] }), /JSON object/i);
  await assert.rejects(client.createEvidence({ ...base, supersedesEvidenceId: "bad" }), /Superseded evidence ID/i);
  await assert.rejects(client.createEvidence({ ...base, sourceUri: "javascript:alert(1)" }), /HTTP or HTTPS/i);
  assert.equal(calls.length, 0);
});

test("evidence links use the existing idempotent backend route and exact DTO", async () => {
  const { client, calls } = createClient();
  await client.createEvidenceLink({
    evidenceId: VERSION_ID,
    targetType: "process_step",
    targetId: TARGET_ID,
    linkType: "contradicts",
    reason: "The current step definition conflicts with this signed instruction.",
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/evidence/" + VERSION_ID + "/links",
    options: {
      method: "POST",
      body: {
        target_type: "PROCESS_STEP",
        target_id: TARGET_ID,
        link_type: "CONTRADICTS",
        reason: "The current step definition conflicts with this signed instruction.",
      },
    },
  }]);
});

test("evidence links reject invalid UUIDs, relation types and excessive reasons before requesting", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.createEvidenceLink({
    evidenceId: "bad", targetType: "ENTITY", targetId: TARGET_ID, linkType: "SUPPORTS",
  }), /Evidence ID/i);
  await assert.rejects(client.createEvidenceLink({
    evidenceId: VERSION_ID, targetType: "ENTITY", targetId: TARGET_ID, linkType: "OWNS",
  }), /Evidence link type/i);
  await assert.rejects(client.createEvidenceLink({
    evidenceId: VERSION_ID, targetType: "ENTITY", targetId: TARGET_ID, linkType: "SUPPORTS", reason: "x".repeat(1001),
  }), /1000 characters/i);
  assert.equal(calls.length, 0);
});


test("evidence link requires explicit target and relationship types", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.createEvidenceLink({
    evidenceId: VERSION_ID, targetType: "", targetId: TARGET_ID, linkType: "SUPPORTS",
  }), /target type is required/i);
  await assert.rejects(client.createEvidenceLink({
    evidenceId: VERSION_ID, targetType: "ENTITY", targetId: TARGET_ID, linkType: "",
  }), /link type is required/i);
  assert.equal(calls.length, 0);
});


test("conflict history reads the exact factory-scoped conflict route", async () => {
  const { client, calls } = createClient();
  await client.getConflictHistory({ conflictId: VERSION_ID });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/conflicts/" + VERSION_ID + "/history",
    options: {},
  }]);
  await assert.rejects(client.getConflictHistory({ conflictId: "bad" }), /Conflict ID/i);
});

test("conflict decisions serialize optimistic version, rationale and attached resolution evidence", async () => {
  const { client, calls } = createClient();
  await client.decideConflict({
    conflictId: VERSION_ID,
    action: "resolve",
    expectedVersion: 3,
    reason: "Signed specification confirms the approved receiving process.",
    resolutionReference: "QMS deviation record QMS-2026-00124",
    resolutionEvidenceId: TARGET_ID,
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/conflicts/" + VERSION_ID + "/decision",
    options: {
      method: "POST",
      body: {
        action: "RESOLVE",
        expected_version: 3,
        reason: "Signed specification confirms the approved receiving process.",
        resolution_reference: "QMS deviation record QMS-2026-00124",
        resolution_evidence_id: TARGET_ID,
      },
    },
  }]);
});

test("conflict dismissal permits no resolution evidence but still requires version and reference", async () => {
  const { client, calls } = createClient();
  await client.decideConflict({
    conflictId: VERSION_ID,
    action: "DISMISS",
    expectedVersion: 1,
    reason: "The difference is an obsolete source mapping.",
    resolutionReference: "Change control CC-00024",
  });
  assert.equal(calls[0].options.body.action, "DISMISS");
  assert.equal("resolution_evidence_id" in calls[0].options.body, false);
});

test("conflict decisions reject missing evidence for RESOLVE, short reasons and bad versions", async () => {
  const { client, calls } = createClient();
  const base = {
    conflictId: VERSION_ID,
    action: "RESOLVE",
    expectedVersion: 1,
    reason: "A sufficiently long reason.",
    resolutionReference: "A sufficiently long reference.",
  };
  await assert.rejects(client.decideConflict({ ...base, resolutionEvidenceId: undefined }), /resolution evidence ID/i);
  await assert.rejects(client.decideConflict({ ...base, reason: "short" , resolutionEvidenceId: TARGET_ID}), /10-2000/i);
  await assert.rejects(client.decideConflict({ ...base, expectedVersion: 0, resolutionEvidenceId: TARGET_ID }), /Expected conflict version/i);
  await assert.rejects(client.decideConflict({ ...base, action: "IGNORE", resolutionEvidenceId: TARGET_ID }), /Conflict action/i);
  assert.equal(calls.length, 0);
});

test("staleness scans and owner reconfirmation use exact backend routes and payload names", async () => {
  const { client, calls } = createClient();
  await client.listStalenessPolicies();
  await client.updateStalenessPolicy({ targetType: "PROCESS", staleAfterDays: 180 });
  await client.listStalenessOwnerInbox();
  await client.scanStaleness();
  await client.decideStaleness({
    reviewId: PROCESS_ID,
    action: "MARK_STALE",
    expectedVersion: 4,
    reason: "No current accepted supporting source evidence exists for this review period.",
  });
  await client.decideStalenessOwnerTask({
    requestId: PROCESS_ID,
    action: "RECONFIRM",
    expectedRequestVersion: 1,
    reason: "I reviewed the current operating process and reconfirm this remains accurate.",
  });
  assert.deepEqual(calls, [
    { path: "/v1/business-model/staleness/policies", options: {} },
    {
      path: "/v1/business-model/staleness/policies/PROCESS",
      options: { method: "PUT", body: { stale_after_days: 180 } },
    },
    { path: "/v1/business-model/staleness/owner-inbox", options: {} },
    { path: "/v1/business-model/staleness/scan", options: { method: "POST", body: {} } },
    {
      path: "/v1/business-model/staleness/" + PROCESS_ID + "/decision",
      options: { method: "POST", body: {
        action: "MARK_STALE",
        expected_version: 4,
        reason: "No current accepted supporting source evidence exists for this review period.",
      }},
    },
    {
      path: "/v1/business-model/staleness/owner-inbox/" + PROCESS_ID + "/decision",
      options: { method: "POST", body: {
        action: "RECONFIRM",
        expected_request_version: 1,
        reason: "I reviewed the current operating process and reconfirm this remains accurate.",
      }},
    },
  ]);
});

test("staleness policy and owner decisions reject invalid types, bounds, versions and reasons", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.updateStalenessPolicy({ targetType: "BLUEPRINT", staleAfterDays: 30 }), /Staleness target type/i);
  await assert.rejects(client.updateStalenessPolicy({ targetType: "PROCESS", staleAfterDays: 0 }), /between 1 and 3650/i);
  await assert.rejects(client.decideStaleness({
    reviewId: PROCESS_ID, action: "RECONFIRM", expectedVersion: 1, reason: "A sufficiently long reason.",
  }), /Staleness action/i);
  await assert.rejects(client.decideStalenessOwnerTask({
    requestId: PROCESS_ID, action: "APPROVE", expectedRequestVersion: 1, reason: "A sufficiently long reason.",
  }), /Owner decision/i);
  await assert.rejects(client.decideStalenessOwnerTask({
    requestId: PROCESS_ID, action: "RECONFIRM", expectedRequestVersion: 0, reason: "A sufficiently long reason.",
  }), /Expected owner request version/i);
  await assert.rejects(client.decideStalenessOwnerTask({
    requestId: PROCESS_ID, action: "MARK_STALE", expectedRequestVersion: 1, reason: "short",
  }), /10-2000/i);
  assert.equal(calls.length, 0);
});

test("terminology resolution encodes exact phrase and optional language context", async () => {
  const { client, calls } = createClient();
  await client.resolveTerminology({ term: "Purchase Order", sourceSystem: "ERP", languageCode: "en" });
  assert.equal(calls[0].path, "/v1/business-model/terminology/resolve?term=Purchase%20Order&source_system=ERP&language_code=en");
  await assert.rejects(client.resolveTerminology({ term: "" }), /term is required/i);
  await assert.rejects(client.resolveTerminology({ term: "x".repeat(301) }), /300 characters/i);
  assert.equal(calls.length, 1);
});

test("terminology alias create maps its canonical dictionary context and metadata", async () => {
  const { client, calls } = createClient();
  await client.createTerminologyAlias({
    alias: "PO",
    canonicalTerm: "Purchase Order",
    languageCode: "en",
    sourceSystem: "ERP",
    metadata: { origin: "legacy" },
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/terminology/aliases",
    options: {
      method: "POST",
      body: {
        alias: "PO",
        canonical_term: "Purchase Order",
        language_code: "en",
        source_system: "ERP",
        metadata: { origin: "legacy" },
      },
    },
  }]);
});

test("terminology alias create rejects equal terms, overlong fields and unsafe metadata shape", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.createTerminologyAlias({ alias: "same", canonicalTerm: "SAME" }), /must differ/i);
  await assert.rejects(client.createTerminologyAlias({ alias: "x".repeat(301), canonicalTerm: "Term" }), /1-300/i);
  await assert.rejects(client.createTerminologyAlias({ alias: "PO", canonicalTerm: "Purchase Order", languageCode: "x".repeat(21) }), /20 characters/i);
  await assert.rejects(client.createTerminologyAlias({ alias: "PO", canonicalTerm: "Purchase Order", metadata: [] }), /JSON object/i);
  assert.equal(calls.length, 0);
});

test("terminology alias decisions require optimistic version, governed action and reason", async () => {
  const { client, calls } = createClient();
  await client.decideTerminologyAlias({
    aliasId: VERSION_ID,
    action: "VERIFY",
    expectedVersion: 2,
    reason: "The ERP abbreviation is confirmed by the approved glossary.",
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/terminology/aliases/" + VERSION_ID + "/decision",
    options: {
      method: "POST",
      body: {
        action: "VERIFY",
        expected_version: 2,
        reason: "The ERP abbreviation is confirmed by the approved glossary.",
      },
    },
  }]);
  await assert.rejects(client.decideTerminologyAlias({
    aliasId: VERSION_ID, action: "VERIFY", expectedVersion: 2, reason: "short",
  }), /10-2000/i);
});

test("impact link creation maps source and external impact DTO", async () => {
  const { client, calls } = createClient();
  await client.createImpactLink({
    sourceType: "ENTITY",
    sourceId: TARGET_ID,
    impactedType: "ORDER",
    impactedRef: "SO-2026-00042",
    impactType: "BLOCKS",
    description: "Order is blocked until the governed entity is released.",
    metadata: { source: "release-control" },
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/impact-links",
    options: {
      method: "POST",
      body: {
        source_type: "ENTITY",
        source_id: TARGET_ID,
        impacted_type: "ORDER",
        impacted_ref: "SO-2026-00042",
        impact_type: "BLOCKS",
        description: "Order is blocked until the governed entity is released.",
        metadata: { source: "release-control" },
      },
    },
  }]);
});

test("impact links reject blueprint roots, unsupported categories and excessive metadata", async () => {
  const { client, calls } = createClient();
  const base = { sourceId: TARGET_ID, impactedType: "ORDER", impactedRef: "SO-1" };
  await assert.rejects(client.createImpactLink({ ...base, sourceType: "BLUEPRINT" }), /cannot be BLUEPRINT/i);
  await assert.rejects(client.createImpactLink({ ...base, sourceType: "ENTITY", impactedType: "CUSTOMER" }), /Impacted type/i);
  await assert.rejects(client.createImpactLink({ ...base, sourceType: "ENTITY", metadata: [] }), /JSON object/i);
  assert.equal(calls.length, 0);
});

test("impact trace validates typed target, UUID and traversal depth", async () => {
  const { client, calls } = createClient();
  await client.getImpactTrace({ targetType: "entity", targetId: TARGET_ID, depth: 5 });
  assert.equal(calls[0].path, "/v1/business-model/impact/ENTITY/" + TARGET_ID + "?depth=5");
  await assert.rejects(client.getImpactTrace({ targetType: "BLUEPRINT", targetId: TARGET_ID }), /not BLUEPRINT/i);
  await assert.rejects(client.getImpactTrace({ targetType: "ENTITY", targetId: "bad" }), /Impact trace target ID/i);
  await assert.rejects(client.getImpactTrace({ targetType: "ENTITY", targetId: TARGET_ID, depth: 6 }), /between 1 and 5/i);
  assert.equal(calls.length, 1);
});


test("conflict history reads and validates the selected conflict UUID", async () => {
  const { client, calls } = createClient();
  await client.getConflictHistory({ conflictId: VERSION_ID });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/conflicts/" + VERSION_ID + "/history",
    options: {},
  }]);
  await assert.rejects(client.getConflictHistory({ conflictId: "bad" }), /Conflict ID/i);
});

test("conflict decisions send optimistic version, rationale, reference and attached evidence", async () => {
  const { client, calls } = createClient();
  await client.decideConflict({
    conflictId: VERSION_ID,
    action: "resolve",
    expectedVersion: 3,
    reason: "Signed specification confirms the approved receiving process.",
    resolutionReference: "QMS deviation record QMS-2026-00124",
    resolutionEvidenceId: TARGET_ID,
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/conflicts/" + VERSION_ID + "/decision",
    options: {
      method: "POST",
      body: {
        action: "RESOLVE",
        expected_version: 3,
        reason: "Signed specification confirms the approved receiving process.",
        resolution_reference: "QMS deviation record QMS-2026-00124",
        resolution_evidence_id: TARGET_ID,
      },
    },
  }]);
});

test("conflict dismissal requires rationale and reference but no attached resolution evidence", async () => {
  const { client, calls } = createClient();
  await client.decideConflict({
    conflictId: VERSION_ID,
    action: "DISMISS",
    expectedVersion: 1,
    reason: "The difference is caused by an obsolete source mapping.",
    resolutionReference: "Change control record CC-00024",
  });
  assert.equal(calls[0].options.body.action, "DISMISS");
  assert.equal("resolution_evidence_id" in calls[0].options.body, false);
});

test("conflict decisions reject missing resolution evidence, stale versions and short rationale", async () => {
  const { client, calls } = createClient();
  const base = {
    conflictId: VERSION_ID,
    action: "RESOLVE",
    expectedVersion: 1,
    reason: "A sufficiently long decision rationale.",
    resolutionReference: "A sufficiently long reference.",
  };
  await assert.rejects(client.decideConflict(base), /resolution evidence ID/i);
  await assert.rejects(client.decideConflict({ ...base, resolutionEvidenceId: TARGET_ID, expectedVersion: 0 }), /Expected conflict version/i);
  await assert.rejects(client.decideConflict({ ...base, resolutionEvidenceId: TARGET_ID, reason: "short" }), /10-2000/i);
  await assert.rejects(client.decideConflict({ ...base, resolutionEvidenceId: TARGET_ID, resolutionReference: "short" }), /10-2000/i);
  await assert.rejects(client.decideConflict({ ...base, resolutionEvidenceId: "bad" }), /Resolution evidence ID/i);
  assert.equal(calls.length, 0);
});

test("staleness scans and owner reconfirmation use exact backend routes and payload names", async () => {
  const { client, calls } = createClient();
  await client.listStalenessPolicies();
  await client.updateStalenessPolicy({ targetType: "PROCESS", staleAfterDays: 180 });
  await client.listStalenessOwnerInbox();
  await client.scanStaleness();
  await client.decideStaleness({
    reviewId: PROCESS_ID,
    action: "MARK_STALE",
    expectedVersion: 4,
    reason: "No current accepted supporting source evidence exists for this review period.",
  });
  await client.decideStalenessOwnerTask({
    requestId: PROCESS_ID,
    action: "RECONFIRM",
    expectedRequestVersion: 1,
    reason: "I reviewed the current operating process and reconfirm this remains accurate.",
  });
  assert.deepEqual(calls, [
    { path: "/v1/business-model/staleness/policies", options: {} },
    {
      path: "/v1/business-model/staleness/policies/PROCESS",
      options: { method: "PUT", body: { stale_after_days: 180 } },
    },
    { path: "/v1/business-model/staleness/owner-inbox", options: {} },
    { path: "/v1/business-model/staleness/scan", options: { method: "POST", body: {} } },
    {
      path: "/v1/business-model/staleness/" + PROCESS_ID + "/decision",
      options: { method: "POST", body: {
        action: "MARK_STALE",
        expected_version: 4,
        reason: "No current accepted supporting source evidence exists for this review period.",
      }},
    },
    {
      path: "/v1/business-model/staleness/owner-inbox/" + PROCESS_ID + "/decision",
      options: { method: "POST", body: {
        action: "RECONFIRM",
        expected_request_version: 1,
        reason: "I reviewed the current operating process and reconfirm this remains accurate.",
      }},
    },
  ]);
});

test("staleness policy and owner decisions reject invalid types, bounds, versions and reasons", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.updateStalenessPolicy({ targetType: "BLUEPRINT", staleAfterDays: 30 }), /Staleness target type/i);
  await assert.rejects(client.updateStalenessPolicy({ targetType: "PROCESS", staleAfterDays: 0 }), /between 1 and 3650/i);
  await assert.rejects(client.decideStaleness({
    reviewId: PROCESS_ID, action: "RECONFIRM", expectedVersion: 1, reason: "A sufficiently long reason.",
  }), /Staleness action/i);
  await assert.rejects(client.decideStalenessOwnerTask({
    requestId: PROCESS_ID, action: "APPROVE", expectedRequestVersion: 1, reason: "A sufficiently long reason.",
  }), /Owner decision/i);
  await assert.rejects(client.decideStalenessOwnerTask({
    requestId: PROCESS_ID, action: "RECONFIRM", expectedRequestVersion: 0, reason: "A sufficiently long reason.",
  }), /Expected owner request version/i);
  await assert.rejects(client.decideStalenessOwnerTask({
    requestId: PROCESS_ID, action: "MARK_STALE", expectedRequestVersion: 1, reason: "short",
  }), /10-2000/i);
  assert.equal(calls.length, 0);
});

test("terminology resolver encodes source and language context", async () => {
  const { client, calls } = createClient();
  await client.resolveTerminology({ term: "Purchase Order", sourceSystem: "ERP", languageCode: "en" });
  assert.equal(
    calls[0].path,
    "/v1/business-model/terminology/resolve?term=Purchase%20Order&source_system=ERP&language_code=en",
  );
  await assert.rejects(client.resolveTerminology({ term: "" }), /term is required/i);
  await assert.rejects(client.resolveTerminology({ term: "x".repeat(301) }), /300 characters/i);
  assert.equal(calls.length, 1);
});

test("terminology alias creation maps canonical term and contextual metadata", async () => {
  const { client, calls } = createClient();
  await client.createTerminologyAlias({
    alias: "PO",
    canonicalTerm: "Purchase Order",
    languageCode: "en",
    sourceSystem: "ERP",
    metadata: { origin: "legacy" },
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/terminology/aliases",
    options: {
      method: "POST",
      body: {
        alias: "PO",
        canonical_term: "Purchase Order",
        language_code: "en",
        source_system: "ERP",
        metadata: { origin: "legacy" },
      },
    },
  }]);
});

test("terminology alias creation rejects same alias/canonical term and invalid metadata", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.createTerminologyAlias({ alias: "same", canonicalTerm: "SAME" }), /must differ/i);
  await assert.rejects(client.createTerminologyAlias({ alias: "x".repeat(301), canonicalTerm: "Term" }), /1-300/i);
  await assert.rejects(client.createTerminologyAlias({ alias: "PO", canonicalTerm: "Purchase Order", languageCode: "x".repeat(21) }), /20 characters/i);
  await assert.rejects(client.createTerminologyAlias({ alias: "PO", canonicalTerm: "Purchase Order", metadata: [] }), /JSON object/i);
  assert.equal(calls.length, 0);
});

test("terminology alias decisions are version-fenced and require an audit reason", async () => {
  const { client, calls } = createClient();
  await client.decideTerminologyAlias({
    aliasId: VERSION_ID,
    action: "VERIFY",
    expectedVersion: 2,
    reason: "The ERP abbreviation is confirmed by the approved glossary.",
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/terminology/aliases/" + VERSION_ID + "/decision",
    options: {
      method: "POST",
      body: {
        action: "VERIFY",
        expected_version: 2,
        reason: "The ERP abbreviation is confirmed by the approved glossary.",
      },
    },
  }]);
  await assert.rejects(client.decideTerminologyAlias({
    aliasId: VERSION_ID, action: "VERIFY", expectedVersion: 2, reason: "short",
  }), /10-2000/i);
});

test("impact link creation maps a version-bound external reference", async () => {
  const { client, calls } = createClient();
  await client.createImpactLink({
    sourceType: "ENTITY",
    sourceId: TARGET_ID,
    impactedType: "ORDER",
    impactedRef: "SO-2026-00042",
    impactType: "BLOCKS",
    description: "Order is blocked until this governed entity is released.",
    metadata: { source: "release-control" },
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/impact-links",
    options: {
      method: "POST",
      body: {
        source_type: "ENTITY",
        source_id: TARGET_ID,
        impacted_type: "ORDER",
        impacted_ref: "SO-2026-00042",
        impact_type: "BLOCKS",
        description: "Order is blocked until this governed entity is released.",
        metadata: { source: "release-control" },
      },
    },
  }]);
});

test("impact link creation rejects blueprint roots, unsupported targets and invalid UUIDs", async () => {
  const { client, calls } = createClient();
  const base = { sourceId: TARGET_ID, impactedType: "ORDER", impactedRef: "SO-1" };
  await assert.rejects(client.createImpactLink({ ...base, sourceType: "BLUEPRINT" }), /cannot be BLUEPRINT/i);
  await assert.rejects(client.createImpactLink({ ...base, sourceType: "ENTITY", impactedType: "CUSTOMER" }), /Impacted type/i);
  await assert.rejects(client.createImpactLink({ ...base, sourceType: "ENTITY", sourceId: "bad" }), /Impact source ID/i);
  await assert.rejects(client.createImpactLink({ ...base, sourceType: "ENTITY", metadata: [] }), /JSON object/i);
  assert.equal(calls.length, 0);
});

test("impact trace validates root, UUID and maximum traversal depth", async () => {
  const { client, calls } = createClient();
  await client.getImpactTrace({ targetType: "entity", targetId: TARGET_ID, depth: 5 });
  assert.equal(calls[0].path, "/v1/business-model/impact/ENTITY/" + TARGET_ID + "?depth=5");
  await assert.rejects(client.getImpactTrace({ targetType: "BLUEPRINT", targetId: TARGET_ID }), /not BLUEPRINT/i);
  await assert.rejects(client.getImpactTrace({ targetType: "ENTITY", targetId: "bad" }), /Impact trace target ID/i);
  await assert.rejects(client.getImpactTrace({ targetType: "ENTITY", targetId: TARGET_ID, depth: 6 }), /between 1 and 5/i);
  assert.equal(calls.length, 1);
});


test("CBB audit history submits category and bounded pagination", async () => {
  const { client, calls } = createClient();
  await client.listAuditEvents({ category: "changes", limit: 25, offset: 50 });
  assert.deepEqual(calls, [{ path: "/v1/business-model/audit?category=CHANGES&limit=25&offset=50", options: {} }]);
});

test("CBB audit history rejects invalid categories and pagination bounds", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.listAuditEvents({ category: "SECRET" }), /CBB audit category/i);
  await assert.rejects(client.listAuditEvents({ limit: 101 }), /between 1 and 100/i);
  await assert.rejects(client.listAuditEvents({ offset: 1001 }), /between 0 and 1000/i);
  assert.equal(calls.length, 0);
});

test("rollback history reads the factory-scoped rollback register", async () => {
  const { client, calls } = createClient();
  await client.listRollbackHistory();
  assert.deepEqual(calls, [{
    path: "/v1/business-model/rollback-history",
    options: {},
  }]);
});

test("CBB rollback maps a new immutable version request and optional correlation ID", async () => {
  const { client, calls } = createClient();
  await client.rollbackToVersion({
    approvalRequestId: TARGET_ID,
    sourceVersionId: VERSION_ID,
    expectedCurrentVersionId: PROCESS_ID,
    reason: "Restore the last accepted blueprint after the approved change was found unsafe.",
    correlationId: TARGET_ID,
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/versions/rollback",
    options: {
      method: "POST",
      body: {
        approval_request_id: TARGET_ID,
        source_version_id: VERSION_ID,
        expected_current_version_id: PROCESS_ID,
        reason: "Restore the last accepted blueprint after the approved change was found unsafe.",
        correlation_id: TARGET_ID,
      },
    },
  }]);
});

test("CBB rollback rejects current-version target, missing rationale and invalid version IDs", async () => {
  const { client, calls } = createClient();
  const reason = "This rollback is required by the approved production incident review.";
  await assert.rejects(client.rollbackToVersion({
    approvalRequestId: TARGET_ID, sourceVersionId: VERSION_ID, expectedCurrentVersionId: VERSION_ID, reason,
  }), /already the current version/i);
  await assert.rejects(client.rollbackToVersion({
    approvalRequestId: TARGET_ID, sourceVersionId: VERSION_ID, expectedCurrentVersionId: PROCESS_ID, reason: "short",
  }), /10-2000/i);
  await assert.rejects(client.rollbackToVersion({
    approvalRequestId: TARGET_ID, sourceVersionId: "bad", expectedCurrentVersionId: PROCESS_ID, reason,
  }), /Rollback source version ID/i);
  await assert.rejects(client.rollbackToVersion({
    approvalRequestId: TARGET_ID, sourceVersionId: VERSION_ID, expectedCurrentVersionId: PROCESS_ID, reason, correlationId: "bad",
  }), /Rollback correlation ID/i);
  await assert.rejects(client.rollbackToVersion({
    sourceVersionId: VERSION_ID, expectedCurrentVersionId: PROCESS_ID, reason,
  }), /Approved rollback request ID/i);
  assert.equal(calls.length, 0);
});

test("rollback approval queue uses the authenticated factory-scoped route", async () => {
  const { client, calls } = createClient();
  await client.listRollbackRequests();
  assert.deepEqual(calls, [{ path: "/v1/business-model/versions/rollback-requests", options: {} }]);
});

test("rollback request captures exact version fence, reason and optional correlation", async () => {
  const { client, calls } = createClient();
  await client.createRollbackRequest({
    sourceVersionId: VERSION_ID, expectedCurrentVersionId: PROCESS_ID,
    reason: "Restore the reviewed historical workflow after the current one was rejected.",
    correlationId: TARGET_ID,
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/versions/rollback-requests",
    options: {
      method: "POST",
      body: {
        source_version_id: VERSION_ID,
        expected_current_version_id: PROCESS_ID,
        reason: "Restore the reviewed historical workflow after the current one was rejected.",
        correlation_id: TARGET_ID,
      },
    },
  }]);
});

test("rollback owner decision posts a role-scoped optimistic decision", async () => {
  const { client, calls } = createClient();
  await client.decideRollbackRequest({
    requestId: VERSION_ID, requirementId: PROCESS_ID, decision: "approve",
    expectedVersion: 4, reason: "Reviewed this process impact and approve restoring the snapshot.",
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/versions/rollback-requests/" + VERSION_ID + "/decision",
    options: {
      method: "POST",
      body: {
        requirement_id: PROCESS_ID, decision: "APPROVE", expected_version: 4,
        reason: "Reviewed this process impact and approve restoring the snapshot.",
      },
    },
  }]);
});

test("rollback owner request and decision helpers reject malformed or incomplete input", async () => {
  const { client, calls } = createClient();
  const reason = "Reviewed the process restoration impact and approve this request.";
  await assert.rejects(client.createRollbackRequest({ sourceVersionId: "bad", expectedCurrentVersionId: PROCESS_ID, reason }), /Rollback source version ID/i);
  await assert.rejects(client.createRollbackRequest({ sourceVersionId: VERSION_ID, expectedCurrentVersionId: VERSION_ID, reason }), /already the current version/i);
  await assert.rejects(client.createRollbackRequest({ sourceVersionId: VERSION_ID, expectedCurrentVersionId: PROCESS_ID, reason: "short" }), /10-2000/i);
  await assert.rejects(client.decideRollbackRequest({ requestId: "bad", requirementId: PROCESS_ID, decision: "APPROVE", expectedVersion: 1, reason }), /Rollback request ID/i);
  await assert.rejects(client.decideRollbackRequest({ requestId: VERSION_ID, requirementId: PROCESS_ID, decision: "APPROVE", expectedVersion: 0, reason }), /Rollback request version/i);
  await assert.rejects(client.decideRollbackRequest({ requestId: VERSION_ID, requirementId: PROCESS_ID, decision: "UNKNOWN", expectedVersion: 1, reason }), /Rollback owner decision/i);
  await assert.rejects(client.decideRollbackRequest({ requestId: VERSION_ID, requirementId: PROCESS_ID, decision: "APPROVE", expectedVersion: 1, reason: "short" }), /10-2000/i);
  assert.equal(calls.length, 0);
});

test("business feedback maps exact subject and structured payload", async () => {
  const { client, calls } = createClient();
  await client.createBusinessFeedback({
    subjectType: "conflict",
    subjectId: VERSION_ID,
    feedbackType: "REVIEW_QUALITY",
    payload: { quality: "insufficient evidence", recommendation: "attach signed SOP" },
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/feedback",
    options: {
      method: "POST",
      body: {
        subject_type: "CONFLICT",
        subject_id: VERSION_ID,
        feedback_type: "REVIEW_QUALITY",
        payload_json: { quality: "insufficient evidence", recommendation: "attach signed SOP" },
      },
    },
  }]);
});

test("business feedback rejects unsupported subjects, missing UUID, feedback type and array payload", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.createBusinessFeedback({
    subjectType: "CUSTOMER", subjectId: VERSION_ID, feedbackType: "NOTE",
  }), /subject type/i);
  await assert.rejects(client.createBusinessFeedback({
    subjectType: "ENTITY", subjectId: "bad", feedbackType: "NOTE",
  }), /subject ID/i);
  await assert.rejects(client.createBusinessFeedback({
    subjectType: "ENTITY", subjectId: VERSION_ID, feedbackType: " ",
  }), /1-100 characters/i);
  await assert.rejects(client.createBusinessFeedback({
    subjectType: "ENTITY", subjectId: VERSION_ID, feedbackType: "NOTE", payload: [],
  }), /JSON object/i);
  assert.equal(calls.length, 0);
});


test("own business feedback history uses bounded author-scoped filters", async () => {
  const { client, calls } = createClient();
  await client.listOwnFeedback({
    subjectType: "entity",
    feedbackType: "INCORRECT",
    limit: 25,
    offset: 50,
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/feedback?subject_type=ENTITY&feedback_type=INCORRECT&limit=25&offset=50",
    options: {},
  }]);
});

test("own business feedback history rejects invalid filters and pagination before requesting", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.listOwnFeedback({ subjectType: "CUSTOMER" }), /Business feedback subject type/i);
  await assert.rejects(client.listOwnFeedback({ feedbackType: " " }), /1-100 characters/i);
  await assert.rejects(client.listOwnFeedback({ feedbackType: "x".repeat(101) }), /1-100 characters/i);
  await assert.rejects(client.listOwnFeedback({ limit: 0 }), /between 1 and 100/i);
  await assert.rejects(client.listOwnFeedback({ limit: 101 }), /between 1 and 100/i);
  await assert.rejects(client.listOwnFeedback({ offset: -1 }), /between 0 and 100000/i);
  await assert.rejects(client.listOwnFeedback({ offset: 100001 }), /between 0 and 100000/i);
  assert.equal(calls.length, 0);
});

test("feedback review client uses scoped inbox, history and version-fenced decision routes", async () => {
  const { client, calls } = createClient();
  await client.listFeedbackReviewInbox({ status: "open", limit: 25, offset: 50 });
  await client.getFeedbackReviewHistory({ feedbackId: VERSION_ID, limit: 10, offset: 20 });
  await client.decideFeedbackReview({
    feedbackId: VERSION_ID,
    reviewStatus: "resolved",
    expectedVersion: 2,
    decisionReason: "The evidence and process record were checked by the reviewer.",
    submitterResponse: "We verified the corrected process record and resolved your feedback.",
  });

  assert.deepEqual(calls, [
    {
      path: "/v1/business-model/feedback/review-inbox?status=OPEN&limit=25&offset=50",
      options: {},
    },
    {
      path: "/v1/business-model/feedback/" + VERSION_ID + "/review-history?limit=10&offset=20",
      options: {},
    },
    {
      path: "/v1/business-model/feedback/" + VERSION_ID + "/decision",
      options: {
        method: "POST",
        body: {
          review_status: "RESOLVED",
          expected_version: 2,
          decision_reason: "The evidence and process record were checked by the reviewer.",
          submitter_response: "We verified the corrected process record and resolved your feedback.",
        },
      },
    },
  ]);
}); 

test("feedback review client rejects invalid scope, status, version, reason and terminal response before requesting", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.listFeedbackReviewInbox({ status: "PENDING" }), /Feedback review status/i);
  await assert.rejects(client.listFeedbackReviewInbox({ limit: 101 }), /between 1 and 100/i);
  await assert.rejects(client.getFeedbackReviewHistory({ feedbackId: "bad" }), /Business feedback ID/i);
  await assert.rejects(client.decideFeedbackReview({
    feedbackId: VERSION_ID, reviewStatus: "UNKNOWN", expectedVersion: 0,
    decisionReason: "A meaningful internal decision reason.",
  }), /Feedback review decision/i);
  await assert.rejects(client.decideFeedbackReview({
    feedbackId: "bad", reviewStatus: "ACKNOWLEDGED", expectedVersion: 0,
    decisionReason: "A meaningful internal decision reason.",
  }), /Business feedback ID/i);
  await assert.rejects(client.decideFeedbackReview({
    feedbackId: VERSION_ID, reviewStatus: "ACKNOWLEDGED", expectedVersion: -1,
    decisionReason: "A meaningful internal decision reason.",
  }), /Feedback review version/i);
  await assert.rejects(client.decideFeedbackReview({
    feedbackId: VERSION_ID, reviewStatus: "ACKNOWLEDGED", expectedVersion: 0,
    decisionReason: "short",
  }), /10-2000 characters/i);
  await assert.rejects(client.decideFeedbackReview({
    feedbackId: VERSION_ID, reviewStatus: "RESOLVED", expectedVersion: 0,
    decisionReason: "A meaningful internal decision reason.",
  }), /submitter response is required/i);
  await assert.rejects(client.decideFeedbackReview({
    feedbackId: VERSION_ID, reviewStatus: "RESOLVED", expectedVersion: 0,
    decisionReason: "A meaningful internal decision reason.",
    submitterResponse: "short",
  }), /Submitter response must contain/i);
  assert.equal(calls.length, 0);
});

test("approved change promotion uses the guarded backend promotion route", async () => {
  const { client, calls } = createClient();
  await client.promoteChangeProposal({ proposalId: VERSION_ID });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/changes/" + VERSION_ID + "/promote",
    options: { method: "POST" },
  }]);
});

test("change promotion validates the proposal identifier before requesting", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.promoteChangeProposal({ proposalId: "bad" }), /Change proposal ID/i);
  assert.equal(calls.length, 0);
});

test("cancels an unpromoted change proposal with expected status and rationale", async () => {
  const { client, calls } = createClient();
  await client.cancelChangeProposal({
    proposalId: VERSION_ID,
    expectedStatus: "APPROVED",
    reason: "The approved proposal became stale after another proposal advanced the blueprint.",
  });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/changes/" + VERSION_ID + "/cancel",
    options: {
      method: "POST",
      body: {
        expected_status: "APPROVED",
        reason: "The approved proposal became stale after another proposal advanced the blueprint.",
      },
    },
  }]);
});

test("change proposal cancellation validates identity, status and reason before requesting", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.cancelChangeProposal({
    proposalId: "bad", expectedStatus: "APPROVED",
    reason: "The source version changed and needs a governed cancellation.",
  }), /Change proposal ID/i);
  await assert.rejects(client.cancelChangeProposal({
    proposalId: VERSION_ID, expectedStatus: "REJECTED",
    reason: "The source version changed and needs a governed cancellation.",
  }), /Expected change proposal status/i);
  await assert.rejects(client.cancelChangeProposal({
    proposalId: VERSION_ID, expectedStatus: "APPROVED", reason: "short",
  }), /10–2000 characters/i);
  assert.equal(calls.length, 0);
});

test("CBB access target directory is loaded through the authenticated client", async () => {
  const { client, calls } = createClient();
  await client.listAccessTargets();
  assert.deepEqual(calls, [{ path: "/v1/business-model/access/targets", options: {} }]);
});

test("Research document evidence import uses a bounded reviewer route and exact DTO", async () => {
  const { client, calls } = createClient();
  await client.listImportableResearchDocuments({ limit: 100, offset: 200 });
  await client.importResearchDocument({
    sourceId: VERSION_ID.toUpperCase(), documentId: PROCESS_ID,
    targetType: "entity", targetId: TARGET_ID, linkType: "supports",
    reason: "Import verified source metadata.",
  });
  assert.deepEqual(calls, [
    { path: "/v1/business-model/evidence/research-sources?limit=100&offset=200", options: {} },
    { path: "/v1/business-model/evidence/research-import", options: {
      method: "POST",
      body: { source_id: VERSION_ID, document_id: PROCESS_ID, target_type: "ENTITY",
        target_id: TARGET_ID, link_type: "SUPPORTS", reason: "Import verified source metadata." },
    } },
  ]);
});

test("Research document evidence import rejects invalid source, document, target, link and bounds before requesting", async () => {
  const { client, calls } = createClient();
  await assert.rejects(client.listImportableResearchDocuments({ limit: 101 }), /between 1 and 100/i);
  await assert.rejects(client.listImportableResearchDocuments({ offset: -1 }), /between 0 and 100000/i);
  await assert.rejects(client.listImportableResearchDocuments({ offset: 100001 }), /between 0 and 100000/i);
  await assert.rejects(client.importResearchDocument({ sourceId: "bad", documentId: PROCESS_ID, targetType: "ENTITY", targetId: TARGET_ID, linkType: "SUPPORTS" }), /Research source ID/i);
  await assert.rejects(client.importResearchDocument({ sourceId: VERSION_ID, documentId: "bad", targetType: "ENTITY", targetId: TARGET_ID, linkType: "SUPPORTS" }), /Research document ID/i);
  await assert.rejects(client.importResearchDocument({ sourceId: VERSION_ID, documentId: PROCESS_ID, targetType: "CUSTOMER", targetId: TARGET_ID, linkType: "SUPPORTS" }), /target type/i);
  await assert.rejects(client.importResearchDocument({ sourceId: VERSION_ID, documentId: PROCESS_ID, targetType: "ENTITY", targetId: "bad", linkType: "SUPPORTS" }), /target ID/i);
  await assert.rejects(client.importResearchDocument({ sourceId: VERSION_ID, documentId: PROCESS_ID, targetType: "ENTITY", targetId: TARGET_ID, linkType: "UNKNOWN" }), /Evidence link type/i);
  await assert.rejects(client.importResearchDocument({ sourceId: VERSION_ID, documentId: PROCESS_ID, targetType: "ENTITY", targetId: TARGET_ID, linkType: "SUPPORTS", reason: "x".repeat(1001) }), /1000 characters/i);
  assert.equal(calls.length, 0);

});

test("staleness review history uses the scoped read endpoint and rejects unbounded filters", async () => {
  const { client, calls } = createClient();
  await client.getStalenessReviewHistory({ reviewId: PROCESS_ID, limit: 25, offset: 50 });
  assert.deepEqual(calls, [{
    path: "/v1/business-model/staleness/" + PROCESS_ID + "/history?limit=25&offset=50",
    options: {},
  }]);
  await assert.rejects(client.getStalenessReviewHistory({ reviewId: "invalid" }), /Staleness review ID/i);
  await assert.rejects(client.getStalenessReviewHistory({ reviewId: PROCESS_ID, limit: 101 }), /between 1 and 100/i);
  await assert.rejects(client.getStalenessReviewHistory({ reviewId: PROCESS_ID, offset: 10001 }), /between 0 and 10000/i);
  assert.equal(calls.length, 1, "invalid history filters must not issue a request");
});
