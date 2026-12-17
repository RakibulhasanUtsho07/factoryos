const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RISK_STATUSES = new Set(["ACTIVE", "DISABLED", "EXPIRED"]);
const POLICY_STATUSES = new Set(["ACTIVE", "DISABLED", "EXPIRED"]);
const POLICY_EFFECTS = new Set(["ALLOW", "DENY"]);
const APPROVAL_STATUSES = new Set(["PENDING", "APPROVED", "REJECTED", "CANCELLED", "EXPIRED"]);

function text(value) {
  return typeof value === "string" ? value.trim() : String(value ?? "").trim();
}

function bounded(value, field, max, min = 1) {
  const result = text(value);
  if (result.length < min || result.length > max) {
    throw new Error(field + " must contain " + min + " to " + max + " characters.");
  }
  return result;
}

function timestamp(value, field) {
  const input = text(value);
  if (!input) return undefined;
  const result = new Date(input);
  if (!Number.isFinite(result.getTime())) throw new Error(field + " must be a valid date and time.");
  return result.toISOString();
}

function optionalText(value, field, max) {
  if (value === undefined || value === null || text(value) === "") return undefined;
  return bounded(value, field, max);
}

function objectFromJson(value, field) {
  let parsed;
  try {
    parsed = typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    throw new Error(field + " must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(field + " must be a JSON object.");
  }
  return parsed;
}

function dateWindow(from, to) {
  if (from && to && Date.parse(to) <= Date.parse(from)) {
    throw new Error("effective_to must be later than effective_from.");
  }
}

function enumValue(value, allowed, field, fallback) {
  const result = text(value || fallback).toUpperCase();
  if (!allowed.has(result)) throw new Error(field + " is not supported.");
  return result;
}

export function normalizePolicyRows(value, preferredKey = "items") {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  if (preferredKey && Array.isArray(value[preferredKey])) return value[preferredKey];
  for (const key of ["items", "rows", "riskClasses", "risk_classes", "policies", "approvals"]) {
    if (Array.isArray(value[key])) return value[key];
  }
  return value.data !== undefined ? normalizePolicyRows(value.data, preferredKey) : [];
}

export function buildPolicyListQuery(filters = {}, kind = "policies") {
  if (!["risk-classes", "policies", "approvals"].includes(kind)) {
    throw new Error("Unsupported policy list type.");
  }
  const limit = filters.limit === undefined ? 100 : Number(filters.limit);
  const offset = filters.offset === undefined ? 0 : Number(filters.offset);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("limit must be an integer from 1 to 100.");
  if (!Number.isInteger(offset) || offset < 0) throw new Error("offset must be a non-negative integer.");
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });

  if (kind === "risk-classes") {
    if (text(filters.code)) params.set("code", bounded(filters.code, "Risk class code", 20));
    if (text(filters.status)) params.set("status", enumValue(filters.status, RISK_STATUSES, "Risk class status", ""));
  } else if (kind === "policies") {
    if (text(filters.key)) params.set("key", bounded(filters.key, "Policy key", 200));
    if (text(filters.action)) params.set("action", bounded(filters.action, "Action", 200));
    if (text(filters.effect)) params.set("effect", enumValue(filters.effect, POLICY_EFFECTS, "Policy effect", ""));
    if (text(filters.status)) params.set("status", enumValue(filters.status, POLICY_STATUSES, "Policy status", ""));
  } else {
    if (text(filters.action)) params.set("action", bounded(filters.action, "Action", 200));
    if (text(filters.status)) params.set("status", enumValue(filters.status, APPROVAL_STATUSES, "Approval status", ""));
  }
  return "?" + params.toString();
}

export function buildRiskClassPayload(input = {}) {
  const code = bounded(input.code, "Risk class code", 20);
  const name = bounded(input.name, "Risk class name", 150);
  const description = optionalText(input.description, "Description", 2000);
  const status = enumValue(input.status, RISK_STATUSES, "Risk class status", "ACTIVE");
  if (input.default_approval_required !== undefined && typeof input.default_approval_required !== "boolean") {
    throw new Error("default_approval_required must be boolean.");
  }
  const effectiveFrom = timestamp(input.effective_from, "effective_from");
  const effectiveTo = timestamp(input.effective_to, "effective_to");
  dateWindow(effectiveFrom, effectiveTo);
  return {
    code,
    name,
    ...(description ? { description } : {}),
    default_approval_required: input.default_approval_required ?? false,
    status,
    ...(effectiveFrom ? { effective_from: effectiveFrom } : {}),
    ...(effectiveTo ? { effective_to: effectiveTo } : {}),
  };
}

export function buildPolicyPayload(input = {}) {
  const key = bounded(input.key, "Policy key", 200);
  const action = bounded(input.action, "Action", 200);
  const resourceType = optionalText(input.resource_type, "Resource type", 150);
  const effect = enumValue(input.effect, POLICY_EFFECTS, "Policy effect", "DENY");
  const riskClassId = optionalText(input.risk_class_id, "Risk class ID", 36);
  if (riskClassId && !UUID.test(riskClassId)) throw new Error("Risk class ID must be a valid UUID.");
  if (effect === "ALLOW" && !riskClassId) throw new Error("ALLOW policies require an active risk class.");
  if (input.approval_required !== undefined && typeof input.approval_required !== "boolean") {
    throw new Error("approval_required must be boolean.");
  }
  const status = enumValue(input.status, POLICY_STATUSES, "Policy status", "ACTIVE");
  const priority = input.priority === undefined || input.priority === "" ? 100 : Number(input.priority);
  if (!Number.isInteger(priority) || priority < 0 || priority > 2147483647) {
    throw new Error("Priority must be a non-negative 32-bit integer.");
  }
  const effectiveFrom = timestamp(input.effective_from, "effective_from");
  const effectiveTo = timestamp(input.effective_to, "effective_to");
  dateWindow(effectiveFrom, effectiveTo);
  const changeReason = optionalText(input.change_reason, "Change reason", 2000);
  return {
    key,
    action,
    ...(resourceType ? { resource_type: resourceType } : {}),
    effect,
    ...(riskClassId ? { risk_class_id: riskClassId.toLowerCase() } : {}),
    approval_required: input.approval_required ?? false,
    conditions: objectFromJson(input.conditions ?? "{}", "Conditions"),
    approval_route: objectFromJson(input.approval_route ?? "{}", "Approval route"),
    status,
    priority,
    ...(effectiveFrom ? { effective_from: effectiveFrom } : {}),
    ...(effectiveTo ? { effective_to: effectiveTo } : {}),
    ...(changeReason ? { change_reason: changeReason } : {}),
  };
}

export function buildPolicyEvaluationPayload(input = {}) {
  const action = bounded(input.action, "Action", 200);
  const resourceType = optionalText(input.resource_type, "Resource type", 150);
  const effectiveAt = timestamp(input.effective_at, "effective_at");
  return {
    action,
    ...(resourceType ? { resource_type: resourceType } : {}),
    attributes: objectFromJson(input.attributes ?? "{}", "Attributes"),
    ...(effectiveAt ? { effective_at: effectiveAt } : {}),
  };
}

export function buildApprovalDecisionPayload(input = {}) {
  const decision = enumValue(input.decision, new Set(["APPROVE", "REJECT"]), "Decision", "");
  const reason = optionalText(input.reason, "Decision reason", 2000);
  if (decision === "REJECT" && !reason) throw new Error("A reason is required when rejecting an approval.");
  return { decision, ...(reason ? { reason } : {}) };
}

export function summarizePolicyWorkspace({ riskClasses = [], policies = [], approvals = [] } = {}) {
  const latestPolicies = new Map();
  for (const policy of policies) {
    const key = String(policy.key ?? "");
    const version = Number(policy.version ?? 0);
    if (!latestPolicies.has(key) || version > Number(latestPolicies.get(key).version ?? 0)) {
      latestPolicies.set(key, policy);
    }
  }
  const latest = Array.from(latestPolicies.values());
  return {
    riskClassVersions: riskClasses.length,
    activeRiskClasses: riskClasses.filter((row) => String(row.status).toUpperCase() === "ACTIVE").length,
    approvalByDefaultRiskClasses: riskClasses.filter((row) => row.defaultApprovalRequired === true).length,
    policyVersions: policies.length,
    policyKeys: latest.length,
    activePolicies: latest.filter((row) => String(row.status).toUpperCase() === "ACTIVE").length,
    allowPolicies: latest.filter((row) => String(row.effect).toUpperCase() === "ALLOW").length,
    denyPolicies: latest.filter((row) => String(row.effect).toUpperCase() === "DENY").length,
    pendingApprovals: approvals.filter((row) => String(row.status).toUpperCase() === "PENDING").length,
  };
}

export function filterPolicyRows(rows = [], search = "") {
  const term = text(search).toLocaleLowerCase();
  if (!term) return rows;
  return rows.filter((row) => [
    row.id, row.code, row.name, row.description, row.key, row.action,
    row.resourceType, row.resource_type, row.effect, row.status, row.version,
    row.resourceId, row.resource_id, row.requestedBy, row.requested_by,
    row.riskClassCode, row.risk_class_code, row.decisionReason, row.decision_reason,
  ].some((value) => String(value ?? "").toLocaleLowerCase().includes(term)));
}
