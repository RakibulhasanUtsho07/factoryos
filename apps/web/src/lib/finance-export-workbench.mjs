const DOMAINS = ["GL", "AP", "AR", "BANK_RECONCILIATION", "TAX_EINVOICE"];
const EXPORT_MODES = ["FILE_EXPORT", "ERP_EXPORT", "SFTP_EXPORT"];
const STATUSES = ["PENDING_APPROVAL", "ACTIVE", "PAUSED", "REJECTED"];
const FACT_TYPES = [
  "GL_BALANCE", "AR_OPEN", "AP_OPEN", "BANK_BALANCE", "INVENTORY_VALUE",
  "OPEN_PO_COMMITMENT", "LC_EXPOSURE", "SHIPMENT_MILESTONE", "TAX_LIABILITY",
  "ACTUAL_REVENUE", "ACTUAL_COST", "ACTUAL_CONTRIBUTION_COST",
  "FORECAST_REVENUE", "FORECAST_COST", "FORECAST_CONTRIBUTION_COST",
];
const DOMAIN_FACT_TYPES = {
  GL: ["GL_BALANCE", "INVENTORY_VALUE", "ACTUAL_COST", "ACTUAL_CONTRIBUTION_COST", "FORECAST_COST", "FORECAST_CONTRIBUTION_COST"],
  AP: ["AP_OPEN", "OPEN_PO_COMMITMENT", "LC_EXPOSURE"],
  AR: ["AR_OPEN", "SHIPMENT_MILESTONE", "ACTUAL_REVENUE", "FORECAST_REVENUE"],
  BANK_RECONCILIATION: ["BANK_BALANCE"],
  TAX_EINVOICE: ["TAX_LIABILITY"],
};
const SECRET_REFERENCE = /^(vault|secret):\\/\\/[A-Za-z0-9._/-]+$/;
const SENSITIVE_KEY = /(password|token|secret|credential|private.?key|api.?key|authorization|cookie|client.?secret|access.?key)/i;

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
  if (new TextEncoder().encode(JSON.stringify(parsed)).length > 8192) throw new Error(field + " cannot exceed 8 KiB.");
  const hasSensitiveKey = (node) => {
    if (Array.isArray(node)) return node.some(hasSensitiveKey);
    if (node && typeof node === "object") {
      return Object.entries(node).some(([key, item]) => SENSITIVE_KEY.test(key) || hasSensitiveKey(item));
    }
    return false;
  };
  if (hasSensitiveKey(parsed)) throw new Error(field + " cannot contain credentials or secret material; use a vault:// or secret:// reference.");
  return parsed;
}
function secretReference(value, requiredField) {
  const result = clean(value);
  if (!result && !requiredField) return undefined;
  if (!SECRET_REFERENCE.test(result)) throw new Error("Secret reference must use vault:// or secret:// and contain no secret value.");
  return result;
}
function httpsEndpoint(value) {
  const raw = required(value, "ERP endpoint", 1, 1000);
  let url;
  try { url = new URL(raw); } catch { throw new Error("ERP endpoint must be an absolute HTTPS URL."); }
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("ERP endpoint must use HTTPS and cannot embed credentials.");
  for (const key of url.searchParams.keys()) {
    if (SENSITIVE_KEY.test(key)) throw new Error("ERP endpoint query parameters cannot carry credentials.");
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
  if (!remoteDirectory.startsWith("/") || remoteDirectory.includes("\\\\") ||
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
function dateBound(value, field, endOfDay) {
  const raw = clean(value);
  if (!raw) return undefined;
  let parsed;
  if (/^\\d{4}-\\d{2}-\\d{2}$/.test(raw)) {
    parsed = new Date(raw + (endOfDay ? "T23:59:59.999Z" : "T00:00:00.000Z"));
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
      throw new Error(field + " must be a valid calendar date.");
    }
  } else {
    parsed = new Date(raw);
    if (!Number.isFinite(parsed.getTime())) throw new Error(field + " must be a valid date/time.");
  }
  return parsed.toISOString();
}

export function normalizeFinanceExportConnectorRows(value) {
  if (Array.isArray(value)) return value.filter((row) => EXPORT_MODES.includes(String(row?.integration_mode ?? "").toUpperCase()));
  if (!value || typeof value !== "object") return [];
  const source = value;
  for (const key of ["connectors", "items", "data"]) {
    if (Array.isArray(source[key])) return source[key].filter((row) => EXPORT_MODES.includes(String(row?.integration_mode ?? "").toUpperCase()));
  }
  if (source.data && typeof source.data === "object") {
    for (const key of ["connectors", "items"]) {
      if (Array.isArray(source.data[key])) return source.data[key].filter((row) => EXPORT_MODES.includes(String(row?.integration_mode ?? "").toUpperCase()));
    }
  }
  return [];
}

export function normalizeFinanceExportReceiptRows(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  for (const key of ["receipts", "items", "data"]) {
    if (Array.isArray(value[key])) return value[key];
  }
  if (value.data && typeof value.data === "object") {
    for (const key of ["receipts", "items"]) {
      if (Array.isArray(value.data[key])) return value.data[key];
    }
  }
  return [];
}

export function buildFinanceExportConnectorPayload(input = {}) {
  const connectorCode = required(input.connector_code, "Connector code", 2, 64).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._-]{1,63}$/.test(connectorCode)) throw new Error("Connector code must be a stable uppercase identifier.");
  const displayName = required(input.display_name, "Display name", 2, 160);
  const sourceSystem = required(input.source_system, "Source system", 2, 120);
  const domain = enumValue(input.domain, "connector domain", DOMAINS);
  const integrationMode = enumValue(input.integration_mode, "export integration mode", EXPORT_MODES);
  const hasEndpoint = Boolean(clean(input.endpoint_url));
  if (integrationMode !== "ERP_EXPORT" && hasEndpoint) {
    throw new Error("Only ERP_EXPORT connectors accept an HTTPS endpoint.");
  }
  const endpoint = integrationMode === "ERP_EXPORT" ? httpsEndpoint(input.endpoint_url) : undefined;
  const secret = secretReference(input.secret_reference, integrationMode === "ERP_EXPORT" || integrationMode === "SFTP_EXPORT");
  let configuration = safeObject(input.configuration);
  if (integrationMode === "SFTP_EXPORT") configuration = sftpConfiguration(configuration);
  return {
    connector_code: connectorCode,
    display_name: displayName,
    source_system: sourceSystem,
    domain,
    integration_mode: integrationMode,
    is_reporting_source: false,
    ...(endpoint ? { endpoint_url: endpoint } : {}),
    ...(secret ? { secret_reference: secret } : {}),
    configuration,
  };
}

export function buildFinanceExportTransitionPayload(input = {}) {
  const version = Number(input.expected_version);
  if (!Number.isSafeInteger(version) || version < 1 || version > 2147483647) {
    throw new Error("Expected row version must be a positive integer.");
  }
  return {
    expected_version: version,
    reason: required(input.reason, "Decision reason", 8, 500),
  };
}

export function buildFinanceFileExportPayload(input = {}, domain) {
  const format = enumValue(input.format, "export format", ["CSV", "JSON"]);
  const from = dateBound(input.from, "From date", false);
  const to = dateBound(input.to, "To date", true);
  if (from && to && Date.parse(from) > Date.parse(to)) throw new Error("From date must be earlier than or equal to To date.");
  const factType = clean(input.fact_type);
  if (factType) {
    if (!FACT_TYPES.includes(factType)) throw new Error("Unsupported finance fact type.");
    const normalizedDomain = clean(domain).toUpperCase();
    if (normalizedDomain && (!DOMAIN_FACT_TYPES[normalizedDomain] || !DOMAIN_FACT_TYPES[normalizedDomain].includes(factType))) {
      throw new Error("Selected finance fact type is not compatible with the export connector domain.");
    }
  }
  return {
    format,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(factType ? { fact_type: factType } : {}),
  };
}

export function filterFinanceExportConnectors(rows = [], filters = {}) {
  const domain = clean(filters.domain || "ALL").toUpperCase();
  const status = clean(filters.status || "ALL").toUpperCase();
  const mode = clean(filters.mode || "ALL").toUpperCase();
  const query = clean(filters.search).toLowerCase();
  return rows.filter((row) => {
    if (!EXPORT_MODES.includes(String(row.integration_mode ?? "").toUpperCase())) return false;
    if (domain !== "ALL" && String(row.domain ?? "").toUpperCase() !== domain) return false;
    if (status !== "ALL" && String(row.status ?? "").toUpperCase() !== status) return false;
    if (mode !== "ALL" && String(row.integration_mode ?? "").toUpperCase() !== mode) return false;
    if (!query) return true;
    return [row.connector_code, row.display_name, row.source_system, row.integration_mode, row.domain]
      .some((value) => String(value ?? "").toLowerCase().includes(query));
  });
}

export function summarizeFinanceExportConnectors(rows = []) {
  const outboundRows = rows.filter((row) => EXPORT_MODES.includes(String(row.integration_mode ?? "").toUpperCase()));
  const summary = { total: outboundRows.length, pending: 0, active: 0, paused: 0, rejected: 0 };
  for (const row of outboundRows) {
    const status = String(row.status ?? "").toUpperCase();
    if (status === "PENDING_APPROVAL") summary.pending += 1;
    else if (status === "ACTIVE") summary.active += 1;
    else if (status === "PAUSED") summary.paused += 1;
    else if (status === "REJECTED") summary.rejected += 1;
  }
  return summary;
}

export function canReviewFinanceExportConnector(connector, currentUserId) {
  return Boolean(currentUserId && connector?.created_by_user_id && connector.created_by_user_id !== currentUserId);
}
