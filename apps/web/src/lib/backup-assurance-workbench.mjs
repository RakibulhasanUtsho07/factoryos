const CATEGORIES = [
  "BUSINESS_DATA",
  "AUDIT_LOG",
  "EVIDENCE",
  "APPROVALS",
  "EFFECTIVE_DATED_MASTER_DATA",
  "AI_CONTEXT",
  "LEARNING_EVALUATION",
  "INTEGRATION_METADATA",
  "FILE_REFERENCES",
  "IAM_ACCESS",
];

const COPY_CLASSES = [
  "S3_OBJECT_VERSIONS",
  "POSTGRESQL_BASE_BACKUP",
  "POSTGRESQL_WAL_PITR",
  "REDIS_AOF_BACKUP",
  "REDIS_RDB_BACKUP",
  "FILESYSTEM_SNAPSHOT",
  "BLOCK_VOLUME_SNAPSHOT",
  "MANAGED_BACKUP_VAULT",
  "REPLICA_FAILOVER_COPY",
  "EXTERNAL_DR_COPY",
  "SEARCH_INDEX_COPY",
  "VECTOR_STORE_COPY",
  "LEARNING_ARTIFACT_COPY",
  "EXTERNAL_PROVIDER_COPY",
  "EXTERNAL_CACHE_COPY",
  "UNCLASSIFIED_EXTERNAL_COPY",
];

const EXTERNAL_STORE_KINDS = [
  "OBJECT_STORAGE",
  "CACHE",
  "SEARCH_INDEX",
  "VECTOR_STORE",
  "LEARNING_ARTIFACT",
  "EXTERNAL_PROVIDER",
  "REPLICA",
  "BACKUP",
  "UNCLASSIFIED_EXTERNAL_STORE",
];

const PROVIDER_SCENARIOS = [
  "POLICY_DENY_READBACK",
  "COPY_OBJECT_DURING_FENCE",
  "MULTIPART_COMPLETION_DURING_FENCE",
  "REPLICATION_DELETE_MARKER",
  "POLICY_DRIFT_DETECTED",
  "CRASH_RECOVERY_DENY_PRESERVED",
  "DELAYED_WRITER_REJECTED",
  "TOMBSTONE_REPLAY_BEFORE_RELEASE",
  "INDEPENDENT_RESIDUAL_LISTING",
  "RESTORE_AFTER_TOMBSTONE_REPLAY",
];

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function getStatus(value) {
  return clean(value?.status ?? value?.outcome ?? value?.lifecycleStatus ?? value?.lifecycle_status).toUpperCase() || "NOT_RECORDED";
}

export function backupAssuranceCategories() {
  return [...CATEGORIES];
}

export function backupAssuranceCopyClasses() {
  return [...COPY_CLASSES];
}

export function backupAssuranceExternalStoreKinds() {
  return [...EXTERNAL_STORE_KINDS];
}

export function backupAssuranceProviderScenarios() {
  return [...PROVIDER_SCENARIOS];
}

export function normalizeBackupAssuranceRecord(value, preferredKeys = []) {
  const keys = Array.isArray(preferredKeys) ? preferredKeys : [preferredKeys];
  let current = value;
  for (let depth = 0; depth < 5; depth += 1) {
    if (!isRecord(current)) return null;
    let next = null;
    for (const key of [...keys, "acceptance", "snapshot", "record", "item", "data"]) {
      if (key && isRecord(current[key])) {
        next = current[key];
        break;
      }
    }
    if (!next) return current;
    current = next;
  }
  return isRecord(current) ? current : null;
}

export function normalizeBackupAssuranceRows(value, preferredKeys = ["items"]) {
  const keys = Array.isArray(preferredKeys) ? preferredKeys : [preferredKeys];
  let current = value;
  for (let depth = 0; depth < 5; depth += 1) {
    if (Array.isArray(current)) return current.filter(isRecord);
    if (!isRecord(current)) return [];
    let next = null;
    for (const key of [...keys, "items", "rows", "records"]) {
      if (key && Array.isArray(current[key])) return current[key].filter(isRecord);
    }
    if (isRecord(current.data)) next = current.data;
    else if (isRecord(current.result)) next = current.result;
    else return [];
    current = next;
  }
  return [];
}

function countStatuses(rows, acceptedStatus) {
  return {
    total: rows.length,
    accepted: rows.filter((row) => getStatus(row) === acceptedStatus).length,
    pending: rows.filter((row) => getStatus(row) === "PENDING").length,
    rejected: rows.filter((row) => getStatus(row) === "REJECTED").length,
  };
}

export function summarizeBackupAssuranceCategory(input = {}) {
  const providerLatest = normalizeBackupAssuranceRecord(input.providerLatest, ["acceptance"]);
  const providerCurrent = normalizeBackupAssuranceRecord(input.providerCurrent, ["acceptance"]);
  const writerLatest = normalizeBackupAssuranceRecord(input.writerLatest, ["snapshot"]);
  const writerCurrent = normalizeBackupAssuranceRecord(input.writerCurrent, ["snapshot"]);
  const copyCoverage = normalizeBackupAssuranceRecord(input.copyClassCoverage, []);
  const externalCoverage = normalizeBackupAssuranceRecord(input.externalCopyCoverage, []);
  const copyRows = normalizeBackupAssuranceRows(input.copyClassCoverage);
  const externalRows = normalizeBackupAssuranceRows(input.externalCopyCoverage);
  const scenarios = normalizeBackupAssuranceRows(providerLatest?.scenarios);
  const writerEntries = normalizeBackupAssuranceRows(writerLatest?.entries);

  const expectedCopyClasses = Array.isArray(copyCoverage?.expectedCopyClasses)
    ? copyCoverage.expectedCopyClasses.filter((value) => typeof value === "string")
    : COPY_CLASSES;
  const expectedStoreKinds = Array.isArray(externalCoverage?.expectedStoreKinds)
    ? externalCoverage.expectedStoreKinds.filter((value) => typeof value === "string")
    : EXTERNAL_STORE_KINDS;

  return {
    provider: {
      latestStatus: getStatus(providerLatest),
      currentAccepted: Boolean(providerCurrent && getStatus(providerCurrent) === "ACCEPTED"),
      latestRevision: providerLatest?.revision ?? null,
      validUntil: clean(providerLatest?.validUntil ?? providerLatest?.valid_until) || null,
      scenarioCount: scenarios.length,
      passingScenarios: scenarios.filter((row) => getStatus({ status: row.outcome }) === "PASS").length,
      failedScenarios: scenarios.filter((row) => getStatus({ status: row.outcome }) === "FAIL").length,
      notRunScenarios: scenarios.filter((row) => getStatus({ status: row.outcome }) === "NOT_RUN").length,
    },
    writer: {
      latestStatus: getStatus(writerLatest),
      currentAccepted: Boolean(writerCurrent && getStatus(writerCurrent) === "ACCEPTED"),
      latestRevision: writerLatest?.revision ?? null,
      entryCount: writerEntries.length || Number(writerLatest?.entryCount ?? 0),
      manifestDigest: clean(writerLatest?.manifestDigest ?? writerLatest?.manifest_digest),
    },
    copyClasses: {
      ...countStatuses(copyRows, "ACCEPTED"),
      expected: expectedCopyClasses.length,
      missing: expectedCopyClasses.filter((code) => !copyRows.some((row) => clean(row.copyClassCode ?? row.copy_class_code) === code)),
      rows: copyRows,
      expectedCodes: expectedCopyClasses,
    },
    externalCopies: {
      ...countStatuses(externalRows, "ACCEPTED"),
      expected: expectedStoreKinds.length,
      missing: expectedStoreKinds.filter((kind) => !externalRows.some((row) => clean(row.storeKind ?? row.store_kind) === kind)),
      rows: externalRows,
      expectedKinds: expectedStoreKinds,
    },
  };
}

export function backupAssuranceRecordKey(row, keys = ["id", "decisionId", "snapshotId", "acceptanceId"]) {
  if (!isRecord(row)) return "";
  for (const key of keys) {
    const value = clean(row[key]);
    if (value) return value;
  }
  return "";
}
