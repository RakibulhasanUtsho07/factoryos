import test from "node:test";
import assert from "node:assert/strict";

import {
  buildFactoryCommandCenterAttention,
  normalizeCommandCenterRows,
  summarizeFactoryCommandCenter,
} from "./factory-command-center.mjs";

const NOW = "2026-12-13T12:00:00.000Z";

test("normalizes arrays and common nested list envelopes", () => {
  const expected = [{ id: "one" }];
  assert.deepEqual(normalizeCommandCenterRows(expected), expected);
  assert.deepEqual(normalizeCommandCenterRows({ items: expected }), expected);
  assert.deepEqual(normalizeCommandCenterRows({ data: { work_orders: expected } }, "work_orders"), expected);
  assert.deepEqual(normalizeCommandCenterRows({ result: { rows: expected } }), expected);
});

test("rejects primitive, null and non-array collection envelopes safely", () => {
  assert.deepEqual(normalizeCommandCenterRows(null), []);
  assert.deepEqual(normalizeCommandCenterRows("not rows"), []);
  assert.deepEqual(normalizeCommandCenterRows({ items: {} }), []);
});

test("normalizes only record entries", () => {
  assert.deepEqual(normalizeCommandCenterRows([{ id: "one" }, null, 3, [], { id: "two" }]), [{ id: "one" }, { id: "two" }]);
});

test("summarizes active and overdue production work orders from a bounded sample", () => {
  const result = summarizeFactoryCommandCenter({
    workOrders: [
      { status: "RELEASED", due_date: "2026-12-12" },
      { status: "IN_PROGRESS", due_date: "2026-12-14" },
      { status: "ON_HOLD" },
      { status: "COMPLETED", due_date: "2026-12-01" },
    ],
  }, NOW);
  assert.deepEqual(result.production, { loadedWorkOrders: 4, activeWorkOrders: 3, overdueWorkOrders: 1 });
});

test("counts only positive projected material shortages", () => {
  const result = summarizeFactoryCommandCenter({
    materialShortages: [
      { projected_shortage_quantity: "0.2500" },
      { projected_shortage_quantity: "0" },
      { projected_shortage_quantity: "invalid" },
      { unfulfilled_quantity: "2.5" },
    ],
  }, NOW);
  assert.deepEqual(result.materials, { loadedRequirements: 4, shortageLines: 2 });
});

test("counts open maintenance orders and urgent priority separately", () => {
  const result = summarizeFactoryCommandCenter({
    maintenanceWorkOrders: [
      { status: "PLANNED", priority: "URGENT", due_at: "2026-12-12T00:00:00Z" },
      { status: "IN_PROGRESS", priority: "LOW" },
      { status: "COMPLETED", priority: "URGENT" },
      { status: "CANCELLED", priority: "URGENT" },
    ],
  }, NOW);
  assert.deepEqual(result.maintenance, { loadedWorkOrders: 4, openWorkOrders: 2, urgentWorkOrders: 1, overdueWorkOrders: 1 });
});

test("counts open and critical EHS incidents and pending approval permits", () => {
  const result = summarizeFactoryCommandCenter({
    incidents: [
      { status: "OPEN", severity: "CRITICAL" },
      { status: "INVESTIGATING", severity: "HIGH" },
      { status: "CLOSED", severity: "CRITICAL" },
      { status: "ACTION_REQUIRED", severity: "LOW" },
    ],
    permits: [{ status: "PENDING_APPROVAL" }, { status: "ACTIVE" }],
  }, NOW);
  assert.deepEqual(result.safety, { loadedIncidents: 4, openIncidents: 3, criticalIncidents: 1, permitsAwaitingApproval: 1 });
});

test("counts quality inspections requiring attention without changing source rows", () => {
  const inspections = [{ status: "FAILED" }, { status: "IN_PROGRESS" }, { status: "PASSED" }];
  const before = structuredClone(inspections);
  const result = summarizeFactoryCommandCenter({ inspections }, NOW);
  assert.deepEqual(result.quality, { loadedInspections: 3, inProgressInspections: 1, failedInspections: 1 });
  assert.deepEqual(inspections, before);
});

test("counts only open utility alerts and open integration errors", () => {
  const result = summarizeFactoryCommandCenter({
    utilityAlerts: [
      { status: "OPEN", severity: "CRITICAL" },
      { status: "ACKNOWLEDGED", severity: "HIGH" },
      { status: "RESOLVED", severity: "CRITICAL" },
    ],
    integrationCases: [
      { status: "OPEN", severity: "ERROR" },
      { status: "OPEN", severity: "WARNING" },
      { status: "RESOLVED", severity: "ERROR" },
    ],
  }, NOW);
  assert.deepEqual(result.utilities, { loadedAlerts: 3, openAlerts: 2, criticalAlerts: 1 });
  assert.deepEqual(result.integrations, { loadedCases: 3, openCases: 2, errorCases: 1 });
});

test("counts unread and action-required notifications", () => {
  const result = summarizeFactoryCommandCenter({
    notifications: [
      { status: "UNREAD" },
      { status: "ACKNOWLEDGED", action_required: true },
      { status: "ACKNOWLEDGED" },
    ],
  }, NOW);
  assert.deepEqual(result.notifications, { loadedNotifications: 3, unreadNotifications: 1, actionRequired: 1 });
});

test("rejects an invalid command-center clock", () => {
  assert.throws(() => summarizeFactoryCommandCenter({}, "not-a-date"), /valid date/);
});

test("builds attention records for material shortage and high severity incidents", () => {
  const items = buildFactoryCommandCenterAttention({
    materialShortages: [{ id: "shortage-1", work_order_number: "WO-10", component_sku: "FAB-01", projected_shortage_quantity: "2.0000" }],
    incidents: [{ id: "incident-1", incident_number: "INC-10", status: "OPEN", severity: "CRITICAL", created_at: "2026-12-12T10:00:00Z" }],
  }, { now: NOW });
  assert.equal(items.length, 2);
  assert.equal(items[0].severity, "CRITICAL");
  assert.equal(items[0].href, "/ehs");
  assert.match(items[1].title, /WO-10/);
  assert.equal(items[1].href, "/production");
});

test("builds attention records for due production, permits and failed inspections", () => {
  const items = buildFactoryCommandCenterAttention({
    workOrders: [{ id: "wo-1", work_order_number: "WO-1", status: "IN_PROGRESS", due_date: "2026-12-12" }],
    permits: [{ id: "permit-1", permit_number: "PTW-1", status: "PENDING_APPROVAL" }],
    inspections: [{ id: "inspection-1", inspection_number: "QC-1", status: "FAILED" }],
  }, { now: NOW });
  assert.equal(items.length, 3);
  assert.ok(items.every((item) => item.href === "/production" || item.href === "/ehs" || item.href === "/quality"));
});

test("builds attention records for urgent maintenance and open utility alerts", () => {
  const items = buildFactoryCommandCenterAttention({
    maintenanceWorkOrders: [{ id: "mwo-1", work_order_number: "MWO-1", status: "IN_PROGRESS", priority: "URGENT" }],
    utilityAlerts: [{ id: "alert-1", alert_code: "AL-1", status: "OPEN", severity: "HIGH" }],
  }, { now: NOW });
  assert.equal(items.length, 2);
  assert.equal(items[0].severity, "CRITICAL");
});

test("exposes open reconciliation cases and action-required notifications", () => {
  const items = buildFactoryCommandCenterAttention({
    integrationCases: [{ id: "case-1", case_type: "MISSING_EVENT_TIME", status: "OPEN", severity: "ERROR" }],
    notifications: [{ id: "notification-1", title: "Review required", status: "ACKNOWLEDGED", action_required: true }],
  }, { now: NOW });
  assert.equal(items.length, 2);
});

test("applies a safe attention-list limit", () => {
  const input = { incidents: Array.from({ length: 20 }, (_, index) => ({ id: String(index), status: "OPEN", severity: "CRITICAL" })) };
  assert.equal(buildFactoryCommandCenterAttention(input, { now: NOW, limit: 5 }).length, 5);
  assert.equal(buildFactoryCommandCenterAttention(input, { now: NOW, limit: 0 }).length, 0);
  assert.equal(buildFactoryCommandCenterAttention(input, { now: NOW, limit: 500 }).length, 20);
});
