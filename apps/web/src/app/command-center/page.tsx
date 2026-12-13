"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import {
  buildFactoryCommandCenterAttention,
  normalizeCommandCenterRows,
  summarizeFactoryCommandCenter,
  type CommandCenterAttentionItem,
} from "@/lib/factory-command-center.mjs";

type Row = Record<string, unknown>;
type ResourceKey =
  | "workOrders"
  | "materialShortages"
  | "maintenanceWorkOrders"
  | "incidents"
  | "permits"
  | "inspections"
  | "utilityAlerts"
  | "integrationCases"
  | "notifications";
type ResourceStatus = "loading" | "loaded" | "restricted" | "error";
type ResourceState = { status: ResourceStatus; rows: Row[]; error?: string };
type Resources = Record<ResourceKey, ResourceState>;

const RESOURCE_DETAILS: Record<ResourceKey, { label: string; href: string }> = {
  workOrders: { label: "Production work orders", href: "/production" },
  materialShortages: { label: "Material shortage radar", href: "/production" },
  maintenanceWorkOrders: { label: "Maintenance work orders", href: "/maintenance" },
  incidents: { label: "EHS incidents", href: "/ehs" },
  permits: { label: "Permit approvals", href: "/ehs" },
  inspections: { label: "Quality inspections", href: "/quality" },
  utilityAlerts: { label: "Utility threshold alerts", href: "/utilities" },
  integrationCases: { label: "Integration reconciliation cases", href: "/integrations" },
  notifications: { label: "Operational notifications", href: "/notifications" },
};

function emptyResources(): Resources {
  return {
    workOrders: { status: "restricted", rows: [] },
    materialShortages: { status: "restricted", rows: [] },
    maintenanceWorkOrders: { status: "restricted", rows: [] },
    incidents: { status: "restricted", rows: [] },
    permits: { status: "restricted", rows: [] },
    inspections: { status: "restricted", rows: [] },
    utilityAlerts: { status: "restricted", rows: [] },
    integrationCases: { status: "restricted", rows: [] },
    notifications: { status: "restricted", rows: [] },
  };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "The source could not be loaded.";
}

function countValue(value: number, state: ResourceState) {
  if (state.status === "restricted") return "—";
  if (state.status === "error") return "Unavailable";
  if (state.status === "loading") return "…";
  return value.toLocaleString();
}

function sourceStatusLabel(state: ResourceState) {
  if (state.status === "loaded") return "Loaded";
  if (state.status === "loading") return "Loading";
  if (state.status === "error") return "Unavailable";
  return "No access";
}

function sourceStatusClass(state: ResourceState) {
  if (state.status === "loaded") return "border-emerald-200 bg-emerald-50 text-emerald-800";
  if (state.status === "error") return "border-rose-200 bg-rose-50 text-rose-800";
  if (state.status === "loading") return "border-blue-200 bg-blue-50 text-blue-800";
  return "border-slate-200 bg-slate-100 text-slate-600";
}

function severityClass(value: string) {
  if (value === "CRITICAL") return "border-rose-300 bg-rose-100 text-rose-900";
  if (value === "HIGH") return "border-orange-200 bg-orange-50 text-orange-800";
  if (value === "MEDIUM") return "border-amber-200 bg-amber-50 text-amber-900";
  return "border-slate-200 bg-slate-100 text-slate-700";
}

function formatDateTime(value: string) {
  if (!value) return "Timestamp not recorded";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function MetricCard({
  label,
  value,
  detail,
  href,
}: {
  label: string;
  value: string | number;
  detail: string;
  href: string;
}) {
  return (
    <article className="flex min-h-32 flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-bold tracking-tight text-slate-950 tabular-nums">{value}</p>
      <p className="mt-1 min-h-8 text-[11px] leading-4 text-slate-500">{detail}</p>
      <Link href={href} className="mt-auto pt-3 text-xs font-semibold text-blue-700 hover:text-blue-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
        Open module <span aria-hidden="true">→</span>
      </Link>
    </article>
  );
}

function Panel({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-100 px-4 py-4 sm:px-5">
        <h2 className="text-sm font-bold text-slate-950">{title}</h2>
        <p className="mt-1 text-xs leading-5 text-slate-500">{description}</p>
      </div>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-xs leading-5 text-slate-500">
      {children}
    </div>
  );
}

function AttentionRow({ item }: { item: CommandCenterAttentionItem }) {
  return (
    <li className="flex flex-col gap-2 border-b border-slate-100 py-3 last:border-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{item.domain}</span>
          <span className={"inline-flex rounded-full border px-2 py-0.5 text-[9px] font-bold tracking-wide " + severityClass(item.severity)}>{item.severity}</span>
        </div>
        <p className="mt-1 truncate text-sm font-semibold text-slate-900">{item.title}</p>
        <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{item.detail}</p>
        <p className="mt-1 text-[10px] text-slate-400">{formatDateTime(item.timestamp)}</p>
      </div>
      <Link href={item.href} className="inline-flex min-h-8 shrink-0 items-center text-xs font-semibold text-blue-700 hover:text-blue-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
        Review record <span aria-hidden="true" className="ml-1">→</span>
      </Link>
    </li>
  );
}

export default function FactoryCommandCenterPage() {
  const {
    status: sessionStatus,
    snapshot,
    activeFactoryId,
    hasPermission,
    request,
  } = useFactoryOsSession();

  const connected = sessionStatus === "connected" && Boolean(snapshot) && Boolean(activeFactoryId);
  const canReadProduction = hasPermission("production.workorders.read");
  const canReadMaintenance = hasPermission("maintenance.workorders.read");
  const canReadIncidents = hasPermission("ehs.incidents.read");
  const canReadPermits = hasPermission("ehs.permits.read");
  const canReadQuality = hasPermission("quality.inspections.read");
  const canReadUtilities = hasPermission("utilities.alerts.read");
  const canReadIntegrations = hasPermission("integrations.reconciliation.read");
  const canReadNotifications = hasPermission("notifications.inbox.read");
  const [resources, setResources] = useState<Resources>(emptyResources);
  const [loadedRequestKey, setLoadedRequestKey] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const requestKey = connected ? activeFactoryId + ":" + refreshVersion : "";

  useEffect(() => {
    let live = true;
    if (!connected) {
      return () => { live = false; };
    }

    const sources: Array<{
      key: ResourceKey;
      enabled: boolean;
      path: string;
      preferredKeys: string[];
    }> = [
      { key: "workOrders", enabled: canReadProduction, path: "/production/work-orders?limit=100", preferredKeys: ["work_orders", "items"] },
      { key: "materialShortages", enabled: canReadProduction, path: "/production/work-orders/material-shortage-radar?limit=100", preferredKeys: ["items", "requirements"] },
      { key: "maintenanceWorkOrders", enabled: canReadMaintenance, path: "/maintenance/work-orders?limit=100", preferredKeys: ["work_orders", "items"] },
      { key: "incidents", enabled: canReadIncidents, path: "/ehs/incidents?limit=100", preferredKeys: ["incidents", "items"] },
      { key: "permits", enabled: canReadPermits, path: "/ehs/permits?limit=100", preferredKeys: ["permits", "items"] },
      { key: "inspections", enabled: canReadQuality, path: "/quality/inspections?limit=100", preferredKeys: ["inspections", "items"] },
      { key: "utilityAlerts", enabled: canReadUtilities, path: "/utilities/threshold-alerts?limit=100", preferredKeys: ["alerts", "items"] },
      { key: "integrationCases", enabled: canReadIntegrations, path: "/integrations/reconciliation/cases?limit=100", preferredKeys: ["cases", "items"] },
      { key: "notifications", enabled: canReadNotifications, path: "/notifications/inbox?limit=200", preferredKeys: ["items", "notifications"] },
    ];

    void Promise.all(sources.map(async (source) => {
      if (!source.enabled) return [source.key, { status: "restricted", rows: [] }] as const;
      try {
        const response = await request(source.path);
        return [source.key, {
          status: "loaded",
          rows: normalizeCommandCenterRows(response, source.preferredKeys) as Row[],
        }] as const;
      } catch (error) {
        return [source.key, {
          status: "error",
          rows: [],
          error: errorMessage(error),
        }] as const;
      }
    })).then((results) => {
      if (!live) return;
      setResources(Object.fromEntries(results) as Resources);
      setLoadedRequestKey(requestKey);
      setRefreshedAt(Date.now());
    });

    return () => { live = false; };
  }, [
    connected,
    activeFactoryId,
    request,
    canReadProduction,
    canReadMaintenance,
    canReadIncidents,
    canReadPermits,
    canReadQuality,
    canReadUtilities,
    canReadIntegrations,
    canReadNotifications,
    refreshVersion,
    requestKey,
  ]);

  const loading = connected && loadedRequestKey !== requestKey;
  const resourcesForView = useMemo<Resources>(() => {
    if (!loading) return resources;
    return {
      workOrders: { status: canReadProduction ? "loading" : "restricted", rows: [] },
      materialShortages: { status: canReadProduction ? "loading" : "restricted", rows: [] },
      maintenanceWorkOrders: { status: canReadMaintenance ? "loading" : "restricted", rows: [] },
      incidents: { status: canReadIncidents ? "loading" : "restricted", rows: [] },
      permits: { status: canReadPermits ? "loading" : "restricted", rows: [] },
      inspections: { status: canReadQuality ? "loading" : "restricted", rows: [] },
      utilityAlerts: { status: canReadUtilities ? "loading" : "restricted", rows: [] },
      integrationCases: { status: canReadIntegrations ? "loading" : "restricted", rows: [] },
      notifications: { status: canReadNotifications ? "loading" : "restricted", rows: [] },
    };
  }, [
    loading,
    resources,
    canReadProduction,
    canReadMaintenance,
    canReadIncidents,
    canReadPermits,
    canReadQuality,
    canReadUtilities,
    canReadIntegrations,
    canReadNotifications,
  ]);

  const input = useMemo(() => ({
    workOrders: resourcesForView.workOrders.rows,
    materialShortages: resourcesForView.materialShortages.rows,
    maintenanceWorkOrders: resourcesForView.maintenanceWorkOrders.rows,
    incidents: resourcesForView.incidents.rows,
    permits: resourcesForView.permits.rows,
    inspections: resourcesForView.inspections.rows,
    utilityAlerts: resourcesForView.utilityAlerts.rows,
    integrationCases: resourcesForView.integrationCases.rows,
    notifications: resourcesForView.notifications.rows,
  }), [resourcesForView]);

  const summary = useMemo(
    () => summarizeFactoryCommandCenter(input, refreshedAt ?? 0),
    [input, refreshedAt],
  );
  const attention = useMemo(
    () => buildFactoryCommandCenterAttention(input, { now: refreshedAt ?? 0, limit: 12 }),
    [input, refreshedAt],
  );

  const activeFactory = snapshot?.factories.find((factory) => factory.id === activeFactoryId);
  const hasAnyReadAccess = [
    canReadProduction,
    canReadMaintenance,
    canReadIncidents,
    canReadPermits,
    canReadQuality,
    canReadUtilities,
    canReadIntegrations,
    canReadNotifications,
  ].some(Boolean);
  const hasSourceError = Object.values(resourcesForView).some((source) => source.status === "error");
  const loadedSources = Object.values(resourcesForView).filter((source) => source.status === "loaded").length;

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto w-full max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        <header className="rounded-2xl bg-slate-950 px-5 py-6 text-white shadow-sm sm:px-7">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-blue-200">Factory operations · Live overview</p>
              <h1 className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">Operations Command Center</h1>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">
                A read-only, factory-scoped view of production, materials, safety, maintenance, quality, utilities and integration work queues.
              </p>
              {connected && snapshot && activeFactory ? (
                <p className="mt-3 text-xs text-slate-300">
                  {snapshot.tenant.name} <span className="mx-1 text-slate-500">·</span> {activeFactory.code} — {activeFactory.name}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => setRefreshVersion((current) => current + 1)}
              disabled={!connected || !hasAnyReadAccess || loading}
              className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-lg border border-white/25 px-4 text-xs font-semibold text-white hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading ? "Refreshing…" : "Refresh overview"}
            </button>
          </div>
        </header>

        {!connected ? (
          <Panel title="Connect a factory session" description="The command center does not use demo data. Connect an existing authenticated workspace session and select an active factory to load permitted records.">
            <Link href="/session" className="inline-flex min-h-10 items-center rounded-lg bg-slate-950 px-4 text-xs font-semibold text-white hover:bg-slate-800">
              Open session setup <span aria-hidden="true" className="ml-2">→</span>
            </Link>
          </Panel>
        ) : !hasAnyReadAccess ? (
          <Panel title="Read permissions required" description="No command-center source is available to the current role. Ask a tenant administrator to grant the relevant read permissions through the approved IAM workflow.">
            <p className="text-xs text-slate-500">The command center will not bypass module permissions or request records outside the active factory.</p>
          </Panel>
        ) : (
          <>
            <section aria-label="Operational metrics" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              <MetricCard label="Active production orders" value={countValue(summary.production.activeWorkOrders, resources.workOrders)} detail={resources.workOrders.status === "loaded" ? resources.workOrders.rows.length + " returned work orders · max 100" : sourceStatusLabel(resources.workOrders)} href="/production" />
              <MetricCard label="Past-due production" value={countValue(summary.production.overdueWorkOrders, resources.workOrders)} detail="Open work orders with a past due date in the returned sample" href="/production" />
              <MetricCard label="Material shortage lines" value={countValue(summary.materials.shortageLines, resources.materialShortages)} detail={resources.materialShortages.status === "loaded" ? resources.materialShortages.rows.length + " shortage requirements loaded" : sourceStatusLabel(resources.materialShortages)} href="/production" />
              <MetricCard label="Open EHS incidents" value={countValue(summary.safety.openIncidents, resources.incidents)} detail={resources.incidents.status === "loaded" ? summary.safety.criticalIncidents + " critical · " + resources.incidents.rows.length + " incidents loaded" : sourceStatusLabel(resources.incidents)} href="/ehs" />
              <MetricCard label="Permits awaiting approval" value={countValue(summary.safety.permitsAwaitingApproval, resources.permits)} detail="Pending independent permit decisions in the returned sample" href="/ehs" />
              <MetricCard label="Open maintenance orders" value={countValue(summary.maintenance.openWorkOrders, resources.maintenanceWorkOrders)} detail={resources.maintenanceWorkOrders.status === "loaded" ? summary.maintenance.urgentWorkOrders + " urgent · " + summary.maintenance.overdueWorkOrders + " overdue" : sourceStatusLabel(resources.maintenanceWorkOrders)} href="/maintenance" />
              <MetricCard label="Failed quality inspections" value={countValue(summary.quality.failedInspections, resources.inspections)} detail={resources.inspections.status === "loaded" ? summary.quality.inProgressInspections + " in progress · " + resources.inspections.rows.length + " inspections loaded" : sourceStatusLabel(resources.inspections)} href="/quality" />
              <MetricCard label="Open utility alerts" value={countValue(summary.utilities.openAlerts, resources.utilityAlerts)} detail={resources.utilityAlerts.status === "loaded" ? summary.utilities.criticalAlerts + " critical · OPEN / ACKNOWLEDGED" : sourceStatusLabel(resources.utilityAlerts)} href="/utilities" />
              <MetricCard label="Open integration cases" value={countValue(summary.integrations.openCases, resources.integrationCases)} detail={resources.integrationCases.status === "loaded" ? summary.integrations.errorCases + " error cases · " + resources.integrationCases.rows.length + " cases loaded" : sourceStatusLabel(resources.integrationCases)} href="/integrations" />
              <MetricCard label="Unread notifications" value={countValue(summary.notifications.unreadNotifications, resources.notifications)} detail={resources.notifications.status === "loaded" ? resources.notifications.rows.length + " inbox rows loaded" : sourceStatusLabel(resources.notifications)} href="/notifications" />
            </section>

            <Panel
              title="Needs attention"
              description="Only returned, permitted records are shown. Higher-severity records appear first; review and act in the owning module."
            >
              {loading ? (
                <Empty>Loading factory-scoped operational queues…</Empty>
              ) : attention.length === 0 ? (
                <Empty>No qualifying high-priority or action-required records were found in the loaded samples. This is not a declaration that the factory has no operational risk.</Empty>
              ) : (
                <ol className="divide-y divide-slate-100">
                  {attention.map((item) => <AttentionRow key={item.id} item={item} />)}
                </ol>
              )}
            </Panel>

            <Panel
              title="Source availability"
              description="Each source is requested only when its matching read permission is present. A failed source stays visible instead of being presented as zero."
            >
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {(Object.keys(RESOURCE_DETAILS) as ResourceKey[]).map((key) => {
                  const state = resourcesForView[key];
                  return (
                    <article key={key} className="rounded-xl border border-slate-200 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-slate-800">{RESOURCE_DETAILS[key].label}</p>
                        <span className={"rounded-full border px-2 py-1 text-[9px] font-bold uppercase tracking-wide " + sourceStatusClass(state)}>{sourceStatusLabel(state)}</span>
                      </div>
                      {state.status === "loaded" ? (
                        <p className="mt-2 text-[11px] text-slate-500">{state.rows.length.toLocaleString()} records returned (bounded request)</p>
                      ) : state.status === "error" ? (
                        <p className="mt-2 line-clamp-2 text-[11px] text-rose-700">{state.error || "Request failed."}</p>
                      ) : (
                        <p className="mt-2 text-[11px] text-slate-500">{state.status === "loading" ? "Request in progress" : "The current role does not have this read permission"}</p>
                      )}
                    </article>
                  );
                })}
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-[10px] text-slate-500">
                <span>{loadedSources} of {Object.keys(RESOURCE_DETAILS).length} sources loaded{hasSourceError ? " · Some sources are unavailable" : ""}</span>
                <span>{refreshedAt ? "Refreshed " + new Date(refreshedAt).toLocaleString() : "Not refreshed yet"}</span>
              </div>
            </Panel>

            <p className="text-[10px] leading-5 text-slate-500">
              Snapshot limits: production, shortage, maintenance, EHS, quality, utility and reconciliation lists are bounded to 100 rows per source; notifications are bounded to 200. Totals and attention items describe only records returned by these read APIs. Open each module for its full filters and record-level workflow. The command center does not create, approve, transition or resolve operational records.
            </p>
          </>
        )}
      </div>
    </main>
  );
}
