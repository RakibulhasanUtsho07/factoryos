"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";

import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import {
  buildFinanceExportConnectorPayload,
  buildFinanceExportTransitionPayload,
  buildFinanceFileExportPayload,
  canReviewFinanceExportConnector,
  filterFinanceExportConnectors,
  normalizeFinanceExportConnectorRows,
  normalizeFinanceExportReceiptRows,
  summarizeFinanceExportConnectors,
} from "@/lib/finance-export-workbench.mjs";
import type { FinanceExportConnector, FinanceExportReceipt } from "@/lib/finance-export-workbench.mjs";

type ConnectorDraft = {
  connector_code: string;
  display_name: string;
  source_system: string;
  domain: string;
  integration_mode: string;
  endpoint_url: string;
  secret_reference: string;
  configuration: string;
};

const EMPTY_DRAFT: ConnectorDraft = {
  connector_code: "",
  display_name: "",
  source_system: "",
  domain: "GL",
  integration_mode: "FILE_EXPORT",
  endpoint_url: "",
  secret_reference: "",
  configuration: "{}",
};

const FACT_TYPES_BY_DOMAIN: Record<string, string[]> = {
  GL: ["GL_BALANCE", "INVENTORY_VALUE", "ACTUAL_COST", "ACTUAL_CONTRIBUTION_COST", "FORECAST_COST", "FORECAST_CONTRIBUTION_COST"],
  AP: ["AP_OPEN", "OPEN_PO_COMMITMENT", "LC_EXPOSURE"],
  AR: ["AR_OPEN", "SHIPMENT_MILESTONE", "ACTUAL_REVENUE", "FORECAST_REVENUE"],
  BANK_RECONCILIATION: ["BANK_BALANCE"],
  TAX_EINVOICE: ["TAX_LIABILITY"],
};

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "The request could not be completed.";
}
function dateTime(value: string | null | undefined) {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}
function safeCount(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number.toLocaleString() : "—";
}
function shortRef(value: string | null | undefined) {
  return value ? value.slice(0, 8).toUpperCase() : "—";
}
function statusTone(value: string) {
  const status = value.toUpperCase();
  if (status === "ACTIVE" || status === "COMPLETED") return "bg-emerald-50 text-emerald-800";
  if (status === "PENDING_APPROVAL") return "bg-amber-50 text-amber-900";
  if (status === "PAUSED" || status === "WAIVED") return "bg-slate-100 text-slate-700";
  if (status === "REJECTED" || status === "FAILED") return "bg-rose-50 text-rose-800";
  return "bg-blue-50 text-blue-800";
}
function StatusPill({ value }: { value: string }) {
  return <span className={"inline-flex rounded-full px-2.5 py-1 text-[10px] font-semibold tracking-wide " + statusTone(value)}>{value.replaceAll("_", " ")}</span>;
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
const inputClass = "min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-400";
const buttonClass = "inline-flex min-h-9 items-center justify-center rounded-lg px-3 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const primaryButton = buttonClass + " bg-slate-950 text-white hover:bg-slate-800";
const secondaryButton = buttonClass + " border border-slate-300 bg-white text-slate-700 hover:bg-slate-50";
const dangerButton = buttonClass + " border border-rose-200 bg-white text-rose-700 hover:bg-rose-50";

function downloadBase64File(contentBase64: string, fileName: string, format: "CSV" | "JSON") {
  const binary = window.atob(contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const mimeType = format === "CSV" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8";
  const blob = new Blob([bytes], { type: mimeType });
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.URL.revokeObjectURL(url);
}

export default function FinanceExportWorkbenchPage() {
  const { status, snapshot, activeFactoryId, hasPermission, request } = useFactoryOsSession();
  const canReadConnectors = hasPermission("finance.connectors.read");
  const canWriteConnectors = hasPermission("finance.connectors.write");
  const canApproveConnectors = hasPermission("finance.connectors.approve");
  const canExportFacts = hasPermission("finance.facts.export");
  const canReadFacts = hasPermission("finance.facts.read");
  const currentUserId = snapshot?.user?.id ?? "";

  const [connectors, setConnectors] = useState<FinanceExportConnector[]>([]);
  const [selectedConnectorId, setSelectedConnectorId] = useState("");
  const [receipts, setReceipts] = useState<FinanceExportReceipt[]>([]);
  const [selectedReceipt, setSelectedReceipt] = useState<FinanceExportReceipt | null>(null);
  const [draft, setDraft] = useState<ConnectorDraft>(EMPTY_DRAFT);
  const [domainFilter, setDomainFilter] = useState("ALL");
  const [modeFilter, setModeFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [actionReason, setActionReason] = useState("");
  const [format, setFormat] = useState<"CSV" | "JSON">("CSV");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [factType, setFactType] = useState("ALL");
  const [loading, setLoading] = useState(false);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const selectedConnector = connectors.find((item) => item.id === selectedConnectorId) ?? null;
  const summary = useMemo(() => summarizeFinanceExportConnectors(connectors), [connectors]);
  const visibleConnectors = useMemo(
    () => filterFinanceExportConnectors(connectors, { domain: domainFilter, mode: modeFilter, status: statusFilter, search }),
    [connectors, domainFilter, modeFilter, statusFilter, search],
  );
  const factTypeOptions = selectedConnector ? (FACT_TYPES_BY_DOMAIN[selectedConnector.domain] ?? []) : [];

  const loadConnectors = useCallback(async () => {
    if (status !== "connected" || !activeFactoryId || !canReadConnectors) {
      setConnectors([]);
      setSelectedConnectorId("");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const result = await request("/finance/connectors");
      const next = normalizeFinanceExportConnectorRows(result);
      setConnectors(next);
      setSelectedConnectorId((current) => next.some((item) => item.id === current) ? current : next[0]?.id ?? "");
    } catch (cause) {
      setConnectors([]);
      setSelectedConnectorId("");
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, [status, activeFactoryId, canReadConnectors, request]);

  const loadReceipts = useCallback(async (connectorId: string) => {
    if (!connectorId || status !== "connected" || !activeFactoryId || !canReadFacts) {
      setReceipts([]);
      setSelectedReceipt(null);
      return;
    }
    setReceiptLoading(true);
    try {
      const result = await request("/finance/connectors/" + connectorId + "/file-exports/receipts");
      setReceipts(normalizeFinanceExportReceiptRows(result));
    } catch (cause) {
      setReceipts([]);
      setError(messageOf(cause));
    } finally {
      setReceiptLoading(false);
    }
  }, [status, activeFactoryId, canReadFacts, request]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadConnectors(); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadConnectors]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSelectedReceipt(null);
      void loadReceipts(selectedConnectorId);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [selectedConnectorId, loadReceipts]);

  async function createConnector(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWriteConnectors || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const payload = buildFinanceExportConnectorPayload(draft as unknown as Record<string, unknown>);
      const created = await request("/finance/connectors", {
        method: "POST",
        body: payload,
        idempotencyKey: "finance-export-connector-" + window.crypto.randomUUID(),
      }) as FinanceExportConnector;
      setDraft(EMPTY_DRAFT);
      await loadConnectors();
      setSelectedConnectorId(created.id);
      setNotice("Outbound connector registered as pending independent approval. No source data has been exported yet.");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  async function transitionConnector(action: "approve" | "reject" | "pause") {
    if (!selectedConnector || busy) return;
    const isDecision = action === "approve" || action === "reject";
    if (isDecision && (!canApproveConnectors || !canReviewFinanceExportConnector(selectedConnector, currentUserId))) return;
    if (action === "pause" && !canWriteConnectors) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const payload = buildFinanceExportTransitionPayload({
        expected_version: selectedConnector.row_version,
        reason: actionReason,
      });
      const result = await request("/finance/connectors/" + selectedConnector.id + "/" + action, {
        method: "POST",
        body: payload,
      }) as FinanceExportConnector;
      setActionReason("");
      await loadConnectors();
      setSelectedConnectorId(result.id);
      setNotice("Connector transition accepted by the finance API. Reload the register before another state change.");
    } catch (cause) {
      setError(messageOf(cause));
      if (/version|changed|concurr/i.test(messageOf(cause))) setNotice("The connector version changed. Reload the register before retrying.");
    } finally {
      setBusy(false);
    }
  }

  async function exportFacts(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedConnector || selectedConnector.status !== "ACTIVE" || !canExportFacts || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const payload = buildFinanceFileExportPayload({
        format,
        from: fromDate,
        to: toDate,
        fact_type: factType === "ALL" ? "" : factType,
      }, selectedConnector.domain);
      const sourceLabel = selectedConnector.integration_mode === "FILE_EXPORT" ? "a downloadable file"
        : selectedConnector.integration_mode === "ERP_EXPORT" ? "the configured ERP provider"
          : "the pinned SFTP destination";
      if (!window.confirm("Export the selected " + selectedConnector.domain + " finance facts to " + sourceLabel + "? The API enforces the 500-row and 2 MiB synchronous limits and records an immutable receipt.")) {
        setBusy(false);
        return;
      }
      const result = await request("/finance/connectors/" + selectedConnector.id + "/file-export", {
        method: "POST",
        body: payload,
        idempotencyKey: "finance-file-export-" + window.crypto.randomUUID(),
      }) as FinanceExportReceipt;
      setSelectedReceipt(result);
      if (selectedConnector.integration_mode === "FILE_EXPORT" && result.content_base64) {
        downloadBase64File(result.content_base64, result.file_name, result.format);
        setNotice("Export file generated and downloaded. Verify the immutable receipt and SHA-256 digest below.");
      } else {
        setNotice("Remote export completed by the API. The receipt contains the provider reference and verified payload digest; the browser does not claim remote delivery beyond that receipt.");
      }
      await loadReceipts(selectedConnector.id);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  async function inspectReceipt(receiptId: string) {
    if (!selectedConnector || !canExportFacts || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await request(
        "/finance/connectors/" + selectedConnector.id + "/file-exports/" + receiptId,
      ) as FinanceExportReceipt;
      setSelectedReceipt(result);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  function downloadSelectedReceipt() {
    if (!selectedReceipt?.content_base64 || !selectedReceipt.file_name || !selectedReceipt.format) return;
    downloadBase64File(selectedReceipt.content_base64, selectedReceipt.file_name, selectedReceipt.format);
  }

  const connected = status === "connected" && Boolean(activeFactoryId);
  const exportReady = Boolean(selectedConnector && selectedConnector.status === "ACTIVE" && canExportFacts);

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <Link href="/finance/connectors" className="font-semibold hover:text-slate-900">Finance Data Integration</Link>
            <span aria-hidden="true">/</span>
            <span>Outbound exports</span>
          </div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-blue-700">Finance operations · controlled data egress</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Finance Outbound Exports</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            Register approved export destinations, select a bounded finance fact window, and inspect immutable delivery receipts.
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-right">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Workspace scope</p>
          <p className="mt-1 text-xs font-semibold text-slate-900">{connected ? "Authenticated · active factory" : "Session not connected"}</p>
          <p className="mt-0.5 text-[10px] text-slate-500">{snapshot?.tenant?.name ?? "Connect the shared workspace session"}</p>
        </div>
      </div>

      {!connected ? (
        <section className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          Connect the shared FactoryOS session and select an active factory to load outbound connectors. This page does not accept a separate token or caller-entered tenant/factory scope.
        </section>
      ) : null}
      {error ? <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div> : null}
      {notice ? <div role="status" className="mb-4 rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-900">{notice}</div> : null}

      <section className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Outbound connectors" value={summary.total} detail="Loaded factory-scoped destinations" />
        <Metric label="Pending approval" value={summary.pending} detail="Requires a different reviewer" />
        <Metric label="Active destinations" value={summary.active} detail="Approved export destinations" />
        <Metric label="Export receipts" value={receipts.length} detail="Latest selected-connector receipts, max 100" />
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-[1.02fr_0.98fr]">
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-950">Outbound connector register</h2>
              <p className="mt-1 text-xs text-slate-500">Only FILE_EXPORT, ERP_EXPORT and SFTP_EXPORT records are shown.</p>
            </div>
            <button type="button" onClick={() => void loadConnectors()} disabled={loading || !canReadConnectors} className={secondaryButton}>
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>
          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            <Field label="Search">
              <input value={search} onChange={(event) => setSearch(event.target.value)} className={inputClass} placeholder="Code, destination or system" />
            </Field>
            <Field label="Domain">
              <select value={domainFilter} onChange={(event) => setDomainFilter(event.target.value)} className={inputClass}>
                <option value="ALL">All domains</option>
                <option value="GL">General ledger</option>
                <option value="AP">Accounts payable</option>
                <option value="AR">Accounts receivable</option>
                <option value="BANK_RECONCILIATION">Bank reconciliation</option>
                <option value="TAX_EINVOICE">Tax / e-invoice</option>
              </select>
            </Field>
            <Field label="Export mode">
              <select value={modeFilter} onChange={(event) => setModeFilter(event.target.value)} className={inputClass}>
                <option value="ALL">All export modes</option>
                <option value="FILE_EXPORT">Downloadable file</option>
                <option value="ERP_EXPORT">ERP delivery</option>
                <option value="SFTP_EXPORT">SFTP delivery</option>
              </select>
            </Field>
            <Field label="Status">
              <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className={inputClass}>
                <option value="ALL">All statuses</option>
                <option value="PENDING_APPROVAL">Pending approval</option>
                <option value="ACTIVE">Active</option>
                <option value="PAUSED">Paused</option>
                <option value="REJECTED">Rejected</option>
              </select>
            </Field>
          </div>
          <div className="mt-4 space-y-2">
            {visibleConnectors.map((connector) => (
              <button key={connector.id} type="button" onClick={() => setSelectedConnectorId(connector.id)}
                aria-pressed={selectedConnectorId === connector.id}
                className={"w-full rounded-xl border p-3 text-left transition-colors " + (selectedConnectorId === connector.id ? "border-blue-500 bg-blue-50/50" : "border-slate-200 bg-white hover:bg-slate-50")}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-bold text-slate-950">{connector.display_name}</span>
                  <StatusPill value={connector.status} />
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
                  <span>{connector.connector_code}</span><span>{connector.domain}</span><span>{connector.integration_mode}</span><span>{connector.source_system}</span>
                </div>
                <p className="mt-2 text-[10px] text-slate-500">Version {connector.row_version} · {connector.has_secret_reference ? "Secret-manager reference configured" : "No secret reference"} · reporting source disabled</p>
              </button>
            ))}
            {!loading && visibleConnectors.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center">
                <p className="text-sm font-semibold text-slate-800">{canReadConnectors ? "No outbound connectors in this register" : "Connector read permission required"}</p>
                <p className="mt-1 text-xs text-slate-500">{canReadConnectors ? "Register an export destination or adjust the filters." : "Ask an administrator to grant finance.connectors.read."}</p>
              </div>
            ) : null}
          </div>

          <div className="mt-5 border-t border-slate-200 pt-4">
            <h3 className="text-sm font-bold text-slate-950">Register export destination</h3>
            <p className="mt-1 text-xs leading-5 text-slate-500">New destinations start pending. The creator cannot approve or reject their own connector.</p>
            <form onSubmit={createConnector} className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Connector code">
                <input required maxLength={64} value={draft.connector_code} onChange={(event) => setDraft({ ...draft, connector_code: event.target.value })} className={inputClass} placeholder="GL-ARCHIVE-01" />
              </Field>
              <Field label="Display name">
                <input required maxLength={160} value={draft.display_name} onChange={(event) => setDraft({ ...draft, display_name: event.target.value })} className={inputClass} placeholder="General ledger archive" />
              </Field>
              <Field label="Target system">
                <input required maxLength={120} value={draft.source_system} onChange={(event) => setDraft({ ...draft, source_system: event.target.value })} className={inputClass} placeholder="Finance data lake" />
              </Field>
              <Field label="Finance domain">
                <select value={draft.domain} onChange={(event) => setDraft({ ...draft, domain: event.target.value })} className={inputClass}>
                  <option value="GL">General ledger</option><option value="AP">Accounts payable</option><option value="AR">Accounts receivable</option>
                  <option value="BANK_RECONCILIATION">Bank reconciliation</option><option value="TAX_EINVOICE">Tax / e-invoice</option>
                </select>
              </Field>
              <Field label="Delivery mode">
                <select value={draft.integration_mode} onChange={(event) => setDraft({ ...draft, integration_mode: event.target.value, endpoint_url: "", secret_reference: "", configuration: "{}" })} className={inputClass}>
                  <option value="FILE_EXPORT">FILE_EXPORT — browser download</option>
                  <option value="ERP_EXPORT">ERP_EXPORT — HTTPS provider</option>
                  <option value="SFTP_EXPORT">SFTP_EXPORT — pinned host</option>
                </select>
              </Field>
              {draft.integration_mode === "ERP_EXPORT" ? (
                <Field label="ERP HTTPS endpoint">
                  <input required type="url" value={draft.endpoint_url} onChange={(event) => setDraft({ ...draft, endpoint_url: event.target.value })} className={inputClass} placeholder="https://erp.example.com/api/finance" />
                </Field>
              ) : null}
              {draft.integration_mode !== "FILE_EXPORT" ? (
                <Field label="Secret-manager reference" hint="Reference only; never enter a credential value.">
                  <input required value={draft.secret_reference} onChange={(event) => setDraft({ ...draft, secret_reference: event.target.value })} className={inputClass} placeholder="vault://finance/outbound-key" />
                </Field>
              ) : null}
              <div className="sm:col-span-2">
                <Field label="Safe configuration JSON" hint={draft.integration_mode === "SFTP_EXPORT" ? "Required: host, port, username, remote_directory, file_format, host_key_sha256. Optional: file_pattern." : "Metadata only. Credential-like keys are rejected."}>
                  <textarea rows={draft.integration_mode === "SFTP_EXPORT" ? 6 : 3} value={draft.configuration} onChange={(event) => setDraft({ ...draft, configuration: event.target.value })} className={inputClass + " font-mono text-xs"} />
                </Field>
              </div>
              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
                <p className="max-w-xl text-[10px] leading-4 text-slate-500">Export connectors are never reporting sources. The API remains authoritative for source-domain facts, provider verification and immutable receipts.</p>
                <button type="submit" disabled={busy || !canWriteConnectors} className={primaryButton}>{busy ? "Submitting…" : "Register for review"}</button>
              </div>
            </form>
            {!canWriteConnectors ? <p className="mt-2 text-[11px] text-amber-800">finance.connectors.write permission is required to register destinations.</p> : null}
          </div>
        </section>

        <div className="space-y-5">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-base font-bold text-slate-950">Selected destination</h2>
            {selectedConnector ? (
              <>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <div><p className="text-sm font-bold text-slate-950">{selectedConnector.display_name}</p><p className="mt-1 text-[11px] text-slate-500">{selectedConnector.connector_code} · {selectedConnector.domain}</p></div>
                  <StatusPill value={selectedConnector.status} />
                </div>
                <dl className="mt-4 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] uppercase tracking-wide text-slate-500">Delivery mode</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{selectedConnector.integration_mode}</dd></div>
                  <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] uppercase tracking-wide text-slate-500">Secret reference</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{selectedConnector.has_secret_reference ? "Configured" : "Not required / missing"}</dd></div>
                  <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] uppercase tracking-wide text-slate-500">Target system</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{selectedConnector.source_system}</dd></div>
                  <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] uppercase tracking-wide text-slate-500">Row version</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{selectedConnector.row_version}</dd></div>
                </dl>
                {selectedConnector.status === "PENDING_APPROVAL" && selectedConnector.created_by_user_id === currentUserId ? (
                  <p className="mt-3 rounded-lg bg-amber-50 p-3 text-[11px] leading-5 text-amber-900">The API requires a different user to approve or reject the connector creator&apos;s submission.</p>
                ) : null}
                <Field label="Decision reason" hint="Required for connector transitions (8–500 characters).">
                  <textarea rows={2} maxLength={500} value={actionReason} onChange={(event) => setActionReason(event.target.value)} className={inputClass} placeholder="Record the independent decision rationale" />
                </Field>
                <div className="mt-3 flex flex-wrap gap-2">
                  {selectedConnector.status === "PENDING_APPROVAL" && canApproveConnectors && canReviewFinanceExportConnector(selectedConnector, currentUserId) ? (
                    <>
                      <button type="button" onClick={() => void transitionConnector("approve")} disabled={busy || actionReason.trim().length < 8} className={primaryButton}>Approve</button>
                      <button type="button" onClick={() => void transitionConnector("reject")} disabled={busy || actionReason.trim().length < 8} className={dangerButton}>Reject</button>
                    </>
                  ) : null}
                  {selectedConnector.status === "ACTIVE" && canWriteConnectors ? (
                    <button type="button" onClick={() => void transitionConnector("pause")} disabled={busy || actionReason.trim().length < 8} className={secondaryButton}>Pause destination</button>
                  ) : null}
                </div>
              </>
            ) : <p className="mt-3 rounded-xl border border-dashed border-slate-300 p-5 text-xs text-slate-500">Select an outbound connector to inspect its state and review actions.</p>}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h2 className="text-base font-bold text-slate-950">Controlled finance fact export</h2><p className="mt-1 text-xs text-slate-500">Choose an effective-date window and optional domain-compatible fact type.</p></div>
            </div>
            {selectedConnector ? (
              <form onSubmit={exportFacts} className="mt-4 space-y-3">
                {selectedConnector.status !== "ACTIVE" ? <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">Only an ACTIVE approved destination can export facts.</p> : null}
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Export format">
                    <select value={format} onChange={(event) => setFormat(event.target.value as "CSV" | "JSON")} className={inputClass}><option value="CSV">CSV</option><option value="JSON">JSON</option></select>
                  </Field>
                  <Field label="Finance fact type">
                    <select value={factType} onChange={(event) => setFactType(event.target.value)} className={inputClass}>
                      <option value="ALL">All compatible fact types</option>
                      {factTypeOptions.map((item) => <option key={item} value={item}>{item}</option>)}
                    </select>
                  </Field>
                  <Field label="Effective from (inclusive)">
                    <input type="date" value={fromDate} max={toDate || undefined} onChange={(event) => setFromDate(event.target.value)} className={inputClass} />
                  </Field>
                  <Field label="Effective to (inclusive)">
                    <input type="date" value={toDate} min={fromDate || undefined} onChange={(event) => setToDate(event.target.value)} className={inputClass} />
                  </Field>
                </div>
                <div className="rounded-lg border border-blue-100 bg-blue-50/50 p-3 text-[11px] leading-5 text-blue-900">
                  The server selects records from the active reporting source for this connector domain. Synchronous export is limited to 500 records and 2 MiB; larger exports must use the governed tenant export job.
                </div>
                <button type="submit" disabled={busy || !exportReady} className={primaryButton}>
                  {busy ? "Exporting…" : selectedConnector.integration_mode === "FILE_EXPORT" ? "Generate & download file" : "Deliver to remote provider"}
                </button>
                {!canExportFacts ? <p className="text-[11px] text-amber-800">finance.facts.export permission is required.</p> : null}
              </form>
            ) : <p className="mt-3 rounded-xl border border-dashed border-slate-300 p-5 text-xs text-slate-500">Choose an outbound connector before configuring an export.</p>}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h2 className="text-base font-bold text-slate-950">Immutable export receipts</h2><p className="mt-1 text-xs text-slate-500">Verified content digest and destination reference, not a claim of downstream business acceptance.</p></div>
              <button type="button" onClick={() => selectedConnector && void loadReceipts(selectedConnector.id)} disabled={receiptLoading || !selectedConnector || !canReadFacts} className={secondaryButton}>{receiptLoading ? "Refreshing…" : "Refresh"}</button>
            </div>
            {!canReadFacts ? <p className="mt-3 text-xs text-amber-800">finance.facts.read permission is required to inspect receipt history.</p> : null}
            <div className="mt-4 space-y-2">
              {receipts.map((receipt) => (
                <button key={receipt.id} type="button" onClick={() => void inspectReceipt(receipt.id)} disabled={!canExportFacts || busy}
                  className={"w-full rounded-xl border p-3 text-left transition-colors " + (selectedReceipt?.id === receipt.id ? "border-blue-500 bg-blue-50/50" : "border-slate-200 hover:bg-slate-50")}>
                  <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-semibold text-slate-900">{receipt.file_name}</span><StatusPill value={receipt.status} /></div>
                  <p className="mt-1 text-[11px] text-slate-500">{shortRef(receipt.id)} · {receipt.format} · {dateTime(receipt.created_at)}</p>
                  <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-slate-600"><span>{safeCount(receipt.record_count)} records</span><span>{safeCount(receipt.payload_bytes)} bytes</span></div>
                </button>
              ))}
              {!receipts.length ? <p className="rounded-lg border border-dashed border-slate-300 p-4 text-xs text-slate-500">{selectedConnector ? "No export receipts are loaded for this connector." : "Select a connector to load receipt history."}</p> : null}
            </div>
            {selectedReceipt ? (
              <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-xs font-bold text-slate-900">Receipt {shortRef(selectedReceipt.id)}</h3><StatusPill value={selectedReceipt.status} /></div>
                <dl className="mt-3 grid gap-2 sm:grid-cols-2">
                  <div><dt className="text-[10px] uppercase tracking-wide text-slate-500">SHA-256</dt><dd className="mt-1 break-all font-mono text-[10px] text-slate-800">{selectedReceipt.payload_sha256}</dd></div>
                  <div><dt className="text-[10px] uppercase tracking-wide text-slate-500">Remote reference</dt><dd className="mt-1 break-all text-[11px] text-slate-800">{selectedReceipt.remote_reference ?? "Browser download / no remote reference"}</dd></div>
                  <div><dt className="text-[10px] uppercase tracking-wide text-slate-500">Created</dt><dd className="mt-1 text-[11px] text-slate-800">{dateTime(selectedReceipt.created_at)}</dd></div>
                  <div><dt className="text-[10px] uppercase tracking-wide text-slate-500">Payload</dt><dd className="mt-1 text-[11px] text-slate-800">{safeCount(selectedReceipt.record_count)} records · {safeCount(selectedReceipt.payload_bytes)} bytes</dd></div>
                </dl>
                {selectedReceipt.content_base64 ? <button type="button" onClick={downloadSelectedReceipt} className={secondaryButton + " mt-3"}>Download this receipt file</button> : null}
                {selectedReceipt.immutable ? <p className="mt-2 text-[10px] text-slate-500">The API marked this receipt immutable.</p> : null}
              </div>
            ) : null}
          </section>
        </div>
      </div>

      <section className="mt-6 rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <h2 className="text-xs font-bold uppercase tracking-wide text-slate-700">System-of-record & egress boundary</h2>
        <p className="mt-2 text-[11px] leading-5 text-slate-600">
          The API selects facts from an active, approved reporting source and verifies file size, digest, remote host key or provider acknowledgement before issuing a receipt. The page does not calculate accounting values, post journals, execute payments, or claim downstream ERP reconciliation or business acceptance. Credentials remain in the secret manager and never enter browser forms.
        </p>
      </section>
    </main>
  );
}
