"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";

import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import {
  cbbConflictStatuses,
  cbbImpactRelationTypes,
  cbbImpactSourceTypes,
  cbbImpactTargetTypes,
  cbbFeedbackSubjectTypes,
  createCbbGovernanceClient,
} from "@/lib/cbb-governance-workbench.mjs";
import type {
  CbbConflictStatus,
  CbbImpactRelationType,
  CbbImpactSourceType,
  CbbImpactTargetType,
  CbbFeedbackSubjectType,
} from "@/lib/cbb-governance-workbench.mjs";

type Row = Record<string, unknown>;
type Notice = { tone: "success" | "error" | "info"; message: string };
type Tab = "conflicts" | "staleness" | "terminology" | "impact" | "rollback" | "feedback";
type PageData = {
  key: string;
  conflicts: Row[];
  conflictTotal: number;
  staleness: Row[];
  stalenessPolicies: Row[];
  ownerInbox: Row[];
  canonicalTerms: Row[];
  aliases: Row[];
  versions: Row[];
  rollbackHistory: Row[];
  rollbackRequests: Row[];
  errors: string[];
};
type ConflictInput = { reason?: string; reference?: string; evidenceId?: string };
type HistoryState = { id: string; items: Row[]; error: string };
type StalenessHistoryState = { id: string; items: Row[]; error: string; hasMore: boolean };
type FeedbackHistoryState = { factoryId: string; items: Row[]; total: number; nextOffset: number; hasMore: boolean };
type FeedbackReviewInboxState = { factoryId: string; status: string; items: Row[]; total: number; nextOffset: number; hasMore: boolean };
type FeedbackReviewDraft = { status: string; reason: string; response: string };
type FeedbackProposalDraft = { proposalType: string; proposedState: string; payload: string; reason: string };
type FeedbackReviewHistoryState = { id: string; items: Row[]; error: string };

const PAGE_SIZE = 50;
const FIELD = "min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-400";
const PRIMARY = "inline-flex min-h-9 items-center justify-center rounded-lg bg-slate-950 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY = "inline-flex min-h-9 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";
const DANGER = "inline-flex min-h-9 items-center justify-center rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50";

function object(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}
function records(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter((item): item is Row => item !== null && typeof item === "object" && !Array.isArray(item)) : [];
}
function display(value: unknown, fallback = "—"): string {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}
function field(row: Row, camel: string, snake: string, fallback: unknown = undefined): unknown {
  return row[camel] ?? row[snake] ?? fallback;
}
function dateTime(value: unknown): string {
  if (typeof value !== "string" || !value) return "Not recorded";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "The governance operation could not be completed.";
}
function statusTone(value: string): string {
  const status = value.toUpperCase();
  if (["RESOLVED", "RECONFIRMED", "VERIFIED"].includes(status)) return "border-emerald-200 bg-emerald-50 text-emerald-800";
  if (["DISMISSED", "STALE", "MARKED_STALE"].includes(status)) return "border-rose-200 bg-rose-50 text-rose-800";
  return "border-amber-200 bg-amber-50 text-amber-900";
}
function Status({ value }: { value: unknown }) {
  const text = display(value, "UNKNOWN").toUpperCase();
  return <span className={"inline-flex rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase " + statusTone(text)}>{text}</span>;
}
function Panel({ title, description, children, action }: {
  title: string; description: string; children: ReactNode; action?: ReactNode;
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
function FieldLabel({ label, hint, children }: {
  label: string; hint?: string; children: ReactNode;
}) {
  return (
    <label className="block min-w-0 text-xs font-semibold text-slate-700">
      {label}
      <div className="mt-1.5">{children}</div>
      {hint ? <span className="mt-1 block text-[10px] leading-4 font-normal text-slate-500">{hint}</span> : null}
    </label>
  );
}
function JsonObjectInput({ value, onChange, disabled }: {
  value: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  return <textarea className={FIELD + " min-h-24 font-mono text-xs"} value={value} onChange={(event) => onChange(event.target.value)} spellCheck={false} disabled={disabled} />;
}

export default function BusinessModelGovernanceActionsPage() {
  const { status: sessionStatus, snapshot, activeFactoryId, request, hasPermission } = useFactoryOsSession();
  const connected = sessionStatus === "connected" && snapshot !== null && Boolean(activeFactoryId);
  const canRead = connected && hasPermission("ai.business.read");
  const canReview = connected && hasPermission("ai.business.review");
  const canFeedback = connected && hasPermission("ai.business.feedback");
  const permissionKey = snapshot?.permissions.map((permission) => permission.code).sort().join(",") ?? "";

  const [tab, setTab] = useState<Tab>("conflicts");
  const [conflictStatus, setConflictStatus] = useState<CbbConflictStatus>("OPEN");
  const [conflictPage, setConflictPage] = useState(0);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [data, setData] = useState<PageData | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState("");
  const [conflictInputs, setConflictInputs] = useState<Record<string, ConflictInput>>({});
  const [conflictHistory, setConflictHistory] = useState<HistoryState | null>(null);
  const [stalenessHistory, setStalenessHistory] = useState<StalenessHistoryState | null>(null);
  const [stalenessReasons, setStalenessReasons] = useState<Record<string, string>>({});
  const [policyDays, setPolicyDays] = useState<Record<string, string>>({});
  const [ownerReconfirmationReasons, setOwnerReconfirmationReasons] = useState<Record<string, string>>({});
  const [aliasReasons, setAliasReasons] = useState<Record<string, string>>({});

  const [scanThreshold, setScanThreshold] = useState("90");
  const [scanSummary, setScanSummary] = useState<Row | null>(null);
  const [alias, setAlias] = useState("");
  const [canonicalTerm, setCanonicalTerm] = useState("");
  const [languageCode, setLanguageCode] = useState("");
  const [sourceSystem, setSourceSystem] = useState("");
  const [aliasMetadata, setAliasMetadata] = useState("{}");
  const [lookupTerm, setLookupTerm] = useState("");
  const [lookupSource, setLookupSource] = useState("");
  const [lookupLanguage, setLookupLanguage] = useState("");
  const [lookupResult, setLookupResult] = useState<Row | null>(null);

  const [impactSourceType, setImpactSourceType] = useState<CbbImpactSourceType>("ENTITY");
  const [impactSourceId, setImpactSourceId] = useState("");
  const [impactedType, setImpactedType] = useState<CbbImpactTargetType>("ORDER");
  const [impactedRef, setImpactedRef] = useState("");
  const [impactRelation, setImpactRelation] = useState<CbbImpactRelationType>("DEPENDS_ON");
  const [impactDescription, setImpactDescription] = useState("");
  const [impactMetadata, setImpactMetadata] = useState("{}");
  const [traceType, setTraceType] = useState<CbbImpactSourceType>("ENTITY");
  const [traceId, setTraceId] = useState("");
  const [traceDepth, setTraceDepth] = useState("3");
  const [traceResult, setTraceResult] = useState<Row | null>(null);
  const [rollbackSourceVersion, setRollbackSourceVersion] = useState("");
  const [rollbackReason, setRollbackReason] = useState("");
  const [rollbackCorrelation, setRollbackCorrelation] = useState("");
  const [rollbackAcknowledged, setRollbackAcknowledged] = useState(false);
  const [rollbackApprovalReason, setRollbackApprovalReason] = useState("");
  const [feedbackSubjectType, setFeedbackSubjectType] = useState<CbbFeedbackSubjectType>("CONFLICT");
  const [feedbackSubjectId, setFeedbackSubjectId] = useState("");
  const [feedbackType, setFeedbackType] = useState("GOVERNANCE_FEEDBACK");
  const [feedbackPayload, setFeedbackPayload] = useState("{}");
  const [feedbackHistory, setFeedbackHistory] = useState<FeedbackHistoryState | null>(null);
  const [feedbackHistoryLoading, setFeedbackHistoryLoading] = useState(false);
  const [feedbackHistoryError, setFeedbackHistoryError] = useState("");
  const [feedbackReviewStatus, setFeedbackReviewStatus] = useState("OPEN");
  const [feedbackReviewInbox, setFeedbackReviewInbox] = useState<FeedbackReviewInboxState | null>(null);
  const [feedbackReviewLoading, setFeedbackReviewLoading] = useState(false);
  const [feedbackReviewError, setFeedbackReviewError] = useState("");
  const [feedbackReviewDrafts, setFeedbackReviewDrafts] = useState<Record<string, FeedbackReviewDraft>>({});
  const [feedbackProposalDrafts, setFeedbackProposalDrafts] = useState<Record<string, FeedbackProposalDraft>>({});
  const [feedbackProposalCancelDrafts, setFeedbackProposalCancelDrafts] = useState<Record<string, string>>({});
  const [feedbackReviewHistory, setFeedbackReviewHistory] = useState<FeedbackReviewHistoryState | null>(null);

  const client = useMemo(() => createCbbGovernanceClient({ request }), [request]);
  const queryKey = [activeFactoryId, permissionKey, conflictStatus, conflictPage, refreshVersion].join("|");
  const visibleData = data?.key === queryKey ? data : null;

  useEffect(() => {
    if (!canRead) return () => undefined;
    let live = true;
    void Promise.allSettled([
      client.listConflicts({ status: conflictStatus, limit: PAGE_SIZE, offset: conflictPage * PAGE_SIZE }),
      client.listStaleness(),
      client.listTerminology(),
      client.listVersions(),
      client.listRollbackHistory(),
      client.listRollbackRequests(),
      client.listStalenessPolicies(),
      canReview ? client.listStalenessOwnerInbox() : Promise.resolve([]),
    ]).then((results) => {
      if (!live) return;
      const errors: string[] = [];
      const conflictValue = results[0].status === "fulfilled" ? object(results[0].value) : {};
      const conflictItems = results[0].status === "fulfilled" ? records(conflictValue.items) : [];
      if (results[0].status === "rejected") errors.push(errorText(results[0].reason));
      const stalenessItems = results[1].status === "fulfilled" ? records(results[1].value) : [];
      if (results[1].status === "rejected") errors.push(errorText(results[1].reason));
      const terminologyValue = results[2].status === "fulfilled" ? object(results[2].value) : {};
      if (results[2].status === "rejected") errors.push(errorText(results[2].reason));
      const versionItems = results[3].status === "fulfilled" ? records(results[3].value) : [];
      if (results[3].status === "rejected") errors.push(errorText(results[3].reason));
      const rollbackItems = results[4].status === "fulfilled" ? records(results[4].value) : [];
      if (results[4].status === "rejected") errors.push(errorText(results[4].reason));
      const rollbackRequestItems = results[5].status === "fulfilled" ? records(results[5].value) : [];
      if (results[5].status === "rejected") errors.push(errorText(results[5].reason));
      const stalenessPolicies = results[6].status === "fulfilled" ? records(results[6].value) : [];
      if (results[6].status === "rejected") errors.push(errorText(results[6].reason));
      const ownerInbox = results[7].status === "fulfilled" ? records(results[7].value) : [];
      if (results[7].status === "rejected") errors.push(errorText(results[7].reason));
      setData({
        key: queryKey,
        conflicts: conflictItems,
        conflictTotal: typeof conflictValue.total === "number" ? conflictValue.total : conflictItems.length,
        staleness: stalenessItems,
        stalenessPolicies,
        ownerInbox,
        canonicalTerms: records(terminologyValue.canonicalTerms),
        aliases: records(terminologyValue.aliases),
        versions: versionItems,
        rollbackHistory: rollbackItems,
        rollbackRequests: rollbackRequestItems,
        errors,
      });
    });
    return () => { live = false; };
  }, [canRead, canReview, client, conflictPage, conflictStatus, queryKey]);

  async function runAction(key: string, action: () => Promise<unknown>, success: (result: unknown) => string) {
    setBusy(key);
    setNotice(null);
    try {
      const result = await action();
      setNotice({ tone: "success", message: success(result) });
      setRefreshVersion((value) => value + 1);
      return result;
    } catch (error) {
      setNotice({ tone: "error", message: errorText(error) });
      return null;
    } finally {
      setBusy("");
    }
  }

  async function decideConflict(conflict: Row, action: "RESOLVE" | "DISMISS") {
    const id = display(conflict.id, "");
    const values = conflictInputs[id] ?? {};
    const reason = (values.reason ?? "").trim();
    const reference = (values.reference ?? "").trim();
    const evidenceIds = Array.isArray(conflict.evidenceIds) ? conflict.evidenceIds.map(String) : [];
    const selectedEvidence = (values.evidenceId ?? "").trim();
    if (reason.length < 10) {
      setNotice({ tone: "error", message: "Conflict reason must contain at least 10 characters." });
      return;
    }
    if (reference.length < 10) {
      setNotice({ tone: "error", message: "Resolution reference must contain at least 10 characters." });
      return;
    }
    if (action === "RESOLVE" && (!selectedEvidence || !evidenceIds.includes(selectedEvidence))) {
      setNotice({ tone: "error", message: "Select evidence already attached to this conflict before resolving it." });
      return;
    }
    await runAction(id + ":conflict", () => client.decideConflict({
      conflictId: id,
      action,
      expectedVersion: Number(conflict.version),
      reason,
      resolutionReference: reference,
      ...(selectedEvidence ? { resolutionEvidenceId: selectedEvidence } : {}),
    }), (result) => {
      const value = object(result);
      return "Conflict decision recorded as " + display(value.status, action === "RESOLVE" ? "RESOLVED" : "DISMISSED") + ".";
    });
  }

  async function loadConflictHistory(conflictId: string) {
    setBusy(conflictId + ":history");
    setConflictHistory(null);
    try {
      const result = await client.getConflictHistory({ conflictId });
      setConflictHistory({ id: conflictId, items: records(result), error: "" });
    } catch (error) {
      setConflictHistory({ id: conflictId, items: [], error: errorText(error) });
    } finally {
      setBusy("");
    }
  }


  async function loadStalenessHistory(reviewId: string, offset = 0) {
    setBusy(reviewId + ":history");
    try {
      const response = object(await client.getStalenessReviewHistory({
        reviewId,
        limit: PAGE_SIZE,
        offset,
      }));
      const nextItems = records(response.items);
      const previousItems = stalenessHistory?.id === reviewId ? stalenessHistory.items : [];
      setStalenessHistory({
        id: reviewId,
        items: offset > 0 ? [...previousItems, ...nextItems] : nextItems,
        error: "",
        hasMore: response.has_more === true,
      });
    } catch (error) {
      setStalenessHistory((current) => ({
        id: reviewId,
        items: current?.id === reviewId ? current.items : [],
        error: errorText(error),
        hasMore: current?.id === reviewId ? current.hasMore : false,
      }));
    } finally {
      setBusy("");
    }
  }

  async function runStalenessScan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runAction("staleness-scan", async () => {
      const result = await client.scanStaleness();
      setScanSummary(object(result));
      return result;
    }, (result) => {
      const value = object(result);
      return "Staleness scan completed: " + display(value.candidateCount, "0") + " visible candidate(s), "
        + display(value.ownerRequestCount, "0") + " owner task(s), "
        + display(value.unassignedCount, "0") + " without an assigned OWNER role.";
    });
  }

  async function updateStalenessPolicy(policy: Row) {
    const targetType = display(policy.target_type, "").toUpperCase();
    const days = Number(policyDays[targetType] ?? policy.stale_after_days);
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      setNotice({ tone: "error", message: "Freshness window must be an integer from 1 to 3650 days." });
      return;
    }
    await runAction("staleness-policy:" + targetType,
      () => client.updateStalenessPolicy({ targetType: targetType as "ENTITY" | "RELATION" | "PROCESS" | "PROCESS_STEP" | "RULE" | "TERM" | "EXCEPTION", staleAfterDays: days }),
      () => targetType + " freshness window saved as " + days + " days.");
  }

  async function decideOwnerReconfirmation(task: Row, action: "RECONFIRM" | "MARK_STALE") {
    const id = display(task.id, "");
    const reason = (ownerReconfirmationReasons[id] ?? "").trim();
    if (reason.length < 10) {
      setNotice({ tone: "error", message: "Owner decision reason must contain at least 10 characters." });
      return;
    }
    await runAction(id + ":owner-reconfirmation", () => client.decideStalenessOwnerTask({
      requestId: id,
      action,
      expectedRequestVersion: Number(task.request_version),
      reason,
    }), (result) => {
      const value = object(result);
      return "Owner decision recorded as " + display(value.status, action) + "."
        + (value.proposalId ? " Pending STALE proposal " + display(value.proposalId).slice(0, 8) + "…" : "");
    });
  }

  async function decideStaleness(review: Row, action: "MARK_STALE" | "DISMISS") {
    const id = display(review.id, "");
    const reason = (stalenessReasons[id] ?? "").trim();
    if (reason.length < 10) {
      setNotice({ tone: "error", message: "Staleness review reason must contain at least 10 characters." });
      return;
    }
    await runAction(id + ":staleness", () => client.decideStaleness({
      reviewId: id,
      action,
      expectedVersion: Number(review.review_version),
      reason,
    }), (result) => {
      const value = object(result);
      const proposal = value.proposalId ? " A pending change proposal was created: " + display(value.proposalId).slice(0, 8) + "…" : "";
      return "Staleness review updated to " + display(value.review_status, action) + "." + proposal;
    });
  }

  async function createAlias(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let metadata: unknown;
    try { metadata = JSON.parse(aliasMetadata); } catch { setNotice({ tone: "error", message: "Alias metadata must be valid JSON." }); return; }
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
      setNotice({ tone: "error", message: "Alias metadata must be a JSON object." });
      return;
    }
    const canonical = canonicalTerm || display(field(visibleData?.canonicalTerms[0] ?? {}, "canonical_term", "canonical_term"), "");
    const result = await runAction("create-alias", () => client.createTerminologyAlias({
      alias,
      canonicalTerm: canonical,
      ...(languageCode.trim() ? { languageCode: languageCode.trim() } : {}),
      ...(sourceSystem.trim() ? { sourceSystem: sourceSystem.trim() } : {}),
      metadata: metadata as Record<string, unknown>,
    }), () => "Terminology alias created in PROPOSED state and awaits governed verification.");
    if (result !== null) {
      setAlias("");
      setAliasMetadata("{}");
    }
  }

  async function decideAlias(aliasRow: Row, action: "VERIFY" | "MARK_STALE") {
    const id = display(aliasRow.id, "");
    const reason = (aliasReasons[id] ?? "").trim();
    if (reason.length < 10) {
      setNotice({ tone: "error", message: "Terminology alias decision reason must contain at least 10 characters." });
      return;
    }
    await runAction(id + ":alias", () => client.decideTerminologyAlias({
      aliasId: id,
      action,
      expectedVersion: Number(aliasRow.version),
      reason,
    }), (result) => "Terminology alias state updated to " + display(object(result).state, action) + ".");
  }

  async function resolveTerm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runAction("resolve-term", async () => {
      const result = await client.resolveTerminology({
        term: lookupTerm,
        ...(lookupSource.trim() ? { sourceSystem: lookupSource.trim() } : {}),
        ...(lookupLanguage.trim() ? { languageCode: lookupLanguage.trim() } : {}),
      });
      setLookupResult(object(result));
      return result;
    }, (result) => {
      const value = object(result);
      return value.match ? "Term matched through " + display(value.matchedBy) + "." :
        value.ambiguous ? "The term is ambiguous; review the returned candidate terms." : "No verified or inferred match; inspect any proposed candidates.";
    });
  }

  async function createImpact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let metadata: unknown;
    try { metadata = JSON.parse(impactMetadata); } catch { setNotice({ tone: "error", message: "Impact metadata must be valid JSON." }); return; }
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
      setNotice({ tone: "error", message: "Impact metadata must be a JSON object." });
      return;
    }
    const result = await runAction("create-impact", () => client.createImpactLink({
      sourceType: impactSourceType,
      sourceId: impactSourceId,
      impactedType,
      impactedRef,
      impactType: impactRelation,
      ...(impactDescription.trim() ? { description: impactDescription.trim() } : {}),
      metadata: metadata as Record<string, unknown>,
    }), () => "Impact link recorded against the current blueprint version.");
    if (result !== null) {
      setImpactedRef("");
      setImpactDescription("");
      setImpactMetadata("{}");
    }
  }

  async function loadImpactTrace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runAction("impact-trace", async () => {
      const result = await client.getImpactTrace({
        targetType: traceType,
        targetId: traceId,
        depth: Number(traceDepth),
      });
      setTraceResult(object(result));
      return result;
    }, (result) => {
      const value = object(result);
      return "Impact trace loaded: " + records(value.graph).length + " graph node(s), "
        + records(value.externalImpacts).length + " explicit external impact(s).";
    });
  }


  async function submitRollback(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!visibleData) {
      setNotice({ tone: "error", message: "The current version register is not available. Refresh before requesting rollback." });
      return;
    }
    const current = visibleData.versions.find((version) => version.isCurrent === true || version.is_current === true);
    const expectedCurrentVersionId = display(field(current ?? {}, "versionId", "version_id"), "");
    if (!expectedCurrentVersionId || !rollbackSourceVersion || rollbackSourceVersion === expectedCurrentVersionId) {
      setNotice({ tone: "error", message: "Choose a valid historical version; current version is unavailable or already selected." });
      return;
    }
    if (!rollbackAcknowledged) {
      setNotice({ tone: "error", message: "Acknowledge the audited rollback effect before requesting owner approval." });
      return;
    }
    const reason = rollbackReason.trim();
    if (reason.length < 10) {
      setNotice({ tone: "error", message: "Rollback reason must contain at least 10 characters." });
      return;
    }
    const result = await runAction("rollback-request", () => client.createRollbackRequest({
      sourceVersionId: rollbackSourceVersion, expectedCurrentVersionId, reason,
      ...(rollbackCorrelation.trim() ? { correlationId: rollbackCorrelation.trim() } : {}),
    }), (value) => {
      const response = object(value);
      const required = Number(response.requirementCount ?? 0);
      return required === 0
        ? "Request approved automatically because neither snapshot contains a process; it is ready to execute."
        : "Rollback request created. " + required + " process-owner approval(s) are required before execution.";
    });
    if (result !== null) {
      setRollbackReason(""); setRollbackCorrelation(""); setRollbackAcknowledged(false); setRollbackSourceVersion("");
    }
  }

  async function decideRollbackOwnerRequest(requestRow: Row, requirement: Row, decision: "APPROVE" | "REJECT") {
    const reason = rollbackApprovalReason.trim();
    if (reason.length < 10) {
      setNotice({ tone: "error", message: "Owner decision reason must contain at least 10 characters." });
      return;
    }
    await runAction("rollback-owner-decision", () => client.decideRollbackRequest({
      requestId: display(requestRow.id, ""), requirementId: display(requirement.id, ""),
      decision, expectedVersion: Number(requestRow.version), reason,
    }), (value) => {
      const response = object(value);
      return "Process-owner decision recorded. Request status: " + display(response.status) + ". ";
    });
    setRollbackApprovalReason("");
  }

  async function executeApprovedRollback(requestRow: Row) {
    const requestId = display(requestRow.id, "");
    const sourceVersionId = display(requestRow.restore_version_id, "");
    const expectedCurrentVersionId = display(requestRow.from_version_id, "");
    const reason = display(requestRow.reason, "");
    if (!requestId || !sourceVersionId || !expectedCurrentVersionId || reason.length < 10) {
      setNotice({ tone: "error", message: "The approved rollback request is incomplete. Execution is blocked." });
      return;
    }
    await runAction("rollback-execute", () => client.rollbackToVersion({
      approvalRequestId: requestId, sourceVersionId, expectedCurrentVersionId, reason,
      ...(typeof requestRow.correlation_id === "string" && requestRow.correlation_id ? { correlationId: requestRow.correlation_id } : {}),
    }), (value) => {
      const response = object(value); const version = object(response.version); const counts = object(response.counts);
      return "Owner-approved rollback executed. New active blueprint version: " + display(version.number)
        + ". Restored " + display(counts.entities, "0") + " entities, " + display(counts.relations, "0")
        + " relations and " + display(counts.evidenceLinks, "0") + " evidence links.";
    });
  }

  async function loadFeedbackHistory(offset = 0) {
    if (!canFeedback || !activeFactoryId) return;
    const factoryId = activeFactoryId;
    setFeedbackHistoryLoading(true);
    setFeedbackHistoryError("");
    try {
      const response = object(await client.listOwnFeedback({
        limit: PAGE_SIZE,
        offset,
      }));
      const nextItems = records(response.items);
      const previous = feedbackHistory?.factoryId === factoryId ? feedbackHistory.items : [];
      const items = offset > 0 ? [...previous, ...nextItems] : nextItems;
      const totalValue = Number(response.total ?? response.count ?? items.length);
      const total = Number.isFinite(totalValue) && totalValue >= 0 ? totalValue : items.length;
      const hasMore = response.hasMore === true || response.has_more === true
        || offset + nextItems.length < total;
      setFeedbackHistory({
        factoryId,
        items,
        total,
        nextOffset: offset + nextItems.length,
        hasMore,
      });
    } catch (error) {
      setFeedbackHistoryError(errorText(error));
    } finally {
      setFeedbackHistoryLoading(false);
    }
  }

  async function loadFeedbackReviewInbox(offset = 0) {
    if (!canReview || !activeFactoryId) return;
    const factoryId = activeFactoryId;
    setFeedbackReviewLoading(true);
    setFeedbackReviewError("");
    try {
      const response = object(await client.listFeedbackReviewInbox({
        status: feedbackReviewStatus as "OPEN" | "ACKNOWLEDGED" | "IN_PROGRESS" | "RESOLVED" | "DISMISSED",
        limit: PAGE_SIZE,
        offset,
      }));
      const nextItems = records(response.items);
      const previous = feedbackReviewInbox?.factoryId === factoryId && feedbackReviewInbox.status === feedbackReviewStatus ? feedbackReviewInbox.items : [];
      const totalValue = Number(response.total ?? nextItems.length);
      setFeedbackReviewInbox({
        factoryId,
        status: feedbackReviewStatus,
        items: offset > 0 ? [...previous, ...nextItems] : nextItems,
        total: Number.isFinite(totalValue) && totalValue >= 0 ? totalValue : nextItems.length,
        nextOffset: offset + nextItems.length,
        hasMore: response.hasMore === true || response.has_more === true
          || offset + nextItems.length < totalValue,
      });
    } catch (error) {
      setFeedbackReviewError(errorText(error));
    } finally {
      setFeedbackReviewLoading(false);
    }
  }

  async function decideFeedbackReview(item: Row) {
    const feedbackId = display(item.id, "");
    const currentStatus = display(field(item, "reviewStatus", "review_status"), "OPEN").toUpperCase();
    const allowed: Record<string, string[]> = {
      OPEN: ["ACKNOWLEDGED", "DISMISSED"],
      ACKNOWLEDGED: ["IN_PROGRESS", "RESOLVED", "DISMISSED"],
      IN_PROGRESS: ["RESOLVED", "DISMISSED"],
    };
    const draft = feedbackReviewDrafts[feedbackId] ?? {
      status: currentStatus === "OPEN" ? "ACKNOWLEDGED"
        : currentStatus === "ACKNOWLEDGED" ? "IN_PROGRESS" : "RESOLVED",
      reason: "",
      response: "",
    };
    if (!feedbackId || !(allowed[currentStatus] ?? []).includes(draft.status)) {
      setNotice({ tone: "error", message: "This feedback is terminal or the selected transition is invalid. Refresh the inbox." });
      return;
    }
    const decisionReason = draft.reason.trim();
    const submitterResponse = draft.response.trim();
    if (decisionReason.length < 10 || decisionReason.length > 2000) {
      setNotice({ tone: "error", message: "Internal decision reason must contain 10–2000 characters." });
      return;
    }
    if (["RESOLVED", "DISMISSED"].includes(draft.status)
      && (submitterResponse.length < 10 || submitterResponse.length > 2000)) {
      setNotice({ tone: "error", message: "A submitter-facing response of 10–2000 characters is required to close feedback." });
      return;
    }
    if (submitterResponse && (submitterResponse.length < 10 || submitterResponse.length > 2000)) {
      setNotice({ tone: "error", message: "Submitter response must contain 10–2000 characters." });
      return;
    }
    const result = await runAction(feedbackId + ":feedback-review", () => client.decideFeedbackReview({
      feedbackId,
      reviewStatus: draft.status as "ACKNOWLEDGED" | "IN_PROGRESS" | "RESOLVED" | "DISMISSED",
      expectedVersion: Number(field(item, "reviewVersion", "review_version") ?? 0),
      decisionReason,
      ...(submitterResponse ? { submitterResponse } : {}),
    }), (value) => {
      const response = object(value);
      return "Feedback review moved to " + display(response.reviewStatus, draft.status)
        + " (version " + display(response.reviewVersion) + ").";
    });
    if (result !== null) {
      setFeedbackReviewDrafts((current) => {
        const next = { ...current };
        delete next[feedbackId];
        return next;
      });
      await loadFeedbackReviewInbox(0);
    }
  }

  async function createFeedbackChangeProposal(item: Row) {
    const feedbackId = display(item.id, "");
    const currentStatus = display(field(item, "reviewStatus", "review_status"), "OPEN").toUpperCase();
    const subjectType = display(field(item, "subjectType", "subject_type"), "").toUpperCase();
    const linkedProposalId = display(field(item, "changeProposalId", "change_proposal_id"), "");
    const linkedProposalStatus = display(field(item, "changeProposalStatus", "change_proposal_status"), "").toUpperCase();
    const supersedesProposalId = linkedProposalStatus === "CANCELLED" ? linkedProposalId : "";
    const eligibleTargets = ["BLUEPRINT", "ENTITY", "RELATION", "PROCESS", "PROCESS_STEP", "RULE", "TERM", "EXCEPTION"];
    if (!feedbackId || !["ACKNOWLEDGED", "IN_PROGRESS"].includes(currentStatus)
      || !eligibleTargets.includes(subjectType) || (linkedProposalId && !supersedesProposalId)) {
      setNotice({ tone: "error", message: "Only acknowledged or in-progress graph feedback without an active proposal, or with a cancelled predecessor, can start this workflow." });
      return;
    }

    const draft = feedbackProposalDrafts[feedbackId] ?? {
      proposalType: "CORRECTION_FROM_FEEDBACK",
      proposedState: "PROPOSED",
      payload: "{}",
      reason: "This proposal addresses the reviewed feedback and preserves its source link.",
    };
    let payload: unknown;
    try {
      payload = JSON.parse(draft.payload);
    } catch {
      setNotice({ tone: "error", message: "Proposal payload must be valid JSON." });
      return;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      setNotice({ tone: "error", message: "Proposal payload must be a JSON object." });
      return;
    }
    const proposalType = draft.proposalType.trim();
    const reason = draft.reason.trim();
    if (!proposalType || proposalType.length > 100) {
      setNotice({ tone: "error", message: "Proposal type is required and cannot exceed 100 characters." });
      return;
    }
    if (reason.length < 10 || reason.length > 2000) {
      setNotice({ tone: "error", message: "Proposal reason must contain 10–2000 characters." });
      return;
    }

    const result = await runAction(feedbackId + ":feedback-proposal", () => client.createFeedbackChangeProposal({
      feedbackId,
      proposalType,
      proposedState: draft.proposedState as "VERIFIED" | "INFERRED" | "PROPOSED" | "CONFLICTING" | "STALE",
      proposedPayload: payload as Record<string, unknown>,
      reason,
      ...(supersedesProposalId ? { supersedesProposalId } : {}),
    }), (value) => {
      const proposal = object(value);
      return (supersedesProposalId ? "Replacement proposal " : "Governed change proposal ")
        + display(proposal.id, "created") + " is now " + display(proposal.status, "PENDING") + ".";
    });
    if (result !== null) {
      setFeedbackProposalDrafts((current) => {
        const next = { ...current };
        delete next[feedbackId];
        return next;
      });
      await loadFeedbackReviewInbox(0);
    }
  }

  async function cancelFeedbackChangeProposal(item: Row) {
    const feedbackId = display(item.id, "");
    const proposalId = display(field(item, "changeProposalId", "change_proposal_id"), "");
    const expectedStatus = display(field(item, "changeProposalStatus", "change_proposal_status"), "").toUpperCase();
    const reason = (feedbackProposalCancelDrafts[feedbackId] ?? "").trim();
    if (!feedbackId || !proposalId || !["PENDING", "APPROVED"].includes(expectedStatus)) {
      setNotice({ tone: "error", message: "Only an unpromoted pending or approved linked proposal can be cancelled." });
      return;
    }
    if (reason.length < 10 || reason.length > 2000) {
      setNotice({ tone: "error", message: "Cancellation reason must contain 10–2000 characters." });
      return;
    }
    const result = await runAction(feedbackId + ":feedback-proposal-cancel", () => client.cancelChangeProposal({
      proposalId,
      expectedStatus: expectedStatus as "PENDING" | "APPROVED",
      reason,
    }), (value) => {
      const proposal = object(value);
      return "Linked change proposal cancelled" + (proposal.staleAtCancellation === true ? " after source-version drift" : "") + ".";
    });
    if (result !== null) {
      setFeedbackProposalCancelDrafts((current) => {
        const next = { ...current };
        delete next[feedbackId];
        return next;
      });
      await loadFeedbackReviewInbox(0);
    }
  }

  async function loadFeedbackReviewHistory(feedbackId: string) {
    setBusy(feedbackId + ":feedback-review-history");
    setFeedbackReviewHistory(null);
    try {
      const response = object(await client.getFeedbackReviewHistory({ feedbackId, limit: 100, offset: 0 }));
      setFeedbackReviewHistory({ id: feedbackId, items: records(response.items), error: "" });
    } catch (error) {
      setFeedbackReviewHistory({ id: feedbackId, items: [], error: errorText(error) });
    } finally {
      setBusy("");
    }
  }

  async function submitFeedback(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let payload: unknown;
    try { payload = JSON.parse(feedbackPayload); } catch {
      setNotice({ tone: "error", message: "Feedback payload must be valid JSON." });
      return;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      setNotice({ tone: "error", message: "Feedback payload must be a JSON object." });
      return;
    }
    const result = await runAction("feedback-submit", () => client.createBusinessFeedback({
      subjectType: feedbackSubjectType,
      subjectId: feedbackSubjectId,
      feedbackType,
      payload: payload as Record<string, unknown>,
    }), () => "Business feedback was submitted to the factory-scoped CBB feedback register.");
    if (result !== null) {
      setFeedbackSubjectId("");
      setFeedbackPayload("{}");
      await loadFeedbackHistory(0);
    }
  }

  const visibleFeedbackHistory = feedbackHistory?.factoryId === activeFactoryId ? feedbackHistory : null;
  const visibleFeedbackReviewInbox = feedbackReviewInbox?.factoryId === activeFactoryId && feedbackReviewInbox.status === feedbackReviewStatus ? feedbackReviewInbox : null;

  const tabs: { id: Tab; label: string }[] = [
    { id: "conflicts", label: "Conflicts" },
    { id: "staleness", label: "Evidence freshness" },
    { id: "terminology", label: "Terminology" },
    { id: "impact", label: "Impact trace" },
    { id: "rollback", label: "Version rollback" },
    { id: "feedback", label: "Feedback" },
  ];
  const openReviews = visibleData?.staleness.filter((row) => display(row.review_status).toUpperCase() === "OPEN") ?? [];
  const pendingAliases = visibleData?.aliases.filter((row) => display(row.state).toUpperCase() === "PROPOSED") ?? [];
  const canonicalOptions = visibleData?.canonicalTerms ?? [];
  const currentVersionRow = visibleData?.versions.find((version) =>
    version.isCurrent === true || version.is_current === true) ?? null;
  const currentVersionId = display(field(currentVersionRow ?? {}, "versionId", "version_id"), "");
  const rollbackCandidates = visibleData?.versions.filter((version) =>
    display(field(version, "versionId", "version_id"), "") !== currentVersionId) ?? [];

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-8 text-slate-900 sm:px-6 lg:px-8">
      <header className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand-700">FactoryOS · AI / Business Model</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">CBB Governance Action Center</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            Resolve conflicts, review evidence freshness, govern aliases, trace impact, restore historical blueprint versions and submit scoped feedback.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/business-model" className={SECONDARY}>Business Model</Link>
          <Link href="/business-model/evidence" className={SECONDARY}>Evidence intake</Link>
          <Link href="/business-model/changes" className={SECONDARY}>Change proposals</Link>
          <button type="button" className={SECONDARY} onClick={() => setRefreshVersion((value) => value + 1)} disabled={!canRead || Boolean(busy)}>Refresh</button>
        </div>
      </header>

      {!connected ? (
        <div role="alert" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Connect through the shared session page and select an active factory before using CBB governance.
        </div>
      ) : null}
      {connected && !canRead ? (
        <div role="alert" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          The current permission snapshot does not grant <code>ai.business.read</code>.
        </div>
      ) : null}
      {notice ? (
        <div role="status" className={"mb-5 rounded-xl border p-4 text-sm " + (
          notice.tone === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-900" :
          notice.tone === "error" ? "border-rose-200 bg-rose-50 text-rose-900" :
          "border-blue-200 bg-blue-50 text-blue-900"
        )}>{notice.message}</div>
      ) : null}
      {visibleData?.errors.length ? (
        <div role="alert" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs leading-5 text-amber-900">
          Some governance registers could not be loaded: {visibleData.errors.join(" · ")}
        </div>
      ) : null}

      {canRead ? (
        <>
          <nav className="mb-5 flex flex-wrap gap-2 border-b border-slate-200 pb-3" aria-label="Governance action sections">
            {tabs.map((item) => (
              <button type="button" key={item.id} className={"rounded-lg px-3 py-2 text-xs font-semibold " + (
                tab === item.id ? "bg-slate-950 text-white" : "text-slate-600 hover:bg-slate-100"
              )} onClick={() => setTab(item.id)} aria-current={tab === item.id ? "page" : undefined}>
                {item.label}
              </button>
            ))}
          </nav>
          {!visibleData ? <p className="py-8 text-center text-sm text-slate-500">Loading tenant/factory-scoped governance registers…</p> : null}

          {tab === "conflicts" ? (
            <div className="space-y-5">
              <Panel title="Business conflict register" description="Conflict decisions are version-fenced. RESOLVE requires evidence already attached to this conflict; DISMISS still requires a written resolution reference and reason." action={
                <label className="text-xs font-semibold text-slate-700">Status
                  <select className="mt-1 block min-h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs" value={conflictStatus} onChange={(event) => { setConflictStatus(event.target.value as CbbConflictStatus); setConflictPage(0); }}>
                    {cbbConflictStatuses.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
              }>
                <div className="mb-4 grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-slate-200 p-3"><p className="text-[10px] font-bold uppercase text-slate-500">Current page</p><p className="mt-1 text-2xl font-bold tabular-nums">{visibleData?.conflicts.length ?? "—"}</p></div>
                  <div className="rounded-xl border border-slate-200 p-3"><p className="text-[10px] font-bold uppercase text-slate-500">Matching conflicts</p><p className="mt-1 text-2xl font-bold tabular-nums">{visibleData?.conflictTotal ?? "—"}</p></div>
                  <div className="rounded-xl border border-slate-200 p-3"><p className="text-[10px] font-bold uppercase text-slate-500">Page</p><p className="mt-1 text-2xl font-bold tabular-nums">{conflictPage + 1}</p></div>
                </div>
                {visibleData?.conflicts.length === 0 ? <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-7 text-center text-sm text-slate-500">No conflicts match the selected status.</p> : null}
                <div className="space-y-3">
                  {visibleData?.conflicts.map((conflict, index) => {
                    const id = display(conflict.id, String(index));
                    const inputs = conflictInputs[id] ?? {};
                    const evidenceIds = Array.isArray(conflict.evidenceIds) ? conflict.evidenceIds.map(String) : [];
                    const isOpen = display(conflict.status).toUpperCase() === "OPEN";
                    return (
                      <article key={id} className="rounded-xl border border-slate-200 p-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <p className="font-semibold text-slate-950">{display(conflict.subjectType).replaceAll("_", " ")}</p>
                            <p className="mt-1 text-xs text-slate-500">Created {dateTime(conflict.createdAt)} · version {display(conflict.version)}</p>
                          </div>
                          <Status value={conflict.status} />
                        </div>
                        <p className="mt-3 text-sm leading-6 text-slate-700">{display(conflict.description, "No conflict description recorded.")}</p>
                        <p className="mt-2 text-xs text-slate-500">{evidenceIds.length} linked evidence record(s)</p>
                        {conflict.resolutionReason ? <p className="mt-2 text-xs text-slate-600">Resolution reason: {display(conflict.resolutionReason)}</p> : null}
                        {conflictHistory?.id === id ? (
                          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
                            <div className="flex items-center justify-between gap-2"><p className="text-xs font-bold">Conflict decision history</p><button className="text-xs font-semibold underline" type="button" onClick={() => setConflictHistory(null)}>Close</button></div>
                            {conflictHistory.error ? <p className="mt-2 text-xs text-rose-700">{conflictHistory.error}</p> : null}
                            {conflictHistory.items.map((item, itemIndex) => (
                              <div key={display(item.id, String(itemIndex))} className="mt-2 border-t border-slate-200 pt-2 text-xs">
                                <p className="font-semibold">{display(item.action)} · version {display(item.version)} · {display(item.fromStatus)} → {display(item.toStatus)}</p>
                                <p className="mt-1 text-slate-600">{display(item.reason, "No decision rationale recorded.")}</p>
                                <p className="mt-1 text-[10px] text-slate-500">{dateTime(item.createdAt)}</p>
                              </div>
                            ))}
                          </div>
                        ) : null}
                        <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                          <button type="button" className={SECONDARY} onClick={() => void loadConflictHistory(id)} disabled={Boolean(busy)}>
                            {busy === id + ":history" ? "Loading history…" : "Decision history"}
                          </button>
                        </div>
                        {isOpen && canReview ? (
                          <div className="mt-3 grid gap-3 rounded-lg bg-slate-50 p-3 md:grid-cols-2">
                            <FieldLabel label="Decision reason (10–2000 characters)">
                              <textarea className={FIELD + " min-h-20"} value={inputs.reason ?? ""} maxLength={2000} onChange={(event) => setConflictInputs((current) => ({ ...current, [id]: { ...current[id], reason: event.target.value } }))} />
                            </FieldLabel>
                            <div className="space-y-3">
                              <FieldLabel label="Resolution reference (10–2000 characters)" hint="Control record, signed document, deviation or approved change reference.">
                                <input className={FIELD} value={inputs.reference ?? ""} maxLength={2000} onChange={(event) => setConflictInputs((current) => ({ ...current, [id]: { ...current[id], reference: event.target.value } }))} />
                              </FieldLabel>
                              <FieldLabel label="Evidence attached to this conflict" hint="Required for RESOLVE. The API independently verifies membership.">
                                <select className={FIELD} value={inputs.evidenceId ?? ""} onChange={(event) => setConflictInputs((current) => ({ ...current, [id]: { ...current[id], evidenceId: event.target.value } }))}>
                                  <option value="">Select linked evidence</option>
                                  {evidenceIds.map((evidenceId, evidenceIndex) => <option key={evidenceId} value={evidenceId}>Linked evidence {evidenceIndex + 1}</option>)}
                                </select>
                              </FieldLabel>
                            </div>
                            <div className="flex flex-wrap gap-2 md:col-span-2">
                              <button type="button" className={PRIMARY} onClick={() => void decideConflict(conflict, "RESOLVE")} disabled={!canReview || !evidenceIds.length || Boolean(busy)}>Resolve conflict</button>
                              <button type="button" className={DANGER} onClick={() => void decideConflict(conflict, "DISMISS")} disabled={!canReview || Boolean(busy)}>Dismiss conflict</button>
                            </div>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
                {visibleData ? (
                  <div className="mt-4 flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
                    <p className="text-xs text-slate-500">Showing {visibleData.conflicts.length} of {visibleData.conflictTotal} conflicts</p>
                    <div className="flex gap-2">
                      <button type="button" className={SECONDARY} onClick={() => setConflictPage((value) => Math.max(0, value - 1))} disabled={conflictPage <= 0 || Boolean(busy)}>Previous</button>
                      <button type="button" className={SECONDARY} onClick={() => setConflictPage((value) => value + 1)} disabled={(conflictPage + 1) * PAGE_SIZE >= visibleData.conflictTotal || Boolean(busy)}>Next</button>
                    </div>
                  </div>
                ) : null}
              </Panel>
            </div>
          ) : null}

          {tab === "staleness" ? (
            <div className="space-y-5">
              <Panel title="Per-node evidence freshness policy" description="Each node type has its own window. The 90-day default applies until a Blueprint OWNER saves a factory-specific override. Only current, accepted SUPPORTS evidence counts toward freshness.">
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {(visibleData?.stalenessPolicies ?? []).map((policy) => {
                    const type = display(policy.target_type, "UNKNOWN");
                    const configured = Boolean(policy.configured);
                    return (
                      <div key={type} className="rounded-xl border border-slate-200 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-bold text-slate-800">{type.replaceAll("_", " ")}</p>
                          <span className="text-[10px] text-slate-500">{configured ? "Factory override" : "Default"}</span>
                        </div>
                        <div className="mt-2 flex items-end gap-2">
                          <FieldLabel label="Stale after (days)">
                            <input className={FIELD} type="number" min="1" max="3650" step="1"
                              value={policyDays[type] ?? display(policy.stale_after_days, "90")}
                              onChange={(event) => setPolicyDays((current) => ({ ...current, [type]: event.target.value }))}
                              disabled={!canReview} />
                          </FieldLabel>
                          {canReview ? <button type="button" className={SECONDARY} disabled={Boolean(busy)}
                            onClick={() => void updateStalenessPolicy(policy)}>Save</button> : null}
                        </div>
                        <p className="mt-2 text-[10px] text-slate-500">Policy version {display(policy.policy_version, "0")}</p>
                      </div>
                    );
                  })}
                </div>
                {!canReview ? <p className="mt-3 text-xs text-slate-500">Policy changes require an exact Blueprint OWNER role.</p> : null}
              </Panel>

              <Panel title="Evidence freshness scan" description="Scan the active blueprint using each node type's configured window. Expired nodes create a durable owner-inbox task; this does not send an email or SMS.">
                {canReview ? (
                  <form className="flex flex-wrap items-end gap-3" onSubmit={runStalenessScan}>
                    <button type="submit" className={PRIMARY} disabled={Boolean(busy)}>{busy === "staleness-scan" ? "Scanning…" : "Run freshness scan"}</button>
                  </form>
                ) : <p className="text-xs text-slate-500">Scanning and review decisions require <code>ai.business.review</code>.</p>}
                {scanSummary ? (
                  <div className="mt-4 grid gap-3 sm:grid-cols-3">
                    <div className="rounded-lg border border-slate-200 p-3"><p className="text-[10px] uppercase text-slate-500">Candidates</p><p className="mt-1 text-xl font-bold">{display(scanSummary.candidateCount, "0")}</p></div>
                    <div className="rounded-lg border border-slate-200 p-3"><p className="text-[10px] uppercase text-slate-500">Owner tasks</p><p className="mt-1 text-xl font-bold">{display(scanSummary.ownerRequestCount, "0")}</p></div>
                    <div className="rounded-lg border border-slate-200 p-3"><p className="text-[10px] uppercase text-slate-500">Unassigned nodes</p><p className="mt-1 text-xl font-bold">{display(scanSummary.unassignedCount, "0")}</p></div>
                  </div>
                ) : null}
              </Panel>

              <Panel title="Owner reconfirmation inbox" description="Only an active member of the exact OWNER role assigned to the target can decide a pending task. Reconfirmation records a new attestation timestamp; marking stale creates a pending CBB change proposal.">
                <div className="space-y-3">
                  {(visibleData?.ownerInbox ?? []).length === 0 ? <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">No owner reconfirmation tasks are assigned to the current user or unassigned in this factory.</p> : null}
                  {(visibleData?.ownerInbox ?? []).map((task) => {
                    const id = display(task.id, "");
                    const status = display(task.status, "UNKNOWN").toUpperCase();
                    const canDecide = task.can_decide === true;
                    return (
                      <article key={id} className="rounded-xl border border-slate-200 p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-semibold">{display(task.target_type).replaceAll("_", " ")} · {display(task.target_id)}</p>
                            <p className="mt-1 text-xs text-slate-500">Last accepted evidence {dateTime(task.last_evidence_at)} · policy window {display(task.stale_after_days)} day(s)</p>
                            <p className="mt-1 text-[10px] text-slate-500">Requested {dateTime(task.requested_at)} · request version {display(task.request_version)}</p>
                          </div>
                          <Status value={status} />
                        </div>
                        <p className="mt-2 text-xs text-slate-600">{display(task.request_reason)}</p>
                        {status === "UNASSIGNED" ? (
                          <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">No active exact-target OWNER role is configured. Assign an OWNER grant in the CBB Access section, then run the freshness scan again.</p>
                        ) : canDecide ? (
                          <div className="mt-3 border-t border-slate-100 pt-3">
                            <FieldLabel label="Owner decision reason (minimum 10 characters)">
                              <textarea className={FIELD + " min-h-16"} value={ownerReconfirmationReasons[id] ?? ""} maxLength={2000}
                                onChange={(event) => setOwnerReconfirmationReasons((current) => ({ ...current, [id]: event.target.value }))} />
                            </FieldLabel>
                            <div className="mt-3 flex flex-wrap gap-2">
                              <button type="button" className={PRIMARY} onClick={() => void decideOwnerReconfirmation(task, "RECONFIRM")} disabled={Boolean(busy)}>Reconfirm as owner</button>
                              <button type="button" className={DANGER} onClick={() => void decideOwnerReconfirmation(task, "MARK_STALE")} disabled={Boolean(busy)}>Mark stale (creates proposal)</button>
                            </div>
                          </div>
                        ) : <p className="mt-3 text-xs text-slate-500">This request is not assigned to an OWNER role held by the current user.</p>}
                      </article>
                    );
                  })}
                </div>
              </Panel>

              <Panel title="Staleness review queue" description="OPEN reviews are version-fenced. MARK_STALE creates a pending CBB change proposal; it does not silently mutate the published blueprint.">
                <div className="mb-3 flex flex-wrap gap-2 text-xs">
                  <span className="rounded-full border border-slate-200 px-2.5 py-1">{openReviews.length} OPEN in loaded register</span>
                  <span className="rounded-full border border-slate-200 px-2.5 py-1">{visibleData?.staleness.length ?? "—"} total loaded (API cap 500)</span>
                </div>
                {visibleData?.staleness.length === 0 ? <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-7 text-center text-sm text-slate-500">No visible staleness reviews are recorded. Run a scan to generate fresh observations.</p> : null}
                <div className="space-y-3">
                  {visibleData?.staleness.map((review, index) => {
                    const id = display(review.id, String(index));
                    const status = display(review.review_status, "UNKNOWN").toUpperCase();
                    const open = status === "OPEN";
                    return (
                      <article key={id} className="rounded-xl border border-slate-200 p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="font-semibold">{display(review.target_type).replaceAll("_", " ")}</p>
                            <p className="mt-1 text-xs text-slate-500">Last evidence {dateTime(review.last_evidence_at)} · threshold {display(review.stale_threshold_days)} day(s)</p>
                            <p className="mt-1 text-[10px] text-slate-500">Last scanned {dateTime(review.last_scanned_at)} · review version {display(review.review_version)}</p>
                          </div>
                          <Status value={status} />
                        </div>
                        {review.review_reason ? <p className="mt-2 text-xs text-slate-600">Prior rationale: {display(review.review_reason)}</p> : null}

                        <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                          <button type="button" className={SECONDARY}
                            onClick={() => void loadStalenessHistory(id, 0)} disabled={Boolean(busy)}>
                            {busy === id + ":history" ? "Loading history…" : "Review history"}
                          </button>
                        </div>
                        {stalenessHistory?.id === id ? (
                          <div className="mt-3 rounded-lg bg-slate-50 p-3">
                            {stalenessHistory.error ? (
                              <p className="text-xs text-rose-700">{stalenessHistory.error}</p>
                            ) : stalenessHistory.items.length ? (
                              <div className="space-y-2">
                                {stalenessHistory.items.map((entry, historyIndex) => (
                                  <div key={display(entry.id, String(historyIndex))} className="rounded-lg border border-slate-200 bg-white p-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <p className="text-xs font-semibold">
                                        {display(entry.action, "UNKNOWN").replaceAll("_", " ")} · version {display(entry.review_version, "—")}
                                      </p>
                                      <span className="text-[10px] text-slate-500">{dateTime(entry.created_at)}</span>
                                    </div>
                                    <p className="mt-1 text-[10px] text-slate-500">
                                      {display(entry.from_status, "—")} → {display(entry.to_status, "—")}
                                      {entry.last_policy_version ? " · policy version " + display(entry.last_policy_version) : ""}
                                      {entry.stale_threshold_days ? " · threshold " + display(entry.stale_threshold_days) + " day(s)" : ""}
                                    </p>
                                    {entry.last_evidence_at ? <p className="mt-1 text-[10px] text-slate-500">Evidence timestamp {dateTime(entry.last_evidence_at)}</p> : null}
                                    {entry.reason ? <p className="mt-2 text-xs text-slate-700">{display(entry.reason)}</p> : null}
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <p className="text-xs text-slate-500">No history snapshots have been recorded for this review.</p>
                            )}
                            {stalenessHistory.hasMore ? (
                              <button type="button" className={SECONDARY + " mt-3"}
                                onClick={() => void loadStalenessHistory(id, stalenessHistory.items.length)}
                                disabled={Boolean(busy)}>
                                {busy === id + ":history" ? "Loading older history…" : "Load older history"}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                        {open && canReview ? (
                          <div className="mt-3 border-t border-slate-100 pt-3">
                            <FieldLabel label="Decision reason (minimum 10 characters)">
                              <textarea className={FIELD + " min-h-16"} value={stalenessReasons[id] ?? ""} maxLength={2000} onChange={(event) => setStalenessReasons((current) => ({ ...current, [id]: event.target.value }))} />
                            </FieldLabel>
                            <div className="mt-3 flex flex-wrap gap-2">
                              <button type="button" className={PRIMARY} onClick={() => void decideStaleness(review, "MARK_STALE")} disabled={Boolean(busy)}>Mark stale (creates proposal)</button>
                              <button type="button" className={DANGER} onClick={() => void decideStaleness(review, "DISMISS")} disabled={Boolean(busy)}>Dismiss review</button>
                            </div>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              </Panel>
            </div>
          ) : null}

          {tab === "terminology" ? (
            <div className="space-y-5">
              <Panel title="Terminology resolver" description="Resolve an observed term against current VERIFIED/INFERRED canonical terms and approved aliases. Ambiguity is returned rather than guessed.">
                <form className="grid gap-3 md:grid-cols-3" onSubmit={resolveTerm}>
                  <FieldLabel label="Observed term"><input className={FIELD} value={lookupTerm} onChange={(event) => setLookupTerm(event.target.value)} maxLength={300} required /></FieldLabel>
                  <FieldLabel label="Source system (optional)"><input className={FIELD} value={lookupSource} onChange={(event) => setLookupSource(event.target.value)} maxLength={150} /></FieldLabel>
                  <FieldLabel label="Language code (optional)"><input className={FIELD} value={lookupLanguage} onChange={(event) => setLookupLanguage(event.target.value)} maxLength={20} /></FieldLabel>
                  <div className="md:col-span-3"><button type="submit" className={PRIMARY} disabled={Boolean(busy) || !canRead}>{busy === "resolve-term" ? "Resolving…" : "Resolve term"}</button></div>
                </form>
                {lookupResult ? (
                  <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    {lookupResult.match ? (
                      <p className="text-sm font-semibold text-emerald-800">Matched: {display(field(object(lookupResult.match), "canonical_term", "canonical_term"), display(object(lookupResult.match).term))} · {display(lookupResult.matchedBy)}</p>
                    ) : lookupResult.ambiguous ? <p className="text-sm font-semibold text-amber-800">Ambiguous terminology match; no canonical term selected.</p> : <p className="text-sm font-semibold text-slate-700">No verified match.</p>}
                    {records(lookupResult.candidates).length ? (
                      <ul className="mt-2 space-y-1 text-xs text-slate-600">
                        {records(lookupResult.candidates).map((candidate, index) => <li key={display(candidate.id, String(index))}>{display(candidate.alias, display(candidate.term))} → {display(candidate.canonical_term, "Unknown canonical")} · {display(candidate.state)}</li>)}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </Panel>

              <Panel title="Propose a terminology alias" description="The canonical term must already exist as VERIFIED/INFERRED in the current blueprint and be writable under target ACL. New aliases start as PROPOSED." action={<span className="rounded-full border border-slate-200 px-2.5 py-1 text-[10px] text-slate-600">{canonicalOptions.length} canonical term(s)</span>}>
                {canReview ? (
                  <form className="grid gap-3 md:grid-cols-2" onSubmit={createAlias}>
                    <FieldLabel label="Alias"><input className={FIELD} value={alias} onChange={(event) => setAlias(event.target.value)} maxLength={300} required /></FieldLabel>
                    <FieldLabel label="Canonical term">
                      <select className={FIELD} value={canonicalTerm} onChange={(event) => setCanonicalTerm(event.target.value)} required>
                        <option value="">Select a canonical term</option>
                        {canonicalOptions.map((term, index) => {
                          const canonical = display(term.canonical_term, display(term.canonicalTerm, display(term.term, "")));
                          return <option key={display(term.id, String(index))} value={canonical}>{canonical}</option>;
                        })}
                      </select>
                    </FieldLabel>
                    <FieldLabel label="Language code (optional)"><input className={FIELD} value={languageCode} onChange={(event) => setLanguageCode(event.target.value)} maxLength={20} /></FieldLabel>
                    <FieldLabel label="Source system (optional)"><input className={FIELD} value={sourceSystem} onChange={(event) => setSourceSystem(event.target.value)} maxLength={150} /></FieldLabel>
                    <div className="md:col-span-2"><FieldLabel label="Metadata JSON (maximum 8 KiB)"><JsonObjectInput value={aliasMetadata} onChange={setAliasMetadata} disabled={Boolean(busy)} /></FieldLabel></div>
                    <div className="md:col-span-2"><button type="submit" className={PRIMARY} disabled={Boolean(busy) || !canonicalOptions.length}>Propose alias</button></div>
                  </form>
                ) : <p className="text-xs text-slate-500">Creating and deciding aliases requires <code>ai.business.review</code>.</p>}
              </Panel>

              <Panel title="Alias review register" description="VERIFY is available for PROPOSED aliases only. MARK_STALE is terminal: a stale alias cannot be reactivated; create a new alias revision instead." action={<span className="rounded-full border border-slate-200 px-2.5 py-1 text-[10px] text-slate-600">{pendingAliases.length} proposed</span>}>
                {visibleData?.aliases.length === 0 ? <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">No terminology aliases are visible.</p> : null}
                <div className="space-y-3">
                  {visibleData?.aliases.map((item, index) => {
                    const id = display(item.id, String(index));
                    const state = display(item.state, "UNKNOWN").toUpperCase();
                    return (
                      <article key={id} className="rounded-xl border border-slate-200 p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="font-semibold">{display(item.alias)} → {display(item.canonical_term)}</p>
                            <p className="mt-1 text-xs text-slate-500">{display(item.language_code, "Any language")} · {display(item.source_system, "Any source")} · version {display(item.version)}</p>
                          </div>
                          <Status value={state} />
                        </div>
                        {canReview && state !== "STALE" ? (
                          <div className="mt-3 border-t border-slate-100 pt-3">
                            <FieldLabel label="Decision reason (minimum 10 characters)">
                              <textarea className={FIELD + " min-h-16"} value={aliasReasons[id] ?? ""} maxLength={2000} onChange={(event) => setAliasReasons((current) => ({ ...current, [id]: event.target.value }))} />
                            </FieldLabel>
                            <div className="mt-3 flex flex-wrap gap-2">
                              {state === "PROPOSED" ? <button type="button" className={PRIMARY} onClick={() => void decideAlias(item, "VERIFY")} disabled={Boolean(busy)}>Verify alias</button> : null}
                              <button type="button" className={DANGER} onClick={() => void decideAlias(item, "MARK_STALE")} disabled={Boolean(busy)}>Mark stale</button>
                            </div>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              </Panel>
            </div>
          ) : null}

          {tab === "impact" ? (
            <div className="space-y-5">
              <Panel title="Create explicit impact link" description="An impact link is version-bound to the current CBB. Source IDs are validated against the active graph and source write ACL by the API. External references are not inferred operational facts.">
                {canReview ? (
                  <form className="grid gap-3 md:grid-cols-2" onSubmit={createImpact}>
                    <FieldLabel label="Source target type">
                      <select className={FIELD} value={impactSourceType} onChange={(event) => setImpactSourceType(event.target.value as CbbImpactSourceType)}>
                        {cbbImpactSourceTypes.map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
                      </select>
                    </FieldLabel>
                    <FieldLabel label="Source target UUID"><input className={FIELD + " font-mono"} value={impactSourceId} onChange={(event) => setImpactSourceId(event.target.value)} required maxLength={36} /></FieldLabel>
                    <FieldLabel label="Impacted category">
                      <select className={FIELD} value={impactedType} onChange={(event) => setImpactedType(event.target.value as CbbImpactTargetType)}>
                        {cbbImpactTargetTypes.map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
                      </select>
                    </FieldLabel>
                    <FieldLabel label="Impacted reference"><input className={FIELD} value={impactedRef} onChange={(event) => setImpactedRef(event.target.value)} required maxLength={300} placeholder="Order number, KPI code, system identifier…" /></FieldLabel>
                    <FieldLabel label="Relationship">
                      <select className={FIELD} value={impactRelation} onChange={(event) => setImpactRelation(event.target.value as CbbImpactRelationType)}>
                        {cbbImpactRelationTypes.map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
                      </select>
                    </FieldLabel>
                    <FieldLabel label="Description (optional)"><input className={FIELD} value={impactDescription} onChange={(event) => setImpactDescription(event.target.value)} maxLength={2000} /></FieldLabel>
                    <div className="md:col-span-2"><FieldLabel label="Metadata JSON (maximum 8 KiB)"><JsonObjectInput value={impactMetadata} onChange={setImpactMetadata} disabled={Boolean(busy)} /></FieldLabel></div>
                    <div className="md:col-span-2"><button type="submit" className={PRIMARY} disabled={Boolean(busy)}>Add impact link</button></div>
                  </form>
                ) : <p className="text-xs text-slate-500">Impact link creation requires <code>ai.business.review</code>.</p>}
              </Panel>

              <Panel title="Impact trace explorer" description="Traverse readable verified/inferred entity relations up to five graph levels and inspect explicit external-impact references for the selected source.">
                <form className="grid gap-3 md:grid-cols-3" onSubmit={loadImpactTrace}>
                  <FieldLabel label="Source target type">
                    <select className={FIELD} value={traceType} onChange={(event) => setTraceType(event.target.value as CbbImpactSourceType)}>
                      {cbbImpactSourceTypes.map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
                    </select>
                  </FieldLabel>
                  <FieldLabel label="Source target UUID"><input className={FIELD + " font-mono"} value={traceId} onChange={(event) => setTraceId(event.target.value)} required maxLength={36} /></FieldLabel>
                  <FieldLabel label="Traversal depth">
                    <select className={FIELD} value={traceDepth} onChange={(event) => setTraceDepth(event.target.value)}>
                      {[1, 2, 3, 4, 5].map((value) => <option key={value} value={String(value)}>{value}</option>)}
                    </select>
                  </FieldLabel>
                  <div className="md:col-span-3"><button type="submit" className={PRIMARY} disabled={Boolean(busy) || !canRead}>{busy === "impact-trace" ? "Tracing…" : "Load impact trace"}</button></div>
                </form>
                {traceResult ? (
                  <div className="mt-5 space-y-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-lg border border-slate-200 p-3"><p className="text-[10px] uppercase text-slate-500">Graph nodes returned</p><p className="mt-1 text-xl font-bold">{records(traceResult.graph).length}</p></div>
                      <div className="rounded-lg border border-slate-200 p-3"><p className="text-[10px] uppercase text-slate-500">External impacts</p><p className="mt-1 text-xl font-bold">{records(traceResult.externalImpacts).length}</p></div>
                    </div>
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">Graph traversal</h3>
                      {records(traceResult.graph).length ? (
                        <div className="mt-2 space-y-2">{records(traceResult.graph).map((node, index) => (
                          <div key={display(node.id, String(index))} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 text-xs">
                            <span className="font-semibold">{display(node.name, display(node.term, "Graph target"))}</span>
                            <span className="text-slate-500">{display(node.entity_type, display(node.state))} · depth {display(node.depth, "0")}</span>
                          </div>
                        ))}</div>
                      ) : <p className="mt-2 text-xs text-slate-500">No traversable entity relations were returned for this source type. Explicit impacts may still be available below.</p>}
                    </div>
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">Explicit external impacts</h3>
                      {records(traceResult.externalImpacts).length ? (
                        <div className="mt-2 space-y-2">{records(traceResult.externalImpacts).map((item, index) => (
                          <div key={display(item.id, String(index))} className="rounded-lg border border-slate-200 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-sm font-semibold">{display(item.impacted_type, display(item.impactedType))} · {display(item.impacted_ref, display(item.impactedRef))}</p>
                              <Status value={display(item.impact_type, display(item.impactType, "RELATED_TO"))} />
                            </div>
                            {item.description ? <p className="mt-1 text-xs text-slate-600">{display(item.description)}</p> : null}
                          </div>
                        ))}</div>
                      ) : <p className="mt-2 text-xs text-slate-500">No explicit external impact links were found.</p>}
                    </div>
                    {traceResult.caveat ? <p className="rounded-lg border border-blue-100 bg-blue-50 p-3 text-xs leading-5 text-blue-900">{display(traceResult.caveat)}</p> : null}
                  </div>
                ) : null}
              </Panel>
            </div>
          ) : null}

          {tab === "rollback" ? (
            <div className="space-y-5">
              <Panel title="Audited blueprint rollback" description="Rollback is a two-step, owner-governed process. A request snapshots OWNER-role assignments across both the current and restore versions; every affected process owner must approve before a new immutable version can be created. The API rechecks the current version and owner assignments at execution.">
                {!canReview ? (
                  <p className="text-xs text-slate-500">Requesting rollback requires <code>ai.business.review</code> and write access to the blueprint. Each affected process must have an OWNER ACL role with an active factory member who can approve.</p>
                ) : (
                  <form className="space-y-4" onSubmit={submitRollback}>
                    <div className="grid gap-3 md:grid-cols-2">
                      <FieldLabel label="Current version (fenced by the API)">
                        <input className={FIELD + " font-mono"} value={currentVersionRow ? "v" + display(currentVersionRow.version) : "Current version unavailable"} readOnly />
                      </FieldLabel>
                      <FieldLabel label="Historical version to restore">
                        <select className={FIELD} value={rollbackSourceVersion} onChange={(event) => { setRollbackSourceVersion(event.target.value); setRollbackAcknowledged(false); }} required>
                          <option value="">Select a historical version</option>
                          {rollbackCandidates.map((version, index) => {
                            const id = display(field(version, "versionId", "version_id"), "");
                            return <option key={id || String(index)} value={id}>
                              v{display(version.version)} · {display(version.status)} · {dateTime(field(version, "createdAt", "created_at"))}
                            </option>;
                          })}
                        </select>
                      </FieldLabel>
                      <div className="md:col-span-2">
                        <FieldLabel label="Rollback reason (10–2000 characters)">
                          <textarea className={FIELD + " min-h-20"} value={rollbackReason} onChange={(event) => setRollbackReason(event.target.value)} maxLength={2000} required />
                        </FieldLabel>
                      </div>
                      <FieldLabel label="Correlation ID (optional UUID)">
                        <input className={FIELD + " font-mono"} value={rollbackCorrelation} onChange={(event) => setRollbackCorrelation(event.target.value)} maxLength={36} placeholder="External incident/change correlation UUID" />
                      </FieldLabel>
                    </div>
                    <label className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                      <input type="checkbox" className="mt-1" checked={rollbackAcknowledged} onChange={(event) => setRollbackAcknowledged(event.target.checked)} />
                      <span>
                        <strong>I acknowledge:</strong> rollback will create a new version and make it current. The backend clones graph entities, relations, processes, terms, rules, exceptions, evidence links, impact links, applicable access grants and open conflicts from the selected historical version. The prior current version remains in history.
                      </span>
                    </label>
                    {currentVersionId && rollbackCandidates.length === 0 ? (
                      <p className="text-xs text-slate-500">No historical version is available to restore for this factory.</p>
                    ) : null}
                    <button type="submit" className={DANGER} disabled={!currentVersionId || !rollbackSourceVersion || !rollbackAcknowledged || rollbackReason.trim().length < 10 || Boolean(busy)}>
                      {busy === "rollback-request" ? "Creating owner approval request…" : "Request process-owner approval"}
                    </button>
                  </form>
                )}
              </Panel>
              <Panel title="Process-owner approval queue" description="Every process in both snapshots must be covered by its assigned OWNER role. Only active members of that role can approve or reject; execution remains blocked until every requirement is approved.">
                {visibleData?.rollbackRequests.length === 0 ? <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">No rollback approval requests are visible to this user.</p> : null}
                <div className="space-y-3">
                  {visibleData?.rollbackRequests.map((requestRow, requestIndex) => {
                    const requirements = records(requestRow.requirements);
                    const requestStatus = display(requestRow.status, "UNKNOWN");
                    const requestKey = display(requestRow.id, String(requestIndex));
                    const required = Number(requestRow.requirement_count ?? requirements.length);
                    const approved = Number(requestRow.approved_count ?? requirements.filter((item) => item.decision === "APPROVE").length);
                    return (
                      <article key={requestKey} className="rounded-xl border border-slate-200 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-semibold">Request {requestKey.slice(0, 8)}… · {approved}/{required} approvals</p>
                          <span className="text-[10px] font-semibold text-slate-600">{requestStatus}</span>
                        </div>
                        <p className="mt-1 text-[10px] text-slate-500">Requested {dateTime(requestRow.requested_at)} · current version {display(requestRow.from_version_id, "").slice(0, 8)}…</p>
                        <p className="mt-2 text-xs leading-5 text-slate-700">{display(requestRow.reason)}</p>
                        {requirements.length > 0 ? <div className="mt-3 space-y-2">
                          {requirements.map((requirement, requirementIndex) => {
                            const decision = display(requirement.decision, "PENDING");
                            return (
                              <div key={display(requirement.id, String(requirementIndex))} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div>
                                    <p className="text-xs font-semibold">{display(requirement.processName)} · {display(requirement.roleCode, "OWNER")}</p>
                                    <p className="text-[10px] text-slate-500">Process {display(requirement.processId, "").slice(0, 8)}… · snapshot {display(requirement.processVersionId, "").slice(0, 8)}…</p>
                                  </div>
                                  <span className="text-[10px] font-semibold">{decision}</span>
                                </div>
                                {requestStatus === "PENDING" && decision === "PENDING" && requirement.canApprove === true && canReview ? <div className="mt-2 flex flex-wrap gap-2">
                                  <button type="button" className={PRIMARY} disabled={Boolean(busy) || rollbackApprovalReason.trim().length < 10} onClick={() => void decideRollbackOwnerRequest(requestRow, requirement, "APPROVE")}>Approve as process owner</button>
                                  <button type="button" className={DANGER} disabled={Boolean(busy) || rollbackApprovalReason.trim().length < 10} onClick={() => void decideRollbackOwnerRequest(requestRow, requirement, "REJECT")}>Reject</button>
                                </div> : null}
                                {requirement.decisionReason ? <p className="mt-2 text-[10px] text-slate-500">Decision reason: {display(requirement.decisionReason)}</p> : null}
                              </div>
                            );
                          })}
                        </div> : <p className="mt-2 text-xs text-slate-500">No processes are present in either snapshot; no owner approvals were required.</p>}
                        {requestStatus === "APPROVED" && canReview ? <button type="button" className={DANGER + " mt-3"} disabled={Boolean(busy)} onClick={() => void executeApprovedRollback(requestRow)}>{busy === "rollback-execute" ? "Executing approved rollback…" : "Execute owner-approved rollback"}</button> : null}
                      </article>
                    );
                  })}
                </div>
                <FieldLabel label="Owner decision reason (10–2000 characters)">
                  <textarea className={FIELD + " mt-1 min-h-20"} value={rollbackApprovalReason} onChange={(event) => setRollbackApprovalReason(event.target.value)} maxLength={2000} />
                </FieldLabel>
              </Panel>
              <Panel title="Rollback audit history" description="Read-only history of previous rollback events. Actor identifiers are intentionally not displayed.">
                {visibleData?.rollbackHistory.length === 0 ? <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">No rollback events recorded for this factory.</p> : null}
                <div className="space-y-2">
                  {visibleData?.rollbackHistory.map((event, index) => {
                    const fromId = display(event.from_version_id, "");
                    const restoredId = display(event.restored_from_version_id, "");
                    const toId = display(event.to_version_id, "");
                    const versionLabel = (id: string) => {
                      const version = visibleData.versions.find((item) => display(field(item, "versionId", "version_id"), "") === id);
                      return version ? "v" + display(version.version) : id.slice(0, 8) + "…";
                    };
                    return (
                      <article key={display(event.id, String(index))} className="rounded-lg border border-slate-200 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-semibold">{versionLabel(fromId)} → {versionLabel(toId)}</p>
                          <span className="text-[10px] text-slate-500">{dateTime(event.created_at)}</span>
                        </div>
                        <p className="mt-1 text-xs text-slate-600">Restored from {versionLabel(restoredId)}</p>
                        <p className="mt-2 text-xs leading-5 text-slate-700">{display(event.reason, "No rollback reason recorded.")}</p>
                      </article>
                    );
                  })}
                </div>
                <p className="mt-3 text-[10px] leading-4 text-slate-500">The API returns at most 200 rollback events. This page does not reverse, edit or delete any rollback event.</p>
              </Panel>
            </div>
          ) : null}

          {tab === "feedback" ? (
            <div className="space-y-5">
              <Panel title="Submit business-model feedback" description="Feedback is recorded separately from evidence and conflict decisions. It does not change blueprint content or approve a proposal.">
                {canFeedback ? (
                  <form className="grid gap-3 md:grid-cols-2" onSubmit={submitFeedback}>
                    <FieldLabel label="Subject type">
                      <select className={FIELD} value={feedbackSubjectType} onChange={(event) => setFeedbackSubjectType(event.target.value as CbbFeedbackSubjectType)}>
                        {cbbFeedbackSubjectTypes.map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
                      </select>
                    </FieldLabel>
                    <FieldLabel label="Subject UUID">
                      <input className={FIELD + " font-mono"} value={feedbackSubjectId} onChange={(event) => setFeedbackSubjectId(event.target.value)} maxLength={36} required />
                    </FieldLabel>
                    <FieldLabel label="Feedback type">
                      <input className={FIELD} value={feedbackType} onChange={(event) => setFeedbackType(event.target.value)} maxLength={100} required />
                    </FieldLabel>
                    <div className="md:col-span-2">
                      <FieldLabel label="Structured payload (JSON object, max 16 KiB)">
                        <JsonObjectInput value={feedbackPayload} onChange={setFeedbackPayload} disabled={Boolean(busy)} />
                      </FieldLabel>
                    </div>
                    <div className="md:col-span-2">
                      <button type="submit" className={PRIMARY} disabled={Boolean(busy)}>Submit feedback</button>
                    </div>
                  </form>
                ) : (
                  <p className="text-xs text-slate-500">The current IAM permission snapshot does not grant <code>ai.business.feedback</code>. This is separate from <code>ai.business.review</code>.</p>
                )}
              </Panel>
              <Panel
                title="My feedback history"
                description="Read-only history of feedback submitted by your current identity in the selected factory. Other submitters' records are never included."
                action={<button type="button" className={SECONDARY} onClick={() => void loadFeedbackHistory(0)} disabled={!canFeedback || feedbackHistoryLoading || Boolean(busy)}>{feedbackHistoryLoading ? "Loading…" : visibleFeedbackHistory ? "Refresh history" : "Load my feedback"}</button>}
              >
                {!canFeedback ? (
                  <p className="text-xs text-slate-500">The current IAM permission snapshot does not grant <code>ai.business.feedback</code>.</p>
                ) : null}
                {canFeedback && feedbackHistoryError ? (
                  <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">{feedbackHistoryError}</p>
                ) : null}
                {canFeedback && !visibleFeedbackHistory && !feedbackHistoryLoading ? (
                  <p className="text-xs text-slate-500">Load the history to view your submissions. The register is append-only; this page cannot edit or delete a submission.</p>
                ) : null}
                {visibleFeedbackHistory ? (
                  <>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                      <span>{visibleFeedbackHistory.total} submission(s) in this factory</span>
                      <span>Showing {visibleFeedbackHistory.items.length}</span>
                    </div>
                    {visibleFeedbackHistory.items.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-slate-300 p-5 text-center text-xs text-slate-500">No feedback has been submitted by this identity in the selected factory.</p>
                    ) : (
                      <div className="space-y-3">
                        {visibleFeedbackHistory.items.map((item, index) => (
                          <article key={display(item.id, String(index))} className="rounded-xl border border-slate-200 p-3">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <p className="text-xs font-semibold text-slate-900">{display(field(item, "feedbackType", "feedback_type"), "Feedback")} · {display(field(item, "subjectType", "subject_type"))}</p>
                                <p className="mt-1 break-all font-mono text-[10px] text-slate-500">{display(field(item, "subjectId", "subject_id"))}</p>
                              </div>
                              <time className="text-[10px] text-slate-500">{dateTime(field(item, "createdAt", "created_at"))}</time>
                            </div>
                            <div className="mt-3 flex flex-wrap items-center gap-2">
                              <Status value={field(item, "reviewStatus", "review_status") ?? "OPEN"} />
                              <span className="text-[10px] text-slate-500">Review version {display(field(item, "reviewVersion", "review_version"), "0")}</span>
                            </div>
                            <pre className="mt-3 overflow-x-auto rounded-lg bg-slate-50 p-3 text-[10px] leading-4 text-slate-700">{JSON.stringify(field(item, "payload", "payload_json") ?? {}, null, 2)}</pre>
                            {display(field(item, "changeProposalId", "change_proposal_id"), "") ? (
                              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                                <p className="text-[10px] font-bold uppercase tracking-wide text-slate-700">Linked governed change proposal</p>
                                <p className="mt-1 break-all font-mono text-xs text-slate-800">{display(field(item, "changeProposalId", "change_proposal_id"))}</p>
                                <p className="mt-1 text-[10px] text-slate-600">Status: {display(field(item, "changeProposalStatus", "change_proposal_status"))}</p>
                                <Link href="/business-model/changes" className="mt-2 inline-block text-xs font-semibold underline">Open change proposals</Link>
                              </div>
                            ) : null}
                            {field(item, "submitterResponse", "submitter_response") ? (
                              <div className="mt-3 rounded-lg border border-sky-100 bg-sky-50 p-3">
                                <p className="text-[10px] font-bold uppercase tracking-wide text-sky-900">Response from CBB reviewer</p>
                                <p className="mt-1 whitespace-pre-wrap text-xs leading-5 text-sky-950">{display(field(item, "submitterResponse", "submitter_response"))}</p>
                              </div>
                            ) : null}
                          </article>
                        ))}
                      </div>
                    )}
                    {visibleFeedbackHistory.hasMore ? (
                      <div className="mt-4">
                        <button type="button" className={SECONDARY} onClick={() => void loadFeedbackHistory(visibleFeedbackHistory.nextOffset)} disabled={feedbackHistoryLoading || Boolean(busy)}>
                          {feedbackHistoryLoading ? "Loading…" : "Load older feedback"}
                        </button>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </Panel>
              <Panel
                title="Feedback review inbox"
                description="Review feedback from other submitters in this factory. Internal decision reasons stay reviewer-only; submitter-facing responses are returned to the original author."
                action={(
                  <div className="flex flex-wrap items-center gap-2">
                    <select className={FIELD + " min-w-36"} value={feedbackReviewStatus} onChange={(event) => setFeedbackReviewStatus(event.target.value)}>
                      {["OPEN", "ACKNOWLEDGED", "IN_PROGRESS", "RESOLVED", "DISMISSED"].map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
                    </select>
                    <button type="button" className={SECONDARY} onClick={() => void loadFeedbackReviewInbox(0)} disabled={!canReview || feedbackReviewLoading || Boolean(busy)}>
                      {feedbackReviewLoading ? "Loading…" : visibleFeedbackReviewInbox ? "Refresh inbox" : "Load inbox"}
                    </button>
                  </div>
                )}
              >
                {!canReview ? (
                  <p className="text-xs text-slate-500">The current IAM permission snapshot does not grant <code>ai.business.review</code>. Feedback review is separate from feedback submission permission.</p>
                ) : null}
                {canReview && feedbackReviewError ? (
                  <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">{feedbackReviewError}</p>
                ) : null}
                {canReview && !visibleFeedbackReviewInbox && !feedbackReviewLoading ? (
                  <p className="text-xs text-slate-500">Load the inbox to review submissions for the selected factory. Your own feedback is excluded from the reviewer queue.</p>
                ) : null}
                {visibleFeedbackReviewInbox ? (
                  <>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                      <span>{visibleFeedbackReviewInbox.total} feedback item(s) · {feedbackReviewStatus.replaceAll("_", " ")}</span>
                      <span>Showing {visibleFeedbackReviewInbox.items.length}</span>
                    </div>
                    {visibleFeedbackReviewInbox.items.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-slate-300 p-5 text-center text-xs text-slate-500">No feedback matches this review state.</p>
                    ) : (
                      <div className="space-y-4">
                        {visibleFeedbackReviewInbox.items.map((item, index) => {
                          const id = display(item.id, String(index));
                          const currentStatus = display(field(item, "reviewStatus", "review_status"), "OPEN").toUpperCase();
                          const allowed = currentStatus === "OPEN" ? ["ACKNOWLEDGED", "DISMISSED"]
                            : currentStatus === "ACKNOWLEDGED" ? ["IN_PROGRESS", "RESOLVED", "DISMISSED"]
                              : currentStatus === "IN_PROGRESS" ? ["RESOLVED", "DISMISSED"] : [];
                          const existing = feedbackReviewDrafts[id];
                          const linkedProposalId = display(field(item, "changeProposalId", "change_proposal_id"), "");
                          const linkedProposalStatus = display(field(item, "changeProposalStatus", "change_proposal_status"), "").toUpperCase();
                          const canCancelLinkedProposal = Boolean(linkedProposalId) && ["PENDING", "APPROVED"].includes(linkedProposalStatus);
                          const cancellationReason = feedbackProposalCancelDrafts[id] ?? "";
                          const subjectType = display(field(item, "subjectType", "subject_type"), "").toUpperCase();
                          const canCreateProposal = ["ACKNOWLEDGED", "IN_PROGRESS"].includes(currentStatus)
                            && ["BLUEPRINT", "ENTITY", "RELATION", "PROCESS", "PROCESS_STEP", "RULE", "TERM", "EXCEPTION"].includes(subjectType)
                            && (!linkedProposalId || linkedProposalStatus === "CANCELLED");
                          const proposalDraft = feedbackProposalDrafts[id] ?? {
                            proposalType: "CORRECTION_FROM_FEEDBACK",
                            proposedState: "PROPOSED",
                            payload: "{}",
                            reason: "This proposal addresses the reviewed feedback and preserves its source link.",
                          };
                          const draft = existing ?? {
                            status: currentStatus === "OPEN" ? "ACKNOWLEDGED" : currentStatus === "ACKNOWLEDGED" ? "IN_PROGRESS" : "RESOLVED",
                            reason: "",
                            response: "",
                          };
                          return (
                            <article key={id} className="rounded-xl border border-slate-200 p-4">
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                  <p className="text-xs font-bold text-slate-900">{display(field(item, "feedbackType", "feedback_type"), "Feedback")} · {display(field(item, "subjectType", "subject_type"))}</p>
                                  <p className="mt-1 break-all font-mono text-[10px] text-slate-500">{display(field(item, "subjectId", "subject_id"))}</p>
                                  <p className="mt-1 text-[10px] text-slate-500">Submitted {dateTime(field(item, "createdAt", "created_at"))} · Author {display(field(item, "submitterUserId", "created_by"))}</p>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <Status value={currentStatus} />
                                  <span className="text-[10px] text-slate-500">Version {display(field(item, "reviewVersion", "review_version"), "0")}</span>
                                </div>
                              </div>
                              <pre className="mt-3 overflow-x-auto rounded-lg bg-slate-50 p-3 text-[10px] leading-4 text-slate-700">{JSON.stringify(field(item, "payload", "payload_json") ?? {}, null, 2)}</pre>
                              {allowed.length ? (
                                <div className="mt-4 grid gap-3 md:grid-cols-2">
                                  <FieldLabel label="Next review status">
                                    <select className={FIELD} value={draft.status} onChange={(event) => setFeedbackReviewDrafts((current) => ({
                                      ...current,
                                      [id]: { ...draft, status: event.target.value },
                                    }))}>
                                      {allowed.map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
                                    </select>
                                  </FieldLabel>
                                  <FieldLabel label="Internal decision reason (reviewers only)" hint="10–2000 characters. This is not shown in submitter history.">
                                    <textarea className={FIELD + " min-h-20"} value={draft.reason} maxLength={2000} onChange={(event) => setFeedbackReviewDrafts((current) => ({
                                      ...current,
                                      [id]: { ...draft, reason: event.target.value },
                                    }))} />
                                  </FieldLabel>
                                  <div className="md:col-span-2">
                                    <FieldLabel label="Submitter-facing response" hint="Required for RESOLVED or DISMISSED; 10–2000 characters.">
                                      <textarea className={FIELD + " min-h-20"} value={draft.response} maxLength={2000} onChange={(event) => setFeedbackReviewDrafts((current) => ({
                                        ...current,
                                        [id]: { ...draft, response: event.target.value },
                                      }))} />
                                    </FieldLabel>
                                  </div>
                                  <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-2">
                                    <button type="button" className={SECONDARY} onClick={() => void loadFeedbackReviewHistory(id)} disabled={Boolean(busy)}>
                                      {busy === id + ":feedback-review-history" ? "Loading history…" : "View review history"}
                                    </button>
                                    <button type="button" className={PRIMARY} onClick={() => void decideFeedbackReview(item)} disabled={Boolean(busy)}>
                                      {busy === id + ":feedback-review" ? "Saving…" : "Record review decision"}
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                                  <p className="text-xs text-slate-500">This feedback is terminal; its review history remains immutable.</p>
                                  <button type="button" className={SECONDARY} onClick={() => void loadFeedbackReviewHistory(id)} disabled={Boolean(busy)}>View review history</button>
                                </div>
                              )}
                              {linkedProposalId ? (
                                <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
                                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-700">Linked change proposal</p>
                                  <p className="mt-1 break-all font-mono text-xs text-slate-800">{linkedProposalId}</p>
                                  <p className="mt-1 text-[10px] text-slate-600">Proposal status: {display(field(item, "changeProposalStatus", "change_proposal_status"))}</p>
                                  <Link href="/business-model/changes" className="mt-2 inline-block text-xs font-semibold underline">Open change proposals</Link>
                                  {canCancelLinkedProposal ? (
                                    <div className="mt-3 border-t border-slate-200 pt-3">
                                      <p className="text-[10px] leading-4 text-slate-600">
                                        Cancel only if this unpromoted proposal is no longer valid or its source version has become stale. Cancellation does not alter the active blueprint.
                                      </p>
                                      <FieldLabel label="Cancellation reason (10–2000 characters)">
                                        <textarea
                                          className={FIELD + " mt-2 min-h-20"}
                                          value={cancellationReason}
                                          maxLength={2000}
                                          onChange={(event) => setFeedbackProposalCancelDrafts((current) => ({
                                            ...current,
                                            [id]: event.target.value,
                                          }))}
                                        />
                                      </FieldLabel>
                                      <div className="mt-2 flex justify-end">
                                        <button
                                          type="button"
                                          className={SECONDARY}
                                          onClick={() => void cancelFeedbackChangeProposal(item)}
                                          disabled={Boolean(busy) || cancellationReason.trim().length < 10}
                                        >
                                          {busy === id + ":feedback-proposal-cancel" ? "Cancelling…" : "Cancel unpromoted proposal"}
                                        </button>
                                      </div>
                                    </div>
                                  ) : null}
                                </div>
                              ) : canCreateProposal ? (
                                <div className="mt-4 rounded-xl border border-blue-100 bg-blue-50/40 p-3">
                                  <h3 className="text-xs font-bold text-slate-900">{linkedProposalStatus === "CANCELLED" ? "Replace cancelled change proposal" : "Start a governed change proposal"}</h3>
                                  <p className="mt-1 text-[10px] leading-4 text-slate-600">{linkedProposalStatus === "CANCELLED" ? "The new proposal will retain an explicit link to the cancelled predecessor and pin to the current blueprint version. It starts pending; review and promotion remain separate." : "This does not change the active blueprint. The proposal remains pending until separately reviewed, evidence-admissible and promoted."}</p>
                                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                                    <FieldLabel label="Proposal type">
                                      <input className={FIELD} value={proposalDraft.proposalType} maxLength={100} onChange={(event) => setFeedbackProposalDrafts((current) => ({
                                        ...current,
                                        [id]: { ...proposalDraft, proposalType: event.target.value },
                                      }))} />
                                    </FieldLabel>
                                    <FieldLabel label="Proposed evidence state">
                                      <select className={FIELD} value={proposalDraft.proposedState} onChange={(event) => setFeedbackProposalDrafts((current) => ({
                                        ...current,
                                        [id]: { ...proposalDraft, proposedState: event.target.value },
                                      }))}>
                                        {["VERIFIED", "INFERRED", "PROPOSED", "CONFLICTING", "STALE"].map((value) => <option key={value} value={value}>{value}</option>)}
                                      </select>
                                    </FieldLabel>
                                    <div className="md:col-span-2">
                                      <FieldLabel label="Proposed payload (JSON object)">
                                        <JsonObjectInput value={proposalDraft.payload} onChange={(value) => setFeedbackProposalDrafts((current) => ({
                                          ...current,
                                          [id]: { ...proposalDraft, payload: value },
                                        }))} disabled={Boolean(busy)} />
                                      </FieldLabel>
                                    </div>
                                    <div className="md:col-span-2">
                                      <FieldLabel label="Proposal rationale (10–2000 characters)">
                                        <textarea className={FIELD + " min-h-20"} value={proposalDraft.reason} maxLength={2000} onChange={(event) => setFeedbackProposalDrafts((current) => ({
                                          ...current,
                                          [id]: { ...proposalDraft, reason: event.target.value },
                                        }))} />
                                      </FieldLabel>
                                    </div>
                                    <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-2">
                                      <span className="text-[10px] text-slate-500">Source feedback and target are fixed by the server.</span>
                                      <button type="button" className={PRIMARY} onClick={() => void createFeedbackChangeProposal(item)}
                                        disabled={Boolean(busy) || proposalDraft.reason.trim().length < 10 || !proposalDraft.proposalType.trim()}>
                                        {busy === id + ":feedback-proposal" ? "Creating proposal…" : linkedProposalStatus === "CANCELLED" ? "Create replacement proposal" : "Create pending proposal"}
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              ) : null}
                              {feedbackReviewHistory?.id === id ? (
                                <div className="mt-4 border-t border-slate-100 pt-3">
                                  <h3 className="text-xs font-bold text-slate-900">Append-only review history</h3>
                                  {feedbackReviewHistory.error ? <p role="alert" className="mt-2 text-xs text-rose-700">{feedbackReviewHistory.error}</p> : null}
                                  {feedbackReviewHistory.items.map((event, eventIndex) => (
                                    <div key={display(event.id, String(eventIndex))} className="mt-2 rounded-lg bg-slate-50 p-3">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <Status value={field(event, "reviewStatus", "review_status")} />
                                        <span className="text-[10px] text-slate-500">v{display(field(event, "reviewVersion", "review_version"))} · {dateTime(field(event, "reviewedAt", "reviewed_at"))}</span>
                                      </div>
                                      <p className="mt-2 text-xs leading-5 text-slate-700">{display(field(event, "decisionReason", "decision_reason"))}</p>
                                      {field(event, "submitterResponse", "submitter_response") ? <p className="mt-2 text-xs leading-5 text-sky-800">Submitter response: {display(field(event, "submitterResponse", "submitter_response"))}</p> : null}
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                            </article>
                          );
                        })}
                      </div>
                    )}
                    {visibleFeedbackReviewInbox.hasMore ? (
                      <div className="mt-4">
                        <button type="button" className={SECONDARY} onClick={() => void loadFeedbackReviewInbox(visibleFeedbackReviewInbox.nextOffset)} disabled={feedbackReviewLoading || Boolean(busy)}>
                          {feedbackReviewLoading ? "Loading…" : "Load more feedback"}
                        </button>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </Panel>
            </div>
          ) : null}
        </>
      ) : null}

      <footer className="mt-6 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-600">
        All reads and writes use the shared authenticated workspace session and active factory. Read operations require <code>ai.business.read</code>; governance mutations and rollback require <code>ai.business.review</code>; feedback submission separately requires <code>ai.business.feedback</code>. The backend remains authoritative for tenant/factory scope, target-level ACL, current blueprint version, optimistic version checks, canonical-term eligibility, evidence attachment, immutable audit history and decision conflicts. MARK_STALE creates a governed pending change proposal; it does not directly alter the published blueprint.
      </footer>
    </main>
  );
}
