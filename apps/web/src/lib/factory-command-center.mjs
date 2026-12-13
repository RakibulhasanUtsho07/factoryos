const CLOSED_STATUSES = new Set(["COMPLETED", "CANCELLED", "CLOSED", "RESOLVED", "REJECTED", "DISMISSED"]);
const SEVERITY_ORDER = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 };

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value, fallback = "") {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

function statusOf(row) {
  return text(row?.status ?? row?.lifecycle_status ?? row?.state).toUpperCase();
}

function severityOf(row, fallback = "MEDIUM") {
  const value = text(row?.severity ?? row?.priority).toUpperCase();
  if (["CRITICAL", "HIGH", "MEDIUM", "LOW"].includes(value)) return value;
  if (value === "URGENT") return "CRITICAL";
  return fallback;
}

function amount(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function rows(input, key) {
  return Array.isArray(input?.[key]) ? input[key].filter(record) : [];
}

function nowParts(value) {
  const date = value instanceof Date ? value : new Date(value ?? Date.now());
  const millis = date.getTime();
  if (!Number.isFinite(millis)) throw new Error("The command-center clock must be a valid date.");
  return { millis, day: date.toISOString().slice(0, 10) };
}

function dueValue(row) {
  return text(row?.due_at ?? row?.due_date ?? row?.due_on ?? row?.planned_end_date ?? row?.required_by_date);
}

function isOverdue(row, now) {
  const due = dueValue(row);
  if (!due) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) return due < now.day;
  const parsed = Date.parse(due);
  return Number.isFinite(parsed) && parsed < now.millis;
}

function firstText(row, keys, fallback) {
  for (const key of keys) {
    const value = text(row?.[key]);
    if (value) return value;
  }
  return fallback;
}

function isOpen(row) {
  return !CLOSED_STATUSES.has(statusOf(row));
}

function makeAttentionItem(domain, row, href, title, detail, severity, index) {
  const id = firstText(row, ["id", "work_order_id", "incident_id", "case_id"], domain + "-" + index);
  const timestamp = firstText(row, ["due_at", "due_date", "created_at", "updated_at", "event_at"], "");
  return {
    id: domain + ":" + id,
    domain,
    title: title || "Operational record",
    detail: detail || statusOf(row) || "Review record",
    href,
    severity,
    timestamp,
  };
}

function titleFor(row, keys, fallback) {
  return firstText(row, keys, fallback);
}

export function normalizeCommandCenterRows(value, preferredKeys = []) {
  const keys = Array.isArray(preferredKeys) ? preferredKeys : [preferredKeys];
  const candidates = [...keys.filter(Boolean), "items", "rows", "records", "data"];
  let current = value;
  for (let depth = 0; depth < 6; depth += 1) {
    if (Array.isArray(current)) return current.filter(record);
    if (!record(current)) return [];
    let next;
    for (const key of candidates) {
      if (Array.isArray(current[key])) return current[key].filter(record);
    }
    if (current.data !== undefined) next = current.data;
    else if (current.result !== undefined) next = current.result;
    else return [];
    if (next === current) return [];
    current = next;
  }
  return [];
}

export function summarizeFactoryCommandCenter(input = {}, nowValue = new Date()) {
  const now = nowParts(nowValue);
  const workOrders = rows(input, "workOrders");
  const shortages = rows(input, "materialShortages");
  const maintenanceOrders = rows(input, "maintenanceWorkOrders");
  const incidents = rows(input, "incidents");
  const permits = rows(input, "permits");
  const inspections = rows(input, "inspections");
  const utilityAlerts = rows(input, "utilityAlerts");
  const integrationCases = rows(input, "integrationCases");
  const notifications = rows(input, "notifications");

  const openWorkOrders = workOrders.filter((row) => ["RELEASED", "IN_PROGRESS", "ON_HOLD"].includes(statusOf(row)));
  const activeMaintenance = maintenanceOrders.filter((row) => !["COMPLETED", "CANCELLED"].includes(statusOf(row)));
  const activeIncidents = incidents.filter((row) => ["OPEN", "INVESTIGATING", "ACTION_REQUIRED"].includes(statusOf(row)));
  const pendingPermits = permits.filter((row) => statusOf(row) === "PENDING_APPROVAL");
  const activeUtilityAlerts = utilityAlerts.filter((row) => ["OPEN", "ACKNOWLEDGED"].includes(statusOf(row)));
  const openCases = integrationCases.filter((row) => statusOf(row) === "OPEN");

  return {
    production: {
      loadedWorkOrders: workOrders.length,
      activeWorkOrders: openWorkOrders.length,
      overdueWorkOrders: openWorkOrders.filter((row) => isOverdue(row, now)).length,
    },
    materials: {
      loadedRequirements: shortages.length,
      shortageLines: shortages.filter((row) => amount(row.projected_shortage_quantity ?? row.unfulfilled_quantity) > 0).length,
    },
    maintenance: {
      loadedWorkOrders: maintenanceOrders.length,
      openWorkOrders: activeMaintenance.length,
      urgentWorkOrders: activeMaintenance.filter((row) => ["URGENT", "CRITICAL"].includes(text(row.priority).toUpperCase())).length,
      overdueWorkOrders: activeMaintenance.filter((row) => isOverdue(row, now)).length,
    },
    safety: {
      loadedIncidents: incidents.length,
      openIncidents: activeIncidents.length,
      criticalIncidents: incidents.filter((row) => severityOf(row, "") === "CRITICAL" && !["CLOSED", "CANCELLED"].includes(statusOf(row))).length,
      permitsAwaitingApproval: pendingPermits.length,
    },
    quality: {
      loadedInspections: inspections.length,
      inProgressInspections: inspections.filter((row) => statusOf(row) === "IN_PROGRESS").length,
      failedInspections: inspections.filter((row) => statusOf(row) === "FAILED").length,
    },
    utilities: {
      loadedAlerts: utilityAlerts.length,
      openAlerts: activeUtilityAlerts.length,
      criticalAlerts: activeUtilityAlerts.filter((row) => severityOf(row, "") === "CRITICAL").length,
    },
    integrations: {
      loadedCases: integrationCases.length,
      openCases: openCases.length,
      errorCases: openCases.filter((row) => text(row.severity).toUpperCase() === "ERROR").length,
    },
    notifications: {
      loadedNotifications: notifications.length,
      unreadNotifications: notifications.filter((row) => statusOf(row) === "UNREAD").length,
      actionRequired: notifications.filter((row) => row.action_required === true || row.actionRequired === true).length,
    },
  };
}

export function buildFactoryCommandCenterAttention(input = {}, options = {}) {
  const now = nowParts(options.now ?? new Date());
  const limitValue = Number(options.limit ?? 12);
  const limit = Number.isSafeInteger(limitValue) ? Math.max(0, Math.min(50, limitValue)) : 12;
  const result = [];

  rows(input, "materialShortages").forEach((row, index) => {
    const shortage = amount(row.projected_shortage_quantity ?? row.unfulfilled_quantity);
    if (shortage <= 0) return;
    const order = titleFor(row, ["work_order_number", "work_order_code", "work_order_id"], "Production order");
    const component = titleFor(row, ["component_name", "component_sku", "material_name", "material_code"], "Material");
    result.push(makeAttentionItem(
      "Materials", row, "/production", order + " · " + component,
      "Projected shortage " + String(row.projected_shortage_quantity ?? row.unfulfilled_quantity),
      "HIGH", index,
    ));
  });

  rows(input, "workOrders").forEach((row, index) => {
    const status = statusOf(row);
    if (!["RELEASED", "IN_PROGRESS", "ON_HOLD"].includes(status)) return;
    const overdue = isOverdue(row, now);
    if (!overdue && status !== "ON_HOLD") return;
    result.push(makeAttentionItem(
      "Production", row, "/production",
      titleFor(row, ["work_order_number", "work_order_code", "id"], "Production work order"),
      overdue ? "Past due · " + status.replaceAll("_", " ") : "On hold",
      overdue ? "HIGH" : "MEDIUM", index,
    ));
  });

  rows(input, "incidents").forEach((row, index) => {
    const status = statusOf(row);
    if (!["OPEN", "INVESTIGATING", "ACTION_REQUIRED"].includes(status)) return;
    const severity = severityOf(row, "LOW");
    if (!["CRITICAL", "HIGH"].includes(severity)) return;
    result.push(makeAttentionItem(
      "EHS", row, "/ehs",
      titleFor(row, ["incident_number", "title", "incident_type", "id"], "Safety incident"),
      severity + " · " + status.replaceAll("_", " "),
      severity, index,
    ));
  });

  rows(input, "permits").forEach((row, index) => {
    if (statusOf(row) !== "PENDING_APPROVAL") return;
    result.push(makeAttentionItem(
      "EHS", row, "/ehs",
      titleFor(row, ["permit_number", "title", "permit_type", "id"], "Permit awaiting approval"),
      "Independent permit decision required", "HIGH", index,
    ));
  });

  rows(input, "maintenanceWorkOrders").forEach((row, index) => {
    if (["COMPLETED", "CANCELLED"].includes(statusOf(row))) return;
    const overdue = isOverdue(row, now);
    const urgent = ["URGENT", "CRITICAL"].includes(text(row.priority).toUpperCase());
    if (!overdue && !urgent) return;
    result.push(makeAttentionItem(
      "Maintenance", row, "/maintenance",
      titleFor(row, ["work_order_number", "work_order_code", "asset_name", "id"], "Maintenance work order"),
      [urgent ? "Urgent priority" : "", overdue ? "Past due" : ""].filter(Boolean).join(" · "),
      urgent ? "CRITICAL" : "HIGH", index,
    ));
  });

  rows(input, "inspections").forEach((row, index) => {
    if (statusOf(row) !== "FAILED") return;
    result.push(makeAttentionItem(
      "Quality", row, "/quality",
      titleFor(row, ["inspection_number", "plan_code", "target_id", "id"], "Failed inspection"),
      "Failed inspection requires disposition review", "HIGH", index,
    ));
  });

  rows(input, "utilityAlerts").forEach((row, index) => {
    if (!["OPEN", "ACKNOWLEDGED"].includes(statusOf(row))) return;
    const severity = severityOf(row, "MEDIUM");
    if (!["CRITICAL", "HIGH"].includes(severity)) return;
    result.push(makeAttentionItem(
      "Utilities", row, "/utilities",
      titleFor(row, ["alert_code", "policy_name", "title", "meter_name", "id"], "Utility threshold alert"),
      severity + " · " + statusOf(row).replaceAll("_", " "),
      severity, index,
    ));
  });

  rows(input, "integrationCases").forEach((row, index) => {
    if (statusOf(row) !== "OPEN") return;
    const severity = text(row.severity).toUpperCase() === "ERROR" ? "HIGH" : "MEDIUM";
    result.push(makeAttentionItem(
      "Integrations", row, "/integrations",
      titleFor(row, ["case_number", "case_type", "title", "id"], "Reconciliation case"),
      titleFor(row, ["reason", "description"], "Open reconciliation case"),
      severity, index,
    ));
  });

  rows(input, "notifications").forEach((row, index) => {
    if (statusOf(row) !== "UNREAD" && row.action_required !== true && row.actionRequired !== true) return;
    const severity = severityOf(row, "MEDIUM");
    result.push(makeAttentionItem(
      "Notifications", row, "/notifications",
      titleFor(row, ["title", "subject", "category", "id"], "Unread notification"),
      titleFor(row, ["body", "summary"], "Unread or action-required notification"),
      severity, index,
    ));
  });

  result.sort((left, right) => {
    const severityDelta = (SEVERITY_ORDER[right.severity] ?? 0) - (SEVERITY_ORDER[left.severity] ?? 0);
    if (severityDelta) return severityDelta;
    const leftTime = Date.parse(left.timestamp);
    const rightTime = Date.parse(right.timestamp);
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime)) return leftTime - rightTime;
    if (Number.isFinite(leftTime)) return -1;
    if (Number.isFinite(rightTime)) return 1;
    return left.title.localeCompare(right.title);
  });
  return result.slice(0, limit);
}
