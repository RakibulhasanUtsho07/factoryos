import test from "node:test";
import assert from "node:assert/strict";

import {
  backupAssuranceCategories,
  backupAssuranceCopyClasses,
  backupAssuranceExternalStoreKinds,
  backupAssuranceProviderScenarios,
  backupAssuranceRecordKey,
  normalizeBackupAssuranceRecord,
  normalizeBackupAssuranceRows,
  summarizeBackupAssuranceCategory,
} from "./backup-assurance-workbench.mjs";

test("exposes the authoritative dataset categories", () => {
  assert.deepEqual(backupAssuranceCategories(), [
    "BUSINESS_DATA", "AUDIT_LOG", "EVIDENCE", "APPROVALS", "EFFECTIVE_DATED_MASTER_DATA",
    "AI_CONTEXT", "LEARNING_EVALUATION", "INTEGRATION_METADATA", "FILE_REFERENCES", "IAM_ACCESS",
  ]);
});

test("exposes all required backup copy classes", () => {
  const values = backupAssuranceCopyClasses();
  assert.equal(values.length, 16);
  assert.ok(values.includes("POSTGRESQL_WAL_PITR"));
  assert.ok(values.includes("UNCLASSIFIED_EXTERNAL_COPY"));
});

test("exposes external store kinds including the unclassified bucket", () => {
  const values = backupAssuranceExternalStoreKinds();
  assert.equal(values.length, 9);
  assert.ok(values.includes("UNCLASSIFIED_EXTERNAL_STORE"));
});

test("exposes the ten provider staging scenarios", () => {
  const values = backupAssuranceProviderScenarios();
  assert.equal(values.length, 10);
  assert.ok(values.includes("RESTORE_AFTER_TOMBSTONE_REPLAY"));
});

test("normalizes direct records and common nested envelopes", () => {
  const row = { status: "ACCEPTED", revision: 2 };
  assert.deepEqual(normalizeBackupAssuranceRecord(row), row);
  assert.deepEqual(normalizeBackupAssuranceRecord({ acceptance: row }), row);
  assert.deepEqual(normalizeBackupAssuranceRecord({ data: { snapshot: row } }, ["snapshot"]), row);
});

test("returns null for missing and malformed record envelopes", () => {
  assert.equal(normalizeBackupAssuranceRecord(null), null);
  assert.equal(normalizeBackupAssuranceRecord("not a record"), null);
  assert.equal(normalizeBackupAssuranceRecord([]), null);
});

test("normalizes arrays, list envelopes and nested API data", () => {
  const rows = [{ id: "a" }, { id: "b" }];
  assert.deepEqual(normalizeBackupAssuranceRows(rows), rows);
  assert.deepEqual(normalizeBackupAssuranceRows({ items: rows }), rows);
  assert.deepEqual(normalizeBackupAssuranceRows({ data: { rows } }), rows);
  assert.deepEqual(normalizeBackupAssuranceRows({ result: { items: rows } }), rows);
});

test("filters malformed entries from coverage lists", () => {
  assert.deepEqual(normalizeBackupAssuranceRows({ items: [{ id: "a" }, null, "x", []] }), [{ id: "a" }]);
});

test("summarizes a provider acceptance and ten scenario outcomes", () => {
  const summary = summarizeBackupAssuranceCategory({
    providerLatest: {
      acceptanceId: "acc-1", status: "ACCEPTED", revision: 3, validUntil: "2027-01-01T00:00:00.000Z",
      scenarios: [
        { scenarioCode: "A", outcome: "PASS" }, { scenarioCode: "B", outcome: "PASS" },
        { scenarioCode: "C", outcome: "FAIL" }, { scenarioCode: "D", outcome: "NOT_RUN" },
      ],
    },
    providerCurrent: { acceptanceId: "acc-1", status: "ACCEPTED" },
  });
  assert.equal(summary.provider.latestStatus, "ACCEPTED");
  assert.equal(summary.provider.currentAccepted, true);
  assert.equal(summary.provider.latestRevision, 3);
  assert.equal(summary.provider.passingScenarios, 2);
  assert.equal(summary.provider.failedScenarios, 1);
  assert.equal(summary.provider.notRunScenarios, 1);
});

test("does not treat a pending or rejected provider record as current acceptance", () => {
  const pending = summarizeBackupAssuranceCategory({
    providerLatest: { status: "PENDING", revision: 1 },
    providerCurrent: null,
  });
  const rejected = summarizeBackupAssuranceCategory({
    providerLatest: { status: "REJECTED", revision: 2 },
    providerCurrent: { status: "REJECTED" },
  });
  assert.equal(pending.provider.currentAccepted, false);
  assert.equal(rejected.provider.currentAccepted, false);
});

test("summarizes writer inventory while preserving its entry digest boundary", () => {
  const summary = summarizeBackupAssuranceCategory({
    writerLatest: { status: "PENDING", revision: 4, entryCount: 3, entries: [{ producerId: "a" }, { producerId: "b" }] },
    writerCurrent: null,
  });
  assert.equal(summary.writer.latestStatus, "PENDING");
  assert.equal(summary.writer.entryCount, 2);
});

test("counts copy classes and returns the expected missing codes", () => {
  const summary = summarizeBackupAssuranceCategory({
    copyClassCoverage: {
      items: [
        { copyClassCode: "S3_OBJECT_VERSIONS", status: "ACCEPTED", disposition: "SUPPORTED" },
        { copyClassCode: "POSTGRESQL_BASE_BACKUP", status: "PENDING", disposition: "SUPPORTED" },
        { copyClassCode: "POSTGRESQL_WAL_PITR", status: "REJECTED", disposition: "SUPPORTED" },
      ],
      expectedCopyClasses: ["S3_OBJECT_VERSIONS", "POSTGRESQL_BASE_BACKUP", "POSTGRESQL_WAL_PITR", "REDIS_AOF_BACKUP"],
    },
  });
  assert.equal(summary.copyClasses.total, 3);
  assert.equal(summary.copyClasses.accepted, 1);
  assert.equal(summary.copyClasses.pending, 1);
  assert.equal(summary.copyClasses.rejected, 1);
  assert.deepEqual(summary.copyClasses.missing, ["REDIS_AOF_BACKUP"]);
});

test("counts external copy classes while keeping the unclassified store explicit", () => {
  const summary = summarizeBackupAssuranceCategory({
    externalCopyCoverage: {
      items: [
        { storeKind: "OBJECT_STORAGE", status: "ACCEPTED" },
        { storeKind: "UNCLASSIFIED_EXTERNAL_STORE", status: "PENDING" },
      ],
      expectedStoreKinds: ["OBJECT_STORAGE", "UNCLASSIFIED_EXTERNAL_STORE", "VECTOR_STORE"],
    },
  });
  assert.equal(summary.externalCopies.expected, 3);
  assert.equal(summary.externalCopies.accepted, 1);
  assert.equal(summary.externalCopies.pending, 1);
  assert.deepEqual(summary.externalCopies.missing, ["VECTOR_STORE"]);
});

test("summarizes absent evidence without inventing accepted states", () => {
  const summary = summarizeBackupAssuranceCategory({});
  assert.equal(summary.provider.latestStatus, "NOT_RECORDED");
  assert.equal(summary.provider.currentAccepted, false);
  assert.equal(summary.writer.latestStatus, "NOT_RECORDED");
  assert.equal(summary.copyClasses.total, 0);
  assert.equal(summary.copyClasses.accepted, 0);
  assert.equal(summary.externalCopies.total, 0);
});

test("creates stable record keys from supported response identifiers", () => {
  assert.equal(backupAssuranceRecordKey({ decisionId: "decision-1" }), "decision-1");
  assert.equal(backupAssuranceRecordKey({ id: "row-1", snapshotId: "snapshot-1" }), "row-1");
  assert.equal(backupAssuranceRecordKey(null), "");
});

test("does not mutate source records when computing a summary", () => {
  const input = {
    copyClassCoverage: { items: [{ copyClassCode: "S3_OBJECT_VERSIONS", status: "ACCEPTED" }] },
    externalCopyCoverage: { items: [{ storeKind: "OBJECT_STORAGE", status: "PENDING" }] },
  };
  const before = structuredClone(input);
  summarizeBackupAssuranceCategory(input);
  assert.deepEqual(input, before);
});

test("supports explicit API expected-class arrays without mutating defaults", () => {
  const first = backupAssuranceCopyClasses();
  first.pop();
  assert.equal(backupAssuranceCopyClasses().length, 16);
  const second = backupAssuranceExternalStoreKinds();
  second.pop();
  assert.equal(backupAssuranceExternalStoreKinds().length, 9);
});
