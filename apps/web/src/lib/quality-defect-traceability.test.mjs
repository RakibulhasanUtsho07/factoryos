import test from "node:test";
import assert from "node:assert/strict";

import {
  buildQualityDefectLinkPayload,
  normalizeQualityDefectTraceability,
  QUALITY_DEFECT_LINK_TYPES,
} from "./quality-defect-traceability.mjs";

const defectId = "7e2e7d1a-8a1b-4d6f-9ab7-5a30b102c8a1";
const targetId = "1f4a7d20-67d2-4d70-8f10-64e9a5c3d201";

test("exposes the exact backend-supported defect link target types", () => {
  assert.deepEqual(QUALITY_DEFECT_LINK_TYPES, [
    "INVENTORY_ITEM", "TRACEABILITY_UNIT", "ORDER", "ORDER_LINE",
    "WORK_ORDER", "WORK_ORDER_OPERATION", "PRODUCTION_REPORT", "GOODS_RECEIPT_LINE",
  ]);
});

test("builds a normalized defect link with optional quantity, notes and evidence", () => {
  assert.deepEqual(buildQualityDefectLinkPayload({
    link_type: "traceability_unit",
    target_id: targetId.toUpperCase(),
    affected_quantity: "12.125",
    notes: "Source lot tied to the failed inspection",
    evidence_reference: "qc://evidence/lot-42",
  }), {
    link_type: "TRACEABILITY_UNIT",
    target_id: targetId,
    affected_quantity: 12.125,
    notes: "Source lot tied to the failed inspection",
    evidence: { reference: "qc://evidence/lot-42" },
  });
});

test("allows a required target link without optional metadata", () => {
  assert.deepEqual(buildQualityDefectLinkPayload({
    link_type: "ORDER",
    target_id: targetId,
  }), {
    link_type: "ORDER",
    target_id: targetId,
  });
});

test("rejects unknown target types and malformed target identifiers", () => {
  assert.throws(() => buildQualityDefectLinkPayload({ link_type: "SUPPLIER", target_id: targetId }), /supported target type/);
  assert.throws(() => buildQualityDefectLinkPayload({ link_type: "ORDER", target_id: "ORD-100" }), /valid UUID/);
  assert.throws(() => buildQualityDefectLinkPayload({ link_type: "ORDER", target_id: "" }), /valid UUID/);
});

test("rejects zero, negative, excessive precision and malformed affected quantities", () => {
  for (const affected_quantity of ["0", "-1", "1.12345", "1e3", "NaN", "999999999999999"]) {
    assert.throws(() => buildQualityDefectLinkPayload({
      link_type: "ORDER", target_id: targetId, affected_quantity,
    }));
  }
});

test("omits blank optional values and rejects oversized notes and evidence references", () => {
  const payload = buildQualityDefectLinkPayload({
    link_type: "WORK_ORDER",
    target_id: targetId,
    affected_quantity: "",
    notes: "  ",
    evidence_reference: "  ",
  });
  assert.deepEqual(payload, { link_type: "WORK_ORDER", target_id: targetId });
  assert.throws(() => buildQualityDefectLinkPayload({
    link_type: "WORK_ORDER", target_id: targetId, notes: "n".repeat(2001),
  }), /cannot exceed 2,000/);
  assert.throws(() => buildQualityDefectLinkPayload({
    link_type: "WORK_ORDER", target_id: targetId, evidence_reference: "e".repeat(1001),
  }), /cannot exceed 1,000/);
});

test("normalizes the flattened traceability response and keeps server link metadata", () => {
  const result = normalizeQualityDefectTraceability({
    id: defectId,
    defect_code: "HOLE",
    severity: "MAJOR",
    inspection_status: "FAILED",
    links: [{ id: "link-1", link_type: "TRACEABILITY_UNIT", unit_code: "LOT-42" }, null],
    rework_orders: [{ id: "rw-1", status: "IN_PROGRESS" }],
  });
  assert.equal(result?.id, defectId);
  assert.equal(result?.links.length, 1);
  assert.equal(result?.links[0].unit_code, "LOT-42");
  assert.equal(result?.rework_orders.length, 1);
});

test("normalizes a data envelope and fails closed on unrelated payloads", () => {
  const wrapped = normalizeQualityDefectTraceability({
    data: { id: defectId, links: [], rework_orders: [] },
  });
  assert.equal(wrapped?.id, defectId);
  assert.deepEqual(wrapped?.links, []);
  assert.equal(normalizeQualityDefectTraceability(null), null);
  assert.equal(normalizeQualityDefectTraceability({ items: [] }), null);
});
