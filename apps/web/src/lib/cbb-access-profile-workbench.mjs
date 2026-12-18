const TARGET_TYPES = [
  "BLUEPRINT",
  "ENTITY",
  "RELATION",
  "PROCESS",
  "PROCESS_STEP",
  "RULE",
  "TERM",
  "EXCEPTION",
];
const ACCESS_LEVELS = ["READ", "EDIT", "OWNER"];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function normalizedList(value, keys) {
  const input = record(value);
  if (Array.isArray(value)) return value.filter((item) => record(item));
  if (!input) return [];
  for (const key of keys) {
    if (Array.isArray(input[key])) return input[key].filter((item) => record(item));
  }
  if (record(input.data)) return normalizedList(input.data, keys);
  if (record(input.result)) return normalizedList(input.result, keys);
  return [];
}

function uuid(value, label) {
  const text = String(value ?? "").trim();
  if (!UUID_PATTERN.test(text)) throw new Error(label + " must be a valid UUID.");
  return text.toLowerCase();
}

function enumValue(value, allowed, label) {
  const normalized = String(value ?? "").trim().toUpperCase();
  if (!allowed.includes(normalized)) throw new Error(label + " must be one of: " + allowed.join(", ") + ".");
  return normalized;
}

function labelOf(value, fallback) {
  const row = record(value) ?? {};
  for (const candidate of [row.name, row.label, row.code, row.title, row.entityType, row.entity_type, row.type, row.relationType, row.relation_type]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return fallback;
}

export function cbbAccessTargetTypes() {
  return [...TARGET_TYPES];
}

export function cbbAccessLevels() {
  return [...ACCESS_LEVELS];
}

export function normalizeCbbAccessRows(value) {
  return normalizedList(value, ["items", "access", "grants", "rows"]);
}

export function normalizeCbbRoleRows(value) {
  return normalizedList(value, ["items", "roles", "rows"]);
}

export function normalizeCbbAccessTargetRows(value) {
  return normalizedList(value, ["items", "targets", "rows"]).flatMap((row) => {
    const targetType = String(row.targetType ?? row.target_type ?? "").trim().toUpperCase();
    const id = typeof row.id === "string" ? row.id.trim().toLowerCase() : "";
    if (!TARGET_TYPES.includes(targetType) || !UUID_PATTERN.test(id)) return [];
    const text = (candidate) => typeof candidate === "string" && candidate.trim() ? candidate.trim() : "";
    const label = text(row.label) || targetType.replaceAll("_", " ") + " target " + id.slice(0, 8).toUpperCase();
    const detail = text(row.detail);
    const state = text(row.state);
    return [{ id, targetType, label, ...(detail ? { detail } : {}), ...(state ? { state } : {}) }];
  });
}

export function buildCbbAccessGrantPayload(input = {}) {
  const targetType = enumValue(input.target_type, TARGET_TYPES, "Target type");
  const accessLevel = enumValue(input.access_level, ACCESS_LEVELS, "Access level");
  const roleId = uuid(input.role_id, "Role ID");
  const targetId = uuid(input.target_id, "Target ID");
  const fieldName = typeof input.field_name === "string" ? input.field_name.trim() : "";
  if (fieldName.length > 150) throw new Error("Field name cannot exceed 150 characters.");
  return {
    role_id: roleId,
    target_type: targetType,
    target_id: targetId,
    ...(fieldName ? { field_name: fieldName } : {}),
    access_level: accessLevel,
  };
}

export function buildCbbAccessTargetOptions({ targetType, model, businessMap, processes } = {}) {
  const type = enumValue(targetType, TARGET_TYPES, "Target type");
  const blueprint = record(record(model)?.blueprint);
  const map = record(businessMap);
  let values = [];
  if (type === "BLUEPRINT") {
    if (typeof blueprint?.id === "string") {
      values = [{ id: blueprint.id, name: "Active factory blueprint" }];
    }
  } else if (type === "ENTITY") {
    values = normalizedList(map?.nodes, []);
  } else if (type === "RELATION") {
    values = normalizedList(map?.edges, []);
  } else if (type === "PROCESS") {
    values = normalizedList(processes, ["items"]);
  }
  return values
    .filter((row) => typeof row.id === "string" && UUID_PATTERN.test(row.id))
    .map((row) => ({
      id: row.id.toLowerCase(),
      targetType: type,
      label: labelOf(row, type + " " + row.id.slice(0, 8)),
      detail: type === "ENTITY"
        ? String(row.type ?? row.entity_type ?? "")
        : type === "RELATION"
          ? String(row.relationType ?? row.relation_type ?? row.type ?? "")
          : "",
    }));
}

export function filterCbbAccessRows(rows, filters = {}) {
  const query = String(filters.query ?? "").trim().toLowerCase();
  const roleId = String(filters.roleId ?? "");
  const targetType = String(filters.targetType ?? "");
  const accessLevel = String(filters.accessLevel ?? "");
  return normalizeCbbAccessRows(rows).filter((row) => {
    if (roleId && String(row.role_id ?? "") !== roleId) return false;
    if (targetType && String(row.target_type ?? "").toUpperCase() !== targetType) return false;
    if (accessLevel && String(row.access_level ?? "").toUpperCase() !== accessLevel) return false;
    if (!query) return true;
    return [
      row.role_name, row.role_code, row.target_type, row.target_id,
      row.field_name, row.access_level,
    ].some((value) => String(value ?? "").toLowerCase().includes(query));
  });
}

export function summarizeCbbAccessRows(rows) {
  const items = normalizeCbbAccessRows(rows);
  const uniqueRoles = new Set(items.map((row) => String(row.role_id ?? "")).filter(Boolean));
  const uniqueTargets = new Set(items.map((row) => String(row.target_type ?? "") + ":" + String(row.target_id ?? "")));
  return {
    grants: items.length,
    roles: uniqueRoles.size,
    targets: uniqueTargets.size,
    fieldScoped: items.filter((row) => typeof row.field_name === "string" && row.field_name.trim()).length,
    owner: items.filter((row) => String(row.access_level ?? "").toUpperCase() === "OWNER").length,
    edit: items.filter((row) => String(row.access_level ?? "").toUpperCase() === "EDIT").length,
    read: items.filter((row) => String(row.access_level ?? "").toUpperCase() === "READ").length,
  };
}

export function cbbAccessRowKey(row) {
  return String(row?.id ?? "");
}
