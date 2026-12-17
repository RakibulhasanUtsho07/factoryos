"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";

import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import {
  buildApprovalDecisionPayload,
  buildPolicyEvaluationPayload,
  buildPolicyListQuery,
  buildPolicyPayload,
  buildRiskClassPayload,
  filterPolicyRows,
  normalizePolicyRows,
  summarizePolicyWorkspace,
} from "@/lib/policy-approval-governance.mjs";

type Row = Record<string, unknown>;
type Tab = "RISK" | "POLICIES" | "APPROVALS" | "EVALUATOR";
type Notice = { tone: "success" | "error" | "warning"; message: string };
type DecisionDraft = { approvalId: string; decision: "APPROVE" | "REJECT"; reason: string };

const TABS: { id: Tab; label: string; description: string }[] = [
  { id: "RISK", label: "Risk classes", description: "Versioned risk classification and approval defaults" },
  { id: "POLICIES", label: "Policy versions", description: "Tenant policy rules, effects, conditions and effective windows" },
  { id: "APPROVALS", label: "Approval queue", description: "Pending human decisions with recorded rationale" },
  { id: "EVALUATOR", label: "Policy evaluator", description: "Deterministic policy evaluation with fail-closed outcomes" },
];

const INPUT = "min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-400";
const AREA = INPUT + " min-h-28";
const PRIMARY = "inline-flex min-h-9 items-center justify-center rounded-lg bg-slate-950 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY = "inline-flex min-h-9 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";
const DANGER = "inline-flex min-h-9 items-center justify-center rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50";

function object(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function list(value: unknown): Row[] {
  return normalizePolicyRows(value).filter((entry): entry is Row => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry));
}

function display(value: unknown, fallback = "—") {
  return value === null || value === undefined || value === "" ? fallback : String(value);
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "The policy governance request could not be completed.";
}

function dateTime(value: unknown) {
  if (!value) return "—";
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString();
}

function StatusPill({ value }: { value: unknown }) {
  const status = display(value, "UNKNOWN").toUpperCase();
  const tone = ["ACTIVE", "APPROVED", "ALLOWED"].includes(status)
    ? "bg-emerald-50 text-emerald-800"
    : ["DISABLED", "EXPIRED", "REJECTED", "DENIED", "CANCELLED"].includes(status)
      ? "bg-slate-100 text-slate-700"
      : ["PENDING", "APPROVAL_REQUIRED"].includes(status)
        ? "bg-amber-50 text-amber-900"
        : "bg-blue-50 text-blue-800";
  return <span className={"inline-flex rounded-full px-2.5 py-1 text-[10px] font-bold tracking-wide " + tone}>{status.replaceAll("_", " ")}</span>;
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 block text-xs font-semibold text-slate-700">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-[11px] leading-4 text-slate-500">{hint}</span> : null}
    </label>
  );
}

function Section({ title, subtitle, children, action }: { title: string; subtitle: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-5">
        <div><h2 className="text-sm font-bold text-slate-950">{title}</h2><p className="mt-1 text-xs leading-5 text-slate-500">{subtitle}</p></div>
        {action}
      </div>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  );
}

function Metric({ label, value, detail }: { label: string; value: number | string; detail: string }) {
  return (
    <article className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-bold tabular-nums text-slate-950">{typeof value === "number" ? value.toLocaleString() : value}</p>
      <p className="mt-1 text-[11px] leading-4 text-slate-500">{detail}</p>
    </article>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-xs text-slate-500">{children}</div>;
}

function Table({ headers, children }: { headers: string[]; children: ReactNode }) {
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

function JsonPreview({ value }: { value: unknown }) {
  return <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-950 p-3 text-[11px] leading-5 text-slate-100">{JSON.stringify(value ?? {}, null, 2)}</pre>;
}

export default function PolicyApprovalGovernanceWorkbenchPage() {
  const { status: sessionStatus, snapshot, hasPermission, request } = useFactoryOsSession();
  const permissions = {
    riskRead: hasPermission("risk_classes.read"),
    riskWrite: hasPermission("risk_classes.write"),
    policyRead: hasPermission("policies.read"),
    policyWrite: hasPermission("policies.write"),
    policyEvaluate: hasPermission("policies.evaluate"),
    approvalRead: hasPermission("approvals.read"),
    approvalDecide: hasPermission("approvals.decide"),
  };
  const canOpen = Object.values(permissions).some(Boolean);
  const tenantId = snapshot?.tenant?.id ?? "";
  const connected = sessionStatus === "connected" && Boolean(tenantId);

  const [tab, setTab] = useState<Tab>("RISK");
  const [riskClasses, setRiskClasses] = useState<Row[]>([]);
  const [policies, setPolicies] = useState<Row[]>([]);
  const [approvals, setApprovals] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadedTenantId, setLoadedTenantId] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [riskSearch, setRiskSearch] = useState("");
  const [policySearch, setPolicySearch] = useState("");
  const [approvalSearch, setApprovalSearch] = useState("");
  const [approvalStatus, setApprovalStatus] = useState("PENDING");
  const [riskDraft, setRiskDraft] = useState({
    code: "", name: "", description: "", default_approval_required: true,
    status: "ACTIVE", effective_from: "", effective_to: "",
  });
  const [policyDraft, setPolicyDraft] = useState({
    key: "", action: "", resource_type: "", effect: "DENY", risk_class_id: "",
    approval_required: false, conditions: "{}", approval_route: "{}", status: "ACTIVE",
    priority: "100", effective_from: "", effective_to: "", change_reason: "",
  });
  const [evaluationDraft, setEvaluationDraft] = useState({
    action: "", resource_type: "", attributes: "{}", effective_at: "",
  });
  const [evaluation, setEvaluation] = useState<Row | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [decisionDraft, setDecisionDraft] = useState<DecisionDraft | null>(null);

  const summary = useMemo(() => summarizePolicyWorkspace({ riskClasses, policies, approvals }), [riskClasses, policies, approvals]);
  const visibleRiskClasses = useMemo(() => filterPolicyRows(riskClasses, riskSearch), [riskClasses, riskSearch]);
  const visiblePolicies = useMemo(() => filterPolicyRows(policies, policySearch), [policies, policySearch]);
  const visibleApprovals = useMemo(() => filterPolicyRows(
    approvals.filter((row) => !approvalStatus || String(row.status ?? "").toUpperCase() === approvalStatus),
    approvalSearch,
  ), [approvals, approvalStatus, approvalSearch]);
  const activeRiskClasses = useMemo(
    () => riskClasses.filter((row) => String(row.status ?? "").toUpperCase() === "ACTIVE"),
    [riskClasses],
  );

  const load = useCallback(async () => {
    if (!connected || !canOpen) {
      setRiskClasses([]);
      setPolicies([]);
      setApprovals([]);
      setLoadedTenantId("");
      return;
    }
    setLoading(true);
    setNotice(null);
    const errors: string[] = [];
    const jobs: Promise<void>[] = [];
    const run = (name: string, allowed: boolean, path: string, setter: (rows: Row[]) => void) => {
      if (!allowed) {
        setter([]);
        return;
      }
      jobs.push(
        request(path)
          .then((value: unknown) => setter(list(value)))
          .catch((error: unknown) => {
            setter([]);
            errors.push(name + ": " + messageOf(error));
          }),
      );
    };
    run("Risk classes", permissions.riskRead, "/admin/v1/risk-classes" + buildPolicyListQuery({}, "risk-classes"), setRiskClasses);
    run("Policies", permissions.policyRead, "/admin/v1/policies" + buildPolicyListQuery({}, "policies"), setPolicies);
    run("Approvals", permissions.approvalRead, "/admin/v1/approvals" + buildPolicyListQuery({}, "approvals"), setApprovals);
    await Promise.all(jobs);
    setLoadedTenantId(tenantId);
    if (errors.length) setNotice({ tone: "warning", message: errors.join(" · ") });
    setLoading(false);
  }, [
    connected, canOpen, tenantId, request,
    permissions.riskRead, permissions.policyRead, permissions.approvalRead,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function perform(action: () => Promise<unknown>, successMessage: string) {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      setNotice({ tone: "success", message: successMessage });
      await load();
      return true;
    } catch (error) {
      setNotice({ tone: "error", message: messageOf(error) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function createRiskClass(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!permissions.riskWrite) {
      setNotice({ tone: "error", message: "Missing risk_classes.write permission." });
      return;
    }
    let body: Row;
    try { body = buildRiskClassPayload(riskDraft) as Row; }
    catch (error) { setNotice({ tone: "error", message: messageOf(error) }); return; }
    const result = await perform(
      () => request("/admin/v1/risk-classes", { method: "POST", body }),
      "A new immutable risk-class version was created.",
    );
    if (result) setRiskDraft({ code: "", name: "", description: "", default_approval_required: true, status: "ACTIVE", effective_from: "", effective_to: "" });
  }

  async function createPolicy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!permissions.policyWrite) {
      setNotice({ tone: "error", message: "Missing policies.write permission." });
      return;
    }
    let body: Row;
    try { body = buildPolicyPayload(policyDraft) as Row; }
    catch (error) { setNotice({ tone: "error", message: messageOf(error) }); return; }
    const result = await perform(
      () => request("/admin/v1/policies", { method: "POST", body }),
      "A new immutable policy version was created.",
    );
    if (result) setPolicyDraft({
      key: "", action: "", resource_type: "", effect: "DENY", risk_class_id: "",
      approval_required: false, conditions: "{}", approval_route: "{}", status: "ACTIVE",
      priority: "100", effective_from: "", effective_to: "", change_reason: "",
    });
  }

  async function evaluatePolicy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!permissions.policyEvaluate) {
      setNotice({ tone: "error", message: "Missing policies.evaluate permission." });
      return;
    }
    let body: Row;
    try { body = buildPolicyEvaluationPayload(evaluationDraft) as Row; }
    catch (error) { setNotice({ tone: "error", message: messageOf(error) }); return; }
    setEvaluating(true);
    setEvaluation(null);
    setNotice(null);
    try {
      const result = object(await request("/admin/v1/policies/evaluate", { method: "POST", body }));
      setEvaluation(result);
    } catch (error) {
      setNotice({ tone: "error", message: messageOf(error) });
    } finally {
      setEvaluating(false);
    }
  }

  function startDecision(row: Row, decision: "APPROVE" | "REJECT") {
    setDecisionDraft({ approvalId: String(row.id ?? ""), decision, reason: "" });
    setNotice(null);
  }

  async function submitDecision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!decisionDraft || !permissions.approvalDecide) {
      setNotice({ tone: "error", message: "Select a pending approval and verify approvals.decide permission." });
      return;
    }
    let body: Row;
    try { body = buildApprovalDecisionPayload(decisionDraft) as Row; }
    catch (error) { setNotice({ tone: "error", message: messageOf(error) }); return; }
    const selected = approvals.find((row) => String(row.id ?? "") === decisionDraft.approvalId);
    if (!selected || String(selected.status ?? "").toUpperCase() !== "PENDING") {
      setNotice({ tone: "error", message: "Only a currently pending approval can be decided." });
      return;
    }
    const result = await perform(
      () => request("/admin/v1/approvals/" + encodeURIComponent(decisionDraft.approvalId) + "/decide", { method: "POST", body }),
      "Approval decision saved and audit-recorded by the API.",
    );
    if (result) setDecisionDraft(null);
  }

  function updateRisk(key: string, value: string | boolean) {
    setRiskDraft((current) => ({ ...current, [key]: value }));
  }

  function updatePolicy(key: string, value: string | boolean) {
    setPolicyDraft((current) => ({ ...current, [key]: value }));
  }

  function updateEvaluation(key: string, value: string) {
    setEvaluationDraft((current) => ({ ...current, [key]: value }));
  }

  if (sessionStatus !== "connected" || !snapshot?.tenant?.id) {
    return (
      <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <Section title="Policy & approval governance" subtitle="Connect an authenticated FactoryOS session to review tenant policy, risk and approval controls.">
          <Empty>Connect from the workspace header first. Policy and approval records are tenant-scoped; no factory selection is required by these API endpoints.</Empty>
        </Section>
      </main>
    );
  }

  if (!canOpen) {
    return (
      <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <Section title="Policy & approval governance" subtitle="The authenticated session does not expose a policy governance permission.">
          <Empty>Access requires at least one of risk_classes.read, risk_classes.write, policies.read, policies.write, policies.evaluate, approvals.read or approvals.decide.</Empty>
        </Section>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 bg-gradient-to-r from-slate-950 via-slate-900 to-slate-800 px-5 py-6 text-white sm:px-7">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-300">FactoryOS · Tenant controls</p>
              <h1 className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">Policy & approval governance</h1>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">Versioned risk classes and policy rules, governed human approvals, and a deterministic evaluator that defaults to denial when no safe policy decision is available.</p>
            </div>
            <div className="rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-right">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">Tenant scope</p>
              <p className="mt-1 text-sm font-bold">{display(snapshot.tenant.name, snapshot.tenant.slug)}</p>
              <p className="text-[10px] text-slate-300">{display(snapshot.tenant.slug)}</p>
            </div>
          </div>
        </div>
        <div className="grid gap-3 border-b border-slate-100 bg-slate-50/70 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Metric label="Active risk classes" value={summary.activeRiskClasses} detail={summary.riskClassVersions + " version rows"} />
          <Metric label="Active policy keys" value={summary.activePolicies} detail={summary.policyKeys + " latest policy keys"} />
          <Metric label="Pending approvals" value={summary.pendingApprovals} detail="Awaiting a human decision" />
          <Metric label="Latest ALLOW / DENY" value={summary.allowPolicies + " / " + summary.denyPolicies} detail="Current version per policy key" />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <div>
            <p className="text-xs font-semibold text-slate-800">Tenant governance workspace</p>
            <p className="mt-0.5 text-[11px] text-slate-500">API authorization remains authoritative · records are versioned · decisions are audit-recorded</p>
          </div>
          <button type="button" className={SECONDARY} onClick={() => void load()} disabled={loading || busy}>
            {loading ? "Refreshing…" : "Refresh records"}
          </button>
        </div>
      </section>

      {notice ? (
        <div role="status" className={[
          "rounded-xl border px-4 py-3 text-xs leading-5",
          notice.tone === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-900"
            : notice.tone === "error" ? "border-rose-200 bg-rose-50 text-rose-900"
              : "border-amber-200 bg-amber-50 text-amber-950",
        ].join(" ")}>
          {notice.message}
        </div>
      ) : null}

      <nav aria-label="Policy governance sections" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            aria-pressed={tab === item.id}
            className={[
              "rounded-xl border p-3 text-left transition-colors",
              tab === item.id ? "border-slate-950 bg-slate-950 text-white" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
            ].join(" ")}
          >
            <span className="block text-xs font-bold">{item.label}</span>
            <span className={"mt-1 block text-[10px] leading-4 " + (tab === item.id ? "text-slate-300" : "text-slate-500")}>{item.description}</span>
          </button>
        ))}
      </nav>

      {loading && loadedTenantId !== tenantId ? <p className="text-xs text-slate-500">Loading tenant policy records…</p> : null}

      {tab === "RISK" ? (
        <div className="space-y-5">
          {permissions.riskWrite ? (
            <Section title="Register risk-class version" subtitle="Creating a record adds a new immutable version; existing versions are not overwritten.">
              <form onSubmit={createRiskClass} className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                <Field label="Risk code"><input className={INPUT} maxLength={20} value={riskDraft.code} onChange={(event) => updateRisk("code", event.target.value)} required /></Field>
                <Field label="Risk class name"><input className={INPUT} maxLength={150} value={riskDraft.name} onChange={(event) => updateRisk("name", event.target.value)} required /></Field>
                <Field label="Status"><select className={INPUT} value={riskDraft.status} onChange={(event) => updateRisk("status", event.target.value)}><option value="ACTIVE">ACTIVE</option><option value="DISABLED">DISABLED</option><option value="EXPIRED">EXPIRED</option></select></Field>
                <Field label="Effective from" hint="Leave empty to let the API use the current time."><input className={INPUT} type="datetime-local" value={riskDraft.effective_from} onChange={(event) => updateRisk("effective_from", event.target.value)} /></Field>
                <Field label="Effective to" hint="Optional; must be later than the start time."><input className={INPUT} type="datetime-local" value={riskDraft.effective_to} onChange={(event) => updateRisk("effective_to", event.target.value)} /></Field>
                <Field label="Default approval rule">
                  <select className={INPUT} value={String(riskDraft.default_approval_required)} onChange={(event) => updateRisk("default_approval_required", event.target.value === "true")}>
                    <option value="true">Human approval required</option><option value="false">No default approval</option>
                  </select>
                </Field>
                <div className="md:col-span-2 xl:col-span-3">
                  <Field label="Description"><textarea className={AREA} rows={3} maxLength={2000} value={riskDraft.description} onChange={(event) => updateRisk("description", event.target.value)} /></Field>
                </div>
                <div className="flex items-center justify-between gap-3 md:col-span-2 xl:col-span-3">
                  <p className="text-[11px] text-slate-500">Risk classes become versioned inputs to ALLOW policy evaluation.</p>
                  <button className={PRIMARY} type="submit" disabled={busy}>Create risk-class version</button>
                </div>
              </form>
            </Section>
          ) : null}
          <Section title="Risk-class catalogue" subtitle="Tenant risk classifications, versions and default approval requirements" action={<span className="text-[11px] text-slate-500">{visibleRiskClasses.length} visible</span>}>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <input className={INPUT + " max-w-sm"} placeholder="Search code, name or description" value={riskSearch} onChange={(event) => setRiskSearch(event.target.value)} />
              {!permissions.riskRead ? <span className="text-[11px] text-amber-800">Missing risk_classes.read; catalogue is hidden.</span> : null}
            </div>
            {permissions.riskRead ? visibleRiskClasses.length ? (
              <Table headers={["Risk class", "Version", "Status", "Approval default", "Effective window", "Created"]}>
                {visibleRiskClasses.map((row) => (
                  <tr key={String(row.id)} className="align-top">
                    <td className="px-3 py-3"><p className="font-bold text-slate-900">{display(row.code)}</p><p className="mt-1 text-slate-500">{display(row.name)}</p>{row.description ? <p className="mt-1 max-w-sm text-[10px] text-slate-500">{display(row.description)}</p> : null}</td>
                    <td className="px-3 py-3 font-mono text-slate-700">v{display(row.version)}</td>
                    <td className="px-3 py-3"><StatusPill value={row.status} /></td>
                    <td className="px-3 py-3">{row.defaultApprovalRequired === true ? "Required" : "Not required"}</td>
                    <td className="px-3 py-3 text-slate-600">{dateTime(row.effectiveFrom)}<p className="mt-1 text-[10px]">to {dateTime(row.effectiveTo)}</p></td>
                    <td className="px-3 py-3 text-slate-500">{dateTime(row.createdAt)}</td>
                  </tr>
                ))}
              </Table>
            ) : <Empty>{loading ? "Loading risk classes…" : "No risk classes match the current search."}</Empty> : <Empty>This session cannot read the risk-class catalogue.</Empty>}
          </Section>
        </div>
      ) : null}

      {tab === "POLICIES" ? (
        <div className="space-y-5">
          {permissions.policyWrite ? (
            <Section title="Create policy version" subtitle="Policy versions are immutable. Runtime evaluation is fail-closed: a missing match or an ALLOW rule without an active risk class is denied.">
              <form onSubmit={createPolicy} className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                <Field label="Policy key"><input className={INPUT} maxLength={200} value={policyDraft.key} onChange={(event) => updatePolicy("key", event.target.value)} placeholder="purchase.release" required /></Field>
                <Field label="Action"><input className={INPUT} maxLength={200} value={policyDraft.action} onChange={(event) => updatePolicy("action", event.target.value)} placeholder="PURCHASE_RELEASE" required /></Field>
                <Field label="Resource type" hint="Optional exact resource discriminator."><input className={INPUT} maxLength={150} value={policyDraft.resource_type} onChange={(event) => updatePolicy("resource_type", event.target.value)} placeholder="PURCHASE_ORDER" /></Field>
                <Field label="Effect"><select className={INPUT} value={policyDraft.effect} onChange={(event) => updatePolicy("effect", event.target.value)}><option value="DENY">DENY · safe default</option><option value="ALLOW">ALLOW · requires risk class</option></select></Field>
                <Field label="Risk class" hint={policyDraft.effect === "ALLOW" ? "Choose an active risk class for an ALLOW policy." : "Optional for DENY policies."}>
                  <select className={INPUT} value={policyDraft.risk_class_id} onChange={(event) => updatePolicy("risk_class_id", event.target.value)}>
                    <option value="">No risk class</option>
                    {activeRiskClasses.map((row) => <option key={String(row.id)} value={String(row.id)}>{display(row.code)} · {display(row.name)} · v{display(row.version)}</option>)}
                  </select>
                </Field>
                <Field label="Policy status"><select className={INPUT} value={policyDraft.status} onChange={(event) => updatePolicy("status", event.target.value)}><option value="ACTIVE">ACTIVE</option><option value="DISABLED">DISABLED</option><option value="EXPIRED">EXPIRED</option></select></Field>
                <Field label="Priority" hint="Higher priority rules are evaluated first."><input className={INPUT} type="number" min="0" max="2147483647" step="1" value={policyDraft.priority} onChange={(event) => updatePolicy("priority", event.target.value)} required /></Field>
                <Field label="Approval required"><select className={INPUT} value={String(policyDraft.approval_required)} onChange={(event) => updatePolicy("approval_required", event.target.value === "true")}><option value="false">No</option><option value="true">Yes</option></select></Field>
                <Field label="Effective from"><input className={INPUT} type="datetime-local" value={policyDraft.effective_from} onChange={(event) => updatePolicy("effective_from", event.target.value)} /></Field>
                <Field label="Effective to"><input className={INPUT} type="datetime-local" value={policyDraft.effective_to} onChange={(event) => updatePolicy("effective_to", event.target.value)} /></Field>
                <Field label="Change reason"><input className={INPUT} maxLength={2000} value={policyDraft.change_reason} onChange={(event) => updatePolicy("change_reason", event.target.value)} /></Field>
                <Field label="Conditions JSON" hint="A JSON object; values are matched as a required subset of evaluation attributes."><textarea className={AREA} rows={4} value={policyDraft.conditions} onChange={(event) => updatePolicy("conditions", event.target.value)} spellCheck={false} /></Field>
                <Field label="Approval route JSON" hint="Optional routing metadata stored with this policy version."><textarea className={AREA} rows={4} value={policyDraft.approval_route} onChange={(event) => updatePolicy("approval_route", event.target.value)} spellCheck={false} /></Field>
                <div className="flex flex-col justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 md:col-span-2 xl:col-span-3 sm:flex-row sm:items-center">
                  <p className="text-[11px] leading-5 text-amber-950">An ALLOW policy is not effective without an active risk classification. Approval defaults on the risk class and policy are combined by the API.</p>
                  <button className={PRIMARY} type="submit" disabled={busy}>Create policy version</button>
                </div>
              </form>
            </Section>
          ) : null}
          <Section title="Policy catalogue" subtitle="Version history, rule effect, risk classification and effective dates">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <input className={INPUT + " max-w-sm"} placeholder="Search key, action or resource" value={policySearch} onChange={(event) => setPolicySearch(event.target.value)} />
              <span className="text-[11px] text-slate-500">{visiblePolicies.length} visible</span>
            </div>
            {permissions.policyRead ? visiblePolicies.length ? (
              <Table headers={["Policy", "Version", "Action / resource", "Effect", "Risk / approval", "Priority", "Status", "Effective window"]}>
                {visiblePolicies.map((row) => {
                  const risk = object(row.riskClass);
                  return (
                    <tr key={String(row.id)} className="align-top">
                      <td className="px-3 py-3"><p className="font-bold text-slate-900">{display(row.key)}</p><p className="mt-1 font-mono text-[10px] text-slate-500">{display(row.id).slice(0, 12)}</p></td>
                      <td className="px-3 py-3 font-mono">v{display(row.version)}</td>
                      <td className="px-3 py-3"><p className="font-semibold text-slate-800">{display(row.action)}</p><p className="mt-1 text-[10px] text-slate-500">{display(row.resourceType)}</p></td>
                      <td className="px-3 py-3"><StatusPill value={row.effect} /></td>
                      <td className="px-3 py-3"><p>{display(risk.code, display(row.riskClassCode))}</p><p className="mt-1 text-[10px] text-slate-500">{row.approvalRequired === true || risk.defaultApprovalRequired === true ? "Approval required" : "No default approval"}</p></td>
                      <td className="px-3 py-3 tabular-nums">{display(row.priority)}</td>
                      <td className="px-3 py-3"><StatusPill value={row.status} /></td>
                      <td className="px-3 py-3 text-slate-600">{dateTime(row.effectiveFrom)}<p className="mt-1 text-[10px]">to {dateTime(row.effectiveTo)}</p></td>
                    </tr>
                  );
                })}
              </Table>
            ) : <Empty>{loading ? "Loading policies…" : "No policy versions match the current search."}</Empty> : <Empty>This session cannot read policy versions.</Empty>}
          </Section>
        </div>
      ) : null}

      {tab === "APPROVALS" ? (
        <div className="space-y-5">
          <Section title="Approval queue" subtitle="Only PENDING, non-expired approvals can be decided. The API verifies the current state at decision time.">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <select className={INPUT + " max-w-48"} value={approvalStatus} onChange={(event) => setApprovalStatus(event.target.value)}>
                <option value="PENDING">PENDING</option><option value="APPROVED">APPROVED</option><option value="REJECTED">REJECTED</option><option value="CANCELLED">CANCELLED</option><option value="EXPIRED">EXPIRED</option><option value="">All statuses</option>
              </select>
              <input className={INPUT + " max-w-sm"} placeholder="Search action, resource or decision reason" value={approvalSearch} onChange={(event) => setApprovalSearch(event.target.value)} />
              <span className="text-[11px] text-slate-500">{visibleApprovals.length} visible</span>
            </div>
            {permissions.approvalRead ? visibleApprovals.length ? (
              <Table headers={["Requested", "Action / resource", "Requested by", "Status", "Expires", "Decision"]}>
                {visibleApprovals.map((row) => (
                  <tr key={String(row.id)} className="align-top">
                    <td className="px-3 py-3 text-slate-600">{dateTime(row.requestedAt)}</td>
                    <td className="px-3 py-3"><p className="font-semibold text-slate-900">{display(row.action)}</p><p className="mt-1 text-[10px] text-slate-500">{display(row.resourceType)} · {display(row.resourceId)}</p><p className="mt-1 font-mono text-[10px] text-slate-400">{display(row.id).slice(0, 12)}</p></td>
                    <td className="px-3 py-3 font-mono text-[10px] text-slate-600">{display(row.requestedBy).slice(0, 12)}</td>
                    <td className="px-3 py-3"><StatusPill value={row.status} /></td>
                    <td className="px-3 py-3 text-slate-600">{dateTime(row.expiresAt)}</td>
                    <td className="px-3 py-3">
                      {String(row.status).toUpperCase() === "PENDING" && permissions.approvalDecide ? (
                        <div className="flex flex-wrap gap-1.5">
                          <button type="button" className={PRIMARY} onClick={() => startDecision(row, "APPROVE")} disabled={busy}>Approve</button>
                          <button type="button" className={DANGER} onClick={() => startDecision(row, "REJECT")} disabled={busy}>Reject</button>
                        </div>
                      ) : <span className="text-[10px] text-slate-500">{display(row.decisionReason, "No decision")}</span>}
                    </td>
                  </tr>
                ))}
              </Table>
            ) : <Empty>{loading ? "Loading approvals…" : "No approvals match this status and search."}</Empty> : <Empty>This session cannot read the approval queue.</Empty>}
          </Section>
          {decisionDraft ? (
            <Section title={decisionDraft.decision === "APPROVE" ? "Confirm approval" : "Reject approval"} subtitle="This decision is irreversible through the current API contract and will be audit-recorded.">
              <form onSubmit={submitDecision} className="space-y-3">
                <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
                  <p><span className="font-semibold">Approval:</span> <span className="font-mono">{decisionDraft.approvalId}</span></p>
                  <p className="mt-1"><span className="font-semibold">Decision:</span> {decisionDraft.decision}</p>
                </div>
                <Field label={decisionDraft.decision === "REJECT" ? "Rejection reason (required)" : "Decision rationale (optional)"}>
                  <textarea className={AREA} rows={3} maxLength={2000} value={decisionDraft.reason} onChange={(event) => setDecisionDraft((current) => current ? { ...current, reason: event.target.value } : current)} required={decisionDraft.decision === "REJECT"} />
                </Field>
                <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" className={SECONDARY} onClick={() => setDecisionDraft(null)} disabled={busy}>Cancel</button>
                  <button type="submit" className={decisionDraft.decision === "REJECT" ? DANGER : PRIMARY} disabled={busy || !permissions.approvalDecide}>{busy ? "Saving…" : "Confirm " + decisionDraft.decision.toLowerCase()}</button>
                </div>
              </form>
            </Section>
          ) : null}
        </div>
      ) : null}

      {tab === "EVALUATOR" ? (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <Section title="Evaluate action" subtitle="Submit an action, optional resource type and JSON attributes to the tenant policy evaluator.">
            {permissions.policyEvaluate ? (
              <form onSubmit={evaluatePolicy} className="space-y-3">
                <Field label="Action"><input className={INPUT} maxLength={200} value={evaluationDraft.action} onChange={(event) => updateEvaluation("action", event.target.value)} placeholder="PURCHASE_RELEASE" required /></Field>
                <Field label="Resource type"><input className={INPUT} maxLength={150} value={evaluationDraft.resource_type} onChange={(event) => updateEvaluation("resource_type", event.target.value)} placeholder="PURCHASE_ORDER" /></Field>
                <Field label="Attributes JSON" hint="Must be a JSON object. Policy conditions are matched as a required subset."><textarea className={AREA} rows={7} value={evaluationDraft.attributes} onChange={(event) => updateEvaluation("attributes", event.target.value)} spellCheck={false} /></Field>
                <Field label="Evaluate at" hint="Optional timestamp; leave empty to use the API's current time."><input className={INPUT} type="datetime-local" value={evaluationDraft.effective_at} onChange={(event) => updateEvaluation("effective_at", event.target.value)} /></Field>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <p className="max-w-xl text-[11px] leading-5 text-amber-950">Evaluation is read-only. A missing match, missing active risk class or evaluation failure returns DENIED with safeDefault enabled.</p>
                  <button className={PRIMARY} type="submit" disabled={evaluating}>{evaluating ? "Evaluating…" : "Evaluate policy"}</button>
                </div>
              </form>
            ) : <Empty>Missing policies.evaluate permission.</Empty>}
          </Section>
          <Section title="Evaluation result" subtitle="The returned outcome is authoritative for this evaluation request; no local rule simulation is performed.">
            {evaluation ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
                  <div><p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Outcome</p><p className="mt-2 text-xl font-bold text-slate-950">{display(evaluation.outcome)}</p></div>
                  <StatusPill value={evaluation.outcome} />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Metric label="Safe default" value={evaluation.safeDefault === true ? "YES" : "NO"} detail="Fail-closed fallback indicator" />
                  <Metric label="Approval required" value={object(evaluation.risk).approvalRequired === true ? "YES" : "NO"} detail="Combined policy and risk-class requirement" />
                </div>
                <div className="rounded-xl border border-slate-200 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Reason</p>
                  <p className="mt-1 text-sm font-semibold text-slate-900">{display(evaluation.reason)}</p>
                  <p className="mt-3 text-[10px] font-bold uppercase tracking-wider text-slate-500">Risk class</p>
                  <p className="mt-1 text-xs text-slate-700">{display(object(evaluation.risk).class, "None / not resolved")}</p>
                  <p className="mt-3 text-[10px] font-bold uppercase tracking-wider text-slate-500">Policy reference</p>
                  <p className="mt-1 break-all font-mono text-[10px] text-slate-700">{display(object(object(evaluation.risk).policyRef).id, "No matching policy")}</p>
                </div>
                {evaluation.policy ? <div><p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">Matched policy</p><JsonPreview value={evaluation.policy} /></div> : null}
              </div>
            ) : <Empty>{evaluating ? "Evaluating against the tenant policy service…" : "Submit an evaluation to see the API decision, matched policy and fail-closed reason."}</Empty>}
          </Section>
        </div>
      ) : null}

      <footer className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-[10px] leading-5 text-slate-500">
        Data scope: tenant-level policy and approval records. Client-side checks improve form quality only; backend permission guards, tenant scoping, immutable versioning, approval expiry and final decision rules remain authoritative.
        {loadedTenantId === tenantId ? <span className="ml-2">Last refresh completed for this tenant.</span> : null}
      </footer>
    </main>
  );
}
