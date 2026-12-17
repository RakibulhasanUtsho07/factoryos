"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";

import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import {
  buildFinanceInsightsQuery,
  formatFinanceAmount,
  formatFinanceMoney,
  formatFinancePercentage,
  normalizeFinanceInsights,
} from "@/lib/finance-insights-workbench.mjs";
import type {
  FinanceInsightsFilters,
  FinanceInsightsReport,
  FinanceOperationalVarianceRow,
  FinancePeriodMarginRow,
  FinanceReportingDomain,
  FinanceUnreconciledFact,
  FinanceWorkingCapitalRow,
} from "@/lib/finance-insights-workbench.mjs";

function defaultFilters(): FinanceInsightsFilters {
  const now = new Date();
  const to = now.toISOString().slice(0, 10);
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1)).toISOString().slice(0, 10);
  return { from, to, currency: "", horizon_days: 30, unreconciled_limit: 50 };
}
function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "The finance report could not be loaded.";
}
function dateTime(value: string | null | undefined) {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}
function safeCount(value: unknown) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number.toLocaleString() : "—";
}
function textValue(value: unknown) {
  return value === null || value === undefined || value === "" ? "—" : String(value);
}
function StatusPill({ ready }: { ready: boolean }) {
  return (
    <span className={"inline-flex rounded-full px-2.5 py-1 text-[10px] font-semibold tracking-wide " + (ready ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900")}>
      {ready ? "REPORTING READY" : "NOT READY"}
    </span>
  );
}
function Metric({ label, value, detail }: { label: string; value: string | number; detail: string }) {
  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-bold tracking-tight text-slate-950 tabular-nums">{value}</p>
      <p className="mt-1 text-[11px] leading-4 text-slate-500">{detail}</p>
    </article>
  );
}
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 block text-xs font-semibold text-slate-700">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-[11px] leading-4 text-slate-500">{hint}</span> : null}
    </label>
  );
}
function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-4">
        <h2 className="text-base font-bold text-slate-950">{title}</h2>
        <p className="mt-1 text-xs leading-5 text-slate-500">{description}</p>
      </div>
      {children}
    </section>
  );
}
function TableEmpty({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-slate-300 p-5 text-center text-xs text-slate-500">{children}</p>;
}
function TableFrame({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="max-w-full overflow-x-auto rounded-xl border border-slate-200">
      <table className="min-w-full border-collapse text-left text-xs" aria-label={label}>
        {children}
      </table>
    </div>
  );
}
const inputClass = "min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-400";
const buttonClass = "inline-flex min-h-10 items-center justify-center rounded-lg px-3.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const primaryButton = buttonClass + " bg-slate-950 text-white hover:bg-slate-800";
const secondaryButton = buttonClass + " border border-slate-300 bg-white text-slate-700 hover:bg-slate-50";
const thClass = "whitespace-nowrap border-b border-slate-200 bg-slate-50 px-3 py-2.5 text-[10px] font-bold uppercase tracking-wide text-slate-500";
const tdClass = "whitespace-nowrap border-b border-slate-100 px-3 py-2.5 align-top text-[11px] text-slate-700";

function MarginTable({ rows }: { rows: FinancePeriodMarginRow[] }) {
  if (!rows.length) return <TableEmpty>No actual or forecast margin facts were returned for this period and currency filter.</TableEmpty>;
  return (
    <TableFrame label="Period margin and actual versus forecast">
      <thead><tr>
        {["Period / currency", "Customer", "Product", "Order", "Cost centre", "Actual revenue", "Actual cost", "Contribution cost", "Gross margin", "Gross %", "Contribution margin", "Contribution %", "Forecast revenue", "Forecast cost", "Revenue variance", "Gross margin variance"].map((label) => <th key={label} className={thClass}>{label}</th>)}
      </tr></thead>
      <tbody>{rows.map((row, index) => (
        <tr key={[row.period, row.currency, row.customer_ref, row.product_ref, row.order_ref, row.cost_center_ref, index].join("|")}>
          <td className={tdClass}><strong>{row.period}</strong><span className="ml-2 text-slate-500">{row.currency}</span><div className="mt-1 text-[10px] text-slate-400">{safeCount(row.actual_fact_count)} actual · {safeCount(row.forecast_fact_count)} forecast facts</div></td>
          <td className={tdClass}>{textValue(row.customer_ref)}</td>
          <td className={tdClass}>{textValue(row.product_ref)}</td>
          <td className={tdClass}>{textValue(row.order_ref)}</td>
          <td className={tdClass}>{textValue(row.cost_center_ref)}</td>
          <td className={tdClass}>{formatFinanceAmount(row.actual_revenue)}</td>
          <td className={tdClass}>{formatFinanceAmount(row.actual_cost)}</td>
          <td className={tdClass}>{formatFinanceAmount(row.actual_contribution_cost)}</td>
          <td className={tdClass}><strong>{formatFinanceAmount(row.actual_gross_margin)}</strong></td>
          <td className={tdClass}>{formatFinancePercentage(row.actual_gross_margin_percent)}</td>
          <td className={tdClass}><strong>{formatFinanceAmount(row.actual_contribution_margin)}</strong></td>
          <td className={tdClass}>{formatFinancePercentage(row.actual_contribution_margin_percent)}</td>
          <td className={tdClass}>{formatFinanceAmount(row.forecast_revenue)}</td>
          <td className={tdClass}>{formatFinanceAmount(row.forecast_cost)}</td>
          <td className={tdClass}>{formatFinanceAmount(row.revenue_variance)}</td>
          <td className={tdClass}>{formatFinanceAmount(row.gross_margin_variance)}</td>
        </tr>
      ))}</tbody>
    </TableFrame>
  );
}
function VarianceTable({ rows }: { rows: FinanceOperationalVarianceRow[] }) {
  if (!rows.length) return <TableEmpty>No operational quantity or rate reconciliation attribution was returned.</TableEmpty>;
  return (
    <TableFrame label="Operational quantity and rate variance attribution">
      <thead><tr>
        {["Period / currency", "Fact type", "Source record", "Cost centre", "Product", "Order", "Quantity variance", "Rate variance", "Combined variance", "Open", "Resolved", "Waived"].map((label) => <th key={label} className={thClass}>{label}</th>)}
      </tr></thead>
      <tbody>{rows.map((row, index) => (
        <tr key={[row.period, row.currency, row.fact_type, row.source_record_type, row.cost_center_ref, row.product_ref, row.order_ref, index].join("|")}>
          <td className={tdClass}><strong>{row.period}</strong><span className="ml-2 text-slate-500">{row.currency}</span><div className="mt-1 text-[10px] text-slate-400">{safeCount(row.reconciled_fact_count)} reconciled facts</div></td>
          <td className={tdClass}>{row.fact_type}</td>
          <td className={tdClass}>{row.source_record_type}</td>
          <td className={tdClass}>{textValue(row.cost_center_ref)}</td>
          <td className={tdClass}>{textValue(row.product_ref)}</td>
          <td className={tdClass}>{textValue(row.order_ref)}</td>
          <td className={tdClass}>{formatFinanceAmount(row.operational_quantity_variance)}</td>
          <td className={tdClass}>{formatFinanceAmount(row.operational_rate_variance)}</td>
          <td className={tdClass}><strong>{formatFinanceAmount(row.operational_quantity_rate_variance)}</strong></td>
          <td className={tdClass}>{safeCount(row.open_mismatch_count)}</td>
          <td className={tdClass}>{safeCount(row.resolved_mismatch_count)}</td>
          <td className={tdClass}>{safeCount(row.waived_mismatch_count)}</td>
        </tr>
      ))}</tbody>
    </TableFrame>
  );
}
function WorkingCapitalTable({ rows, horizonDays }: { rows: FinanceWorkingCapitalRow[]; horizonDays: number }) {
  if (!rows.length) return <TableEmpty>No eligible position facts were returned. Balances are shown only for currencies with current reporting-source facts.</TableEmpty>;
  return (
    <TableFrame label="Currency-separated working capital and projected cash">
      <thead><tr>
        {["Currency", "Receivables", "Payables", "Bank", "Inventory", "Open PO", "LC exposure", "Tax liability", "Net working capital", "Overdue AR", "Overdue AP", "Forecast inflows", "Forecast outflows", "Projected cash"].map((label) => <th key={label} className={thClass}>{label}</th>)}
      </tr></thead>
      <tbody>{rows.map((row) => (
        <tr key={row.currency}>
          <td className={tdClass}><strong>{row.currency}</strong></td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.receivables)}</td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.payables)}</td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.bank_balance)}</td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.inventory_value)}</td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.open_po_commitments)}</td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.lc_exposure)}</td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.tax_liability)}</td>
          <td className={tdClass}><strong>{formatFinanceMoney(row.currency, row.net_working_capital)}</strong></td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.overdue_receivables)}</td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.overdue_payables)}</td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.forecast_inflows)}</td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.forecast_outflows)}</td>
          <td className={tdClass}><strong>{formatFinanceMoney(row.currency, row.projected_cash_at_horizon)}</strong><div className="mt-1 text-[10px] text-slate-400">{horizonDays}-day horizon</div></td>
        </tr>
      ))}</tbody>
    </TableFrame>
  );
}
function DomainsTable({ rows }: { rows: FinanceReportingDomain[] }) {
  if (!rows.length) return <TableEmpty>No reporting-domain status was returned by the finance API.</TableEmpty>;
  return (
    <TableFrame label="Required finance reporting domains">
      <thead><tr>{["Domain", "Connector", "Source system", "Status", "Last completed ingestion", "Readiness"].map((label) => <th key={label} className={thClass}>{label}</th>)}</tr></thead>
      <tbody>{rows.map((row) => (
        <tr key={row.domain}>
          <td className={tdClass}><strong>{row.domain}</strong></td>
          <td className={tdClass}>{textValue(row.connector_code)}</td>
          <td className={tdClass}>{textValue(row.source_system)}</td>
          <td className={tdClass}>{textValue(row.status)}</td>
          <td className={tdClass}>{dateTime(row.last_completed_at)}</td>
          <td className={tdClass}><span className={"font-semibold " + (row.is_active && row.last_completed_at ? "text-emerald-700" : "text-amber-800")}>{row.is_active ? (row.last_completed_at ? "Initialized" : "No receipt") : "Missing source"}</span></td>
        </tr>
      ))}</tbody>
    </TableFrame>
  );
}
function UnreconciledTable({ rows }: { rows: FinanceUnreconciledFact[] }) {
  if (!rows.length) return <TableEmpty>No OPEN quantity/rate mismatch facts were returned for this report window.</TableEmpty>;
  return (
    <TableFrame label="Unreconciled finance fact details">
      <thead><tr>{["Source fact", "Fact type", "Source record", "Currency / amount", "Expected operational source", "Quantity: source / expected", "Quantity delta", "Rate: source / expected", "Rate delta", "UOM", "Review status"].map((label) => <th key={label} className={thClass}>{label}</th>)}</tr></thead>
      <tbody>{rows.map((row, index) => (
        <tr key={row.fact_id || row.external_fact_id || index}>
          <td className={tdClass}><strong>{textValue(row.external_fact_id)}</strong><div className="mt-1 text-[10px] text-slate-400">{textValue(row.source_fact_key)}</div></td>
          <td className={tdClass}>{row.fact_type}</td>
          <td className={tdClass}>{row.source_record_type}<div className="mt-1 text-[10px] text-slate-400">{row.source_record_ref}</div></td>
          <td className={tdClass}>{formatFinanceMoney(row.currency, row.amount)}</td>
          <td className={tdClass}>{textValue(row.expected_source_type)}<div className="mt-1 text-[10px] text-slate-400">{textValue(row.expected_source_ref)}</div></td>
          <td className={tdClass}>{textValue(row.source_quantity)} / {textValue(row.expected_quantity)}</td>
          <td className={tdClass}>{textValue(row.quantity_delta)}</td>
          <td className={tdClass}>{textValue(row.source_rate)} / {textValue(row.expected_rate)}</td>
          <td className={tdClass}>{textValue(row.rate_delta)}</td>
          <td className={tdClass}>{textValue(row.uom_code)}</td>
          <td className={tdClass}>{textValue(row.review_status)}</td>
        </tr>
      ))}</tbody>
    </TableFrame>
  );
}

export default function FinanceInsightsWorkbenchPage() {
  const { status, snapshot, activeFactoryId, hasPermission, request } = useFactoryOsSession();
  const canReadWorkbench = hasPermission("finance.workbench.read");
  const initialFilters = useMemo(() => defaultFilters(), []);
  const [filters, setFilters] = useState<FinanceInsightsFilters>(initialFilters);
  const [report, setReport] = useState<FinanceInsightsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadReport = useCallback(async (nextFilters: FinanceInsightsFilters) => {
    if (status !== "connected" || !activeFactoryId) {
      setReport(null);
      setNotice("Connect the shared workspace session and select an active factory to load finance insights.");
      return;
    }
    if (!canReadWorkbench) {
      setReport(null);
      setNotice("The finance.workbench.read permission is required to view this report.");
      return;
    }
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const query = buildFinanceInsightsQuery(nextFilters);
      const result = await request("/finance/workbench" + query);
      const normalized = normalizeFinanceInsights(result);
      if (!normalized) throw new Error("The finance API returned an empty workbench response.");
      setReport(normalized);
    } catch (cause) {
      setReport(null);
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, [status, activeFactoryId, canReadWorkbench, request]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadReport(initialFilters); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadReport, initialFilters]);

  function submitFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void loadReport(filters);
  }

  const connected = status === "connected" && Boolean(activeFactoryId);
  const marginRows = report?.period_margin ?? [];
  const varianceRows = report?.operational_variance_attribution ?? [];
  const workingCapitalRows = report?.working_capital ?? [];
  const domainRows = report?.reporting_domains ?? [];
  const unreconciledRows = report?.unreconciled_facts ?? [];
  const horizonDays = Number(report?.cash_horizon?.days ?? filters.horizon_days ?? 30);
  const missingDomains = report?.missing_reporting_domains ?? [];
  const uninitializedDomains = report?.uninitialized_reporting_domains ?? [];

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <Link href="/finance/close" className="font-semibold hover:text-slate-900">Finance Close</Link>
            <span aria-hidden="true">/</span>
            <span>Costing & working capital insights</span>
          </div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-blue-700">Finance operations · governed read-side analysis</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Finance Costing & Working Capital</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            Review actual versus forecast margin, operational quantity/rate attribution, currency-separated working capital and source-of-record readiness.
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-right">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Workspace scope</p>
          <p className="mt-1 text-xs font-semibold text-slate-900">{connected ? "Authenticated · active factory" : "Session not connected"}</p>
          <p className="mt-0.5 text-[10px] text-slate-500">{snapshot?.tenant?.name ?? "Connect the shared workspace session"}</p>
        </div>
      </div>

      {error ? <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div> : null}
      {notice ? <div role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">{notice}</div> : null}

      <Section title="Report filters" description="Date-only end bounds include the full UTC day. Leave currency blank to review separate source-currency rows; the API never applies an implicit FX conversion.">
        <form onSubmit={submitFilters} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Effective from">
            <input required type="date" value={filters.from} max={filters.to} onChange={(event) => setFilters({ ...filters, from: event.target.value })} className={inputClass} />
          </Field>
          <Field label="Effective to">
            <input required type="date" value={filters.to} min={filters.from} onChange={(event) => setFilters({ ...filters, to: event.target.value })} className={inputClass} />
          </Field>
          <Field label="Currency filter" hint="Optional ISO 4217 code.">
            <input maxLength={3} value={filters.currency ?? ""} onChange={(event) => setFilters({ ...filters, currency: event.target.value.toUpperCase() })} className={inputClass} placeholder="All currencies" />
          </Field>
          <Field label="Cash horizon" hint="1–365 days after report end.">
            <select value={String(filters.horizon_days ?? 30)} onChange={(event) => setFilters({ ...filters, horizon_days: Number(event.target.value) })} className={inputClass}>
              <option value="7">7 days</option><option value="14">14 days</option><option value="30">30 days</option><option value="60">60 days</option><option value="90">90 days</option><option value="180">180 days</option><option value="365">365 days</option>
            </select>
          </Field>
          <Field label="Open fact detail limit">
            <select value={String(filters.unreconciled_limit ?? 50)} onChange={(event) => setFilters({ ...filters, unreconciled_limit: Number(event.target.value) })} className={inputClass}>
              <option value="10">10 facts</option><option value="25">25 facts</option><option value="50">50 facts</option><option value="100">100 facts</option>
            </select>
          </Field>
          <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-5">
            <button type="submit" disabled={loading || !connected || !canReadWorkbench} className={primaryButton}>{loading ? "Loading report…" : "Apply filters"}</button>
            <button type="button" onClick={() => { setFilters(initialFilters); void loadReport(initialFilters); }} disabled={loading || !connected || !canReadWorkbench} className={secondaryButton}>Reset</button>
            <button type="button" onClick={() => void loadReport(filters)} disabled={loading || !connected || !canReadWorkbench} className={secondaryButton}>Refresh current report</button>
          </div>
        </form>
        {!canReadWorkbench ? <p className="mt-3 text-[11px] text-amber-800">finance.workbench.read permission is required.</p> : null}
      </Section>

      {report ? (
        <>
          <section className="my-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Margin attribution rows" value={safeCount(marginRows.length)} detail="Period, currency and customer/product/order/cost-centre groups" />
            <Metric label="Operational variance rows" value={safeCount(varianceRows.length)} detail="Quantity/rate evidence grouped by source and period" />
            <Metric label="Working capital currencies" value={safeCount(workingCapitalRows.length)} detail="Each row retains its own source currency" />
            <Metric label="Open mismatches" value={safeCount(report.unreconciled_fact_count)} detail="Server count across the selected period and currency" />
          </section>

          <section className="mb-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">Source-of-record readiness</p>
                <h2 className="mt-1 text-base font-bold text-slate-950">Reporting domain coverage</h2>
                <p className="mt-1 text-xs text-slate-500">{dateTime(report.period.from)} to {dateTime(report.period.to)} · cash horizon ends {dateTime(report.cash_horizon.ends_at)}</p>
              </div>
              <StatusPill ready={report.reporting_ready} />
            </div>
            {!report.reporting_ready ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3"><p className="text-[10px] font-semibold uppercase tracking-wide text-amber-900">Missing domains</p><p className="mt-1 text-sm font-bold text-amber-950">{safeCount(missingDomains.length)}</p><p className="mt-1 text-[11px] text-amber-900">{missingDomains.join(", ") || "None"}</p></div>
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3"><p className="text-[10px] font-semibold uppercase tracking-wide text-amber-900">No completed ingestion</p><p className="mt-1 text-sm font-bold text-amber-950">{safeCount(uninitializedDomains.length)}</p><p className="mt-1 text-[11px] text-amber-900">{uninitializedDomains.join(", ") || "None"}</p></div>
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3"><p className="text-[10px] font-semibold uppercase tracking-wide text-amber-900">Open mismatch count</p><p className="mt-1 text-sm font-bold text-amber-950">{safeCount(report.unreconciled_fact_count)}</p><p className="mt-1 text-[11px] text-amber-900">Independent review remains required.</p></div>
              </div>
            ) : (
              <p className="mt-3 rounded-lg border border-emerald-100 bg-emerald-50/60 p-3 text-xs text-emerald-900">All required reporting domains have active reporting sources, completed ingestion evidence and no open quantity/rate mismatch in the selected period.</p>
            )}
            <div className="mt-4"><DomainsTable rows={domainRows} /></div>
          </section>

          <div className="space-y-5">
            <Section title="Period margin · actual versus forecast" description="The API returns source-currency values and customer/product/order/cost-centre attribution. Forecast values are the latest governed version per reporting source, fact type, source key, currency and month.">
              <MarginTable rows={marginRows} />
            </Section>

            <Section title="Operational quantity & rate variance" description="Variance is attributed from source quantity/rate evidence versus the linked operational record. Open, resolved and waived review counts remain separate; values are not converted between UOMs or currencies.">
              <VarianceTable rows={varianceRows} />
            </Section>

            <Section title="Working capital & cash horizon" description="Position facts are currency-separated and selected as the latest eligible source facts as of the report end. Overdue AR/AP are shown separately from future scheduled cash movements.">
              <WorkingCapitalTable rows={workingCapitalRows} horizonDays={horizonDays} />
            </Section>

            <Section title="Open reconciliation facts" description={"The API returns up to " + String(filters.unreconciled_limit ?? 50) + " OPEN mismatches with linked source evidence. Review and disposition remain in Finance Data Integration."}>
              <UnreconciledTable rows={unreconciledRows} />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-500">Loaded {safeCount(unreconciledRows.length)} of {safeCount(report.unreconciled_fact_count)} open facts.</p>
                <Link href="/finance/connectors" className="text-xs font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-900">Open Finance Data Integration review</Link>
              </div>
            </Section>
          </div>

          <section className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <h2 className="text-xs font-bold uppercase tracking-wide text-slate-700">Source-of-record and accounting boundary</h2>
            <p className="mt-2 text-[11px] leading-5 text-slate-600">{report.source_of_record_policy}</p>
            <p className="mt-2 text-[11px] leading-5 text-slate-600">{report.currency_policy}</p>
            <p className="mt-2 text-[11px] leading-5 text-slate-600">{report.actual_forecast_policy}</p>
            <p className="mt-2 text-[11px] leading-5 text-slate-600">This workbench is read-only. It does not post journals, execute payments, write bank transactions, submit tax returns, or replace finance-owner review and external accounting reconciliation.</p>
          </section>
        </>
      ) : (
        <div className="mt-5 rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <h2 className="text-sm font-bold text-slate-900">{loading ? "Loading finance insights" : connected ? "No report loaded" : "Connect a factory workspace"}</h2>
          <p className="mx-auto mt-2 max-w-xl text-xs leading-5 text-slate-500">
            {loading ? "The finance API is loading the selected period, reporting-domain coverage and source-currency positions." : connected ? "Apply the filters to request a governed finance workbench report." : "Connect the shared session and select an active factory to load this report."}
          </p>
        </div>
      )}
    </main>
  );
}
