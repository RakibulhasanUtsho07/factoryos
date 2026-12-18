"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useFactoryOsSession } from "@/components/auth/factoryos-session-provider";
import { createCbbGovernanceClient } from "@/lib/cbb-governance-workbench.mjs";
import type { CbbAuditCategory } from "@/lib/cbb-governance-workbench.mjs";

type Row = Record<string, unknown>;
type PageData = { key: string; items: Row[]; total: number; truncated: boolean; error: string };
const PAGE_SIZE = 50;
const CATEGORIES: Array<{value:CbbAuditCategory;label:string}> = [
  {value:"ALL",label:"All CBB governance events"},{value:"CHANGES",label:"Change proposals and promotions"},
  {value:"EVIDENCE",label:"Evidence intake and links"},{value:"CONFLICTS",label:"Conflict decisions"},
  {value:"ACCESS",label:"Business profile access"},{value:"STALENESS",label:"Evidence freshness reviews"},
  {value:"TERMINOLOGY",label:"Terminology alias governance"},{value:"IMPACT",label:"Impact trace links"},
  {value:"ROLLBACK",label:"Blueprint rollback"},{value:"FEEDBACK",label:"Business feedback"},
];
const FIELD="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100";
function text(value:unknown,fallback="—"):string{return typeof value==="string"&&value.trim()?value:typeof value==="number"||typeof value==="boolean"?String(value):fallback;}
function shortId(value:unknown):string{const id=text(value,"");return id?id.slice(0,8).toUpperCase()+"…":"Not recorded";}
function dateTime(value:unknown):string{if(typeof value!=="string"||!value)return "Not recorded";const d=new Date(value);return Number.isNaN(d.getTime())?value:d.toLocaleString();}
function records(value:unknown):Row[]{return Array.isArray(value)?value.filter((x):x is Row=>x!==null&&typeof x==="object"&&!Array.isArray(x)):[];}
function detailsOf(value:unknown):Row{return value&&typeof value==="object"&&!Array.isArray(value)?value as Row:{};}
function label(value:unknown):string{return text(value,"CBB event").replaceAll("_"," ");}

export default function BusinessModelAuditTimelinePage(){
 const {status:sessionStatus,snapshot,activeFactoryId,request,hasPermission}=useFactoryOsSession();
 const connected=sessionStatus==="connected"&&snapshot!==null&&Boolean(activeFactoryId);
 const canReview=connected&&hasPermission("ai.business.review");
 const client=useMemo(()=>createCbbGovernanceClient({request}),[request]);
 const [category,setCategory]=useState<CbbAuditCategory>("ALL");
 const [offset,setOffset]=useState(0);
 const [refreshVersion,setRefreshVersion]=useState(0);
 const [data,setData]=useState<PageData|null>(null);
 const queryKey=[activeFactoryId,snapshot?.permissions.map(p=>p.code).sort().join(",")??"",category,offset,refreshVersion].join("|");
 const visibleData=data?.key===queryKey?data:null;

 useEffect(()=>{
  if(!canReview)return ()=>undefined;
  let live=true;
  void client.listAuditEvents({category,limit:PAGE_SIZE,offset}).then(payload=>{
   if(!live)return;const value=payload&&typeof payload==="object"?payload as Row:{};
   setData({key:queryKey,items:records(value.items),total:typeof value.total==="number"?value.total:0,truncated:value.truncated===true,error:""});
  }).catch((error:unknown)=>{
   if(!live)return;setData({key:queryKey,items:[],total:0,truncated:false,error:error instanceof Error?error.message:"CBB audit history could not be loaded."});
  });
  return ()=>{live=false;};
 },[canReview,category,client,offset,queryKey]);

 const canPrevious=offset>0;
 const canNext=Boolean(visibleData&&offset+PAGE_SIZE<visibleData.total&&offset+PAGE_SIZE<=1000);
 const start=visibleData?.total?offset+1:0;
 const end=Math.min(offset+PAGE_SIZE,visibleData?.total??0);
 return <main className="mx-auto w-full max-w-7xl px-4 py-8 text-slate-900 sm:px-6 lg:px-8">
  <header className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
   <div><p className="text-xs font-bold uppercase tracking-[0.18em] text-brand-700">FactoryOS · AI / Business Model</p>
    <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">CBB Governance Audit Timeline</h1>
    <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">Read-only accountability history for CBB change, evidence, access, conflict, freshness, terminology, impact and rollback actions.</p>
   </div>
   <div className="flex flex-wrap gap-2">
    <Link href="/business-model" className="inline-flex min-h-9 items-center rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">Business Model</Link>
    <Link href="/business-model/governance" className="inline-flex min-h-9 items-center rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">Governance actions</Link>
    <button type="button" onClick={()=>setRefreshVersion(v=>v+1)} disabled={!canReview} className="inline-flex min-h-9 items-center rounded-lg bg-slate-950 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50">Refresh</button>
   </div>
  </header>
  {!connected?<section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Connect the authenticated FactoryOS session and select an active factory to inspect CBB audit history.</section>:null}
  {connected&&!canReview?<section className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">The current permission snapshot does not grant ai.business.review. Ask a workspace administrator for CBB governance review access.</section>:null}
  {canReview?<>
   <section className="mb-5 grid gap-3 sm:grid-cols-3">
    <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Visible events</p><p className="mt-2 text-2xl font-bold tabular-nums">{visibleData?visibleData.total.toLocaleString():"—"}</p><p className="mt-1 text-[10px] text-slate-500">After target-level CBB ACL filtering</p></article>
    <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Selected category</p><p className="mt-2 text-lg font-bold">{CATEGORIES.find(x=>x.value===category)?.label??category}</p><p className="mt-1 text-[10px] text-slate-500">Server-side allow-list filter</p></article>
    <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Current factory</p><p className="mt-2 truncate font-mono text-sm font-bold">{shortId(activeFactoryId)}</p><p className="mt-1 text-[10px] text-slate-500">Derived from authenticated session</p></article>
   </section>
   <section className="mb-5 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
    <label className="block max-w-md text-xs font-semibold text-slate-700">Event category
     <select className={FIELD+" mt-1.5"} value={category} onChange={e=>{setCategory(e.target.value as CbbAuditCategory);setOffset(0);}}>
      {CATEGORIES.map(x=><option key={x.value} value={x.value}>{x.label}</option>)}
     </select>
    </label>
    {visibleData?.error?<p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{visibleData.error}</p>:null}
   </section>
   <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
    <div className="border-b border-slate-100 px-4 py-4 sm:px-5"><h2 className="text-sm font-bold text-slate-950">Immutable audit events</h2><p className="mt-1 text-xs leading-5 text-slate-500">Only reviewed CBB event types and approved detail fields are returned. Raw evidence hashes, source references, URIs and metadata are never displayed.</p></div>
    <div className="p-4 sm:p-5">
     {!visibleData?<p className="py-8 text-center text-sm text-slate-500">Loading audit timeline…</p>:null}
     {visibleData&&visibleData.items.length===0?<p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-500">No visible audit events match this category.</p>:null}
     <div className="space-y-3">
      {visibleData?.items.map((item,index)=>{
       const details=detailsOf(item.details),targets=records(item.targets);
       const entries=Object.entries(details).filter(([,v])=>typeof v==="string"||typeof v==="number"||typeof v==="boolean");
       return <article key={text(item.id,String(index))} className="rounded-xl border border-slate-200 p-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="text-sm font-bold text-slate-950">{label(item.action)}</h3><span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-600">{label(item.eventType)}</span></div><p className="mt-1 text-xs text-slate-500">{text(item.resourceType,"Resource").replaceAll("_"," ")} · resource {shortId(item.resourceId)}</p></div><time className="shrink-0 text-[11px] text-slate-500">{dateTime(item.createdAt)}</time></div>
        {targets.length?<div className="mt-3 flex flex-wrap gap-2">{targets.map((target,i)=><span key={text(target.id,String(i))} className="rounded-md bg-blue-50 px-2.5 py-1 text-[10px] font-semibold text-blue-800">{text(target.type)} · {shortId(target.id)}</span>)}</div>:null}
        {entries.length?<dl className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{entries.map(([key,value])=><div key={key} className="rounded-lg bg-slate-50 p-2.5"><dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{key.replaceAll(/([A-Z])/g," $1")}</dt><dd className="mt-1 break-words text-xs leading-5 text-slate-800">{String(value)}</dd></div>)}</dl>:null}
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 pt-2 text-[10px] text-slate-500"><span>Actor {shortId(item.actorUserId)}</span>{item.correlationId?<span>Correlation {shortId(item.correlationId)}</span>:null}{item.requestId?<span>Request {shortId(item.requestId)}</span>:null}</div>
       </article>;
      })}
     </div>
     {visibleData?<div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4"><p className="text-xs text-slate-500">Showing {start}–{end} of {visibleData.total} visible events in the latest bounded audit window.</p><div className="flex gap-2"><button type="button" disabled={!canPrevious} onClick={()=>setOffset(v=>Math.max(0,v-PAGE_SIZE))} className="inline-flex min-h-9 items-center rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 disabled:opacity-40">Previous</button><button type="button" disabled={!canNext} onClick={()=>setOffset(v=>v+PAGE_SIZE)} className="inline-flex min-h-9 items-center rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 disabled:opacity-40">Next</button></div></div>:null}
     {visibleData?.truncated?<p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">The bounded scan reached 1,000 visible events. Older records may exist outside this view; use a narrower category to inspect specific actions.</p>:null}
    </div>
   </section>
  </>:null}
  <footer className="mt-6 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-600">Read-only endpoint. Requires ai.business.review, authenticated tenant/factory context and active-blueprint visibility. Events are allow-listed and target-filtered by CBB ACL. Raw payloads, hashes, source references, URIs and metadata are omitted.</footer>
 </main>;
}
