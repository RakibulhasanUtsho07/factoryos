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
