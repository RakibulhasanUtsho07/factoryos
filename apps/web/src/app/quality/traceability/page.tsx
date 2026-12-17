"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";

import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import { normalizeQualityRows } from "@/lib/quality-workbench.mjs";
import {
  buildQualityDefectLinkPayload,
  normalizeQualityDefectTraceability,
  QUALITY_DEFECT_LINK_TYPES,
  type QualityDefectLinkType,
} from "@/lib/quality-defect-traceability.mjs";

type Row = Record<string, unknown>;
type LinkDraft = {
  link_type: QualityDefectLinkType;
  target_id: string;
  affected_quantity: string;
  notes: string;
  evidence_reference: string;
};

const LINK_LABELS: Record<QualityDefectLinkType, string> = {
  INVENTORY_ITEM: "Inventory item",
  TRACEABILITY_UNIT: "Lot / serial unit",
  ORDER: "Sales order",
  ORDER_LINE: "Sales order line",
  WORK_ORDER: "Production work order",
  WORK_ORDER_OPERATION: "Work-order operation",
  PRODUCTION_REPORT: "Production report",
  GOODS_RECEIPT_LINE: "Goods receipt line",
};

const INPUT = "min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-400";
const PRIMARY = "inline-flex min-h-10 items-center justify-center rounded-lg bg-slate-950 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY = "inline-flex min-h-10 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";

function object(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function rows(value: unknown, key = "items"): Row[] {
  return normalizeQualityRows(value, key).filter((item) => item && typeof item === "object" && !Array.isArray(item)) as Row[];
}

function display(value: unknown, fallback = "—") {
  return value === null || value === undefined || value === "" ? fallback : String(value);
}

function dateTime(value: unknown) {
  if (!value) return "—";
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString();
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "The quality traceability request could not be completed.";
}

function idempotencyKey() {
  if (!globalThis.crypto?.randomUUID) throw new Error("Secure idempotency-key generation is unavailable.");
  return "quality:defect-link:" + globalThis.crypto.randomUUID();
}

function sourceLabel(link: Row) {
  switch (String(link.link_type ?? "").toUpperCase()) {
    case "INVENTORY_ITEM":
      return [link.inventory_sku, link.inventory_name].filter(Boolean).join(" · ") || display(link.target_id);
    case "TRACEABILITY_UNIT":
      return [link.unit_code, link.unit_type, link.product_role].filter(Boolean).join(" · ") || display(link.target_id);
    case "ORDER":
    case "ORDER_LINE":
      return display(link.order_number, display(link.target_id));
    case "WORK_ORDER":
      return display(link.work_order_number, display(link.target_id));
    case "WORK_ORDER_OPERATION":
      return [link.work_order_number, link.operation_code].filter(Boolean).join(" · ") || display(link.target_id);
    case "PRODUCTION_REPORT":
      return "Good " + display(link.reported_good_quantity, "0") + " / scrap " + display(link.reported_scrap_quantity, "0");
    case "GOODS_RECEIPT_LINE":
      return "Accepted " + display(link.grn_accepted_quantity, "—");
    default:
      return display(link.target_id);
  }
}

function targetType(link: Row) {
  const type = String(link.link_type ?? "");
  return LINK_LABELS[type as QualityDefectLinkType] ?? type.replaceAll("_", " ");
}

function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">{label}</p>
      <p className="mt-2 break-all text-lg font-bold text-slate-950">{value}</p>
      <p className="mt-1 text-[11px] leading-4 text-slate-500">{detail}</p>
    </article>
  );
}

function Status({ value }: { value: unknown }) {
  const status = display(value, "UNKNOWN").toUpperCase();
  const tone = ["ACTIVE", "PASSED", "VERIFIED", "COMPLETED", "DISPOSITIONED"].includes(status)
    ? "bg-emerald-50 text-emerald-800"
    : ["OPEN", "FAILED", "ON_HOLD", "IN_PROGRESS", "REWORK_REQUIRED"].includes(status)
      ? "bg-amber-50 text-amber-900"
      : "bg-slate-100 text-slate-700";
  return <span className={"inline-flex rounded-full px-2.5 py-1 text-[10px] font-bold tracking-wide " + tone}>{status.replaceAll("_", " ")}</span>;
}

export default function QualityDefectTraceabilityPage() {
  const { status, activeFactoryId, hasPermission, request } = useFactoryOsSession();
  const canRead = hasPermission("quality.inspections.read");
  const canTrace = hasPermission("quality.defects.trace");

  const [inspections, setInspections] = useState<Row[]>([]);
  const [selectedInspectionId, setSelectedInspectionId] = useState("");
  const [inspectionDetail, setInspectionDetail] = useState<Row | null>(null);
  const [selectedDefectId, setSelectedDefectId] = useState("");
  const [traceability, setTraceability] = useState<Row | null>(null);
  const [draft, setDraft] = useState<LinkDraft>({
    link_type: "TRACEABILITY_UNIT",
    target_id: "",
    affected_quantity: "",
    notes: "",
    evidence_reference: "",
  });

  const [loadingInspections, setLoadingInspections] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadingTrace, setLoadingTrace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const defects = useMemo(() => rows(inspectionDetail?.defects, "defects"), [inspectionDetail]);
  const selectedInspection = inspections.find((row) => String(row.id ?? "") === selectedInspectionId) ?? null;
  const selectedDefect = defects.find((row) => String(row.id ?? "") === selectedDefectId) ?? null;
  const links = rows(traceability?.links, "links");
  const reworkOrders = rows(traceability?.rework_orders, "rework_orders");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (status !== "connected" || !activeFactoryId || !canRead) {
        setInspections([]);
        setSelectedInspectionId("");
        setInspectionDetail(null);
        setSelectedDefectId("");
        setTraceability(null);
        return;
      }
      setLoadingInspections(true);
      setError("");
      try {
        const result = await request("/quality/inspections?limit=100");
        if (cancelled) return;
        const next = rows(result, "inspections");
        setInspections(next);
        setSelectedInspectionId((current) => next.some((entry) => String(entry.id ?? "") === current)
          ? current
          : String(next[0]?.id ?? ""));
      } catch (cause) {
        if (!cancelled) {
          setInspections([]);
          setError(errorMessage(cause));
        }
      } finally {
        if (!cancelled) setLoadingInspections(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [status, activeFactoryId, canRead, request]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!selectedInspectionId || status !== "connected" || !canRead) {
        setInspectionDetail(null);
        setSelectedDefectId("");
        return;
      }
      setLoadingDetail(true);
      setInspectionDetail(null);
      setSelectedDefectId("");
      setTraceability(null);
      setError("");
      try {
        const result = object(await request("/quality/inspections/" + encodeURIComponent(selectedInspectionId)));
        if (cancelled) return;
        setInspectionDetail(result);
        const nextDefects = rows(result.defects, "defects");
        setSelectedDefectId(String(nextDefects[0]?.id ?? ""));
      } catch (cause) {
        if (!cancelled) setError(errorMessage(cause));
      } finally {
        if (!cancelled) setLoadingDetail(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [selectedInspectionId, status, canRead, request]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!selectedDefectId || !canTrace || status !== "connected" || !activeFactoryId) {
        setTraceability(null);
        return;
      }
      setLoadingTrace(true);
      setTraceability(null);
      setError("");
      try {
        const result = normalizeQualityDefectTraceability(
          await request("/quality/defects/" + encodeURIComponent(selectedDefectId) + "/traceability"),
        );
        if (cancelled) return;
        if (!result) throw new Error("The API returned an unrecognized defect traceability response.");
        setTraceability(result);
      } catch (cause) {
        if (!cancelled) setError(errorMessage(cause));
      } finally {
        if (!cancelled) setLoadingTrace(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [selectedDefectId, canTrace, status, activeFactoryId, request]);

  function updateDraft<K extends keyof LinkDraft>(key: K, value: LinkDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function createLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedDefectId || !canTrace) return;
    let body: Row;
    try {
      body = buildQualityDefectLinkPayload(draft) as Row;
    } catch (cause) {
      setError(errorMessage(cause));
      setNotice("");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("/quality/defects/" + encodeURIComponent(selectedDefectId) + "/links", {
        method: "POST",
        body,
        idempotencyKey: idempotencyKey(),
      });
      const refreshed = normalizeQualityDefectTraceability(
        await request("/quality/defects/" + encodeURIComponent(selectedDefectId) + "/traceability"),
      );
      if (!refreshed) throw new Error("The link was saved, but the refreshed traceability response was not recognized.");
      setTraceability(refreshed);
      setDraft((current) => ({ ...current, target_id: "", affected_quantity: "", notes: "", evidence_reference: "" }));
      setNotice("Defect traceability link recorded and reloaded from the factory API.");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const ready = status === "connected" && Boolean(activeFactoryId);
  const inspectionLabel = selectedInspection
    ? display(selectedInspection.inspection_number, display(selectedInspection.inspection_code, String(selectedInspection.id ?? "")))
    : "No inspection selected";

  return (
    <main className="mx-auto w-full max-w-7xl space-y-5 px-4 py-6 sm:px-6 lg:px-8">
      <header className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-blue-700">Quality / Traceability</p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Defect Traceability</h1>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Connect an inspection defect to its inventory, lot/serial, order, production and goods-receipt source records. Target IDs are verified by the API inside the selected tenant and factory.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/quality" className={SECONDARY}>Quality Management</Link>
            <button type="button" onClick={() => setSelectedInspectionId((current) => current)} disabled={!ready || loadingInspections || loadingDetail || loadingTrace} className={SECONDARY}>
              Current selection
            </button>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap gap-2 text-[10px] font-semibold text-slate-600">
          <span className="rounded-full bg-slate-100 px-3 py-1.5">Factory scoped</span>
          <span className="rounded-full bg-slate-100 px-3 py-1.5">Server-validated target IDs</span>
          <span className="rounded-full bg-slate-100 px-3 py-1.5">Idempotent link creation</span>
          <span className="rounded-full bg-slate-100 px-3 py-1.5">Trace chain read-back</span>
        </div>
      </header>

      {!ready ? (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Connect an authenticated FactoryOS session and select an active factory to load quality defects.
        </section>
      ) : null}
      {ready && (!canRead || !canTrace) ? (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          This workbench requires both quality.inspections.read and quality.defects.trace. The API enforces the permissions and factory scope independently.
        </section>
      ) : null}
      {error ? <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</div> : null}
      {notice ? <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</div> : null}

      <section className="grid gap-3 md:grid-cols-2">
        <label className="block rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <span className="mb-2 block text-xs font-semibold text-slate-700">01 / Inspection</span>
          <select className={INPUT} value={selectedInspectionId} onChange={(event) => setSelectedInspectionId(event.target.value)} disabled={!ready || !canRead || loadingInspections}>
            <option value="">{loadingInspections ? "Loading inspections…" : "Choose an inspection"}</option>
            {inspections.map((inspection) => (
              <option key={String(inspection.id)} value={String(inspection.id)}>
                {display(inspection.inspection_number, display(inspection.inspection_code, String(inspection.id)))} · {display(inspection.inspection_type)} · {display(inspection.status)}
              </option>
            ))}
          </select>
          <span className="mt-2 block text-[11px] text-slate-500">Latest register window: up to 100 inspections from the selected factory.</span>
        </label>
        <label className="block rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <span className="mb-2 block text-xs font-semibold text-slate-700">02 / Defect</span>
          <select className={INPUT} value={selectedDefectId} onChange={(event) => setSelectedDefectId(event.target.value)} disabled={!inspectionDetail || loadingDetail || defects.length === 0 || !canTrace}>
            <option value="">{loadingDetail ? "Loading inspection defects…" : defects.length ? "Choose a defect" : "No defects on this inspection"}</option>
            {defects.map((defect) => (
              <option key={String(defect.id)} value={String(defect.id)}>
                {display(defect.defect_code)} · {display(defect.severity)} · {display(defect.status)}
              </option>
            ))}
          </select>
          <span className="mt-2 block text-[11px] text-slate-500">Defects are read from the selected inspection detail, not inferred from list counts.</span>
        </label>
      </section>

      {loadingInspections || loadingDetail || loadingTrace ? (
        <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-500" role="status">
          {loadingInspections ? "Loading factory inspection register…" : loadingDetail ? "Loading selected inspection detail…" : "Loading defect traceability chain…"}
        </div>
      ) : null}

      {selectedDefect && traceability ? (
        <>
          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Defect" value={display(traceability.defect_code)} detail={display(traceability.description)} />
            <Metric label="Severity / state" value={display(traceability.severity)} detail={display(traceability.status)} />
            <Metric label="Linked records" value={String(links.length)} detail="Persisted defect traceability links" />
            <Metric label="Related rework" value={String(reworkOrders.length)} detail="Server-returned rework orders for this defect" />
          </section>

          <section className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(340px,0.8fr)]">
            <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">Defect source chain</p>
                  <h2 className="mt-1 text-lg font-bold text-slate-950">{display(traceability.defect_code)} · {display(traceability.severity)}</h2>
                  <p className="mt-1 text-xs text-slate-500">Inspection {inspectionLabel} · {display(traceability.inspection_type)}</p>
                </div>
                <Status value={traceability.inspection_status} />
              </div>
              <p className="mt-3 text-sm leading-6 text-slate-700">{display(traceability.description)}</p>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Original inspection target</p>
                  <p className="mt-1 text-xs font-semibold text-slate-900">{display(traceability.target_type)}</p>
                  <p className="mt-1 break-all font-mono text-[10px] text-slate-600">{display(traceability.target_id)}</p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Non-conformance report</p>
                  <p className="mt-1 text-xs font-semibold text-slate-900">{display(traceability.ncr_number, "No NCR linked")}</p>
                  <p className="mt-1 text-[10px] text-slate-600">{display(traceability.ncr_status, "No NCR status")}</p>
                </div>
              </div>
            </article>

            <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">Add source relationship</p>
              <h2 className="mt-1 text-lg font-bold text-slate-950">Link a target record</h2>
              <p className="mt-1 text-xs leading-5 text-slate-500">Supply the canonical record UUID. The server resolves and validates the target type, tenant and factory before persisting the link.</p>
              <form onSubmit={createLink} className="mt-4 space-y-3">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-700">Target record type</span>
                  <select className={INPUT} value={draft.link_type} onChange={(event) => updateDraft("link_type", event.target.value as QualityDefectLinkType)} disabled={!canTrace || busy}>
                    {QUALITY_DEFECT_LINK_TYPES.map((type) => <option key={type} value={type}>{LINK_LABELS[type]}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-700">Target record UUID</span>
                  <input className={INPUT} value={draft.target_id} onChange={(event) => updateDraft("target_id", event.target.value)} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" required disabled={!canTrace || busy} />
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">Affected quantity (optional)</span>
                    <input className={INPUT} type="number" min="0.0001" step="0.0001" value={draft.affected_quantity} onChange={(event) => updateDraft("affected_quantity", event.target.value)} disabled={!canTrace || busy} />
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">Evidence reference (optional)</span>
                    <input className={INPUT} value={draft.evidence_reference} onChange={(event) => updateDraft("evidence_reference", event.target.value)} maxLength={1000} placeholder="Document or evidence reference" disabled={!canTrace || busy} />
                  </label>
                </div>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-700">Link notes (optional)</span>
                  <textarea className={INPUT + " min-h-20 py-2"} value={draft.notes} onChange={(event) => updateDraft("notes", event.target.value)} maxLength={2000} disabled={!canTrace || busy} />
                </label>
                <button type="submit" className={PRIMARY} disabled={!canTrace || busy || !selectedDefectId}>
                  {busy ? "Saving link…" : "Create traceability link"}
                </button>
              </form>
            </article>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">03 / Linked source evidence</p>
                <h2 className="mt-1 text-lg font-bold text-slate-950">Traceability links</h2>
              </div>
              <p className="text-xs text-slate-500">{links.length} link{links.length === 1 ? "" : "s"} returned by the API</p>
            </div>
            {links.length ? (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                      <th className="py-2 pr-3">Record type</th>
                      <th className="py-2 pr-3">Resolved target</th>
                      <th className="py-2 pr-3">Target UUID</th>
                      <th className="py-2 pr-3 text-right">Affected qty</th>
                      <th className="py-2 pr-3">Source</th>
                      <th className="py-2">Created</th>
                    </tr>
                  </thead>
                  <tbody>
                    {links.map((link) => (
                      <tr key={String(link.id)} className="border-b border-slate-100 align-top last:border-0">
                        <td className="py-3 pr-3 font-semibold text-slate-800">{targetType(link)}</td>
                        <td className="py-3 pr-3">
                          <p className="font-semibold text-slate-900">{sourceLabel(link)}</p>
                          {link.notes ? <p className="mt-1 max-w-xs whitespace-normal text-[10px] text-slate-500">{String(link.notes)}</p> : null}
                        </td>
                        <td className="max-w-56 break-all py-3 pr-3 font-mono text-[10px] text-slate-500">{display(link.target_id)}</td>
                        <td className="py-3 pr-3 text-right tabular-nums">{display(link.affected_quantity)}</td>
                        <td className="py-3 pr-3"><Status value={link.link_source} /></td>
                        <td className="whitespace-nowrap py-3 text-[10px] text-slate-500">{dateTime(link.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="mt-4 rounded-xl border border-dashed border-slate-300 p-6 text-center">
                <p className="text-sm font-semibold text-slate-800">No source links yet</p>
                <p className="mt-1 text-xs text-slate-500">Create a link after confirming the canonical target record UUID in this factory.</p>
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">04 / Recovery context</p>
              <h2 className="mt-1 text-lg font-bold text-slate-950">Related rework orders</h2>
              <p className="mt-1 text-xs text-slate-500">Read-only context returned with the defect traceability record.</p>
            </div>
            {reworkOrders.length ? (
              <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {reworkOrders.map((order) => (
                  <article key={String(order.id)} className="rounded-xl border border-slate-200 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-bold text-slate-900">{display(order.rework_number)}</p>
                      <Status value={order.status} />
                    </div>
                    <div className="mt-3 grid grid-cols-3 gap-2 text-[10px]">
                      <div><p className="text-slate-500">Input</p><p className="mt-1 font-semibold text-slate-900">{display(order.input_quantity)}</p></div>
                      <div><p className="text-slate-500">Recovered</p><p className="mt-1 font-semibold text-slate-900">{display(order.recovered_quantity, "0")}</p></div>
                      <div><p className="text-slate-500">Scrap</p><p className="mt-1 font-semibold text-slate-900">{display(order.scrap_quantity, "0")}</p></div>
                    </div>
                    <p className="mt-3 break-all font-mono text-[10px] text-slate-500">Output unit: {display(order.output_traceability_unit_id)}</p>
                  </article>
                ))}
              </div>
            ) : <p className="mt-4 text-xs text-slate-500">No rework orders are associated with this defect.</p>}
          </section>
        </>
      ) : (
        <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <h2 className="text-sm font-bold text-slate-900">
            {!ready ? "Factory session required" : loadingDetail ? "Loading defect list" : selectedInspectionId ? "No defect selected" : "Choose an inspection"}
          </h2>
          <p className="mx-auto mt-2 max-w-xl text-xs leading-5 text-slate-500">
            {!ready
              ? "Connect a session and select an active factory."
              : !canRead || !canTrace
                ? "The required quality permissions are not present in the active session."
                : loadingDetail
                  ? "The inspection detail is being loaded from the Quality API."
                  : selectedInspectionId && defects.length === 0
                    ? "The selected inspection has no recorded defects. Record a defect in Quality Management before creating source links."
                    : "Select an inspection, then choose one of its recorded defects to inspect or extend its traceability chain."}
          </p>
        </section>
      )}
    </main>
  );
}
