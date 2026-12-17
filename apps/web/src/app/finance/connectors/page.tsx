"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";

import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import {
  buildFinanceConnectorActionPayload,
  buildFinanceConnectorListQuery,
  buildFinanceConnectorPayload,
  buildFinanceFileImportCommitPayload,
  buildFinanceFileValidationPayload,
  buildFinanceReconciliationReviewPayload,
  canReviewFinanceConnector,
  filterFinanceConnectors,
  normalizeFinanceConnectorRows,
  normalizeFinanceReconciliationRows,
  summarizeFinanceConnectors,
} from "@/lib/finance-connector-workbench.mjs";
import type {
  FinanceConnector,
  FinanceFileImportReceipt,
  FinanceFileValidationReport,
  FinanceReconciliation,
} from "@/lib/finance-connector-workbench.mjs";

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
type FilePayload = {
  external_batch_ref: string;
  file_name: string;
  format: "CSV" | "JSON";
  content_base64: string;
  source_occurred_at?: string;
};
type Tab = "connectors" | "imports" | "reconciliation";

const EMPTY_DRAFT: ConnectorDraft = {
  connector_code: "",
  display_name: "",
  source_system: "",
  domain: "GL",
  integration_mode: "FILE_IMPORT",
  endpoint_url: "",
  secret_reference: "",
  configuration: "{}",
};

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "The request could not be completed.";
}
function rowsOf<T>(value: unknown, keys: string[] = []): T[] {
  if (Array.isArray(value)) return value as T[];
  if (!value || typeof value !== "object") return [];
  const source = value as Record<string, unknown>;
  for (const key of [...keys, "items", "data"]) {
    if (Array.isArray(source[key])) return source[key] as T[];
  }
  if (source.data && typeof source.data === "object") {
    const nested = source.data as Record<string, unknown>;
    for (const key of [...keys, "items"]) {
      if (Array.isArray(nested[key])) return nested[key] as T[];
    }
  }
  return [];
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
  if (status === "ACTIVE" || status === "VALID" || status === "RESOLVED") return "bg-emerald-50 text-emerald-800";
  if (status === "PENDING_APPROVAL" || status === "OPEN" || status === "INVALID") return "bg-amber-50 text-amber-900";
  if (status === "PAUSED" || status === "WAIVED") return "bg-slate-100 text-slate-700";
  if (status === "REJECTED") return "bg-rose-50 text-rose-800";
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

async function base64File(file: File) {
  if (file.size < 1 || file.size > 2 * 1024 * 1024) throw new Error("Choose a non-empty finance file up to 2 MiB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

export default function FinanceConnectorGovernancePage() {
  const { status, snapshot, activeFactoryId, hasPermission, request } = useFactoryOsSession();
  const canReadConnectors = hasPermission("finance.connectors.read");
  const canWriteConnectors = hasPermission("finance.connectors.write");
  const canApproveConnectors = hasPermission("finance.connectors.approve");
  const canIngestFacts = hasPermission("finance.facts.ingest");
  const canReadFacts = hasPermission("finance.facts.read");
  const canReadReconciliations = hasPermission("finance.reconciliation.read");
  const canReviewReconciliations = hasPermission("finance.reconciliation.review");
  const currentUserId = snapshot?.user?.id ?? "";

  const [connectors, setConnectors] = useState<FinanceConnector[]>([]);
  const [selectedConnectorId, setSelectedConnectorId] = useState("");
  const [reconciliations, setReconciliations] = useState<FinanceReconciliation[]>([]);
  const [reports, setReports] = useState<FinanceFileValidationReport[]>([]);
  const [receipts, setReceipts] = useState<FinanceFileImportReceipt[]>([]);
  const [activeTab, setActiveTab] = useState<Tab>("connectors");
  const [draft, setDraft] = useState<ConnectorDraft>(EMPTY_DRAFT);
  const [domainFilter, setDomainFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [actionReason, setActionReason] = useState("");
  const [reviewReason, setReviewReason] = useState("");
  const [reviewAction, setReviewAction] = useState<"RESOLVE" | "WAIVE">("RESOLVE");
  const [selectedReconciliationId, setSelectedReconciliationId] = useState("");
  const [externalBatchRef, setExternalBatchRef] = useState("");
  const [sourceOccurredAt, setSourceOccurredAt] = useState("");
  const [fileFormat, setFileFormat] = useState<"CSV" | "JSON">("CSV");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pendingFilePayload, setPendingFilePayload] = useState<FilePayload | null>(null);
  const [validationReport, setValidationReport] = useState<FinanceFileValidationReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const selectedConnector = connectors.find((item) => item.id === selectedConnectorId) ?? null;
  const summary = useMemo(() => summarizeFinanceConnectors(connectors), [connectors]);
  const visibleConnectors = useMemo(
    () => filterFinanceConnectors(connectors, { domain: domainFilter, status: statusFilter, search }),
    [connectors, domainFilter, statusFilter, search],
  );
  const selectedReconciliation = reconciliations.find((item) => item.id === selectedReconciliationId) ?? null;

  const loadConnectors = useCallback(async () => {
    if (status !== "connected" || !activeFactoryId || !canReadConnectors) {
      setConnectors([]);
      setSelectedConnectorId("");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const query = buildFinanceConnectorListQuery({ domain: domainFilter, status: statusFilter });
      const result = await request("/finance/connectors" + query);
      const next = normalizeFinanceConnectorRows(result);
      setConnectors(next);
      setSelectedConnectorId((current) => next.some((item) => item.id === current) ? current : next[0]?.id ?? "");
    } catch (cause) {
      setConnectors([]);
      setSelectedConnectorId("");
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, [status, activeFactoryId, canReadConnectors, domainFilter, statusFilter, request]);

  const loadReconciliations = useCallback(async () => {
    if (status !== "connected" || !activeFactoryId || !canReadReconciliations) {
      setReconciliations([]);
      setSelectedReconciliationId("");
      return;
    }
    try {
      const result = await request("/finance/reconciliations?status=OPEN");
      const next = normalizeFinanceReconciliationRows(result);
      setReconciliations(next);
      setSelectedReconciliationId((current) => next.some((item) => item.id === current) ? current : next[0]?.id ?? "");
    } catch (cause) {
      setReconciliations([]);
      setSelectedReconciliationId("");
      setError(messageOf(cause));
    }
  }, [status, activeFactoryId, canReadReconciliations, request]);

  const loadFileHistory = useCallback(async (connectorId: string) => {
    if (!connectorId || status !== "connected" || !activeFactoryId || !canReadFacts) {
      setReports([]);
      setReceipts([]);
      return;
    }
    setHistoryLoading(true);
    try {
      const [reportResult, receiptResult] = await Promise.all([
        request("/finance/connectors/" + connectorId + "/file-import/reports"),
        request("/finance/connectors/" + connectorId + "/file-imports/receipts"),
      ]);
      setReports(rowsOf<FinanceFileValidationReport>(reportResult, ["reports", "validation_reports"]));
      setReceipts(rowsOf<FinanceFileImportReceipt>(receiptResult, ["receipts", "runs"]));
    } catch (cause) {
      setReports([]);
      setReceipts([]);
      setError(messageOf(cause));
    } finally {
      setHistoryLoading(false);
    }
  }, [status, activeFactoryId, canReadFacts, request]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadConnectors(); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadConnectors]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadReconciliations(); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadReconciliations]);

  useEffect(() => {
    const selectedId = selectedConnector?.id ?? "";
    const selectedMode = selectedConnector?.integration_mode ?? "";
    const connectorId = ["FILE_IMPORT", "ERP_IMPORT", "SFTP_IMPORT"].includes(selectedMode) && canReadFacts
      ? selectedId
      : "";
    const timer = window.setTimeout(() => {
      setPendingFilePayload(null);
      setValidationReport(null);
      setSelectedFile(null);
      void loadFileHistory(connectorId);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [selectedConnector?.id, selectedConnector?.integration_mode, canReadFacts, loadFileHistory]);

  async function createConnector(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWriteConnectors) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const payload = buildFinanceConnectorPayload(draft as unknown as Record<string, unknown>);
      const created = await request("/finance/connectors", {
        method: "POST",
        body: payload,
        idempotencyKey: "finance-connector-" + window.crypto.randomUUID(),
      }) as FinanceConnector;
      setDraft(EMPTY_DRAFT);
      await loadConnectors();
      setSelectedConnectorId(created.id);
      setNotice("Connector registered as pending independent approval. External source systems remain authoritative.");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  async function transitionConnector(action: "approve" | "reject" | "pause") {
    if (!selectedConnector || busy) return;
    if ((action === "approve" || action === "reject") &&
        (!canApproveConnectors || !canReviewFinanceConnector(selectedConnector, currentUserId))) return;
    if (action === "pause" && !canWriteConnectors) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const payload = buildFinanceConnectorActionPayload({
        expected_version: selectedConnector.row_version,
        reason: actionReason,
      });
      const result = await request("/finance/connectors/" + selectedConnector.id + "/" + action, {
        method: "POST",
        body: payload,
      }) as FinanceConnector;
      setActionReason("");
      await loadConnectors();
      setSelectedConnectorId(result.id);
      setNotice("Connector status changed by the finance API. Reload the record before attempting another transition.");
    } catch (cause) {
      setError(messageOf(cause));
      if (/version|changed|concurr/i.test(messageOf(cause))) setNotice("The connector version changed. Reload the register before retrying.");
    } finally {
      setBusy(false);
    }
  }

  async function processNextBatch() {
    if (!selectedConnector || !canIngestFacts || busy) return;
    const route = selectedConnector.integration_mode === "ERP_IMPORT" ? "erp-import/process"
      : selectedConnector.integration_mode === "SFTP_IMPORT" ? "sftp-import/process" : "";
    if (!route) return;
    const sourceName = selectedConnector.integration_mode === "ERP_IMPORT" ? "ERP provider" : "SFTP server";
    if (!window.confirm("Contact the configured " + sourceName + " and process its next available finance file? The API controls validation, source acknowledgement and durable receipts.")) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request("/finance/connectors/" + selectedConnector.id + "/" + route, { method: "POST" }) as Record<string, unknown>;
      await Promise.all([loadConnectors(), loadFileHistory(selectedConnector.id)]);
      const statusText = String(result.status ?? "COMPLETED");
      const received = result.received_count ?? result.receivedCount;
      const accepted = result.accepted_count ?? result.acceptedCount;
      const mismatches = result.mismatch_count ?? result.mismatchCount;
      setNotice(
        sourceName + " processing returned " + statusText +
        (received !== undefined ? " · received " + safeCount(received) : "") +
        (accepted !== undefined ? " · accepted " + safeCount(accepted) : "") +
        (mismatches !== undefined ? " · mismatches " + safeCount(mismatches) : "") +
        ". Inspect the immutable receipt before treating the batch as accepted."
      );
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  async function validateSelectedFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedConnector || selectedConnector.integration_mode !== "FILE_IMPORT" || !canIngestFacts || !selectedFile) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const encoded = await base64File(selectedFile);
      const payload = buildFinanceFileValidationPayload({
        external_batch_ref: externalBatchRef,
        source_occurred_at: sourceOccurredAt,
        file_name: selectedFile.name,
        format: fileFormat,
        content_base64: encoded,
      }) as FilePayload;
      const result = await request("/finance/connectors/" + selectedConnector.id + "/file-import/validate", {
        method: "POST",
        body: payload,
        idempotencyKey: "finance-file-validate-" + window.crypto.randomUUID(),
      }) as Record<string, unknown>;
      const report = (result.report ?? result.validation_report ?? result) as FinanceFileValidationReport;
      setPendingFilePayload(payload);
      setValidationReport(report);
      await loadFileHistory(selectedConnector.id);
      if (String(report.status).toUpperCase() === "VALID" && Number(report.invalid_row_count ?? 0) === 0) {
        setNotice("File validation passed. Commit is available for this exact in-memory file and report.");
      } else {
        setNotice("File validation returned issues. Correct the source file and validate it again; no facts were committed.");
      }
    } catch (cause) {
      setError(messageOf(cause));
      setPendingFilePayload(null);
      setValidationReport(null);
    } finally {
      setBusy(false);
    }
  }

  async function commitValidatedFile() {
    if (!selectedConnector || !pendingFilePayload || !validationReport?.id || !canIngestFacts || busy) return;
    if (String(validationReport.status).toUpperCase() !== "VALID" || Number(validationReport.invalid_row_count ?? 0) !== 0) return;
    if (!window.confirm("Commit this validated finance file? The API will re-parse the same payload and record its immutable ingestion outcome.")) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const payload = buildFinanceFileImportCommitPayload({
        ...pendingFilePayload,
        validation_report_id: validationReport.id,
      });
      const result = await request("/finance/connectors/" + selectedConnector.id + "/file-import/commit", {
        method: "POST",
        body: payload,
        idempotencyKey: "finance-file-import-" + window.crypto.randomUUID(),
      }) as Record<string, unknown>;
      setPendingFilePayload(null);
      setValidationReport(null);
      setSelectedFile(null);
      setExternalBatchRef("");
      setNotice(
        "File import returned " + String(result.status ?? "completed") +
        " · received " + safeCount(result.received_count ?? result.receivedCount) +
        " · accepted " + safeCount(result.accepted_count ?? result.acceptedCount) +
        " · mismatches " + safeCount(result.mismatch_count ?? result.mismatchCount) +
        ". The receipt is the durable outcome."
      );
      await loadFileHistory(selectedConnector.id);
      await loadConnectors();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  async function reviewReconciliation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedReconciliation || !canReviewReconciliations || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const payload = buildFinanceReconciliationReviewPayload({ action: reviewAction, reason: reviewReason });
      await request("/finance/reconciliations/" + selectedReconciliation.id + "/review", {
        method: "POST",
        body: payload,
      });
      setReviewReason("");
      await Promise.all([loadReconciliations(), loadConnectors()]);
      setNotice("Reconciliation review recorded. The finding has left the OPEN queue if the API accepted the disposition.");
    } catch (cause) {
      setError(messageOf(cause));
      if (/ingester|own|review/i.test(messageOf(cause))) {
        setNotice("The API enforces independent review. The original fact ingester cannot resolve or waive their own mismatch.");
      }
    } finally {
      setBusy(false);
    }
  }

  const connected = status === "connected" && Boolean(activeFactoryId);
  const fileMode = selectedConnector?.integration_mode === "FILE_IMPORT";
  const providerMode = selectedConnector?.integration_mode === "ERP_IMPORT" || selectedConnector?.integration_mode === "SFTP_IMPORT";
  const reviewErrors = validationReport?.validation_report?.errors ?? [];
  const canCommitFile = Boolean(
    validationReport?.id &&
    String(validationReport.status).toUpperCase() === "VALID" &&
    Number(validationReport.invalid_row_count ?? 0) === 0 &&
    pendingFilePayload &&
    canIngestFacts
  );

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="mb-2 flex items-center gap-2 text-xs text-slate-500">
            <Link href="/finance/close" className="font-semibold hover:text-slate-900">Finance Close</Link>
            <span aria-hidden="true">/</span>
            <span>Data Integration</span>
          </div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-blue-700">Finance operations · source governance</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Finance Data Integration</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            Govern inbound finance sources, validate and commit source files, and independently review quantity or rate mismatches.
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
          Connect the shared FactoryOS session and select an active factory to load finance connector data. This page does not accept a separate token or caller-entered tenant/factory scope.
        </section>
      ) : null}
      {error ? <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div> : null}
      {notice ? <div role="status" className="mb-4 rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-900">{notice}</div> : null}

      <section className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Metric label="Loaded connectors" value={summary.total} detail="Latest factory-scoped register result" />
        <Metric label="Pending approval" value={summary.pending} detail="Requires a separate reviewer" />
        <Metric label="Active sources" value={summary.active} detail="Approved inbound integrations" />
        <Metric label="Reporting sources" value={summary.reportingSources} detail="Governed source-domain bindings" />
        <Metric label="Open mismatches" value={reconciliations.length} detail="Loaded reconciliation queue, max 100" />
      </section>

      <div className="mb-5 flex flex-wrap gap-2" role="tablist" aria-label="Finance data integration sections">
        {([
          ["connectors", "Connector register"],
          ["imports", "File & provider imports"],
          ["reconciliation", "Reconciliation review"],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            onClick={() => setActiveTab(key)}
            className={activeTab === key
              ? "min-h-10 rounded-lg bg-slate-950 px-4 text-xs font-semibold text-white"
              : "min-h-10 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === "connectors" ? (
        <div className="grid items-start gap-5 xl:grid-cols-[1.05fr_0.95fr]">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-950">Inbound connector register</h2>
                <p className="mt-1 text-xs text-slate-500">The API returns at most 100 connector records for the active factory.</p>
              </div>
              <button type="button" onClick={() => void loadConnectors()} disabled={loading || !canReadConnectors} className={secondaryButton}>
                {loading ? "Refreshing…" : "Refresh"}
              </button>
            </div>
            <div className="mt-4 grid gap-2 sm:grid-cols-3">
              <Field label="Search">
                <input value={search} onChange={(event) => setSearch(event.target.value)} className={inputClass} placeholder="Code, source or system" />
              </Field>
              <Field label="Domain">
                <select value={domainFilter} onChange={(event) => setDomainFilter(event.target.value)} className={inputClass}>
                  <option value="ALL">All domains</option>
                  <option value="GL">General ledger</option>
                  <option value="AP">Accounts payable</option>
                  <option value="AR">Accounts receivable</option>
                  <option value="BANK_RECONCILIATION">Bank reconciliation</option>
                  <option value="TAX_EINVOICE">Tax / e-invoice</option>
                  <option value="CUSTOM">Custom enrichment</option>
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
                <button
                  key={connector.id}
                  type="button"
                  onClick={() => setSelectedConnectorId(connector.id)}
                  aria-pressed={selectedConnectorId === connector.id}
                  className={[
                    "w-full rounded-xl border p-3 text-left transition-colors",
                    selectedConnectorId === connector.id ? "border-blue-500 bg-blue-50/50" : "border-slate-200 bg-white hover:bg-slate-50",
                  ].join(" ")}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-950">{connector.display_name}</span>
                    <StatusPill value={connector.status} />
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
                    <span>{connector.connector_code}</span>
                    <span>{connector.domain}</span>
                    <span>{connector.integration_mode}</span>
                    <span>{connector.source_system}</span>
                  </div>
                  <p className="mt-2 text-[10px] text-slate-500">
                    Version {connector.row_version} · {connector.is_reporting_source ? "Reporting source" : "Enrichment / non-reporting"} · {connector.has_secret_reference ? "Secret-manager reference configured" : "No secret reference"}
                  </p>
                </button>
              ))}
              {!loading && visibleConnectors.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center">
                  <p className="text-sm font-semibold text-slate-800">{canReadConnectors ? "No connectors in this register view" : "Connector read permission required"}</p>
                  <p className="mt-1 text-xs text-slate-500">{canReadConnectors ? "Register an inbound source or adjust the filters." : "Ask an administrator to grant finance.connectors.read."}</p>
                </div>
              ) : null}
            </div>
          </section>

          <div className="space-y-5">
            <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <h2 className="text-base font-bold text-slate-950">Selected connector</h2>
              {selectedConnector ? (
                <>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-slate-950">{selectedConnector.display_name}</p>
                      <p className="mt-1 text-[11px] text-slate-500">{selectedConnector.connector_code} · {selectedConnector.domain}</p>
                    </div>
                    <StatusPill value={selectedConnector.status} />
                  </div>
                  <dl className="mt-4 grid gap-3 sm:grid-cols-2">
                    <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] uppercase tracking-wide text-slate-500">Source system</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{selectedConnector.source_system}</dd></div>
                    <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] uppercase tracking-wide text-slate-500">Integration mode</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{selectedConnector.integration_mode}</dd></div>
                    <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] uppercase tracking-wide text-slate-500">Reporting source</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{selectedConnector.is_reporting_source ? "Yes" : "No"}</dd></div>
                    <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] uppercase tracking-wide text-slate-500">Last provider run</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{selectedConnector.last_run_status ?? "No run recorded"}</dd></div>
                    <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] uppercase tracking-wide text-slate-500">Last completed at</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{dateTime(selectedConnector.last_run_at)}</dd></div>
                    <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] uppercase tracking-wide text-slate-500">Last run mismatches</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{selectedConnector.last_run_mismatch_count ?? "—"}</dd></div>
                  </dl>
                  <div className="mt-4 rounded-lg border border-slate-200 p-3 text-[11px] leading-5 text-slate-600">
                    The secret value and private credential material are never returned to this page. Only the presence of a secret-manager reference is shown.
                  </div>
                  {(selectedConnector.status === "PENDING_APPROVAL" && canApproveConnectors && canReviewFinanceConnector(selectedConnector, currentUserId)) ||
                  (selectedConnector.status === "ACTIVE" && canWriteConnectors) ? (
                    <div className="mt-4 space-y-3 border-t border-slate-200 pt-4">
                      <Field label="Decision / pause reason" hint="Required by the API (8–500 characters).">
                        <textarea value={actionReason} onChange={(event) => setActionReason(event.target.value)} rows={3} maxLength={500} className={inputClass} placeholder="Record the independent review or pause rationale" />
                      </Field>
                      <div className="flex flex-wrap gap-2">
                        {selectedConnector.status === "PENDING_APPROVAL" ? (
                          <>
                            <button type="button" onClick={() => void transitionConnector("approve")} disabled={busy || actionReason.trim().length < 8} className={primaryButton}>Approve source</button>
                            <button type="button" onClick={() => void transitionConnector("reject")} disabled={busy || actionReason.trim().length < 8} className={dangerButton}>Reject source</button>
                          </>
                        ) : (
                          <button type="button" onClick={() => void transitionConnector("pause")} disabled={busy || actionReason.trim().length < 8} className={secondaryButton}>Pause source</button>
                        )}
                      </div>
                    </div>
                  ) : null}
                  {selectedConnector.status === "PENDING_APPROVAL" && selectedConnector.created_by_user_id === currentUserId ? (
                    <p className="mt-3 rounded-lg bg-amber-50 p-3 text-[11px] leading-5 text-amber-900">The API requires a different user to approve or reject the connector creator&apos;s submission.</p>
                  ) : null}
                  {selectedConnector.status === "PENDING_APPROVAL" && canApproveConnectors && !canReviewFinanceConnector(selectedConnector, currentUserId) ? (
                    <p className="mt-3 rounded-lg bg-slate-50 p-3 text-[11px] text-slate-600">An independent reviewer identity is required before a decision can be submitted.</p>
                  ) : null}
                </>
              ) : (
                <p className="mt-3 rounded-xl border border-dashed border-slate-300 p-5 text-xs text-slate-500">Select a connector to inspect its current status and governed actions.</p>
              )}
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-950">Register inbound source</h2>
                  <p className="mt-1 text-xs text-slate-500">Creates PENDING_APPROVAL; it does not activate the integration.</p>
                </div>
                {!canWriteConnectors ? <StatusPill value="READ ONLY" /> : null}
              </div>
              <form onSubmit={createConnector} className="mt-4 grid gap-3 sm:grid-cols-2">
                <Field label="Connector code">
                  <input required maxLength={64} value={draft.connector_code} onChange={(event) => setDraft({ ...draft, connector_code: event.target.value })} className={inputClass} placeholder="ERP-GL-01" />
                </Field>
                <Field label="Display name">
                  <input required maxLength={160} value={draft.display_name} onChange={(event) => setDraft({ ...draft, display_name: event.target.value })} className={inputClass} placeholder="ERP general ledger" />
                </Field>
                <Field label="Source system">
                  <input required maxLength={120} value={draft.source_system} onChange={(event) => setDraft({ ...draft, source_system: event.target.value })} className={inputClass} placeholder="Dynamics 365" />
                </Field>
                <Field label="Reporting domain">
                  <select value={draft.domain} onChange={(event) => setDraft({ ...draft, domain: event.target.value })} className={inputClass}>
                    <option value="GL">General ledger</option>
                    <option value="AP">Accounts payable</option>
                    <option value="AR">Accounts receivable</option>
                    <option value="BANK_RECONCILIATION">Bank reconciliation</option>
                    <option value="TAX_EINVOICE">Tax / e-invoice</option>
                    <option value="CUSTOM">Custom enrichment (non-reporting)</option>
                  </select>
                </Field>
                <Field label="Inbound integration mode">
                  <select value={draft.integration_mode} onChange={(event) => setDraft({ ...draft, integration_mode: event.target.value })} className={inputClass}>
                    <option value="FILE_IMPORT">File import (operator upload)</option>
                    <option value="ERP_IMPORT">ERP import (provider adapter)</option>
                    <option value="SFTP_IMPORT">SFTP import (pinned host key)</option>
                  </select>
                </Field>
                {draft.integration_mode === "ERP_IMPORT" ? (
                  <Field label="ERP HTTPS endpoint">
                    <input required type="url" value={draft.endpoint_url} onChange={(event) => setDraft({ ...draft, endpoint_url: event.target.value })} className={inputClass} placeholder="https://erp.example.com/finance" />
                  </Field>
                ) : null}
                {draft.integration_mode !== "FILE_IMPORT" ? (
                  <Field label="Secret-manager reference" hint="Reference only. Never paste an actual password, token or private key.">
                    <input required value={draft.secret_reference} onChange={(event) => setDraft({ ...draft, secret_reference: event.target.value })} className={inputClass} placeholder="vault://finance/provider-key" />
                  </Field>
                ) : null}
                <div className="sm:col-span-2">
                  <Field label="Safe configuration JSON" hint={draft.integration_mode === "SFTP_IMPORT" ? "Required keys: host, port, username, remote_directory, file_format, host_key_sha256; optional file_pattern." : "Connector metadata only. Secret-like keys are rejected; use secret-manager references."}>
                    <textarea rows={draft.integration_mode === "SFTP_IMPORT" ? 6 : 3} value={draft.configuration} onChange={(event) => setDraft({ ...draft, configuration: event.target.value })} className={inputClass + " font-mono text-xs"} />
                  </Field>
                </div>
                <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
                  <p className="max-w-xl text-[10px] leading-4 text-slate-500">Only inbound FILE_IMPORT, ERP_IMPORT and SFTP_IMPORT modes are offered. Outbound file export and provider connectivity commissioning are separate scopes.</p>
                  <button type="submit" disabled={busy || !canWriteConnectors} className={primaryButton}>{busy ? "Submitting…" : "Register for review"}</button>
                </div>
              </form>
            </section>
          </div>
        </div>
      ) : null}

      {activeTab === "imports" ? (
        <div className="grid items-start gap-5 xl:grid-cols-[0.95fr_1.05fr]">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-base font-bold text-slate-950">Controlled inbound processing</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">Select an approved inbound connector. File uploads are validated before a separate commit; ERP/SFTP processing is an explicit provider operation.</p>
            <Field label="Active connector">
              <select value={selectedConnectorId} onChange={(event) => setSelectedConnectorId(event.target.value)} className={inputClass}>
                <option value="">Choose a connector</option>
                {connectors.filter((item) => item.status === "ACTIVE" && ["FILE_IMPORT", "ERP_IMPORT", "SFTP_IMPORT"].includes(item.integration_mode)).map((item) => (
                  <option key={item.id} value={item.id}>{item.display_name} · {item.integration_mode}</option>
                ))}
              </select>
            </Field>
            {!selectedConnector || selectedConnector.status !== "ACTIVE" ? (
              <p className="mt-4 rounded-lg border border-dashed border-slate-300 p-4 text-xs text-slate-500">No approved inbound connector is selected. A pending or paused connector cannot be used for ingestion.</p>
            ) : fileMode ? (
              <form onSubmit={validateSelectedFile} className="mt-4 space-y-3">
                <div className="rounded-lg border border-blue-100 bg-blue-50/50 p-3 text-[11px] leading-5 text-blue-900">
                  The selected file is held in this page&apos;s memory only. Maximum 2 MiB. The API validates file structure, domain mapping and source references before allowing commit.
                </div>
                <Field label="External batch reference">
                  <input required maxLength={200} value={externalBatchRef} onChange={(event) => setExternalBatchRef(event.target.value)} className={inputClass} placeholder="AP-2026-12-15-BATCH-01" />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="File format">
                    <select value={fileFormat} onChange={(event) => { setFileFormat(event.target.value as "CSV" | "JSON"); setValidationReport(null); setPendingFilePayload(null); }} className={inputClass}>
                      <option value="CSV">CSV</option>
                      <option value="JSON">JSON</option>
                    </select>
                  </Field>
                  <Field label="Source occurred at (optional)">
                    <input type="datetime-local" value={sourceOccurredAt} onChange={(event) => setSourceOccurredAt(event.target.value)} className={inputClass} />
                  </Field>
                </div>
                <Field label="Finance source file">
                  <input required type="file" accept=".csv,.json,text/csv,application/json" onChange={(event) => { setSelectedFile(event.target.files?.[0] ?? null); setValidationReport(null); setPendingFilePayload(null); }} className={inputClass + " py-2"} />
                </Field>
                {selectedFile ? <p className="text-[11px] text-slate-500">{selectedFile.name} · {safeCount(selectedFile.size)} bytes</p> : null}
                <button type="submit" disabled={busy || !canIngestFacts || !selectedFile || !externalBatchRef.trim()} className={primaryButton}>
                  {busy ? "Validating…" : "Validate file"}
                </button>
                {!canIngestFacts ? <p className="text-[11px] text-amber-800">finance.facts.ingest permission is required.</p> : null}
              </form>
            ) : providerMode ? (
              <div className="mt-4 space-y-3">
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] leading-5 text-amber-950">
                  This action contacts the configured external provider. The API verifies the approved connector, secret reference and provider-specific controls, and only acknowledges the remote batch/file after its governed result.
                </div>
                <dl className="grid gap-2 sm:grid-cols-2">
                  <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] text-slate-500">Provider mode</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{selectedConnector.integration_mode}</dd></div>
                  <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[10px] text-slate-500">Secret reference</dt><dd className="mt-1 text-xs font-semibold text-slate-900">{selectedConnector.has_secret_reference ? "Configured" : "Missing"}</dd></div>
                </dl>
                <button type="button" onClick={() => void processNextBatch()} disabled={busy || !canIngestFacts || !selectedConnector.has_secret_reference} className={primaryButton}>
                  {busy ? "Processing…" : "Process next provider batch"}
                </button>
                {!canIngestFacts ? <p className="text-[11px] text-amber-800">finance.facts.ingest permission is required.</p> : null}
              </div>
            ) : null}
            {validationReport ? (
              <div className="mt-5 rounded-xl border border-slate-200 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-950">Validation result</h3>
                  <StatusPill value={validationReport.status} />
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2">
                  <Metric label="Rows" value={safeCount(validationReport.row_count)} detail="Parsed file rows" />
                  <Metric label="Valid" value={safeCount(validationReport.valid_row_count)} detail="Accepted by validator" />
                  <Metric label="Invalid" value={safeCount(validationReport.invalid_row_count)} detail="Validation issues" />
                </div>
                {reviewErrors.length ? (
                  <div className="mt-3 space-y-2">
                    <p className="text-xs font-semibold text-slate-800">Validation issues (first 20)</p>
                    {reviewErrors.slice(0, 20).map((issue, index) => (
                      <div key={String(issue.row ?? "file") + issue.field + issue.code + index} className="rounded-lg bg-rose-50 p-2 text-[11px] leading-5 text-rose-900">
                        {issue.row ? "Row " + issue.row + " · " : ""}{issue.field} · {issue.code}: {issue.message}
                      </div>
                    ))}
                    {validationReport.validation_report?.truncated ? <p className="text-[10px] text-slate-500">The API truncated the issue list; inspect the report in the owning finance register.</p> : null}
                  </div>
                ) : null}
                <div className="mt-4 flex flex-wrap gap-2">
                  <button type="button" onClick={() => void commitValidatedFile()} disabled={busy || !canCommitFile} className={primaryButton}>Commit validated file</button>
                  <button type="button" onClick={() => { setPendingFilePayload(null); setValidationReport(null); }} className={secondaryButton}>Discard validation</button>
                </div>
              </div>
            ) : null}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-950">Import validation & receipts</h2>
                <p className="mt-1 text-xs text-slate-500">Immutable report/receipt summaries for the selected inbound connector.</p>
              </div>
              <button type="button" onClick={() => selectedConnector && void loadFileHistory(selectedConnector.id)} disabled={historyLoading || !selectedConnector || !canReadFacts} className={secondaryButton}>
                {historyLoading ? "Refreshing…" : "Refresh history"}
              </button>
            </div>
            {!canReadFacts ? <p className="mt-3 text-xs text-amber-800">finance.facts.read permission is required to inspect import history.</p> : null}
            <div className="mt-4">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">Validation reports</h3>
              <div className="mt-2 space-y-2">
                {reports.map((report) => (
                  <article key={report.id} className="rounded-xl border border-slate-200 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-slate-900">{report.external_batch_ref}</p>
                      <StatusPill value={report.status} />
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">{report.source_file_name ?? "Source file"} · {report.source_format ?? "—"} · {dateTime(report.created_at)}</p>
                    <p className="mt-1 text-[11px] text-slate-600">{safeCount(report.valid_row_count)} valid / {safeCount(report.invalid_row_count)} invalid / {safeCount(report.row_count)} total rows</p>
                  </article>
                ))}
                {!reports.length ? <p className="rounded-lg border border-dashed border-slate-300 p-4 text-xs text-slate-500">No file validation reports are loaded for the selected connector.</p> : null}
              </div>
            </div>
            <div className="mt-5">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">Completed import receipts</h3>
              <div className="mt-2 space-y-2">
                {receipts.map((receipt) => (
                  <article key={receipt.id} className="rounded-xl border border-slate-200 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-slate-900">{receipt.external_batch_ref}</p>
                      <StatusPill value={receipt.status} />
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">{receipt.source_file_name ?? "Provider batch"} · {receipt.source_format ?? "—"} · {dateTime(receipt.completed_at)}</p>
                    <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-slate-600">
                      <span>Received {safeCount(receipt.received_count)}</span>
                      <span>Accepted {safeCount(receipt.accepted_count)}</span>
                      <span>Mismatches {safeCount(receipt.mismatch_count)}</span>
                    </div>
                  </article>
                ))}
                {!receipts.length ? <p className="rounded-lg border border-dashed border-slate-300 p-4 text-xs text-slate-500">No completed file receipts are loaded for the selected connector.</p> : null}
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {activeTab === "reconciliation" ? (
        <div className="grid items-start gap-5 xl:grid-cols-[1fr_0.9fr]">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-950">Open quantity & rate mismatches</h2>
                <p className="mt-1 text-xs text-slate-500">The API returns at most 100 OPEN mismatch records. Filter and disposition are server governed.</p>
              </div>
              <button type="button" onClick={() => void loadReconciliations()} disabled={!canReadReconciliations} className={secondaryButton}>Refresh queue</button>
            </div>
            {!canReadReconciliations ? <p className="mt-3 text-xs text-amber-800">finance.reconciliation.read permission is required.</p> : null}
            <div className="mt-4 space-y-2">
              {reconciliations.map((item) => (
                <button key={item.id} type="button" onClick={() => setSelectedReconciliationId(item.id)} aria-pressed={selectedReconciliationId === item.id}
                  className={"w-full rounded-xl border p-3 text-left " + (selectedReconciliationId === item.id ? "border-blue-500 bg-blue-50/50" : "border-slate-200 hover:bg-slate-50")}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-950">{item.fact_type}</span>
                    <StatusPill value={item.review_status} />
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">{item.expected_source_type} · {item.uom_code} · {dateTime(item.created_at)}</p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    <span className="rounded-md bg-slate-50 p-2 text-[11px] text-slate-700">Quantity delta: <strong>{item.quantity_delta}</strong> (tolerance {item.quantity_tolerance})</span>
                    <span className="rounded-md bg-slate-50 p-2 text-[11px] text-slate-700">Rate delta: <strong>{item.rate_delta}</strong> (tolerance {item.rate_tolerance})</span>
                  </div>
                </button>
              ))}
              {!reconciliations.length ? <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">No OPEN reconciliation mismatches are present in the loaded result.</p> : null}
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-base font-bold text-slate-950">Review selected finding</h2>
            {selectedReconciliation ? (
              <>
                <div className="mt-3 rounded-xl bg-slate-50 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-bold text-slate-950">{selectedReconciliation.fact_type}</p><StatusPill value={selectedReconciliation.match_status} /></div>
                  <p className="mt-1 text-[11px] text-slate-500">Expected source: {selectedReconciliation.expected_source_type} · reference {selectedReconciliation.expected_source_ref}</p>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <div className="rounded-lg bg-white p-3"><p className="text-[10px] uppercase tracking-wide text-slate-500">Quantity</p><p className="mt-1 text-sm font-bold text-slate-950">{selectedReconciliation.source_quantity} vs {selectedReconciliation.expected_quantity}</p><p className="mt-1 text-[10px] text-slate-500">Delta {selectedReconciliation.quantity_delta} · tolerance {selectedReconciliation.quantity_tolerance}</p></div>
                    <div className="rounded-lg bg-white p-3"><p className="text-[10px] uppercase tracking-wide text-slate-500">Rate</p><p className="mt-1 text-sm font-bold text-slate-950">{selectedReconciliation.source_rate} vs {selectedReconciliation.expected_rate}</p><p className="mt-1 text-[10px] text-slate-500">Delta {selectedReconciliation.rate_delta} · tolerance {selectedReconciliation.rate_tolerance}</p></div>
                  </div>
                </div>
                <form onSubmit={reviewReconciliation} className="mt-4 space-y-3">
                  <Field label="Review action">
                    <select value={reviewAction} onChange={(event) => setReviewAction(event.target.value as "RESOLVE" | "WAIVE")} className={inputClass}>
                      <option value="RESOLVE">Resolve — source mismatch corrected or explained</option>
                      <option value="WAIVE">Waive — independent documented exception</option>
                    </select>
                  </Field>
                  <Field label="Review reason" hint="Required by the API (8–500 characters). A reason is retained with the decision.">
                    <textarea rows={4} maxLength={500} value={reviewReason} onChange={(event) => setReviewReason(event.target.value)} className={inputClass} placeholder="Record the evidence and rationale for this disposition" />
                  </Field>
                  <button type="submit" disabled={busy || !canReviewReconciliations || reviewReason.trim().length < 8} className={primaryButton}>Submit review decision</button>
                  {!canReviewReconciliations ? <p className="text-[11px] text-amber-800">finance.reconciliation.review permission is required.</p> : null}
                </form>
                <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] leading-5 text-amber-950">
                  The API prevents the original fact ingester from reviewing their own mismatch. This page does not override that maker-checker control or post accounting entries.
                </p>
              </>
            ) : <p className="mt-3 rounded-xl border border-dashed border-slate-300 p-5 text-xs text-slate-500">Select an OPEN mismatch to inspect its source quantities and review evidence.</p>}
          </section>
        </div>
      ) : null}

      <section className="mt-6 rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <h2 className="text-xs font-bold uppercase tracking-wide text-slate-700">System-of-record & safety boundary</h2>
        <p className="mt-2 text-[11px] leading-5 text-slate-600">
          External ERP, AP, AR, bank and tax platforms remain authoritative for their source records. This workbench does not post GL journals, execute payments, submit tax returns, perform bank settlement, or calculate replacement finance values. Connector activation, file parsing, domain compatibility, reconciliation eligibility, maker-checker separation, and durable receipts remain enforced by the API.
        </p>
      </section>
    </main>
  );
}
