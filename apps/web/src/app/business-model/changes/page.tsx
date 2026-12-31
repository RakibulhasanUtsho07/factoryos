"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import {
  cbbChangeProposalStatuses,
  cbbEvidenceStates,
  cbbTargetTypes,
  createCbbGovernanceClient,
} from "@/lib/cbb-governance-workbench.mjs";
import type {
  CbbChangeProposalStatus,
  CbbEvidenceState,
  CbbTargetType,
} from "@/lib/cbb-governance-workbench.mjs";

type Row = Record<string, unknown>;
type Notice = { tone: "success" | "error"; message: string };
type Result = { key: string; items: Row[]; count: number; error: string };

const PAGE_SIZE = 50;
const FIELD = "min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100";
const PRIMARY = "inline-flex min-h-9 items-center justify-center rounded-lg bg-slate-950 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY = "inline-flex min-h-9 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";

function object(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function records(value: unknown): Row[] {
  return Array.isArray(value)
    ? value.filter((item): item is Row => item !== null && typeof item === "object" && !Array.isArray(item))
    : [];
}

function display(value: unknown, fallback = "—"): string {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

function dateTime(value: unknown): string {
  if (typeof value !== "string" || !value) return "Not recorded";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "The change proposal request could not be completed.";
}

function prettyPayload(value: unknown): string {
  try {
    const text = JSON.stringify(value ?? {}, null, 2);
    return text.length > 10000 ? text.slice(0, 10000) + "\n… payload display truncated" : text;
  } catch {
    return "{}";
  }
}

function statusClass(status: string): string {
  if (status === "APPROVED") return "border-emerald-200 bg-emerald-50 text-emerald-800";
  if (status === "REJECTED" || status === "CANCELLED") return "border-rose-200 bg-rose-50 text-rose-800";
  return "border-amber-200 bg-amber-50 text-amber-900";
}

export default function BusinessModelChangeProposalsPage() {
  const {
    status: sessionStatus,
    snapshot,
    activeFactoryId,
    request,
    hasPermission,
  } = useFactoryOsSession();

  const connected = sessionStatus === "connected" && snapshot !== null && Boolean(activeFactoryId);
  const canReview = connected && hasPermission("ai.business.review");
  const permissionKey = snapshot?.permissions.map((permission) => permission.code).sort().join(",") ?? "";

  const [statusFilter, setStatusFilter] = useState<CbbChangeProposalStatus | "">("PENDING");
  const [page, setPage] = useState(0);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busyKey, setBusyKey] = useState("");
  const [decisionReasons, setDecisionReasons] = useState<Record<string, string>>({});
  const [promotionAcknowledgements, setPromotionAcknowledgements] = useState<Record<string, boolean>>({});

  const [targetType, setTargetType] = useState<CbbTargetType>("ENTITY");
  const [targetId, setTargetId] = useState("");
  const [proposalType, setProposalType] = useState("UPDATE");
  const [proposedState, setProposedState] = useState<CbbEvidenceState | "">("PROPOSED");
  const [proposedPayloadText, setProposedPayloadText] = useState("{\n  \n}");
  const [proposalReason, setProposalReason] = useState("");

  const client = useMemo(() => createCbbGovernanceClient({ request }), [request]);
  const queryKey = [activeFactoryId, permissionKey, statusFilter, page, refreshVersion].join("|");
  const visibleResult = result?.key === queryKey ? result : null;

  useEffect(() => {
    if (!canReview) return () => undefined;
    let live = true;
    void client.listChangeProposals({
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
      ...(statusFilter ? { status: statusFilter } : {}),
    }).then((payload) => {
      if (!live) return;
      const data = object(payload);
      const items = records(data.items);
      setResult({
        key: queryKey,
        items,
        count: typeof data.count === "number" && Number.isFinite(data.count) ? data.count : items.length,
        error: "",
      });
    }).catch((error: unknown) => {
      if (live) setResult({
        key: queryKey,
        items: [],
        count: 0,
        error: errorText(error),
      });
    });
    return () => { live = false; };
  }, [canReview, client, page, queryKey, statusFilter]);

  async function submitProposal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    setBusyKey("create");
    try {
      let parsedPayload: unknown;
      try {
        parsedPayload = JSON.parse(proposedPayloadText);
      } catch {
        throw new Error("Proposed payload must be valid JSON.");
      }
      if (!parsedPayload || typeof parsedPayload !== "object" || Array.isArray(parsedPayload)) {
        throw new Error("Proposed payload must be a JSON object.");
      }
      await client.createChangeProposal({
        targetType,
        ...(targetId.trim() ? { targetId: targetId.trim() } : {}),
        proposalType,
        ...(proposedState ? { proposedState } : {}),
        proposedPayload: parsedPayload as Record<string, unknown>,
        ...(proposalReason.trim() ? { reason: proposalReason.trim() } : {}),
      });
      setProposalType("UPDATE");
      setTargetId("");
      setProposedState("PROPOSED");
      setProposedPayloadText("{\n  \n}");
      setProposalReason("");
      setStatusFilter("PENDING");
      setPage(0);
      setRefreshVersion((value) => value + 1);
      setNotice({ tone: "success", message: "Change proposal submitted. The backend recorded it in the pending review queue." });
    } catch (error) {
      setNotice({ tone: "error", message: errorText(error) });
    } finally {
      setBusyKey("");
    }
  }

  async function decideProposal(proposalId: string, decision: "approve" | "reject") {
    const reason = (decisionReasons[proposalId] ?? "").trim();
    if (decision === "reject" && !reason) {
      setNotice({ tone: "error", message: "A reason is required before rejecting a proposal." });
      return;
    }
    setNotice(null);
    setBusyKey(proposalId);
    try {
      if (decision === "approve") {
        await client.approveChangeProposal({
          proposalId,
          ...(reason ? { reason } : {}),
        });
      } else {
        await client.rejectChangeProposal({ proposalId, reason });
      }
      setNotice({
        tone: "success",
        message: decision === "approve" ? "Proposal approved by the backend." : "Proposal rejected by the backend.",
      });
      setRefreshVersion((value) => value + 1);
    } catch (error) {
      setNotice({ tone: "error", message: errorText(error) });
    } finally {
      setBusyKey("");
    }
  }


  async function promoteProposal(proposalId: string) {
    if (!promotionAcknowledgements[proposalId]) {
      setNotice({ tone: "error", message: "Acknowledge that promotion publishes a new immutable blueprint version before continuing." });
      return;
    }
    setNotice(null);
    setBusyKey(proposalId + ":promote");
    try {
      const result = object(await client.promoteChangeProposal({ proposalId }));
      const version = object(result.promotedVersion);
      const idempotent = result.idempotent === true;
      setNotice({
        tone: "success",
        message: idempotent
          ? "This proposal was already promoted. Existing version v" + display(version.version) + " was returned."
          : "Approved proposal promoted. A new immutable active blueprint version v" + display(version.version) + " was created.",
      });
      setPromotionAcknowledgements((current) => ({ ...current, [proposalId]: false }));
      setRefreshVersion((value) => value + 1);
    } catch (error) {
      setNotice({ tone: "error", message: errorText(error) });
    } finally {
      setBusyKey("");
    }
  }

  const nextPageAvailable = (visibleResult?.items.length ?? 0) === PAGE_SIZE;

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-8 text-slate-900 sm:px-6 lg:px-8">
      <header className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand-700">FactoryOS · AI / Business Model</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Business Change Proposals</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            Submit version-scoped blueprint change proposals and process pending decisions using the authenticated factory workspace.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/business-model" className={SECONDARY}>Back to Business Model</Link>
          <button type="button" className={SECONDARY} onClick={() => setRefreshVersion((value) => value + 1)} disabled={!canReview || Boolean(busyKey)}>
            Refresh
          </button>
        </div>
      </header>

      {!connected ? (
        <div role="alert" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Connect through the shared session page and select an active factory before using business change governance.
        </div>
      ) : null}

      {connected && !canReview ? (
        <div role="alert" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          The current permission snapshot does not grant <code>ai.business.review</code>. Ask a workspace administrator to assign the factory-scoped review permission.
        </div>
      ) : null}

      {canReview ? (
        <div className="space-y-5">
          {notice ? (
            <div role="status" className={"rounded-xl border p-4 text-sm " + (notice.tone === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-rose-200 bg-rose-50 text-rose-900")}>
              {notice.message}
            </div>
          ) : null}

          <section className="grid gap-5 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
            <article className="rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="border-b border-slate-100 px-5 py-4">
                <h2 className="text-sm font-bold text-slate-950">Submit a change proposal</h2>
                <p className="mt-1 text-xs leading-5 text-slate-500">
                  The active blueprint version and target existence are validated by the API. A null target ID is accepted for a proposed new object.
                </p>
              </div>
              <form className="space-y-4 p-5" onSubmit={submitProposal}>
                <label className="block text-xs font-semibold text-slate-700">
                  Target type
                  <select className={FIELD + " mt-1.5"} value={targetType} onChange={(event) => setTargetType(event.target.value as CbbTargetType)}>
                    {cbbTargetTypes.map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-700">
                  Target ID <span className="font-normal text-slate-500">(optional for new objects)</span>
                  <input className={FIELD + " mt-1.5 font-mono"} value={targetId} onChange={(event) => setTargetId(event.target.value)} maxLength={36} placeholder="Existing target UUID, or leave blank for a new object" />
                </label>
                <label className="block text-xs font-semibold text-slate-700">
                  Proposal type
                  <input className={FIELD + " mt-1.5"} value={proposalType} onChange={(event) => setProposalType(event.target.value)} required maxLength={100} placeholder="CREATE_ENTITY / UPDATE_PROCESS / RETIRE_TERM" />
                </label>
                <label className="block text-xs font-semibold text-slate-700">
                  Proposed evidence state
                  <select className={FIELD + " mt-1.5"} value={proposedState} onChange={(event) => setProposedState(event.target.value as CbbEvidenceState | "")}>
                    <option value="">No state change</option>
                    {cbbEvidenceStates.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-700">
                  Proposed payload (JSON object)
                  <textarea className={FIELD + " mt-1.5 min-h-36 font-mono text-xs"} value={proposedPayloadText} onChange={(event) => setProposedPayloadText(event.target.value)} spellCheck={false} required />
                </label>
                <label className="block text-xs font-semibold text-slate-700">
                  Business reason
                  <textarea className={FIELD + " mt-1.5 min-h-20"} value={proposalReason} onChange={(event) => setProposalReason(event.target.value)} maxLength={2000} placeholder="Explain the operational or governance reason for this proposal." />
                </label>
                <button type="submit" className={PRIMARY} disabled={busyKey === "create" || Boolean(busyKey)}>
                  {busyKey === "create" ? "Submitting…" : "Submit proposal"}
                </button>
              </form>
            </article>

            <article className="rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
                <div>
                  <h2 className="text-sm font-bold text-slate-950">Proposal review queue</h2>
                  <p className="mt-1 text-xs leading-5 text-slate-500">Backend-filtered proposals for the active tenant and factory.</p>
                </div>
                <label className="text-xs font-semibold text-slate-700">
                  Status
                  <select className="mt-1.5 block min-h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs" value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as CbbChangeProposalStatus | ""); setPage(0); }}>
                    <option value="">All statuses</option>
                    {cbbChangeProposalStatuses.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
              </div>
              <div className="space-y-3 p-5">
                {visibleResult?.error ? (
                  <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">{visibleResult.error}</div>
                ) : null}
                {!visibleResult ? <p className="py-8 text-center text-sm text-slate-500">Loading change proposals…</p> : null}
                {visibleResult && visibleResult.items.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center">
                    <p className="text-sm font-semibold text-slate-800">No proposals in this result</p>
                    <p className="mt-1 text-xs text-slate-500">Change filters or submit a new proposal to populate the queue.</p>
                  </div>
                ) : null}
                {visibleResult?.items.map((proposal, index) => {
                  const id = display(proposal.id, "");
                  const status = display(proposal.status, "UNKNOWN").toUpperCase();
                  const pending = status === "PENDING";
                  const sourceFeedbackErasedAt = display(proposal.sourceFeedbackErasedAt, "");
                  const reason = decisionReasons[id] ?? "";
                  return (
                    <article key={id || String(index)} className="rounded-xl border border-slate-200 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-950">{display(proposal.proposalType, "Untitled proposal")}</p>
                          <p className="mt-1 text-xs text-slate-500">
                            {display(proposal.targetType, "UNKNOWN").replaceAll("_", " ")}
                            {proposal.targetId ? " · " + display(proposal.targetId).slice(0, 8) + "…" : " · New object"}
                            {" · Requested "}{dateTime(proposal.requestedAt)}
                          </p>
                        </div>
                        <span className={"inline-flex rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase " + statusClass(status)}>{status}</span>
                      </div>
                      {proposal.reason ? <p className="mt-3 text-sm leading-5 text-slate-700">{display(proposal.reason)}</p> : null}
                      <details className="mt-3">
                        <summary className="cursor-pointer text-xs font-semibold text-slate-700">Proposed payload and version context</summary>
                        <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-slate-950 p-3 text-[11px] leading-5 text-slate-100">{prettyPayload(proposal.proposedPayload)}</pre>
                        <p className="mt-2 text-[10px] text-slate-500">Source version: {display(proposal.sourceVersionId, "Not recorded")} · Promoted version: {display(proposal.promotedVersionId, "Not promoted")}</p>
                        <p className="mt-1 break-all text-[10px] text-slate-500">Source feedback: {sourceFeedbackErasedAt ? "Erased after reviewed erasure" : display(proposal.sourceFeedbackId, "Not feedback-linked")} · Replaces proposal: {display(proposal.supersedesProposalId, "No predecessor (initial proposal)")}</p>
                      </details>
                      {sourceFeedbackErasedAt ? (
                        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                          Source feedback was erased under a reviewed tenant request on {dateTime(sourceFeedbackErasedAt)}. This unpromoted proposal cannot be approved or promoted; a reviewer may reject or cancel it to close the retained workflow record.
                        </p>
                      ) : null}
                      {proposal.decisionReason ? <p className="mt-2 text-xs text-slate-600">Decision note: {display(proposal.decisionReason)}</p> : null}
                      {status === "APPROVED" && proposal.promotedVersionId ? (
                        <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                          Promoted to immutable blueprint version {display(proposal.promotedVersionId).slice(0, 8)}… · {dateTime(proposal.promotedAt)}
                        </p>
                      ) : null}
                      {status === "APPROVED" && !proposal.promotedVersionId && sourceFeedbackErasedAt ? (
                        <p className="mt-3 text-xs font-semibold text-amber-800">Promotion disabled: originating feedback was erased.</p>
                      ) : null}
                      {status === "APPROVED" && !proposal.promotedVersionId && !sourceFeedbackErasedAt ? (
                        <div className="mt-4 border-t border-slate-100 pt-3">
                          <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={promotionAcknowledgements[id] === true}
                              onChange={(event) => setPromotionAcknowledgements((current) => ({ ...current, [id]: event.target.checked }))}
                            />
                            <span><strong>Confirm promotion:</strong> this action creates a new immutable active blueprint version from the approved proposal. It may advance the factory&apos;s current blueprint and remap graph objects and related evidence/ACL links. The API rejects stale source versions and replays already-completed promotions idempotently.</span>
                          </label>
                          <button
                            type="button"
                            className={PRIMARY}
                            onClick={() => void promoteProposal(id)}
                            disabled={!id || promotionAcknowledgements[id] !== true || Boolean(busyKey)}
                          >
                            {busyKey === id + ":promote" ? "Promoting…" : "Promote approved proposal"}
                          </button>
                        </div>
                      ) : null}
                      {pending ? (
                        <div className="mt-4 border-t border-slate-100 pt-3">
                          <label className="block text-xs font-semibold text-slate-700">
                            Decision reason <span className="font-normal text-slate-500">(required for rejection)</span>
                            <textarea className={FIELD + " mt-1.5 min-h-16"} value={reason} onChange={(event) => setDecisionReasons((current) => ({ ...current, [id]: event.target.value }))} maxLength={2000} />
                          </label>
                          <div className="mt-3 flex flex-wrap gap-2">
                            <button type="button" className={PRIMARY} onClick={() => void decideProposal(id, "approve")} disabled={!id || Boolean(busyKey) || Boolean(sourceFeedbackErasedAt)}>
                              {busyKey === id ? "Processing…" : "Approve proposal"}
                            </button>
                            <button type="button" className={SECONDARY} onClick={() => void decideProposal(id, "reject")} disabled={!id || Boolean(busyKey) || !reason.trim()}>
                              Reject proposal
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </article>
                  );
                })}
                {visibleResult ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                    <p className="text-xs text-slate-500">Page {page + 1} · {visibleResult.count} result(s) returned</p>
                    <div className="flex gap-2">
                      <button type="button" className={SECONDARY} onClick={() => setPage((value) => Math.max(0, value - 1))} disabled={page <= 0 || Boolean(busyKey)}>Previous</button>
                      <button type="button" className={SECONDARY} onClick={() => setPage((value) => value + 1)} disabled={!nextPageAvailable || Boolean(busyKey)}>Next</button>
                    </div>
                  </div>
                ) : null}
              </div>
            </article>
          </section>
        </div>
      ) : null}

      <footer className="mt-6 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-600">
        Every operation uses the authenticated session and selected factory. The API remains authoritative for tenant/factory scope, target existence, current blueprint version, immutable proposal history, decision permissions and state conflicts. This page does not directly mutate blueprint entities or bypass the proposal/approval workflow.
      </footer>
    </main>
  );
}
