const DOMAINS = ["GL", "AP", "AR", "BANK_RECONCILIATION", "TAX_EINVOICE", "CUSTOM"];
const INBOUND_MODES = ["FILE_IMPORT", "ERP_IMPORT", "SFTP_IMPORT"];
const STATUSES = ["PENDING_APPROVAL", "ACTIVE", "PAUSED", "REJECTED"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SECRET_REFERENCE = /^(vault|secret):\/\/[A-Za-z0-9._/-]+$/;
const SENSITIVE_KEY = /(password|token|secret|credential|private.?key|api.?key|authorization|cookie|client.?secret|access.?key)/i;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_BASE64_CHARS = Math.ceil(MAX_FILE_BYTES / 3) * 4;

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}
function required(value, field, min = 1, max = 255) {
  const result = clean(value);
  if (!result) throw new Error(field + " is required.");
  if (result.length < min || result.length > max) {
    throw new Error(field + " must contain " + min + "–" + max + " characters.");
  }
  return result;
}
function enumValue(value, field, choices) {
  const result = clean(value).toUpperCase();
  if (!choices.includes(result)) throw new Error("Unsupported " + field + ".");
  return result;
}
function safeObject(value, field = "Configuration") {
  let parsed = value;
  if (typeof value === "string") {
    try { parsed = JSON.parse(value); } catch { throw new Error(field + " must be valid JSON."); }
  }
  if (parsed === null || parsed === undefined || parsed === "") parsed = {};
  if (typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(field + " must be a JSON object.");
  const encoded = JSON.stringify(parsed);
  if (new TextEncoder().encode(encoded).length > 8192) throw new Error(field + " cannot exceed 8 KiB.");
  const inspect = (node) => {
    if (Array.isArray(node)) return node.some(inspect);
    if (node && typeof node === "object") {
      return Object.entries(node).some(([key, item]) => SENSITIVE_KEY.test(key) || inspect(item));
    }
    return false;
  };
  if (inspect(parsed)) throw new Error(field + " cannot contain credentials or secret material; use a vault:// or secret:// reference.");
  return parsed;
}
function secretReference(value, requiredField = false) {
  const result = clean(value);
  if (!result && !requiredField) return undefined;
  if (!SECRET_REFERENCE.test(result)) throw new Error("Secret reference must use vault:// or secret:// and contain no secret value.");
  return result;
}
function httpsEndpoint(value, requiredField = false) {
  const raw = clean(value);
  if (!raw && !requiredField) return undefined;
  let url;
  try { url = new URL(raw); } catch { throw new Error("Endpoint must be an absolute HTTPS URL."); }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Endpoint must use HTTPS and cannot embed credentials.");
  }
  for (const key of url.searchParams.keys()) {
    if (SENSITIVE_KEY.test(key)) throw new Error("Endpoint query parameters cannot carry credentials.");
  }
  return url.toString();
}
function sftpConfiguration(value) {
  const config = safeObject(value);
  const allowed = new Set(["host", "port", "username", "remote_directory", "file_format", "host_key_sha256", "file_pattern"]);
  if (Object.keys(config).some((key) => !allowed.has(key))) throw new Error("SFTP configuration contains an unsupported field.");
  const host = required(config.host, "SFTP host", 1, 253).toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) || host.includes("..") || host === "localhost" || host.endsWith(".localhost")) {
    throw new Error("SFTP host is invalid.");
  }
  const port = config.port === undefined || config.port === "" ? 22 : Number(config.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SFTP port must be between 1 and 65535.");
  const username = required(config.username, "SFTP username", 1, 64);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(username)) throw new Error("SFTP username is invalid.");
  const remoteDirectory = required(config.remote_directory, "Remote directory", 1, 512);
  if (!remoteDirectory.startsWith("/") || remoteDirectory.includes("\\") ||
      remoteDirectory.split("/").some((segment) => segment === "." || segment === "..") ||
      Array.from(remoteDirectory).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
    throw new Error("SFTP remote directory must be an absolute normalized path without traversal segments.");
  }
  const fileFormat = enumValue(config.file_format, "SFTP file format", ["CSV", "JSON"]);
  let fingerprint = required(config.host_key_sha256, "SFTP host-key fingerprint", 1, 80);
  if (/^[a-f0-9]{64}$/i.test(fingerprint)) {
    const binary = fingerprint.match(/.{2}/g).map((part) => String.fromCharCode(parseInt(part, 16))).join("");
    fingerprint = "SHA256:" + btoa(binary).replace(/=+$/, "");
  }
  if (!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)) throw new Error("SFTP requires a pinned SHA256 host-key fingerprint.");
  const filePattern = clean(config.file_pattern);
  if (filePattern && !/^[A-Za-z0-9][A-Za-z0-9._*-]{0,119}$/.test(filePattern)) throw new Error("SFTP file pattern is invalid.");
  return {
    host, port, username, remote_directory: remoteDirectory, file_format: fileFormat,
    host_key_sha256: fingerprint,
    ...(filePattern ? { file_pattern: filePattern } : {}),
  };
}

export function normalizeFinanceConnectorRows(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  for (const key of ["connectors", "items", "data"]) {
    if (Array.isArray(value[key])) return value[key];
  }
  if (value.data && typeof value.data === "object") {
    for (const key of ["connectors", "items"]) {
      if (Array.isArray(value.data[key])) return value.data[key];
    }
  }
  return [];
}

export function normalizeFinanceReconciliationRows(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  for (const key of ["reconciliations", "items", "data"]) {
    if (Array.isArray(value[key])) return value[key];
  }
  if (value.data && typeof value.data === "object") {
    for (const key of ["reconciliations", "items"]) {
      if (Array.isArray(value.data[key])) return value.data[key];
    }
  }
  return [];
}

export function buildFinanceConnectorListQuery(filters = {}) {
  const params = new URLSearchParams();
  if (filters.domain && filters.domain !== "ALL") params.set("domain", enumValue(filters.domain, "connector domain", DOMAINS));
  if (filters.status && filters.status !== "ALL") params.set("status", enumValue(filters.status, "connector status", STATUSES));
  return params.toString() ? "?" + params.toString() : "";
}

export function buildFinanceConnectorPayload(input = {}) {
  const connectorCode = required(input.connector_code, "Connector code", 2, 64).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._-]{1,63}$/.test(connectorCode)) throw new Error("Connector code must be a stable uppercase identifier.");
  const displayName = required(input.display_name, "Display name", 2, 160);
  const sourceSystem = required(input.source_system, "Source system", 2, 120);
  const domain = enumValue(input.domain, "connector domain", DOMAINS);
  const integrationMode = enumValue(input.integration_mode, "integration mode", INBOUND_MODES);
  const reportingSource = domain === "CUSTOM" ? false : input.is_reporting_source !== false;
  const endpoint = integrationMode === "ERP_IMPORT" ? httpsEndpoint(input.endpoint_url, true) : undefined;
  const secret = secretReference(input.secret_reference, integrationMode === "ERP_IMPORT" || integrationMode === "SFTP_IMPORT");
  let configuration = safeObject(input.configuration);
  if (integrationMode === "SFTP_IMPORT") {
    configuration = sftpConfiguration(configuration);
  }
  return {
    connector_code: connectorCode,
    display_name: displayName,
    source_system: sourceSystem,
    domain,
    integration_mode: integrationMode,
    is_reporting_source: reportingSource,
    ...(endpoint ? { endpoint_url: endpoint } : {}),
    ...(secret ? { secret_reference: secret } : {}),
    configuration,
  };
}

export function buildFinanceConnectorActionPayload(input = {}) {
  const expectedVersion = Number(input.expected_version);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || expectedVersion > 2147483647) {
    throw new Error("Expected row version must be a positive integer.");
  }
  return {
    expected_version: expectedVersion,
    reason: required(input.reason, "Decision reason", 8, 500),
  };
}

export function buildFinanceFileValidationPayload(input = {}) {
  const externalBatchRef = required(input.external_batch_ref, "External batch reference", 1, 200);
  const fileName = required(input.file_name, "File name", 1, 200);
  if (fileName.includes("/") || fileName.includes("\\") || Array.from(fileName).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) {
    throw new Error("File name must not contain a path or control characters.");
  }
  const format = enumValue(input.format, "file format", ["CSV", "JSON"]);
  const content = required(input.content_base64, "Base64 file content", 4, MAX_BASE64_CHARS);
  if (content.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(content)) {
    throw new Error("File content must be canonical base64.");
  }
  const decodedBytes = Math.floor(content.length * 3 / 4) - (content.endsWith("==") ? 2 : content.endsWith("=") ? 1 : 0);
  if (decodedBytes < 1 || decodedBytes > MAX_FILE_BYTES) throw new Error("Finance import files must be between 1 byte and 2 MiB.");
  const occurredAt = clean(input.source_occurred_at);
  if (occurredAt && !Number.isFinite(Date.parse(occurredAt))) throw new Error("Source occurred-at must be a valid date/time.");
  return {
    external_batch_ref: externalBatchRef,
    ...(occurredAt ? { source_occurred_at: new Date(occurredAt).toISOString() } : {}),
    format,
    file_name: fileName,
    content_base64: content,
  };
}

export function buildFinanceFileImportCommitPayload(input = {}) {
  const validation = buildFinanceFileValidationPayload(input);
  const reportId = clean(input.validation_report_id);
  if (!reportId) throw new Error("Validation report ID is required.");
  if (!UUID.test(reportId)) throw new Error("Validation report ID must be a UUID.");
  return { ...validation, validation_report_id: reportId.toLowerCase() };
}

export function buildFinanceReconciliationReviewPayload(input = {}) {
  const action = enumValue(input.action, "reconciliation action", ["RESOLVE", "WAIVE"]);
  return { action, reason: required(input.reason, "Review reason", 8, 500) };
}

export function filterFinanceConnectors(rows = [], filters = {}) {
  const domain = clean(filters.domain || "ALL").toUpperCase();
  const status = clean(filters.status || "ALL").toUpperCase();
  const query = clean(filters.search).toLowerCase();
  return rows.filter((row) => {
    if (domain !== "ALL" && String(row.domain ?? "").toUpperCase() !== domain) return false;
    if (status !== "ALL" && String(row.status ?? "").toUpperCase() !== status) return false;
    if (!query) return true;
    return [row.connector_code, row.display_name, row.source_system, row.integration_mode, row.domain]
      .some((value) => String(value ?? "").toLowerCase().includes(query));
  });
}

export function summarizeFinanceConnectors(rows = []) {
  const summary = { total: rows.length, pending: 0, active: 0, paused: 0, rejected: 0, reportingSources: 0 };
  for (const row of rows) {
    const status = String(row.status ?? "").toUpperCase();
    if (status === "PENDING_APPROVAL") summary.pending += 1;
    else if (status === "ACTIVE") summary.active += 1;
    else if (status === "PAUSED") summary.paused += 1;
    else if (status === "REJECTED") summary.rejected += 1;
    if (row.is_reporting_source === true) summary.reportingSources += 1;
  }
  return summary;
}

export function canReviewFinanceConnector(connector, currentUserId) {
  return Boolean(currentUserId && connector?.created_by_user_id && connector.created_by_user_id !== currentUserId);
}
