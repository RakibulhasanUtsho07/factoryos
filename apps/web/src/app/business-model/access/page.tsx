"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";

import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import type { CbbAccessTargetOption } from "@/lib/cbb-access-profile-workbench.mjs";
import {
  buildCbbAccessGrantPayload,
  normalizeCbbAccessTargetRows,
  cbbAccessLevels,
  cbbAccessRowKey,
  cbbAccessTargetTypes,
  filterCbbAccessRows,
  normalizeCbbAccessRows,
  normalizeCbbRoleRows,
  summarizeCbbAccessRows,
} from "@/lib/cbb-access-profile-workbench.mjs";

type Row = Record<string, unknown>;
type AccessData = {
  factoryId: string;
  accessRows: Row[] | null;
  roles: Row[];
  targets: CbbAccessTargetOption[];
  targetDirectoryAvailable: boolean;
  targetsTruncated: boolean;
  errors: string[];
};
type Notice = { tone: "success" | "error" | "warning"; message: string };

const TARGET_TYPES = cbbAccessTargetTypes();
const ACCESS_LEVELS = cbbAccessLevels();
const INPUT = "min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-400";
const PRIMARY = "inline-flex min-h-9 items-center justify-center rounded-lg bg-slate-950 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY = "inline-flex min-h-9 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";
const DANGER = "inline-flex min-h-9 items-center justify-center rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50";

function object(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function display(value: unknown, fallback = "—"): string {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

function shortId(value: unknown): string {
  return typeof value === "string" ? value.slice(0, 8).toUpperCase() : "Unknown target";
}

function dateTime(value: unknown): string {
  if (typeof value !== "string" || !value) return "Not recorded";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "The CBB access request could not be completed.";
}

function Panel({
  title,
  description,
  children,
  action,
}: {
  title: string;
  description: string;
  children: ReactNode;
  action?: ReactNode;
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

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 block text-xs font-semibold text-slate-700">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-[10px] leading-4 text-slate-500">{hint}</span> : null}
    </label>
  );
}

function Metric({ label, value, hint }: { label: string; value: string | number; hint: string }) {
  return (
    <article className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-bold tabular-nums text-slate-950">{value}</p>
      <p className="mt-1 text-[10px] leading-4 text-slate-500">{hint}</p>
    </article>
  );
}

function AccessPill({ value }: { value: unknown }) {
  const level = display(value, "UNKNOWN").toUpperCase();
  const tone = level === "OWNER"
    ? "border-violet-200 bg-violet-50 text-violet-800"
    : level === "EDIT"
      ? "border-blue-200 bg-blue-50 text-blue-800"
      : level === "READ"
        ? "border-slate-200 bg-slate-100 text-slate-700"
        : "border-amber-200 bg-amber-50 text-amber-900";
  return (
    <span className={"inline-flex rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide " + tone}>
      {level}
    </span>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-xs leading-5 text-slate-500">
      {children}
    </div>
  );
}

function targetName(row: Row, names: Map<string, string>): string {
  const id = display(row.target_id, "");
  return names.get(id) ?? (id ? "Target " + shortId(id) : "Unknown target");
}

export default function CbbAccessProfilesPage() {
  const {
    status: sessionStatus,
    snapshot,
    activeFactoryId,
    hasPermission,
    request,
  } = useFactoryOsSession();

  const connected = sessionStatus === "connected" && Boolean(snapshot) && Boolean(activeFactoryId);
  const canRead = hasPermission("ai.business.read");
  const canReview = hasPermission("ai.business.review");
  const canReadRoles = hasPermission("iam.roles.read");
  const [data, setData] = useState<AccessData | null>(null);
  const [loadedKey, setLoadedKey] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [levelFilter, setLevelFilter] = useState("");
  const [roleId, setRoleId] = useState("");
  const [targetType, setTargetType] = useState("ENTITY");
  const [targetId, setTargetId] = useState("");
  const [targetContextFactory, setTargetContextFactory] = useState("");
  const [fieldName, setFieldName] = useState("");
  const [accessLevel, setAccessLevel] = useState("READ");
  const [pendingRevoke, setPendingRevoke] = useState<Row | null>(null);

  const permissionKey = snapshot?.permissions.map((permission) => permission.code).sort().join(",") ?? "";
  const requestKey = connected ? [activeFactoryId, permissionKey, refreshVersion].join("|") : "";
  const loading = connected && canRead && loadedKey !== requestKey;
  const visibleData = data?.factoryId === activeFactoryId ? data : null;

  useEffect(() => {
    let live = true;
    if (!connected || !canRead) return () => { live = false; };

    const tasks: Array<Promise<unknown>> = [
      request("/v1/business-model/access"),
      request("/v1/business-model/access/targets"),
      canReadRoles
        ? request("/iam/roles")
        : Promise.resolve({ items: snapshot?.roles ?? [] }),
    ];

    void Promise.allSettled(tasks).then((results) => {
      if (!live) return;
      const errors: string[] = [];
      const valueAt = (index: number, label: string): unknown => {
        const result = results[index];
        if (result.status === "fulfilled") return result.value;
        errors.push(label + ": " + messageOf(result.reason));
        return null;
      };
      const accessValue = valueAt(0, "CBB access grants");
      const targetValue = valueAt(1, "CBB active target directory");
      let roleValue = valueAt(2, "Tenant role catalogue");
      if (results[2].status === "rejected") roleValue = { items: snapshot?.roles ?? [] };

      const next: AccessData = {
        factoryId: activeFactoryId,
        accessRows: results[0].status === "fulfilled" ? normalizeCbbAccessRows(accessValue) : null,
        roles: normalizeCbbRoleRows(roleValue),
        targets: results[1].status === "fulfilled" ? normalizeCbbAccessTargetRows(targetValue) : [],
        targetDirectoryAvailable: results[1].status === "fulfilled",
        targetsTruncated: object(targetValue).truncated === true,
        errors,
      };
      setData(next);
      setLoadedKey(requestKey);
    });

    return () => { live = false; };
  }, [connected, canRead, canReadRoles, activeFactoryId, permissionKey, request, requestKey, refreshVersion, snapshot]);

  const roles = useMemo(() => visibleData?.roles ?? [], [visibleData]);
  const roleSelection = roles.some((role) => String(role.id) === roleId)
    ? roleId
    : display(roles[0]?.id, "");
  const targetOptions = useMemo(() => (visibleData?.targets ?? []).filter((target) =>
    String(target.targetType).toUpperCase() === targetType,
  ), [targetType, visibleData]);
  const effectiveTargetId = targetContextFactory === activeFactoryId ? targetId : "";
  const selectedTargetId = effectiveTargetId || targetOptions[0]?.id || "";

  const targetNames = useMemo(() => new Map(
    (visibleData?.targets ?? []).map((target) => [String(target.id), String(target.label)]),
  ), [visibleData]);

  const allRows = visibleData?.accessRows ?? [];
  const accessAvailable = Array.isArray(visibleData?.accessRows);
  const summary = useMemo(() => summarizeCbbAccessRows(allRows), [allRows]);
  const filtered = useMemo(() => filterCbbAccessRows(allRows, {
    query,
    roleId: roleFilter,
    targetType: typeFilter,
    accessLevel: levelFilter,
  }), [allRows, query, roleFilter, typeFilter, levelFilter]);

  async function refresh() {
    setLoadedKey("");
    setRefreshVersion((current) => current + 1);
  }

  async function submitGrant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canReview || !connected) return;
    setBusy(true);
    setNotice(null);
    try {
      const payload = buildCbbAccessGrantPayload({
        role_id: roleSelection,
        target_type: targetType,
        target_id: selectedTargetId,
        field_name: fieldName,
        access_level: accessLevel,
      });
      await request("/v1/business-model/access", { method: "POST", body: payload });
      setNotice({
        tone: "success",
        message: "Access grant saved. An existing grant with the same role, target and field scope is replaced by the new level.",
      });
      setFieldName("");
      setTargetId("");
      setTargetContextFactory(activeFactoryId);
      setRefreshVersion((current) => current + 1);
    } catch (error) {
      setNotice({ tone: "error", message: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  async function revokeGrant(row: Row) {
    if (!canReview || !connected) return;
    const id = display(row.id, "");
    if (!id) return;
    setBusy(true);
    setNotice(null);
    try {
      await request("/v1/business-model/access/" + encodeURIComponent(id), { method: "DELETE" });
      setNotice({ tone: "success", message: "The factory-scoped CBB access grant was revoked and its audit event recorded." });
      setPendingRevoke(null);
      setRefreshVersion((current) => current + 1);
    } catch (error) {
      setNotice({ tone: "error", message: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  const activeFactory = snapshot?.factories.find((factory) => factory.id === activeFactoryId);

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto w-full max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        <header className="rounded-2xl bg-slate-950 px-5 py-6 text-white shadow-sm sm:px-7">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-blue-200">CBB governance · Access profiles</p>
              <h1 className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">Business Profile Access Control</h1>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">
                Manage factory-scoped, role-based READ, EDIT and OWNER grants for business blueprint targets and individual fields.
              </p>
              {connected && activeFactory ? (
                <p className="mt-3 text-xs text-slate-300">{snapshot?.tenant.name} · {activeFactory.code} — {activeFactory.name}</p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/business-model" className="inline-flex min-h-9 items-center rounded-lg border border-white/25 px-3 text-xs font-semibold text-white hover:bg-white/10">
                Business Model
              </Link>
              {canReview ? (
                <Link href="/business-model/audit" className="inline-flex min-h-9 items-center rounded-lg border border-white/25 px-3 text-xs font-semibold text-white hover:bg-white/10">
                  Audit timeline
                </Link>
              ) : null}
              <button type="button" className="inline-flex min-h-9 items-center rounded-lg border border-white/25 px-3 text-xs font-semibold text-white hover:bg-white/10 disabled:opacity-50" onClick={() => void refresh()} disabled={!connected || loading}>
                Refresh
              </button>
            </div>
          </div>
        </header>

        {!connected ? (
          <Panel title="Connect a factory session" description="Connect an authenticated FactoryOS session and select an active factory to manage its CBB access profiles.">
            <Link href="/session" className={PRIMARY}>Open session setup →</Link>
          </Panel>
        ) : !canRead ? (
          <Panel title="Business model read permission required" description="The current role does not have ai.business.read. Ask a workspace administrator to grant access through the approved IAM workflow.">
            <p className="text-xs text-slate-500">The page does not bypass the authenticated tenant or active factory scope.</p>
          </Panel>
        ) : (
          <>
            {visibleData?.errors.length ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
                {visibleData.errors.join(" · ")}
              </div>
            ) : null}

            <section aria-label="CBB access summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Metric label="Active grants" value={loading ? "…" : accessAvailable ? summary.grants : "—"} hint="Records returned by the factory-scoped access API" />
              <Metric label="Roles represented" value={loading ? "…" : accessAvailable ? summary.roles : "—"} hint="Distinct tenant roles with at least one grant" />
              <Metric label="Protected targets" value={loading ? "…" : accessAvailable ? summary.targets : "—"} hint="Blueprint objects and fields covered by grants" />
              <Metric label="Field-level grants" value={loading ? "…" : accessAvailable ? summary.fieldScoped : "—"} hint="Grants scoped to a specific field name" />
            </section>

            <Panel
              title="Create or replace an access grant"
              description="A grant applies to the selected tenant role and active factory. Posting the same role, target and field scope replaces the existing level and writes a new backend audit/history event."
            >
              {!canReview ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
                  Read-only access. The current permission snapshot does not include ai.business.review.
                </div>
              ) : (
                <form onSubmit={(event) => void submitGrant(event)} className="space-y-4">
                  <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                    <Field label="Tenant role" hint={canReadRoles ? "Loaded from the tenant role catalogue." : "Only roles attached to the current session are available in this selector."}>
                      <select className={INPUT} value={roleSelection} onChange={(event) => setRoleId(event.target.value)} required disabled={busy || roles.length === 0}>
                        {roles.map((role) => (
                          <option key={String(role.id)} value={String(role.id)}>
                            {display(role.code, display(role.name, "Role"))} · {display(role.name, "Unnamed role")}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Target type">
                      <select className={INPUT} value={targetType} onChange={(event) => { setTargetType(event.target.value); setTargetId(""); setTargetContextFactory(activeFactoryId); }} disabled={busy}>
                        {TARGET_TYPES.map((type) => <option key={type} value={type}>{type.replaceAll("_", " ")}</option>)}
                      </select>
                    </Field>
                    <Field label="Access level">
                      <select className={INPUT} value={accessLevel} onChange={(event) => setAccessLevel(event.target.value)} disabled={busy}>
                        {ACCESS_LEVELS.map((level) => <option key={level} value={level}>{level}</option>)}
                      </select>
                    </Field>
                    <Field label="Field name (optional)" hint="Leave blank to apply to the whole target. Maximum 150 characters.">
                      <input className={INPUT} value={fieldName} onChange={(event) => setFieldName(event.target.value)} maxLength={150} placeholder="e.g. source_reference" disabled={busy} />
                    </Field>
                  </div>

                  {targetOptions.length ? (
                    <Field label="Choose a visible target" hint="Options come from the selected factory's ACL-filtered blueprint. The backend revalidates the target against the active blueprint version.">
                      <select className={INPUT} value={selectedTargetId} onChange={(event) => setTargetId(event.target.value)} disabled={busy}>
                        {targetOptions.map((target) => (
                          <option key={target.id} value={target.id}>
                            {target.label}{target.detail ? " · " + target.detail.replaceAll("_", " ") : ""}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ) : null}

                  <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
                    <Field label="Target UUID" hint="Choose from the ACL-filtered active blueprint directory or paste an exact UUID. The API revalidates every target before saving.">
                      <input className={INPUT + " font-mono text-xs"} value={selectedTargetId} onChange={(event) => { setTargetId(event.target.value); setTargetContextFactory(activeFactoryId); }} placeholder="00000000-0000-4000-8000-000000000000" disabled={busy} required />
                    </Field>
                    <button type="submit" className={PRIMARY} disabled={busy || !roles.length || !canReview}>
                      {busy ? "Saving…" : "Save access grant"}
                    </button>
                  </div>
                  {!roles.length ? <p className="text-xs text-rose-700">No tenant role options are available. The current session must have iam.roles.read or an assigned role snapshot to create a grant.</p> : null}
                  {visibleData && !visibleData.targetDirectoryAvailable ? <p className="text-xs text-amber-800">The target directory could not be loaded. You may enter an exact target UUID, but the backend will still validate it against the active blueprint.</p> : null}
                  {visibleData?.targetDirectoryAvailable && targetOptions.length === 0 ? <p className="text-xs text-amber-800">No VERIFIED or INFERRED targets of this type are visible in the active blueprint. Paste a UUID only when you have a verified reference from the owning workbench.</p> : null}
                  {visibleData?.targetsTruncated ? <p className="text-xs text-amber-800">The target directory is capped at 1,000 entries per target type. Older or additional targets may require their exact UUID from the owning workbench.</p> : null}
                </form>
              )}
            </Panel>

            {notice ? (
              <div className={"rounded-xl border p-3 text-xs leading-5 " + (notice.tone === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : notice.tone === "warning" ? "border-amber-200 bg-amber-50 text-amber-950" : "border-rose-200 bg-rose-50 text-rose-900")}>
                {notice.message}
              </div>
            ) : null}

            <Panel
              title="Factory access grants"
              description="Only grants for the active factory are returned. A target with no explicit ACL entries keeps its baseline IAM visibility; once grants exist, the backend applies role and field visibility rules."
              action={<span className="text-[10px] font-semibold text-slate-500">{filtered.length} of {allRows.length} shown</span>}
            >
              <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Field label="Search">
                  <input className={INPUT} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Role, target, field…" />
                </Field>
                <Field label="Role">
                  <select className={INPUT} value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)}>
                    <option value="">All roles</option>
                    {roles.map((role) => <option key={String(role.id)} value={String(role.id)}>{display(role.code, display(role.name))}</option>)}
                  </select>
                </Field>
                <Field label="Target type">
                  <select className={INPUT} value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>
                    <option value="">All target types</option>
                    {TARGET_TYPES.map((type) => <option key={type} value={type}>{type.replaceAll("_", " ")}</option>)}
                  </select>
                </Field>
                <Field label="Access level">
                  <select className={INPUT} value={levelFilter} onChange={(event) => setLevelFilter(event.target.value)}>
                    <option value="">All levels</option>
                    {ACCESS_LEVELS.map((level) => <option key={level} value={level}>{level}</option>)}
                  </select>
                </Field>
              </div>

              {pendingRevoke ? (
                <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4">
                  <p className="text-xs font-bold text-rose-950">Revoke this access grant?</p>
                  <p className="mt-1 text-[11px] leading-5 text-rose-900">
                    {display(pendingRevoke.role_code, display(pendingRevoke.role_name))} · {display(pendingRevoke.target_type)} · {display(pendingRevoke.field_name, "Whole target")} · {display(pendingRevoke.access_level)}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className={DANGER} disabled={busy} onClick={() => void revokeGrant(pendingRevoke)}>Confirm revoke</button>
                    <button type="button" className={SECONDARY} disabled={busy} onClick={() => setPendingRevoke(null)}>Cancel</button>
                  </div>
                </div>
              ) : null}

              {loading ? (
                <Empty>Loading factory access grants…</Empty>
              ) : !accessAvailable ? (
                <Empty>The access-grant endpoint did not return successfully. Check the source error above; no zero-grant state is inferred.</Empty>
              ) : filtered.length ? (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                    <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="whitespace-nowrap px-3 py-3 font-bold">Role</th>
                        <th className="whitespace-nowrap px-3 py-3 font-bold">Target</th>
                        <th className="whitespace-nowrap px-3 py-3 font-bold">Field scope</th>
                        <th className="whitespace-nowrap px-3 py-3 font-bold">Access</th>
                        <th className="whitespace-nowrap px-3 py-3 font-bold">Created</th>
                        {canReview ? <th className="px-3 py-3 font-bold">Action</th> : null}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {filtered.map((row) => (
                        <tr key={cbbAccessRowKey(row)}>
                          <td className="px-3 py-3">
                            <p className="whitespace-nowrap font-semibold text-slate-900">{display(row.role_name, display(row.role_code))}</p>
                            <p className="mt-0.5 text-[10px] text-slate-500">{display(row.role_code)}</p>
                          </td>
                          <td className="px-3 py-3">
                            <p className="whitespace-nowrap font-semibold text-slate-800">{display(row.target_type).replaceAll("_", " ")}</p>
                            <p className="mt-0.5 text-[10px] text-slate-500">{targetName(row, targetNames)} · {shortId(row.target_id)}</p>
                          </td>
                          <td className="px-3 py-3 text-[10px] text-slate-600">{display(row.field_name, "Entire target")}</td>
                          <td className="px-3 py-3"><AccessPill value={row.access_level} /></td>
                          <td className="whitespace-nowrap px-3 py-3 text-[10px] text-slate-500">{dateTime(row.created_at)}</td>
                          {canReview ? (
                            <td className="px-3 py-3">
                              <button type="button" className={SECONDARY} disabled={busy} onClick={() => setPendingRevoke(row)}>Revoke</button>
                            </td>
                          ) : null}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty>{allRows.length ? "No grants match the current filters." : "No explicit CBB access grants are recorded for this factory. Baseline IAM visibility remains in effect until a target receives explicit ACL entries."}</Empty>
              )}
            </Panel>

            <Panel title="Governance and safety notes" description="The backend remains authoritative for target validation, tenant membership, factory scope and audit history.">
              <ul className="space-y-2 text-xs leading-5 text-slate-600">
                <li>• Grants are factory-scoped and target-scoped. The API ignores caller-supplied tenant and factory IDs and uses the authenticated session context.</li>
                <li>• READ, EDIT and OWNER are the only supported access levels. Optional field-level grants can restrict named fields.</li>
                <li>• Posting an identical role/target/field scope replaces its previous grant. Revocation is explicit and separately audited.</li>
                <li>• ACL grant/revoke history is append-only in the backend and audit events are transactional. This page lists current grants; it does not invent a history endpoint.</li>
                <li>• The target directory covers BLUEPRINT, ENTITY, RELATION, PROCESS, PROCESS_STEP, RULE, TERM and EXCEPTION. It shows only VERIFIED/INFERRED objects after active-blueprint and target/field ACL filtering; open-conflict items are excluded.</li>
                <li>• The directory is bounded at 1,000 records per target type. When truncated or unavailable, an exact UUID may be entered manually, and the backend still validates its tenant, factory, target type and active blueprint version.</li>
                <li>• The Access audit timeline is available to reviewers and records grant/revoke events; choose the ACCESS category to isolate those events.</li>
              </ul>
            </Panel>
          </>
        )}
      </div>
    </main>
  );
}
