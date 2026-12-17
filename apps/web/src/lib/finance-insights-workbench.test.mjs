import test from "node:test";
import assert from "node:assert/strict";

import {
  buildFinanceInsightsQuery,
  formatFinanceAmount,
  formatFinanceMoney,
  formatFinancePercentage,
  normalizeFinanceInsights,
} from "./finance-insights-workbench.mjs";

test("builds a bounded finance workbench query with currency and cash horizon", () => {
  assert.equal(
    buildFinanceInsightsQuery({
      from: "2026-07-01",
      to: "2026-12-17",
      currency: "bdt",
      horizon_days: 45,
      unreconciled_limit: 25,
    }),
    "?from=2026-07-01&to=2026-12-17&currency=BDT&horizon_days=45&unreconciled_limit=25",
  );
});

test("allows an unfiltered multi-currency report without adding currency to the query", () => {
  assert.equal(
    buildFinanceInsightsQuery({
      from: "2026-07-01",
      to: "2026-12-17",
      currency: "",
    }),
    "?from=2026-07-01&to=2026-12-17&horizon_days=30&unreconciled_limit=50",
  );
});

test("rejects invalid calendar dates, reversed ranges and invalid currency codes", () => {
  assert.throws(() => buildFinanceInsightsQuery({ from: "2026-02-30", to: "2026-03-01" }), /valid calendar date/);
  assert.throws(() => buildFinanceInsightsQuery({ from: "2026-10-01", to: "2026-09-30" }), /earlier than or equal/);
  assert.throws(() => buildFinanceInsightsQuery({ from: "2026-09-01", to: "2026-09-30", currency: "US" }), /three-letter ISO/);
});

test("bounds cash horizon and unresolved-fact page size", () => {
  const base = { from: "2026-09-01", to: "2026-09-30" };
  assert.throws(() => buildFinanceInsightsQuery({ ...base, horizon_days: 0 }), /between 1 and 365/);
  assert.throws(() => buildFinanceInsightsQuery({ ...base, horizon_days: 366 }), /between 1 and 365/);
  assert.throws(() => buildFinanceInsightsQuery({ ...base, unreconciled_limit: 101 }), /between 1 and 100/);
  assert.throws(() => buildFinanceInsightsQuery({ ...base, unreconciled_limit: 1.5 }), /between 1 and 100/);
});

test("normalizes direct finance workbench response arrays and readiness", () => {
  const result = normalizeFinanceInsights({
    period: { from: "2026-09-01", to: "2026-09-30" },
    period_margin: [{ period: "2026-09", currency: "BDT" }],
    operational_variance_attribution: [{ fact_type: "AP_OPEN" }],
    working_capital: [{ currency: "BDT" }],
    reporting_domains: [{ domain: "GL", is_active: true }],
    missing_reporting_domains: [],
    uninitialized_reporting_domains: [],
    unreconciled_fact_count: 0,
    unreconciled_facts: [],
    reporting_ready: true,
  });
  assert.equal(result.reporting_ready, true);
  assert.equal(result.period_margin.length, 1);
  assert.equal(result.working_capital[0].currency, "BDT");
  assert.equal(result.unreconciled_fact_count, 0);
});

test("normalizes a data envelope and fails closed on incomplete readiness", () => {
  const result = normalizeFinanceInsights({
    data: {
      period_margin: [],
      working_capital: [],
      unreconciled_fact_count: "3",
      reporting_ready: false,
      missing_reporting_domains: ["AP"],
    },
  });
  assert.equal(result.reporting_ready, false);
  assert.equal(result.unreconciled_fact_count, 3);
  assert.deepEqual(result.missing_reporting_domains, ["AP"]);
  assert.deepEqual(normalizeFinanceInsights(null), null);
});

test("formats arbitrary-precision finance amounts without floating-point conversion", () => {
  assert.equal(formatFinanceAmount("1234567890123456.12345678"), "1,234,567,890,123,456.12345678");
  assert.equal(formatFinanceAmount("-2500000.00000001"), "-2,500,000.00000001");
  assert.equal(formatFinanceAmount("0"), "0");
  assert.equal(formatFinanceAmount(null), "—");
});

test("formats money with its original currency and leaves null percentages explicit", () => {
  assert.equal(formatFinanceMoney("bdt", "125000.50"), "BDT 125,000.50");
  assert.equal(formatFinanceMoney("USD", null), "—");
  assert.equal(formatFinancePercentage("-12.5000"), "-12.5000%");
  assert.equal(formatFinancePercentage(null), "—");
});

