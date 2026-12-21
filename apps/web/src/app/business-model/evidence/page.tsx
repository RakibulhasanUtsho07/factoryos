"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import {
  cbbEvidenceLinkTypes,
  cbbEvidenceStates,
  cbbEvidenceVisibilities,
  cbbTargetTypes,
  createCbbGovernanceClient,
} from "@/lib/cbb-governance-workbench.mjs";
import type {
  CbbCreateEvidenceInput,
  CbbEvidenceLinkType,
  CbbEvidenceState,
  CbbEvidenceVisibility,
  CbbEvidenceReviewDecision,
  CbbTargetType,
} from "@/lib/cbb-governance-workbench.mjs";

type Row = Record<string, unknown>;
type Notice = { tone: "success" | "error"; message: string };
type EvidenceResult = { key: string; items: Row[]; total: number; error: string };
type HistoryResult = { evidenceId: string; revisions: Row[]; reviewDecisions: Row[]; error: string };

const PAGE_SIZE = 50;
const RESEARCH_IMPORT_PAGE_SIZE = 100;
const MAX_RESEARCH_IMPORT_OFFSET = 100_000;
const FIELD = "min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-400";
const PRIMARY = "inline-flex min-h-9 items-center justify-center rounded-lg bg-slate-950 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY = "inline-flex min-h-9 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";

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
function dateTime(value: unknown): string {
  if (typeof value !== "string" || !value) return "Not recorded";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "The evidence operation could not be completed.";
}
function localDateTime(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function safeRevision(value: Row): string {
  return display(value.revision, display(value.revision_no, "1"));
}

export default function BusinessModelEvidenceWorkbenchPage() {
  const { status: sessionStatus, snapshot, activeFactoryId, request, hasPermission } = useFactoryOsSession();
  const connected = sessionStatus === "connected" && snapshot !== null && Boolean(activeFactoryId);
  const canRead = connected && hasPermission("ai.business.read");
  const canReview = connected && hasPermission("ai.business.review");
  const canImportResearch = canReview && hasPermission("research.review");
  const permissionKey = snapshot?.permissions.map((permission) => permission.code).sort().join(",") ?? "";

  const [visibility, setVisibility] = useState<CbbEvidenceVisibility>("INTERNAL");
  const [stateFilter, setStateFilter] = useState<CbbEvidenceState | "">("");
  const [sourceTypeFilter, setSourceTypeFilter] = useState("");
  const [page, setPage] = useState(0);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [evidenceResult, setEvidenceResult] = useState<EvidenceResult | null>(null);
  const [history, setHistory] = useState<HistoryResult | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  const [sourceType, setSourceType] = useState("DOCUMENT");
  const [sourceRef, setSourceRef] = useState("");
  const [sourceKey, setSourceKey] = useState("");
  const [sourceSystem, setSourceSystem] = useState("");
  const [sourceRecordId, setSourceRecordId] = useState("");
  const [sourceVersion, setSourceVersion] = useState("");
  const [sourceUri, setSourceUri] = useState("");
  const [sourceTimestamp, setSourceTimestamp] = useState(localDateTime);
  const [contentHash, setContentHash] = useState("");
  const [evidenceGrade, setEvidenceGrade] = useState("");
  const [confidence, setConfidence] = useState("");
  const [evidenceState, setEvidenceState] = useState<CbbEvidenceState>("PROPOSED");
  const [createVisibility, setCreateVisibility] = useState<CbbEvidenceVisibility>("INTERNAL");
  const [metadataText, setMetadataText] = useState("{}");
  const [supersedesEvidenceId, setSupersedesEvidenceId] = useState("");
  const [revisionMode, setRevisionMode] = useState(false);
  const [researchImportDocuments, setResearchImportDocuments] = useState<Row[]>([]);
  const [researchImportLoading, setResearchImportLoading] = useState(true);
  const [researchImportError, setResearchImportError] = useState("");
  const [researchImportDocumentId, setResearchImportDocumentId] = useState("");
  const [researchImportPage, setResearchImportPage] = useState(0);
  const [researchImportTotal, setResearchImportTotal] = useState(0);
  const [researchImportTargetType, setResearchImportTargetType] = useState<CbbTargetType>("ENTITY");
  const [researchImportTargetId, setResearchImportTargetId] = useState("");
  const [researchImportTargets, setResearchImportTargets] = useState<Row[]>([]);
  const [researchImportTargetError, setResearchImportTargetError] = useState("");
  const [researchImportLinkType, setResearchImportLinkType] = useState<CbbEvidenceLinkType>("SUPPORTS");
  const [researchImportReason, setResearchImportReason] = useState("");


  const [selectedEvidenceId, setSelectedEvidenceId] = useState("");
  const [targetType, setTargetType] = useState<CbbTargetType>("ENTITY");
  const [targetId, setTargetId] = useState("");
  const [linkType, setLinkType] = useState<CbbEvidenceLinkType>("SUPPORTS");
  const [linkReason, setLinkReason] = useState("");
  const [reviewingEvidenceId, setReviewingEvidenceId] = useState("");
  const [reviewDecision, setReviewDecision] = useState<CbbEvidenceReviewDecision>("ACCEPT");
  const [reviewReason, setReviewReason] = useState("");

  const client = useMemo(() => createCbbGovernanceClient({ request }), [request]);
  const queryKey = [activeFactoryId, permissionKey, visibility, stateFilter, sourceTypeFilter, page, refreshVersion].join("|");
  const visibleResult = evidenceResult?.key === queryKey ? evidenceResult : null;
  const researchImportTargetOptions = researchImportTargets.filter((item) =>
    display(item.targetType, "").toUpperCase() === researchImportTargetType,
  );
  const selectedResearchImportTargetId = researchImportTargetId
    || display(researchImportTargetOptions[0]?.id, "");
  const researchImportMaxPage = Math.floor(MAX_RESEARCH_IMPORT_OFFSET / RESEARCH_IMPORT_PAGE_SIZE);
  const researchImportHasUnreachableRemainder = researchImportPage >= researchImportMaxPage
    && researchImportPage * RESEARCH_IMPORT_PAGE_SIZE + researchImportDocuments.length < researchImportTotal;
  const researchImportUnreachableCount = researchImportHasUnreachableRemainder
    ? researchImportTotal - (researchImportPage * RESEARCH_IMPORT_PAGE_SIZE + researchImportDocuments.length)
    : 0;

  useEffect(() => {
    if (!canRead || (visibility === "RESTRICTED" && !canReview)) return () => undefined;
    let live = true;
    const query = {
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
      ...(stateFilter ? { state: stateFilter } : {}),
      ...(sourceTypeFilter.trim() ? { sourceType: sourceTypeFilter.trim() } : {}),
    };
    const load = visibility === "RESTRICTED"
      ? client.listRestrictedEvidence(query)
      : client.listEvidence(query);
    void load.then((payload) => {
      if (!live) return;
      const data = object(payload);
      setEvidenceResult({
        key: queryKey,
        items: records(data.items),
        total: typeof data.total === "number" && Number.isFinite(data.total) ? data.total : 0,
        error: "",
      });
    }).catch((error: unknown) => {
      if (live) setEvidenceResult({ key: queryKey, items: [], total: 0, error: errorText(error) });
    });
    return () => { live = false; };
  }, [canRead, canReview, client, page, queryKey, sourceTypeFilter, stateFilter, visibility]);

  useEffect(() => {
    if (!canImportResearch) return () => undefined;
    let live = true;
    void Promise.allSettled([
      client.listImportableResearchDocuments({ limit: RESEARCH_IMPORT_PAGE_SIZE, offset: researchImportPage * RESEARCH_IMPORT_PAGE_SIZE }),
      client.listAccessTargets(),
    ]).then(([documentResult, targetResult]) => {
      if (!live) return;
      if (documentResult.status === "fulfilled") {
        const data = object(documentResult.value);
        const next = records(data.items);
        setResearchImportTotal(typeof data.total === "number" && Number.isFinite(data.total) ? data.total : 0);
        setResearchImportDocuments(next);
        setResearchImportError("");
        setResearchImportDocumentId((current) =>
          current && next.some((item) => display(item.documentId, "") === current)
            ? current
            : display(next[0]?.documentId, ""),
        );
      } else {
        setResearchImportDocuments([]);
        setResearchImportTotal(0);
        setResearchImportDocumentId("");
        setResearchImportError(errorText(documentResult.reason));
      }
      if (targetResult.status === "fulfilled") {
        const nextTargets = records(object(targetResult.value).items);
        setResearchImportTargets(nextTargets);
        setResearchImportTargetError("");
        setResearchImportTargetId((current) =>
          current && nextTargets.some((item) => display(item.id, "") === current)
            ? current
            : "",
        );
      } else {
        setResearchImportTargets([]);
        setResearchImportTargetError(errorText(targetResult.reason));
      }
    }).finally(() => {
      if (live) setResearchImportLoading(false);
    });
    return () => { live = false; };
  }, [canImportResearch, client, refreshVersion, researchImportPage]);


  async function submitEvidence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      let parsedMetadata: unknown;
      try { parsedMetadata = JSON.parse(metadataText); } catch { throw new Error("Metadata must be valid JSON."); }
      if (!parsedMetadata || typeof parsedMetadata !== "object" || Array.isArray(parsedMetadata)) {
        throw new Error("Metadata must be a JSON object.");
      }
      const timestamp = new Date(sourceTimestamp);
      if (!Number.isFinite(timestamp.getTime())) throw new Error("Choose a valid source timestamp.");
      const payload: CbbCreateEvidenceInput = {
        sourceType,
        sourceRef,
        sourceTimestamp: timestamp.toISOString(),
        contentHash,
        state: evidenceState,
        visibility: createVisibility,
        metadata: parsedMetadata as Record<string, unknown>,
        ...(sourceKey.trim() ? { sourceKey: sourceKey.trim() } : {}),
        ...(sourceSystem.trim() ? { sourceSystem: sourceSystem.trim() } : {}),
        ...(sourceRecordId.trim() ? { sourceRecordId: sourceRecordId.trim() } : {}),
        ...(sourceVersion.trim() ? { sourceVersion: sourceVersion.trim() } : {}),
        ...(sourceUri.trim() ? { sourceUri: sourceUri.trim() } : {}),
        ...(evidenceGrade.trim() ? { evidenceGrade: evidenceGrade.trim() } : {}),
        ...(confidence !== "" ? { confidence: Number(confidence) } : {}),
        ...(supersedesEvidenceId ? { supersedesEvidenceId } : {}),
      };
      const result = object(await client.createEvidence(payload));
      const replayed = result.replayed === true;
      setNotice({
        tone: "success",
        message: replayed
          ? "This source revision already exists with the same content hash; the backend returned the existing evidence record."
          : "Evidence source recorded. The backend assigned its revision and immutable provenance record.",
      });
      setVisibility(createVisibility);
      setPage(0);
      setSourceRef("");
      setSourceKey("");
      setContentHash("");
      setMetadataText("{}");
      setSupersedesEvidenceId("");
      setRevisionMode(false);
      setRefreshVersion((value) => value + 1);
    } catch (error) {
      setNotice({ tone: "error", message: errorText(error) });
    } finally {
      setBusy(false);
    }
  }


  async function submitResearchImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const selected = researchImportDocuments.find((item) => display(item.documentId, "") === researchImportDocumentId);
    if (!selected) {
      setNotice({ tone: "error", message: "Select an eligible Research document before importing." });
      return;
    }
    setNotice(null);
    setBusy(true);
    try {
      const result = object(await client.importResearchDocument({
        sourceId: display(selected.sourceId, ""),
        documentId: display(selected.documentId, ""),
        targetType: researchImportTargetType,
        targetId: selectedResearchImportTargetId,
        linkType: researchImportLinkType,
        ...(researchImportReason.trim() ? { reason: researchImportReason.trim() } : {}),
      }));
      const link = object(result.link);
      const conflictId = display(link.conflictId, "");
      setNotice({
        tone: "success",
        message: "Research provenance imported and linked. CBB evidence is PROPOSED and RESTRICTED; only provenance metadata and digests were copied, never document text."
          + (result.replayed === true ? " This was an idempotent replay." : "")
          + (conflictId ? " The relationship is associated with open conflict " + conflictId + "." : ""),
      });
      setVisibility("RESTRICTED");
      setPage(0);
      setResearchImportReason("");
      setRefreshVersion((value) => value + 1);
    } catch (error) {
      setNotice({ tone: "error", message: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  function prepareRevision(evidence: Row) {
    setSourceType(display(evidence.sourceType, "DOCUMENT"));
    setSourceRef(display(evidence.sourceRef, ""));
    setSourceKey(display(evidence.sourceKey, ""));
    setSourceSystem(display(evidence.sourceSystem, ""));
    setSourceRecordId(display(evidence.sourceRecordId, ""));
    setSourceVersion(display(evidence.sourceVersion, ""));
    setEvidenceGrade(display(evidence.evidenceGrade, ""));
    setConfidence(evidence.confidence === null || evidence.confidence === undefined ? "" : String(evidence.confidence));
    setEvidenceState("PROPOSED");
    setCreateVisibility(visibility);
    setSupersedesEvidenceId(display(evidence.id, ""));
    setSourceTimestamp(localDateTime());
    setRevisionMode(true);
    setNotice({ tone: "success", message: "Revision mode: the source key and prior evidence record are retained. Enter the new timestamp and content hash." });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function loadHistory(evidenceId: string) {
    setNotice(null);
    try {
      const response = object(await client.getEvidenceHistory({ evidenceId, visibility }));
      setHistory({
        evidenceId,
        revisions: records(response.revisions),
        reviewDecisions: records(response.reviewDecisions),
        error: "",
      });
    } catch (error) {
      setHistory({ evidenceId, revisions: [], reviewDecisions: [], error: errorText(error) });
    }
  }

  async function submitEvidenceReview(event: FormEvent<HTMLFormElement>, evidence: Row) {
    event.preventDefault();
    const evidenceId = display(evidence.id, "");
    const revisionNo = Number(display(evidence.revision, display(evidence.revision_no, "1")));
    const reason = reviewReason.trim();
    if (!evidenceId || !Number.isInteger(revisionNo) || revisionNo < 1 || reason.length < 10 || reason.length > 2000) {
      setNotice({ tone: "error", message: "A current evidence revision and a 10–2,000 character decision reason are required." });
      return;
    }
    setNotice(null);
    setBusy(true);
    try {
      const result = object(await client.reviewEvidence({
        evidenceId,
        decision: reviewDecision,
        expectedRevisionNo: revisionNo,
        reason,
      }));
      setNotice({
        tone: "success",
        message: "CBB evidence review recorded: " + display(result.decision, reviewDecision) +
          ". The source evidence remains PROPOSED and immutable; no Business Blueprint graph state was changed.",
      });
      setReviewingEvidenceId("");
      setReviewReason("");
      setRefreshVersion((value) => value + 1);
      setHistory(null);
    } catch (error) {
      setNotice({ tone: "error", message: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  async function submitLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      await client.createEvidenceLink({
        evidenceId: selectedEvidenceId,
        targetType,
        targetId,
        linkType,
        ...(linkReason.trim() ? { reason: linkReason.trim() } : {}),
      });
      setNotice({ tone: "success", message: "Evidence link recorded. The API validated the active blueprint target and handled any resulting conflict state." });
      setTargetId("");
      setLinkReason("");
      setSelectedEvidenceId("");
      setRefreshVersion((value) => value + 1);
    } catch (error) {
      setNotice({ tone: "error", message: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  const pages = Math.max(1, Math.ceil((visibleResult?.total ?? 0) / PAGE_SIZE));

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-8 text-slate-900 sm:px-6 lg:px-8">
      <header className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand-700">FactoryOS · AI / Business Model</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Evidence Intake, Review & Linkage</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            Record source provenance, maintain hash-fenced revisions, review proposed claims independently, link evidence to the active blueprint and inspect the decision history.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/business-model" className={SECONDARY}>Back to Business Model</Link>
          <button type="button" className={SECONDARY} onClick={() => setRefreshVersion((v) => v + 1)} disabled={!canRead || busy}>Refresh</button>
        </div>
      </header>

      {!connected ? (
        <div role="alert" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Connect through the shared session page and select an active factory before opening evidence governance.
        </div>
      ) : null}
      {connected && !canRead ? (
        <div role="alert" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          The current permission snapshot does not grant <code>ai.business.read</code>.
        </div>
      ) : null}
      {notice ? (
        <div role="status" className={"mb-5 rounded-xl border p-4 text-sm " + (notice.tone === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-rose-200 bg-rose-50 text-rose-900")}>
          {notice.message}
        </div>
      ) : null}

      {canRead ? (
        <div className="space-y-5">
          <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-100 px-5 py-4">
              <h2 className="text-sm font-bold text-slate-950">Record source evidence</h2>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                {revisionMode ? "A new revision will keep the selected source key and reference its prior immutable evidence record." : "New evidence is stored with an immutable source timestamp and SHA-256 content digest. Existing source keys are revision-fenced."}
              </p>
            </div>
            {!canReview ? (
              <div className="p-5 text-sm text-slate-500">Recording and linking evidence require the factory-scoped <code>ai.business.review</code> permission.</div>
            ) : (
              <form className="grid gap-4 p-5 md:grid-cols-2" onSubmit={submitEvidence}>
                <label className="block text-xs font-semibold text-slate-700">Source type
                  <input className={FIELD + " mt-1.5"} value={sourceType} onChange={(e) => setSourceType(e.target.value)} required maxLength={100} disabled={busy || revisionMode} />
                </label>
                {revisionMode ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                    Existing source reference retained for this revision. The reference itself is intentionally not shown.
                  </div>
                ) : (
                  <label className="block text-xs font-semibold text-slate-700">Source reference
                    <input className={FIELD + " mt-1.5"} value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} required maxLength={1000} disabled={busy} placeholder="Document code, record key or source URI" />
                  </label>
                )}
                <label className="block text-xs font-semibold text-slate-700">Source key <span className="font-normal text-slate-500">(optional stable revision key)</span>
                  <input className={FIELD + " mt-1.5"} value={sourceKey} onChange={(e) => setSourceKey(e.target.value)} maxLength={1000} disabled={busy || revisionMode} />
                </label>
                <label className="block text-xs font-semibold text-slate-700">Source timestamp
                  <input type="datetime-local" className={FIELD + " mt-1.5"} value={sourceTimestamp} onChange={(e) => setSourceTimestamp(e.target.value)} required disabled={busy} />
                </label>
                <label className="block text-xs font-semibold text-slate-700">SHA-256 content hash
                  <input className={FIELD + " mt-1.5 font-mono"} value={contentHash} onChange={(e) => setContentHash(e.target.value)} required minLength={64} maxLength={64} pattern="[A-Fa-f0-9]{64}" title="Enter exactly 64 hexadecimal characters" disabled={busy} />
                </label>
                <label className="block text-xs font-semibold text-slate-700">Source URI <span className="font-normal text-slate-500">(optional HTTP/HTTPS)</span>
                  <input className={FIELD + " mt-1.5"} value={sourceUri} onChange={(e) => setSourceUri(e.target.value)} maxLength={2000} type="url" disabled={busy} placeholder="https://…" />
                </label>
                <label className="block text-xs font-semibold text-slate-700">Source system
                  <input className={FIELD + " mt-1.5"} value={sourceSystem} onChange={(e) => setSourceSystem(e.target.value)} maxLength={150} disabled={busy} placeholder="QMS / ERP / MES" />
                </label>
                <label className="block text-xs font-semibold text-slate-700">Source record ID
                  <input className={FIELD + " mt-1.5"} value={sourceRecordId} onChange={(e) => setSourceRecordId(e.target.value)} maxLength={300} disabled={busy} />
                </label>
                <label className="block text-xs font-semibold text-slate-700">Source version
                  <input className={FIELD + " mt-1.5"} value={sourceVersion} onChange={(e) => setSourceVersion(e.target.value)} maxLength={150} disabled={busy} />
                </label>
                <label className="block text-xs font-semibold text-slate-700">Evidence grade
                  <input className={FIELD + " mt-1.5"} value={evidenceGrade} onChange={(e) => setEvidenceGrade(e.target.value)} maxLength={50} disabled={busy} placeholder="PRIMARY / SECONDARY" />
                </label>
                <label className="block text-xs font-semibold text-slate-700">Confidence (0–1)
                  <input type="number" className={FIELD + " mt-1.5"} value={confidence} onChange={(e) => setConfidence(e.target.value)} min="0" max="1" step="0.01" disabled={busy} />
                </label>
                <label className="block text-xs font-semibold text-slate-700">Evidence state
                  <select className={FIELD + " mt-1.5"} value={evidenceState} onChange={(e) => setEvidenceState(e.target.value as CbbEvidenceState)} disabled={busy}>
                    {cbbEvidenceStates.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-700">Visibility
                  <select className={FIELD + " mt-1.5"} value={createVisibility} onChange={(e) => setCreateVisibility(e.target.value as CbbEvidenceVisibility)} disabled={busy || revisionMode}>
                    {cbbEvidenceVisibilities.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-700 md:col-span-2">Metadata (JSON object, max 16 KiB)
                  <textarea className={FIELD + " mt-1.5 min-h-24 font-mono text-xs"} value={metadataText} onChange={(e) => setMetadataText(e.target.value)} spellCheck={false} disabled={busy} />
                </label>
                {revisionMode ? (
                  <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900 md:col-span-2">
                    Revision mode is active. The previous evidence ID and source key are retained internally; the reference is not displayed in the evidence register.
                    <button type="button" className="ml-2 font-semibold underline" onClick={() => { setRevisionMode(false); setSupersedesEvidenceId(""); setSourceRef(""); setSourceKey(""); }} disabled={busy}>Cancel revision</button>
                  </div>
                ) : null}
                <div className="flex flex-wrap gap-2 md:col-span-2">
                  <button type="submit" className={PRIMARY} disabled={busy}>{busy ? "Recording…" : revisionMode ? "Record new revision" : "Record evidence"}</button>
                  <button type="button" className={SECONDARY} onClick={() => { setSourceRef(""); setSourceKey(""); setContentHash(""); setMetadataText("{}"); setSupersedesEvidenceId(""); setRevisionMode(false); }} disabled={busy}>Clear source form</button>
                </div>
              </form>
            )}
          </section>


          {canImportResearch ? (
            <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="border-b border-slate-100 px-5 py-4">
                <h2 className="text-sm font-bold text-slate-950">Import an eligible Research document</h2>
                <p className="mt-1 text-xs leading-5 text-slate-500">
                  The directory includes only tenant-owned documents with current approved reuse rights, stored content and a latest VERIFIED authenticity check independently ACCEPTED by another reviewer. The API rechecks these gates during import.
                </p>
              </div>
              <form className="grid gap-4 p-5 md:grid-cols-2" onSubmit={submitResearchImport}>
                <label className="block text-xs font-semibold text-slate-700 md:col-span-2">Eligible Research document
                  <select className={FIELD + " mt-1.5"} value={researchImportDocumentId} onChange={(e) => setResearchImportDocumentId(e.target.value)} disabled={busy || researchImportLoading || researchImportDocuments.length === 0} required>
                    <option value="">Select a currently eligible document</option>
                    {researchImportDocuments.map((item) => (
                      <option key={display(item.documentId)} value={display(item.documentId)}>
                        {display(item.title)} — {display(item.originalFilename)} · source r{display(item.sourceRevision)} / rights v{display(item.rightsVersion)}
                      </option>
                    ))}
                  </select>
                  {researchImportLoading ? <span className="mt-1 block font-normal text-slate-500">Checking current Research source eligibility…</span> : null}
                  {!researchImportLoading && researchImportDocuments.length === 0 && !researchImportError ? <span className="mt-1 block font-normal text-slate-500">No document currently meets every import gate.</span> : null}
                  {researchImportError ? <span role="alert" className="mt-1 block font-normal text-rose-700">{researchImportError}</span> : null}
                </label>
                <label className="block text-xs font-semibold text-slate-700">CBB target type
                  <select className={FIELD + " mt-1.5"} value={researchImportTargetType} onChange={(e) => { setResearchImportTargetType(e.target.value as CbbTargetType); setResearchImportTargetId(""); }} disabled={busy}>
                    {cbbTargetTypes.map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
                  </select>
                </label>
                <div className="block text-xs font-semibold text-slate-700">
                  <label htmlFor="research-import-target-picker">Visible CBB target</label>
                  {researchImportTargetOptions.length ? (
                    <select id="research-import-target-picker" className={FIELD + " mt-1.5"} value={selectedResearchImportTargetId} onChange={(e) => setResearchImportTargetId(e.target.value)} disabled={busy}>
                      {researchImportTargetOptions.map((item) => (
                        <option key={display(item.id)} value={display(item.id)}>
                          {display(item.label)}{item.detail ? " · " + display(item.detail) : ""}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="mt-1.5 rounded-lg border border-amber-200 bg-amber-50 p-3 font-normal text-amber-900">
                      No ACL-visible target options are available for this type. Enter a UUID from the owning workbench; the API will revalidate it.
                    </p>
                  )}
                  {researchImportTargetError ? <p role="alert" className="mt-1 font-normal text-rose-700">Target directory unavailable: {researchImportTargetError}</p> : null}
                  <input aria-label="CBB target UUID" className={FIELD + " mt-1.5 font-mono"} value={selectedResearchImportTargetId} onChange={(e) => setResearchImportTargetId(e.target.value)} required maxLength={36} disabled={busy} placeholder="Select above or paste a UUID" />
                  <span className="mt-1 block font-normal text-slate-500">Visible options are filtered by the active factory&apos;s target ACL. The API still checks the target again at import.</span>
                </div>
                <label className="block text-xs font-semibold text-slate-700">Relationship
                  <select className={FIELD + " mt-1.5"} value={researchImportLinkType} onChange={(e) => setResearchImportLinkType(e.target.value as CbbEvidenceLinkType)} disabled={busy}>
                    {cbbEvidenceLinkTypes.map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-700">Reviewer rationale (optional)
                  <textarea className={FIELD + " mt-1.5 min-h-20"} value={researchImportReason} onChange={(e) => setResearchImportReason(e.target.value)} maxLength={1000} disabled={busy} />
                </label>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-600 md:col-span-2">
                  Import creates PROPOSED / RESTRICTED CBB evidence. Research provider identity acceptance is not approval of a CBB claim. No raw document bytes or extracted text are copied; the import records provenance and digest metadata only.
                </div>
                <div className="flex flex-wrap items-center gap-2 md:col-span-2">
                  <button type="submit" className={PRIMARY} disabled={busy || researchImportLoading || !researchImportDocumentId || !selectedResearchImportTargetId.trim()}>
                    {busy ? "Importing…" : "Import and link Research evidence"}
                  </button>
                  <div className="flex flex-wrap items-center gap-2 md:col-span-2">
                    <span className="mr-auto text-[11px] text-slate-500">
                      {researchImportTotal === 0 ? "No eligible documents" : "Page " + (researchImportPage + 1) + " · " + researchImportDocuments.length + " shown · " + researchImportTotal + " eligible"}
                    </span>
                    <button type="button" className={SECONDARY} disabled={busy || researchImportLoading || researchImportPage === 0} onClick={() => { setResearchImportLoading(true); setResearchImportPage((value) => Math.max(0, value - 1)); }}>
                      Previous
                    </button>
                    {researchImportHasUnreachableRemainder ? (
                      <span className="text-[11px] text-amber-700">
                        Maximum directory offset reached (100,000). {researchImportUnreachableCount.toLocaleString()} eligible record(s) remain beyond this page; narrow the Research eligibility set to browse a smaller result window.
                      </span>
                    ) : null}
                    <button type="button" className={SECONDARY} disabled={busy || researchImportLoading || researchImportPage >= researchImportMaxPage || (researchImportPage + 1) * RESEARCH_IMPORT_PAGE_SIZE >= researchImportTotal} onClick={() => { setResearchImportLoading(true); setResearchImportPage((value) => value + 1); }}>
                      Next
                    </button>
                  </div>
                  <button type="button" className={SECONDARY} onClick={() => { setResearchImportLoading(true); setRefreshVersion((value) => value + 1); }} disabled={busy || researchImportLoading}>
                    Refresh eligible documents
                  </button>
                </div>
              </form>
            </section>
          ) : null}

          <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-100 px-5 py-4">
              <div>
                <h2 className="text-sm font-bold text-slate-950">Evidence register</h2>
                <p className="mt-1 text-xs leading-5 text-slate-500">Only provenance-safe fields are displayed. Raw source references, hashes and metadata are not shown in the register.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <label className="text-xs font-semibold text-slate-700">Visibility
                  <select className="mt-1 block min-h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs" value={visibility} onChange={(e) => { setVisibility(e.target.value as CbbEvidenceVisibility); setPage(0); setHistory(null); }} disabled={!canReview && visibility === "INTERNAL"}>
                    <option value="INTERNAL">Internal</option>
                    {canReview ? <option value="RESTRICTED">Restricted</option> : null}
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-700">State
                  <select className="mt-1 block min-h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs" value={stateFilter} onChange={(e) => { setStateFilter(e.target.value as CbbEvidenceState | ""); setPage(0); }}>
                    <option value="">All states</option>
                    {cbbEvidenceStates.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-700">Source type
                  <input className="mt-1 block min-h-9 w-36 rounded-lg border border-slate-300 bg-white px-2.5 text-xs" value={sourceTypeFilter} onChange={(e) => { setSourceTypeFilter(e.target.value); setPage(0); }} maxLength={100} placeholder="Any type" />
                </label>
              </div>
            </div>
            <div className="space-y-3 p-5">
              {visibility === "RESTRICTED" && !canReview ? (
                <p className="text-sm text-slate-500">Restricted evidence requires <code>ai.business.review</code>.</p>
              ) : null}
              {visibleResult?.error ? <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">{visibleResult.error}</div> : null}
              {!visibleResult ? <p className="py-7 text-center text-sm text-slate-500">Loading evidence register…</p> : null}
              {visibleResult && visibleResult.items.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-sm text-slate-600">No evidence records match the current filters.</div>
              ) : null}
              {visibleResult?.items.map((evidence, index) => {
                const id = display(evidence.id, "");
                const links = records(evidence.links);
                const priorReview = display(evidence.reviewDecision, "");
                const provenance = object(evidence.metadata);
                const documentProvenance = object(provenance.document);
                const authenticityProvenance = object(provenance.authenticity);
                const provenanceFields: Array<[string, unknown]> = [
                  ["Source reference", evidence.sourceRef],
                  ["Source key", evidence.sourceKey],
                  ["Source record", evidence.sourceRecordId],
                  ["Source URI", evidence.sourceUri],
                  ["Content SHA-256", evidence.contentHash],
                  ["Provenance origin", provenance.origin],
                  ["Research source ID", provenance.researchSourceId],
                  ["Research document ID", provenance.researchDocumentId],
                  ["Source revision", provenance.researchSourceRevision],
                  ["Rights version", provenance.researchRightsVersion],
                  ["Extracted-text SHA-256", documentProvenance.extractedTextSha256],
                  ["Provider authenticity check", authenticityProvenance.checkId],
                  ["Provider authenticity review", authenticityProvenance.reviewId],
                ];
                return (
                  <article key={id || String(index)} className="rounded-xl border border-slate-200 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-slate-950">{display(evidence.sourceType).replaceAll("_", " ")}</p>
                          <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-700">{display(evidence.state, "UNKNOWN")}</span>
                          <span className="rounded-full border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600">{display(evidence.visibility, visibility)}</span>
                          {evidence.evidenceGrade ? <span className="text-[10px] text-slate-500">{display(evidence.evidenceGrade)}</span> : null}
                        </div>
                        <p className="mt-1 text-xs text-slate-500">{display(evidence.sourceSystem, "Source system not set")}{evidence.sourceVersion ? " · " + display(evidence.sourceVersion) : ""}</p>
                      </div>
                      <div className="text-right text-xs text-slate-500">
                        <p>Revision {safeRevision(evidence)}</p>
                        <p>{dateTime(evidence.sourceTimestamp)}</p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {links.map((link, linkIndex) => <span key={display(link.id, String(linkIndex))} className="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-[10px] font-semibold text-blue-800">{display(link.link_type, display(link.linkType)).replaceAll("_", " ")} · {display(link.target_type, display(link.targetType)).replaceAll("_", " ")}</span>)}
                      {links.length === 0 ? <span className="text-xs text-slate-500">No visible target links</span> : null}
                    </div>
                    {canReview ? (
                      <details className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                        <summary className="cursor-pointer text-xs font-semibold text-slate-800">Inspect provenance & verification snapshot</summary>
                        <dl className="mt-3 grid gap-x-5 gap-y-3 sm:grid-cols-2">
                          {provenanceFields.map(([label, value]) => (
                            <div key={label} className="min-w-0">
                              <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
                              <dd className="mt-1 break-all font-mono text-[11px] leading-5 text-slate-800">{display(value)}</dd>
                            </div>
                          ))}
                        </dl>
                        <p className="mt-3 text-[10px] leading-4 text-slate-500">Reviewer-only provenance metadata. No source bytes or extracted text are loaded or displayed here.</p>
                      </details>
                    ) : null}
                    <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                      <button type="button" className={SECONDARY} onClick={() => { setSelectedEvidenceId(id); setNotice({tone:"success",message:"Evidence selected for target linkage. Enter a target UUID and relationship type below."}); }} disabled={!canReview || busy}>Link to target</button>
                      <button type="button" className={SECONDARY} onClick={() => void loadHistory(id)} disabled={busy}>Revision history</button>
                      <button type="button" className={SECONDARY} onClick={() => prepareRevision(evidence)} disabled={!canReview || busy}>Create revision</button>
                      {priorReview ? <span className="self-center text-xs font-semibold text-slate-600">Reviewed: {priorReview.replaceAll("_", " ")}</span> : null}
                      {!priorReview && display(evidence.state, "") === "PROPOSED" ? (
                        display(evidence.sourceKey, "").trim() ? (
                          <button type="button" className={SECONDARY} onClick={() => { setReviewingEvidenceId(id); setReviewDecision("ACCEPT"); setReviewReason(""); }} disabled={!canReview || busy}>Review evidence</button>
                        ) : (
                          <span className="self-center text-xs text-amber-700">Legacy evidence needs an immutable source key before review.</span>
                        )
                      ) : null}
                    </div>
                    {reviewingEvidenceId === id ? (
                      <form className="mt-4 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4" onSubmit={(event) => void submitEvidenceReview(event, evidence)}>
                        <p className="text-xs font-semibold text-slate-800">Decision for immutable revision {safeRevision(evidence)}</p>
                        <label className="text-xs font-semibold text-slate-700">Decision
                          <select className={FIELD + " mt-1"} value={reviewDecision} onChange={(event) => setReviewDecision(event.target.value as CbbEvidenceReviewDecision)} disabled={busy}>
                            <option value="ACCEPT">Accept evidence</option>
                            <option value="REJECT">Reject evidence</option>
                            <option value="REQUEST_REVISION">Request a new source revision</option>
                          </select>
                        </label>
                        <label className="text-xs font-semibold text-slate-700">Reason (10–2,000 characters)
                          <textarea className={FIELD + " mt-1 min-h-24"} value={reviewReason} onChange={(event) => setReviewReason(event.target.value)} minLength={10} maxLength={2000} required disabled={busy} placeholder="Explain the evidence assessment and decision." />
                        </label>
                        <p className="text-xs leading-5 text-slate-500">Research-origin ACCEPT decisions recheck live rights, stored document digest and the latest independent authenticity review. A CBB review decision never changes the immutable evidence row or promotes a Business Blueprint claim.</p>
                        <div className="flex flex-wrap gap-2">
                          <button type="submit" className={PRIMARY} disabled={busy || reviewReason.trim().length < 10}>{busy ? "Recording decision…" : "Record review decision"}</button>
                          <button type="button" className={SECONDARY} onClick={() => { setReviewingEvidenceId(""); setReviewReason(""); }} disabled={busy}>Cancel</button>
                        </div>
                      </form>
                    ) : null}
                  </article>
                );
              })}
              {visibleResult ? (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                  <p className="text-xs text-slate-500">Page {page + 1} of {pages} · {visibleResult.total} total record(s)</p>
                  <div className="flex gap-2">
                    <button type="button" className={SECONDARY} onClick={() => setPage((v) => Math.max(0, v - 1))} disabled={page <= 0}>Previous</button>
                    <button type="button" className={SECONDARY} onClick={() => setPage((v) => v + 1)} disabled={(visibleResult.items.length < PAGE_SIZE) || (page + 1 >= pages)}>Next</button>
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          {canReview ? (
            <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="border-b border-slate-100 px-5 py-4">
                <h2 className="text-sm font-bold text-slate-950">Link evidence to a blueprint target</h2>
                <p className="mt-1 text-xs leading-5 text-slate-500">The API validates the evidence, target ACL, active blueprint version and target existence. CONTRADICTS may open or update a conflict record.</p>
              </div>
              <form className="grid gap-4 p-5 md:grid-cols-2" onSubmit={submitLink}>
                <label className="block text-xs font-semibold text-slate-700">Selected evidence
                  <input className={FIELD + " mt-1.5 font-mono"} value={selectedEvidenceId ? "Selected evidence record" : ""} readOnly placeholder="Choose Link to target on an evidence record" />
                </label>
                <label className="block text-xs font-semibold text-slate-700">Target type
                  <select className={FIELD + " mt-1.5"} value={targetType} onChange={(e) => setTargetType(e.target.value as CbbTargetType)}>
                    {cbbTargetTypes.map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-700">Target UUID
                  <input className={FIELD + " mt-1.5 font-mono"} value={targetId} onChange={(e) => setTargetId(e.target.value)} required maxLength={36} placeholder="UUID from the active blueprint" />
                </label>
                <label className="block text-xs font-semibold text-slate-700">Relationship
                  <select className={FIELD + " mt-1.5"} value={linkType} onChange={(e) => setLinkType(e.target.value as CbbEvidenceLinkType)}>
                    {cbbEvidenceLinkTypes.map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-700 md:col-span-2">Reason (optional)
                  <textarea className={FIELD + " mt-1.5 min-h-20"} value={linkReason} onChange={(e) => setLinkReason(e.target.value)} maxLength={1000} />
                </label>
                <div className="flex flex-wrap items-center gap-2 md:col-span-2">
                  <button type="submit" className={PRIMARY} disabled={!selectedEvidenceId || !targetId.trim() || busy}>Create evidence link</button>
                  <button type="button" className={SECONDARY} onClick={() => { setSelectedEvidenceId(""); setTargetId(""); setLinkReason(""); }} disabled={busy}>Clear link form</button>
                </div>
              </form>
            </section>
          ) : null}

          {history ? (
            <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
                <div>
                  <h2 className="text-sm font-bold text-slate-950">Evidence revision history</h2>
                  <p className="mt-1 text-xs text-slate-500">{history.revisions.length} revision(s) returned · identifiers and source payload details hidden</p>
                </div>
                <button type="button" className={SECONDARY} onClick={() => setHistory(null)}>Close history</button>
              </div>
              <div className="space-y-2 p-5">
                {history.error ? <div role="alert" className="text-sm text-rose-700">{history.error}</div> : null}
                {history.revisions.map((revision, index) => (
                  <div key={display(revision.id, String(index))} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3">
                    <div>
                      <p className="text-sm font-semibold">Revision {safeRevision(revision)}</p>
                      <p className="mt-1 text-xs text-slate-500">{display(revision.sourceType)} · {display(revision.state)} · {display(revision.visibility)}</p>
                    </div>
                    <div className="text-right text-xs text-slate-500">
                      <p>{dateTime(revision.sourceTimestamp)}</p>
                      <p>Recorded {dateTime(revision.createdAt)}</p>
                    </div>
                  </div>
                ))}
                {history.reviewDecisions.length ? (
                  <div className="mt-4 border-t border-slate-100 pt-4">
                    <h3 className="text-xs font-bold text-slate-800">CBB review decisions</h3>
                    <div className="mt-2 space-y-2">
                      {history.reviewDecisions.map((decision, index) => (
                        <div key={display(decision.evidenceId, String(index)) + ":" + String(index)} className="rounded-lg border border-slate-200 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="text-xs font-semibold text-slate-800">{display(decision.decision)} · revision {display(decision.revisionNo)}</p>
                              <p className="mt-1 text-[10px] text-slate-500">Reviewer: {display(decision.reviewedBy)}</p>
                            </div>
                            <p className="text-xs text-slate-500">{dateTime(decision.reviewedAt)}</p>
                          </div>
                          <p className="mt-1 text-xs leading-5 text-slate-600">{display(decision.reason, "No reason recorded")}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      <footer className="mt-6 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-600">
        Source records are revisioned by a stable source key and SHA-256 digest. A changed source revision must identify the prior evidence record; identical content may be replayed idempotently. Restricted evidence and provenance inspection remain behind the backend&apos;s review permission and target-level ACL checks. Raw source bytes and extracted text are never loaded into this workbench.
      </footer>
    </main>
  );
}
