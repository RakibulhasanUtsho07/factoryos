"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";

import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import {
  backupAssuranceCategories,
  backupAssuranceCopyClasses,
  backupAssuranceExternalStoreKinds,
  backupAssuranceProviderScenarios,
  normalizeBackupAssuranceRecord,
  normalizeBackupAssuranceRows,
  summarizeBackupAssuranceCategory,
} from "@/lib/backup-assurance-workbench.mjs";

type Row = Record<string, unknown>;
type EndpointKey =
  | "providerLatest"
  | "providerCurrent"
  | "writerLatest"
  | "writerCurrent"
  | "copyClassCoverage"
  | "externalCopyCoverage";
type EndpointResult = { value: unknown | null; error: string };
type EvidenceSnapshot = {
  factoryId: string;
  category: string;
  loadedAt: string;
  endpoints: Record<EndpointKey, EndpointResult>;
};
type Tab = "PROVIDER" | "WRITERS" | "COPY_CLASSES" | "EXTERNAL_COPIES";

const CATEGORIES = backupAssuranceCategories();
const COPY_CLASSES = backupAssuranceCopyClasses();
const STORE_KINDS = backupAssuranceExternalStoreKinds();
const PROVIDER_SCENARIOS = backupAssuranceProviderScenarios();

const ENDPOINTS: Array<{
  key: EndpointKey;
  label: string;
  path: (category: string) => string;
}> = [
  {
    key: "providerLatest",
    label: "Provider acceptance · latest",
    path: (category) => "/v2/saas/data-retention/backup-provider-acceptances/" + encodeURIComponent(category) + "/latest",
  },
  {
    key: "providerCurrent",
    label: "Provider acceptance · current gate",
    path: (category) => "/v2/saas/data-retention/backup-provider-acceptances/" + encodeURIComponent(category) + "/current",
  },
  {
    key: "writerLatest",
    label: "Backup writer inventory · latest",
    path: (category) => "/v2/saas/data-retention/backup-writer-inventories/" + encodeURIComponent(category) + "/latest",
  },
  {
    key: "writerCurrent",
    label: "Backup writer inventory · current gate",
    path: (category) => "/v2/saas/data-retention/backup-writer-inventories/" + encodeURIComponent(category) + "/current",
  },
  {
    key: "copyClassCoverage",
    label: "Backup copy-class coverage",
    path: (category) => "/v2/saas/data-retention/backup-copy-classes/" + encodeURIComponent(category) + "/current",
  },
  {
    key: "externalCopyCoverage",
    label: "External copy coverage",
    path: (category) => "/v2/saas/data-retention/external-copy-coverage/" + encodeURIComponent(category) + "/current",
  },
];

const TABS: Array<{ id: Tab; label: string; count: number }> = [
  { id: "PROVIDER", label: "Provider acceptance", count: 0 },
  { id: "WRITERS", label: "Writer inventory", count: 0 },
  { id: "COPY_CLASSES", label: "Backup copy classes", count: COPY_CLASSES.length },
  { id: "EXTERNAL_COPIES", label: "External stores", count: STORE_KINDS.length },
];

function object(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function valueOf(value: unknown, fallback = "—"): string {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

function formatDate(value: unknown): string {
  if (typeof value !== "string" || !value) return "Not recorded";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "The evidence request could not be completed.";
}

function statusClass(value: unknown): string {
  const status = valueOf(value, "NOT RECORDED").toUpperCase();
  if (["ACCEPTED", "PASS", "SUPPORTED"].includes(status)) return "border-emerald-200 bg-emerald-50 text-emerald-800";
  if (["PENDING", "NOT_RUN", "UNRESOLVED"].includes(status)) return "border-amber-200 bg-amber-50 text-amber-900";
  if (["REJECTED", "FAIL"].includes(status)) return "border-rose-200 bg-rose-50 text-rose-800";
  return "border-slate-200 bg-slate-100 text-slate-700";
}

function Status({ value }: { value: unknown }) {
  return (
    <span className={"inline-flex rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide " + statusClass(value)}>
      {valueOf(value, "NOT RECORDED").replaceAll("_", " ")}
    </span>
  );
}

function Panel({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-5">
        <div>
          <h2 className="text-sm font-bold text-slate-950">{title}</h2>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-500">{description}</p>
        </div>
        {action}
      </div>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  );
}

function Metric({
  label,
  value,
  hint,
}: {
  label: string;
  value: string | number;
  hint: string;
}) {
  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-bold tabular-nums text-slate-950">{value}</p>
      <p className="mt-1 text-[10px] leading-4 text-slate-500">{hint}</p>
    </article>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-xs leading-5 text-slate-500">
      {children}
    </div>
  );
}

function Detail({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="min-w-0 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
      <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">{label}</p>
      <p className="mt-1 break-all text-[11px] leading-5 text-slate-800">{valueOf(value, "Not recorded")}</p>
    </div>
  );
}

function Table({
  headers,
  children,
}: {
  headers: string[];
  children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200">
      <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
        <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
          <tr>{headers.map((header) => <th key={header} className="whitespace-nowrap px-3 py-3 font-bold">{header}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">{children}</tbody>
      </table>
    </div>
  );
}

function EndpointState({
  label,
  result,
}: {
  label: string;
  result: EndpointResult | undefined;
}) {
  const loaded = Boolean(result && result.value !== null);
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-semibold text-slate-800">{label}</p>
        <Status value={loaded ? "LOADED" : result?.error ? "UNAVAILABLE" : "NOT LOADED"} />
      </div>
      {result?.error ? <p className="break-words text-[10px] leading-4 text-rose-700">{result.error}</p> : null}
      {loaded ? <p className="text-[10px] text-slate-500">Response received from the authenticated API.</p> : null}
    </div>
  );
}

export default function BackupAssuranceWorkbenchPage() {
  const {
    status: sessionStatus,
    snapshot,
    activeFactoryId,
    hasPermission,
    request,
  } = useFactoryOsSession();

  const connected = sessionStatus === "connected" && Boolean(snapshot) && Boolean(activeFactoryId);
  const canRead = hasPermission("saas.data_retention.read");
  const [category, setCategory] = useState("BUSINESS_DATA");
  const [activeTab, setActiveTab] = useState<Tab>("PROVIDER");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [evidence, setEvidence] = useState<EvidenceSnapshot | null>(null);

  const loadedInContext = Boolean(
    evidence
    && evidence.factoryId === activeFactoryId
    && evidence.category === category,
  );
  const endpoints = loadedInContext ? evidence?.endpoints : undefined;
  const input = useMemo(() => ({
    providerLatest: endpoints?.providerLatest.value,
    providerCurrent: endpoints?.providerCurrent.value,
    writerLatest: endpoints?.writerLatest.value,
    writerCurrent: endpoints?.writerCurrent.value,
    copyClassCoverage: endpoints?.copyClassCoverage.value,
    externalCopyCoverage: endpoints?.externalCopyCoverage.value,
  }), [endpoints]);
  const summary = useMemo(() => summarizeBackupAssuranceCategory(input), [input]);

  const providerLatest = normalizeBackupAssuranceRecord(endpoints?.providerLatest.value, ["acceptance"]);
  const providerScenarios = normalizeBackupAssuranceRows(providerLatest?.scenarios);
  const writerLatest = normalizeBackupAssuranceRecord(endpoints?.writerLatest.value, ["snapshot"]);
  const writerCurrent = normalizeBackupAssuranceRecord(endpoints?.writerCurrent.value, ["snapshot"]);
  const writerEntries = normalizeBackupAssuranceRows(writerLatest?.entries);
  const copyCoverage = normalizeBackupAssuranceRecord(endpoints?.copyClassCoverage.value);
  const copyRows = normalizeBackupAssuranceRows(endpoints?.copyClassCoverage.value);
  const expectedCopyClasses = Array.isArray(copyCoverage?.expectedCopyClasses)
    ? copyCoverage.expectedCopyClasses.filter((value): value is string => typeof value === "string")
    : COPY_CLASSES;
  const externalCoverage = normalizeBackupAssuranceRecord(endpoints?.externalCopyCoverage.value);
  const externalRows = normalizeBackupAssuranceRows(endpoints?.externalCopyCoverage.value);
  const expectedStoreKinds = Array.isArray(externalCoverage?.expectedStoreKinds)
    ? externalCoverage.expectedStoreKinds.filter((value): value is string => typeof value === "string")
    : STORE_KINDS;

  async function loadEvidence() {
    if (!connected || !canRead) return;
    setLoading(true);
    setLoadError("");
    const results = await Promise.all(ENDPOINTS.map(async (endpoint) => {
      try {
        const value = await request(endpoint.path(category));
        return [endpoint.key, { value, error: "" }] as const;
      } catch (error) {
        return [endpoint.key, { value: null, error: messageOf(error) }] as const;
      }
    }));
    const next = Object.fromEntries(results) as Record<EndpointKey, EndpointResult>;
    setEvidence({
      factoryId: activeFactoryId,
      category,
      loadedAt: new Date().toISOString(),
      endpoints: next,
    });
    setLoading(false);
    const failed = Object.entries(next).filter(([, result]) => result.error);
    setLoadError(failed.length + " of " + ENDPOINTS.length + " evidence sources did not return successfully.");
  }

  const activeFactory = snapshot?.factories.find((factory) => factory.id === activeFactoryId);
  const hasAnyEvidence = Boolean(loadedInContext && Object.values(endpoints ?? {}).some((item) => item.value !== null));
  const acceptedCopyClassCount = summary.copyClasses.accepted;
  const acceptedExternalCount = summary.externalCopies.accepted;

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto w-full max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        <header className="rounded-2xl bg-slate-950 px-5 py-6 text-white shadow-sm sm:px-7">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-blue-200">SaaS governance · Backup evidence</p>
              <h1 className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">Backup &amp; Disaster Recovery Assurance</h1>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">
                Inspect provider acceptance, backup writer identities, backup copy classes and external copy coverage using tenant-scoped governance records.
              </p>
              {connected && activeFactory ? (
                <p className="mt-3 text-xs text-slate-300">{snapshot?.tenant.name} · {activeFactory.code} — {activeFactory.name}</p>
              ) : null}
            </div>
            <Link href="/saas/data-protection" className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-lg border border-white/25 px-4 text-xs font-semibold text-white hover:bg-white/10">
              Open data protection <span aria-hidden="true" className="ml-2">→</span>
            </Link>
          </div>
        </header>

        {!connected ? (
          <Panel title="Connect a factory session" description="Connect an authenticated FactoryOS session and select an active factory to inspect tenant backup governance evidence.">
            <Link href="/session" className="inline-flex min-h-10 items-center rounded-lg bg-slate-950 px-4 text-xs font-semibold text-white">Open session setup →</Link>
          </Panel>
        ) : !canRead ? (
          <Panel title="Read permission required" description="The current role does not have saas.data_retention.read. Ask a tenant administrator to grant access through the approved IAM workflow.">
            <p className="text-xs text-slate-500">The workbench does not bypass tenant permissions or expose provider secrets.</p>
          </Panel>
        ) : (
          <>
            <Panel
              title="Evidence scope"
              description="Select one dataset category. The workbench loads the latest and current governance responses for that category; each endpoint retains its own unavailable state."
              action={
                <button type="button" onClick={() => void loadEvidence()} disabled={loading || !connected || !canRead} className="inline-flex min-h-9 items-center rounded-lg bg-slate-950 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
                  {loading ? "Loading evidence…" : "Load category evidence"}
                </button>
              }
            >
              <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] md:items-end">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-700">Dataset category</span>
                  <select className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900" value={category} onChange={(event) => setCategory(event.target.value)}>
                    {CATEGORIES.map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}
                  </select>
                </label>
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Current view</p>
                  <p className="mt-1 text-xs font-semibold text-slate-800">{category}</p>
                  <p className="mt-1 text-[10px] text-slate-500">{loadedInContext ? "Loaded " + new Date(evidence!.loadedAt).toLocaleString() : "No evidence loaded for this category and factory."}</p>
                </div>
              </div>
              {loadError && loadedInContext ? <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-900">{loadError} Check each source below; failed sources are not treated as empty or accepted.</p> : null}
            </Panel>

            {loadedInContext ? (
              <>
                <section aria-label="Backup assurance summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <Metric label="Provider acceptance" value={summary.provider.latestStatus.replaceAll("_", " ")} hint={summary.provider.currentAccepted ? "Current endpoint returned an accepted record" : "Current acceptance is not established by the latest response"} />
                  <Metric label="Writer inventory" value={summary.writer.latestStatus.replaceAll("_", " ")} hint={summary.writer.currentAccepted ? summary.writer.entryCount + " entries in the current accepted inventory" : summary.writer.entryCount + " entries in the latest snapshot"} />
                  <Metric label="Backup copy classes" value={acceptedCopyClassCount + " / " + summary.copyClasses.expected} hint={summary.copyClasses.missing.length + " expected classes have no latest record"} />
                  <Metric label="External copy stores" value={acceptedExternalCount + " / " + summary.externalCopies.expected} hint={summary.externalCopies.missing.length + " expected stores have no latest record"} />
                </section>

                <Panel title="Evidence source status" description="Each response is independent. A missing or failed response is shown as unavailable and is not converted into a pass or zero-valued acceptance.">
                  <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                    {ENDPOINTS.map((endpoint) => (
                      <EndpointState key={endpoint.key} label={endpoint.label} result={endpoints?.[endpoint.key]} />
                    ))}
                  </div>
                </Panel>

                <Panel title="Evidence detail" description="Review immutable evidence, actor/revision metadata and expected coverage sets. Operational acceptance remains owned by the backend's independent-review gates.">
                  <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Backup evidence sections">
                    {TABS.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={activeTab === tab.id}
                        onClick={() => setActiveTab(tab.id)}
                        className={"inline-flex min-h-9 items-center rounded-lg px-3 text-xs font-semibold " + (activeTab === tab.id ? "bg-slate-950 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50")}
                      >
                        {tab.label}{tab.count ? " · " + tab.count : ""}
                      </button>
                    ))}
                  </div>

                  {activeTab === "PROVIDER" ? (
                    <div className="space-y-4">
                      {!providerLatest ? <Empty>No latest provider acceptance record was returned for this category.</Empty> : (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3">
                            <div><p className="text-xs font-bold text-slate-900">Provider acceptance · revision {valueOf(providerLatest.revision)}</p><p className="mt-1 text-[10px] text-slate-500">{valueOf(providerLatest.providerReference)} · {valueOf(providerLatest.adapterKey)} {valueOf(providerLatest.adapterVersion)}</p></div>
                            <Status value={providerLatest.status} />
                          </div>
                          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            <Detail label="Provider scope reference" value={providerLatest.providerScopeReference} />
                            <Detail label="Configuration reference" value={providerLatest.configurationReference} />
                            <Detail label="Policy ownership review" value={providerLatest.policyOwnershipReviewReference} />
                            <Detail label="Staging evidence reference" value={providerLatest.stagingEvidenceReference} />
                            <Detail label="Restore replay reference" value={providerLatest.restoreReplayReference} />
                            <Detail label="Evidence manifest SHA-256" value={providerLatest.evidenceManifestDigest} />
                            <Detail label="Submitted at" value={formatDate(providerLatest.submittedAt)} />
                            <Detail label="Reviewed at" value={formatDate(providerLatest.reviewedAt)} />
                            <Detail label="Valid until" value={formatDate(providerLatest.validUntil)} />
                          </div>
                          <div>
                            <h3 className="mb-2 text-xs font-bold text-slate-900">Required provider scenarios</h3>
                            {providerScenarios.length ? (
                              <Table headers={["Scenario", "Outcome", "Evidence reference", "Evidence SHA-256", "Executed at", "Runner"]}>
                                {PROVIDER_SCENARIOS.map((code) => {
                                  const item = providerScenarios.find((row) => valueOf(row.scenarioCode ?? row.scenario_code) === code);
                                  return (
                                    <tr key={code}>
                                      <td className="whitespace-nowrap px-3 py-3 text-[10px] font-semibold text-slate-800">{code.replaceAll("_", " ")}</td>
                                      <td className="px-3 py-3"><Status value={item?.outcome ?? "NOT_RECORDED"} /></td>
                                      <td className="max-w-48 break-all px-3 py-3 text-[10px] text-slate-600">{valueOf(item?.evidenceReference ?? item?.evidence_reference)}</td>
                                      <td className="max-w-48 break-all px-3 py-3 font-mono text-[9px] text-slate-500">{valueOf(item?.evidenceSha256 ?? item?.evidence_sha256)}</td>
                                      <td className="whitespace-nowrap px-3 py-3 text-[10px] text-slate-600">{formatDate(item?.executedAt ?? item?.executed_at)}</td>
                                      <td className="px-3 py-3 text-[10px] text-slate-600">{valueOf(item?.runnerReference ?? item?.runner_reference)}</td>
                                    </tr>
                                  );
                                })}
                              </Table>
                            ) : <Empty>No provider scenario rows were returned.</Empty>}
                          </div>
                        </>
                      )}
                    </div>
                  ) : null}

                  {activeTab === "WRITERS" ? (
                    <div className="space-y-4">
                      <div className="grid gap-3 sm:grid-cols-2">
                        {[{ label: "Latest writer inventory", item: writerLatest }, { label: "Current accepted writer inventory", item: writerCurrent }].map(({ label, item }) => (
                          <article key={label} className="rounded-xl border border-slate-200 p-3">
                            <p className="text-xs font-bold text-slate-900">{label}</p>
                            {item ? <div className="mt-2 space-y-2"><div className="flex items-center justify-between gap-2"><Status value={item.status} /><span className="text-[10px] text-slate-500">Revision {valueOf(item.revision)}</span></div><Detail label="Inventory reference" value={item.inventoryReference} /><Detail label="Manifest SHA-256" value={item.manifestDigest} /><Detail label="Entry count" value={item.entryCount} /><Detail label="Reviewed at" value={formatDate(item.reviewedAt)} /></div> : <p className="mt-2 text-[10px] text-slate-500">No record returned.</p>}
                          </article>
                        ))}
                      </div>
                      <div>
                        <h3 className="mb-2 text-xs font-bold text-slate-900">Latest inventory writer entries ({writerEntries.length})</h3>
                        {writerEntries.length ? (
                          <Table headers={["Producer", "Provider principal reference", "Access path", "Permission scope SHA-256"]}>
                            {writerEntries.map((item, index) => (
                              <tr key={valueOf(item.producerId ?? item.producer_id, String(index))}>
                                <td className="px-3 py-3 text-[10px] font-semibold text-slate-800">{valueOf(item.producerId ?? item.producer_id)}</td>
                                <td className="max-w-64 break-all px-3 py-3 text-[10px] text-slate-600">{valueOf(item.providerPrincipalReference ?? item.provider_principal_reference)}</td>
                                <td className="whitespace-nowrap px-3 py-3 text-[10px] text-slate-600">{valueOf(item.accessPathCode ?? item.access_path_code)}</td>
                                <td className="max-w-56 break-all px-3 py-3 font-mono text-[9px] text-slate-500">{valueOf(item.permissionScopeDigest ?? item.permission_scope_digest)}</td>
                              </tr>
                            ))}
                          </Table>
                        ) : <Empty>No writer inventory entries were returned.</Empty>}
                      </div>
                    </div>
                  ) : null}

                  {activeTab === "COPY_CLASSES" ? (
                    <div className="space-y-3">
                      <p className="text-[11px] text-slate-500">{copyRows.length} latest decisions returned across {expectedCopyClasses.length} expected backup copy classes.</p>
                      <Table headers={["Copy class", "Latest revision", "Disposition", "Review status", "Evidence reference", "Evidence SHA-256", "Valid until"]}>
                        {expectedCopyClasses.map((code) => {
                          const item = copyRows.find((row) => valueOf(row.copyClassCode ?? row.copy_class_code) === code);
                          return (
                            <tr key={code}>
                              <td className="whitespace-nowrap px-3 py-3 text-[10px] font-semibold text-slate-800">{code.replaceAll("_", " ")}</td>
                              <td className="px-3 py-3 text-[10px] text-slate-600">{valueOf(item?.revision)}</td>
                              <td className="px-3 py-3 text-[10px] text-slate-600">{valueOf(item?.disposition, "No record")}</td>
                              <td className="px-3 py-3"><Status value={item?.status ?? "NOT_RECORDED"} /></td>
                              <td className="max-w-48 break-all px-3 py-3 text-[10px] text-slate-600">{valueOf(item?.evidenceReference ?? item?.evidence_reference)}</td>
                              <td className="max-w-48 break-all px-3 py-3 font-mono text-[9px] text-slate-500">{valueOf(item?.evidenceSha256 ?? item?.evidence_sha256)}</td>
                              <td className="whitespace-nowrap px-3 py-3 text-[10px] text-slate-600">{formatDate(item?.validUntil ?? item?.valid_until)}</td>
                            </tr>
                          );
                        })}
                      </Table>
                    </div>
                  ) : null}

                  {activeTab === "EXTERNAL_COPIES" ? (
                    <div className="space-y-3">
                      <p className="text-[11px] text-slate-500">{externalRows.length} latest decisions returned across {expectedStoreKinds.length} expected external store kinds. The unclassified store remains a separate row.</p>
                      <Table headers={["Store kind", "Latest revision", "Disposition", "Review status", "Evidence reference", "Data owner", "Infrastructure owner", "Valid until"]}>
                        {expectedStoreKinds.map((kind) => {
                          const item = externalRows.find((row) => valueOf(row.storeKind ?? row.store_kind) === kind);
                          return (
                            <tr key={kind}>
                              <td className="whitespace-nowrap px-3 py-3 text-[10px] font-semibold text-slate-800">{kind.replaceAll("_", " ")}</td>
                              <td className="px-3 py-3 text-[10px] text-slate-600">{valueOf(item?.revision)}</td>
                              <td className="px-3 py-3 text-[10px] text-slate-600">{valueOf(item?.disposition, "No record")}</td>
                              <td className="px-3 py-3"><Status value={item?.status ?? "NOT_RECORDED"} /></td>
                              <td className="max-w-40 break-all px-3 py-3 text-[10px] text-slate-600">{valueOf(item?.evidenceReference ?? item?.evidence_reference)}</td>
                              <td className="max-w-36 break-all px-3 py-3 text-[10px] text-slate-600">{valueOf(item?.dataOwnerReference ?? item?.data_owner_reference)}</td>
                              <td className="max-w-36 break-all px-3 py-3 text-[10px] text-slate-600">{valueOf(item?.infrastructureOwnerReference ?? item?.infrastructure_owner_reference)}</td>
                              <td className="whitespace-nowrap px-3 py-3 text-[10px] text-slate-600">{formatDate(item?.validUntil ?? item?.valid_until)}</td>
                            </tr>
                          );
                        })}
                      </Table>
                    </div>
                  ) : null}
                </Panel>

                <p className="text-[10px] leading-5 text-slate-500">
                  This workbench reads tenant-scoped governance evidence only. Provider acceptance, writer inventory and copy-coverage records are human-reviewed evidence inputs, not automatic cloud discovery or proof that a real restore has just been executed. Use the owning governance workflow to submit/review records. Missing, rejected, pending, expired or unavailable evidence is never displayed as accepted.
                </p>
              </>
            ) : (
              <Panel title="No category evidence loaded" description="Choose a dataset category and load its evidence. The workbench will request six tenant-scoped read endpoints and preserve a separate status for each response.">
                <Empty>Nothing is displayed until the selected category and active factory context have been loaded.</Empty>
              </Panel>
            )}

            {loadedInContext && !hasAnyEvidence ? (
              <Panel title="No evidence responses available" description="None of the six backup evidence endpoints returned a record for this category. No acceptance is inferred.">
                <Empty>Open the Data Protection workbench to register governed evidence, or verify the deployment's configured provider and evidence sources.</Empty>
              </Panel>
            ) : null}
          </>
        )}
      </div>
    </main>
  );
}
