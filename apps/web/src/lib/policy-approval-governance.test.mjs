import test from "node:test";
import assert from "node:assert/strict";
import {
  buildApprovalDecisionPayload,
  buildPolicyEvaluationPayload,
  buildPolicyListQuery,
  buildPolicyPayload,
  buildRiskClassPayload,
  filterPolicyRows,
  normalizePolicyRows,
  summarizePolicyWorkspace,
} from "./policy-approval-governance.mjs";

const riskClassId = "2a4fd792-4e20-4c7d-8f8e-34a1af6dcb21";

test("normalizes policy, risk-class and approval list envelopes", () => {
  const rows = [{ id: "one" }];
  assert.deepEqual(normalizePolicyRows(rows), rows);
  assert.deepEqual(normalizePolicyRows({ riskClasses: rows }, "riskClasses"), rows);
  assert.deepEqual(normalizePolicyRows({ data: { items: rows } }), rows);
  assert.deepEqual(normalizePolicyRows({ approvals: rows }, "items"), rows);
  assert.deepEqual(normalizePolicyRows(null), []);
});

test("builds bounded list queries for all policy resources", () => {
  const risks = new URLSearchParams(buildPolicyListQuery({ code: "SAFETY", status: "active" }, "risk-classes").slice(1));
  assert.equal(risks.get("code"), "SAFETY");
  assert.equal(risks.get("status"), "ACTIVE");
  const policies = new URLSearchParams(buildPolicyListQuery({
    key: "purchase.release", action: "PURCHASE_RELEASE", effect: "allow", status: "active", limit: 25, offset: 50,
  }, "policies").slice(1));
  assert.equal(policies.get("effect"), "ALLOW");
  assert.equal(policies.get("offset"), "50");
  const approvals = new URLSearchParams(buildPolicyListQuery({ status: "pending", action: "PURCHASE_RELEASE" }, "approvals").slice(1));
  assert.equal(approvals.get("status"), "PENDING");
  assert.equal(approvals.get("action"), "PURCHASE_RELEASE");
  assert.throws(() => buildPolicyListQuery({ limit: 101 }, "policies"), /1 to 100/);
  assert.throws(() => buildPolicyListQuery({ status: "WAITING" }, "approvals"), /status/);
  assert.throws(() => buildPolicyListQuery({}, "unsupported"), /Unsupported/);
});

test("builds bounded risk-class versions with explicit approval default", () => {
  assert.deepEqual(buildRiskClassPayload({
    code: "HIGH", name: "High risk", description: "Reviewed", default_approval_required: true,
    effective_from: "2026-12-01T00:00:00+06:00", status: "active",
  }), {
    code: "HIGH", name: "High risk", description: "Reviewed", default_approval_required: true,
    status: "ACTIVE", effective_from: "2026-11-30T18:00:00.000Z",
  });
  assert.equal(buildRiskClassPayload({ code: "LOW", name: "Low risk" }).default_approval_required, false);
  assert.throws(() => buildRiskClassPayload({ code: "", name: "x" }), /Risk class code/);
  assert.throws(() => buildRiskClassPayload({ code: "X".repeat(21), name: "x" }), /20 characters/);
  assert.throws(() => buildRiskClassPayload({ code: "LOW", name: "Low", default_approval_required: "yes" }), /boolean/);
});

test("risk-class effective windows must be chronological", () => {
  assert.throws(() => buildRiskClassPayload({
    code: "HIGH", name: "High", effective_from: "2026-12-02T10:00:00Z",
    effective_to: "2026-12-02T09:00:00Z",
  }), /later than effective_from/);
});

test("builds immutable policy versions and keeps DENY as the safe default", () => {
  assert.deepEqual(buildPolicyPayload({
    key: "purchase.release", action: "PURCHASE_RELEASE", effect: "ALLOW", risk_class_id: riskClassId,
    approval_required: true, priority: "250", conditions: "{\"amount\":1000}",
    approval_route: "{\"roles\":[\"finance-approver\"]}", change_reason: "Reviewed threshold",
  }), {
    key: "purchase.release", action: "PURCHASE_RELEASE", effect: "ALLOW", risk_class_id: riskClassId,
    approval_required: true, conditions: { amount: 1000 },
    approval_route: { roles: ["finance-approver"] }, status: "ACTIVE", priority: 250,
    change_reason: "Reviewed threshold",
  });
  assert.equal(buildPolicyPayload({ key: "fallback", action: "UNKNOWN" }).effect, "DENY");
  assert.throws(() => buildPolicyPayload({ key: "allow", action: "A", effect: "ALLOW" }), /active risk class/);
  assert.throws(() => buildPolicyPayload({ key: "a", action: "A", risk_class_id: "bad" }), /UUID/);
});

test("validates policy priorities, statuses, dates and bounded text", () => {
  assert.throws(() => buildPolicyPayload({ key: "a", action: "A", priority: -1 }), /non-negative/);
  assert.throws(() => buildPolicyPayload({ key: "a", action: "A", priority: 1.5 }), /integer/);
  assert.throws(() => buildPolicyPayload({ key: "a", action: "A", status: "PENDING" }), /status/);
  assert.throws(() => buildPolicyPayload({ key: "a", action: "A", change_reason: "x".repeat(2001) }), /2000/);
  assert.throws(() => buildPolicyPayload({
    key: "a", action: "A", effective_from: "2026-12-02T10:00:00Z", effective_to: "2026-12-02T09:00:00Z",
  }), /later than effective_from/);
});

test("conditions, approval routes and evaluation attributes must be JSON objects", () => {
  assert.throws(() => buildPolicyPayload({ key: "a", action: "A", conditions: "[]" }), /JSON object/);
  assert.throws(() => buildPolicyPayload({ key: "a", action: "A", approval_route: "{bad" }), /valid JSON/);
  assert.throws(() => buildPolicyEvaluationPayload({ action: "A", attributes: "[]" }), /JSON object/);
});

test("builds policy evaluation request with optional timestamp", () => {
  assert.deepEqual(buildPolicyEvaluationPayload({
    action: "PURCHASE_RELEASE", resource_type: "PURCHASE_ORDER",
    attributes: "{\"amount\":5000}", effective_at: "2026-12-01T00:00:00Z",
  }), {
    action: "PURCHASE_RELEASE", resource_type: "PURCHASE_ORDER",
    attributes: { amount: 5000 }, effective_at: "2026-12-01T00:00:00.000Z",
  });
  assert.throws(() => buildPolicyEvaluationPayload({ action: "" }), /Action/);
});

test("rejecting an approval requires a reason and decision text is bounded", () => {
  assert.deepEqual(buildApprovalDecisionPayload({ decision: "APPROVE" }), { decision: "APPROVE" });
  assert.deepEqual(buildApprovalDecisionPayload({ decision: "REJECT", reason: "Insufficient evidence" }), {
    decision: "REJECT", reason: "Insufficient evidence",
  });
  assert.throws(() => buildApprovalDecisionPayload({ decision: "REJECT" }), /reason is required/);
  assert.throws(() => buildApprovalDecisionPayload({ decision: "APPROVE", reason: "x".repeat(2001) }), /2000/);
  assert.throws(() => buildApprovalDecisionPayload({ decision: "DEFER" }), /Decision/);
});

test("summarizes latest policy versions and approval exposure", () => {
  assert.deepEqual(summarizePolicyWorkspace({
    riskClasses: [{ status: "ACTIVE", defaultApprovalRequired: true }, { status: "DISABLED" }],
    policies: [
      { key: "p1", version: 1, status: "ACTIVE", effect: "ALLOW" },
      { key: "p1", version: 2, status: "DISABLED", effect: "DENY" },
      { key: "p2", version: 1, status: "ACTIVE", effect: "DENY" },
    ],
    approvals: [{ status: "PENDING" }, { status: "APPROVED" }],
  }), {
    riskClassVersions: 2, activeRiskClasses: 1, approvalByDefaultRiskClasses: 1,
    policyVersions: 3, policyKeys: 2, activePolicies: 1, allowPolicies: 0, denyPolicies: 2,
    pendingApprovals: 1,
  });
});

test("filters policy rows by policy, risk and approval metadata", () => {
  const rows = [
    { id: "1", key: "purchase.release", action: "PURCHASE_RELEASE" },
    { id: "2", resourceId: "PO-42", decisionReason: "Missing evidence" },
  ];
  assert.deepEqual(filterPolicyRows(rows, "purchase").map((row) => row.id), ["1"]);
  assert.deepEqual(filterPolicyRows(rows, "evidence").map((row) => row.id), ["2"]);
});
