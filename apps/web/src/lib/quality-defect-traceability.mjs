const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LINK_TYPES = [
  "INVENTORY_ITEM",
  "TRACEABILITY_UNIT",
  "ORDER",
  "ORDER_LINE",
  "WORK_ORDER",
  "WORK_ORDER_OPERATION",
  "PRODUCTION_REPORT",
  "GOODS_RECEIPT_LINE",
];

function text(value) {
  return typeof value === "string" ? value.trim() : String(value ?? "").trim();
}

function uuid(value, field) {
  const result = text(value);
  if (!UUID.test(result)) throw new Error(field + " must be a valid UUID.");
  return result.toLowerCase();
}

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function quantity(value) {
  const raw = text(value);
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/.test(raw)) {
    throw new Error("Affected quantity must be a positive number with at most four decimal places.");
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 99999999999999) {
    throw new Error("Affected quantity must be greater than zero and within the supported range.");
  }
  return parsed;
}

export const QUALITY_DEFECT_LINK_TYPES = Object.freeze([...LINK_TYPES]);

export function buildQualityDefectLinkPayload(input = {}) {
  const linkType = text(input.link_type).toUpperCase();
  if (!LINK_TYPES.includes(linkType)) {
    throw new Error("Choose a supported target type for the defect link.");
  }
  const targetId = uuid(input.target_id, "target_id");
  const rawQuantity = text(input.affected_quantity);
  const notes = text(input.notes);
  const evidenceReference = text(input.evidence_reference);
  if (notes.length > 2000) throw new Error("Link notes cannot exceed 2,000 characters.");
  if (evidenceReference.length > 1000) throw new Error("Evidence reference cannot exceed 1,000 characters.");
  return {
    link_type: linkType,
    target_id: targetId,
    ...(rawQuantity ? { affected_quantity: quantity(rawQuantity) } : {}),
    ...(notes ? { notes } : {}),
    ...(evidenceReference ? { evidence: { reference: evidenceReference } } : {}),
  };
}

export function normalizeQualityDefectTraceability(value) {
  const outer = record(value);
  if (!outer) return null;
  const nested = record(outer.data);
  const source = nested && (nested.id || nested.defect_code) ? nested : outer;
  const id = text(source.id);
  if (!UUID.test(id)) return null;
  const asRows = (items) => Array.isArray(items) ? items.filter((item) => record(item) !== null) : [];
  return {
    ...source,
    id: id.toLowerCase(),
    links: asRows(source.links),
    rework_orders: asRows(source.rework_orders),
  };
}
