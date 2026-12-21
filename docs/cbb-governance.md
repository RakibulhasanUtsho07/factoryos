# CBB governance: access control, staleness, terminology, impact tracing, and rollback

**Scope:** Round 26, Phase D — CBB access control, staleness, terminology, impact trace, and owner-approved audited rollback.  
**Requirements:** FactoryOS AI SRS v2.1 FR-CBB-06 and FR-CBB-07 (P0), FR-CBB-10, FR-CBB-11 and FR-CBB-12 (P1), plus the CBB immutable-version invariant documented in `migrations/014_cbb_business_model.sql`.  
**Implementation:** `services/api/src/cbb/cbb.governance.service.ts`, `services/api/src/cbb/cbb.controller.ts`, `services/api/src/cbb/dto/cbb-governance.dto.ts`, `migrations/132_cbb_governance.sql`, and `migrations/245_cbb_owner_approved_rollback.sql`.

## Requirement-to-implementation traceability

| Requirement | Delivered contract | Verification |
|---|---|---|
| FR-CBB-06 — inspect and retire stale items; audit changes | Staleness scans store review candidates; a reviewer can mark an item stale by creating a pending `SET_STATE` proposal, reconfirm it, or dismiss it. The underlying immutable graph row is not edited in place. | `CbbGovernanceService` unit tests; PostgreSQL schema contract. |
| FR-CBB-07 — tenant isolation | Every governance read/write is tenant/factory scoped; new governance tables have forced RLS and tenant policies; explicit role grants are scoped to the factory. | `services/api/test/cbb-governance.sql`; API PostgreSQL CI. |
| FR-CBB-10 — terminology dictionary and source variants | Client dictionary reads the current version's `business_terms`; aliases map source-system/language variants to an existing canonical term. Alias review is version-checked, verifies the canonical term still exists in the active dictionary, requires write access to that canonical term, and keeps append-only history. | Alias unit tests and audit/history triggers. |
| FR-CBB-11 — impact tracing | Directed CBB entity relations are traversed to a bounded depth, and both the relation and each downstream entity must pass the caller's object-level ACL before traversal continues; hidden edges cannot be used as a side channel to discover downstream nodes. Explicit, version-bound links expose external PROCESS, RULE, TERM, EXCEPTION, KPI, ORDER, ANALYST_WORKFLOW and SYSTEM references. | Service tests; SQL constraints and access checks. |
| FR-CBB-12 — role-based Business Profiles | `business_acl` grants READ/EDIT/OWNER at target or field level; graph/process reads, change proposals, conflicts, conflict history, terminology, staleness reviews, version lists, rollback history and blueprint summaries are constrained by the active caller's tenant membership and factory/global roles. Alias rows are visible only when their canonical term is visible. Access grant/revoke actions are recorded in ACL history and audit events. | Service/controller tests and ACL-history schema contract. |
| FR-CBB-22 — owner-approved rollback | A reviewer creates a version-bound rollback request; a different active tenant member with an explicit OWNER grant on the active Blueprint approves or rejects it. Approval rechecks request version and current blueprint version; restore, receipt, decision, immutable event and audit write commit in one transaction. | Maker-checker tests; migration 245 RLS, transition and append-only event contract; API and PostgreSQL CI. |

The Business Profile Access workbench provides current-grant listing, role/target/field filters, grant replacement and explicit revocation. Its target directory lists all eight CBB object types only when the active blueprint and the selected object are visible to the caller; objects with open conflicts or non-authoritative states are excluded. Grant/revoke history remains append-only in backend audit/ACL-history stores and can be inspected through the reviewer-only CBB audit timeline. Automatic external source ingestion and automatic validation of all cross-domain impact references remain outside this slice; external links are explicit, governed references until their producing domain integrates them.

## API

All routes are under `/v1/business-model`. Existing IAM permission checks and authenticated factory scope remain required.

| Method and path | Permission | Behaviour |
|---|---|---|
| `GET /access` | `ai.business.read` | Lists CBB role grants for the factory. |
| `GET /access/targets` | `ai.business.read` | Lists VERIFIED/INFERRED targets in the active blueprint across all eight CBB object types, after blueprint and target/field ACL filtering; open-conflict targets are excluded and the directory is bounded at 1,000 rows per type. |
| `POST /access` | `ai.business.review` | Grants target- or field-level READ/EDIT/OWNER access to a tenant role. Replacing a grant records revoke/grant history in the same transaction. |
| `DELETE /access/:aclId` | `ai.business.review` | Revokes a factory-scoped access grant and writes audit/history. |
| `GET /staleness` | `ai.business.read` | Lists the latest stale-evidence review candidates. |
| `POST /staleness/scan` | `ai.business.review` | Scans the current immutable version for VERIFIED/INFERRED objects whose last linked source evidence (or object creation time when evidence is absent) exceeds the supplied threshold. |
| `POST /staleness/:reviewId/decision` | `ai.business.review` | Applies an optimistic-versioned MARK_STALE, RECONFIRM, or DISMISS decision. MARK_STALE creates a pending CBB `SET_STATE` proposal. |
| `GET /terminology?search=...` | `ai.business.read` | Lists version-bound canonical CBB terms and tenant/factory-scoped aliases. |
| `GET /terminology/resolve?term=...&source_system=...` | `ai.business.read` | Resolves an exact canonical term or a verified/inferred alias, with proposed aliases returned as suggestions. |
| `POST /terminology/aliases` | `ai.business.review` | Creates a PROPOSED alias only when the canonical term exists in the current dictionary. |
| `POST /terminology/aliases/:aliasId/decision` | `ai.business.review` | Verifies an alias or marks it STALE using an expected version and meaningful reason. |
| `POST /impact-links` | `ai.business.review` | Adds a unique, immutable, version-bound impact reference. |
| `GET /impact/:targetType/:targetId?depth=3` | `ai.business.read` | Traverses visible downstream graph entities and returns explicit external impact references. Depth is bounded to 1–5. |
| `POST /versions/rollback` | `ai.business.review` | Creates a version-bound PENDING rollback request only; it never mutates the graph or current-version pointer. Requester needs Blueprint write access. |
| `GET /staleness/policies` | `ai.business.read` | Lists the effective per-node freshness windows (90-day default plus any factory override). |
| `PUT /staleness/policies/:targetType` | `ai.business.review` plus explicit Blueprint OWNER ACL | Creates/updates one of seven node-type policies (1–3650 days), versioned and audited. |
| `GET /staleness/owner-inbox` | `ai.business.review` | Returns persistent owner reconfirmation tasks assigned to the caller's active exact-target OWNER role, plus unassigned tasks. |
| `POST /staleness/owner-inbox/:requestId/decision` | `ai.business.review` plus active exact-target OWNER role | Only an assigned owner distinct from the scanner/requester may RECONFIRM or MARK_STALE using an expected request version. |
| `GET /versions/rollback-requests` | `ai.business.review` | Returns the bounded factory-scoped rollback request queue and decision state. |
| `POST /versions/rollback-requests/:requestId/decision` | `ai.business.review` plus explicit Blueprint OWNER ACL | A different active tenant member approves or rejects with an expected request version and reason. APPROVE runs the restore in the same transaction; REJECT creates no new version. |
| `GET /rollback-history` | `ai.business.read` | Lists immutable rollback receipts with actor, from/restored/to version IDs, reason and correlation ID. |
| `GET /audit` | `ai.business.review` | Returns an allow-listed, category-filtered CBB audit timeline for the authenticated factory; legacy rows match using payload.factoryId and target ACL is checked before return. Raw audit payloads are never exposed. |

## Access-control semantics

- A CBB read still requires the baseline `ai.business.read` permission. Governance writes require `ai.business.review`.
- The service resolves active tenant membership and factory-scoped or tenant-wide role assignments. Target-level ACL rules can limit a particular node/process/term; field-level rules can redact named fields.
- To keep existing tenant deployments compatible, a target with **no explicit ACL entries** retains baseline IAM-authorized visibility. Once object-level ACL entries exist for a target, only callers with a matching role grant can see it. A field with explicit grants is omitted for unmatched roles.
- Business Map reads filter protected entities and relations and remove edges whose endpoints are not visible. Process-list/detail reads apply their target grants too. Proposal/conflict list responses are filtered by target ACL; conflict history checks the subject ACL before returning history. Proposal approval/rejection also checks field-level EDIT/OWNER grants for the proposal payload, not only a generic review permission. Evidence search checks an explicitly requested target before querying, and returned source links are redacted when their graph target is not visible. Staleness rows and rollback history require readable blueprint scope and filter stale target records by role ACL. Rollback decisions additionally require the strict explicit Blueprint OWNER gate described below. Blueprint summary and version-list endpoints do not return content when the active blueprint is hidden. Internal/restricted evidence retains its separate permission boundary.
- ACL grants and revocations create append-only `business_acl_history` snapshots and transaction-bound audit events. The new history table uses forced RLS. Reviewers can inspect those changes in `/business-model/audit` by selecting the `ACCESS` category; the Access page links to that timeline without exposing review-only audit data to read-only users.
- Scope is never accepted from caller-supplied tenant/factory headers. The service uses the authenticated request context and checks targets against the active blueprint version before granting access.

## Owner-approved rollback lifecycle

1. A reviewer with ai.business.review and Blueprint write access submits a rollback request. The active blueprint row is locked, the historical version is verified in the same tenant/factory/blueprint, and the expected current-version ID is pinned. Request creation does not clone graph rows or advance the current pointer.
2. A separate active tenant member must hold an explicit business_acl OWNER grant on the exact active Blueprint. Baseline permission alone, EDIT access, an ACL fallback where no explicit grant exists, a role from another tenant, or an inactive membership does not qualify.
3. The requester cannot approve or reject their own request. Decisions require the expected request version and a reason of at least ten characters. Replayed, stale or already-decided requests fail closed.
4. APPROVE locks the request and active blueprint, rechecks the expected current-version pointer, then clones the historical graph into a new immutable version. Pointer advance, rollback receipt, request transition, append-only decision event and audit event commit in one transaction; any failure rolls them all back.
5. REJECT records the owner, reason and immutable decision event but creates no blueprint version and does not change the current pointer. A request for an obsolete current version cannot be approved.
6. The request row permits only one guarded PENDING-to-APPROVED/REJECTED transition. The event ledger is append-only, tenant-RLS protected and excluded from generic export/erasure pending category-specific retention review.

## Configurable staleness and owner reconfirmation lifecycle (SRS v2.1 FR-CBB-20)

Each factory has an effective freshness window for ENTITY, RELATION, PROCESS, PROCESS_STEP, RULE, TERM and EXCEPTION independently. The default is 90 days; an exact active Blueprint OWNER may set a factory override between 1 and 3650 days. Policy writes carry a monotonically increasing policy version, actor attribution, an audit event and database actor/version guards. A global scan threshold is no longer accepted.

The scan covers only VERIFIED/INFERRED targets in the current immutable blueprint version. Freshness is based on the latest current-revision evidence linked using SUPPORTS and independently ACCEPTed in the CBB evidence review ledger. CONTRADICTS/RELATED_TO/SUPERSEDES links, unreviewed evidence, rejected evidence and superseded source revisions do not refresh a target. If there is no qualifying supporting evidence, the scan uses the target creation timestamp. A prior owner reconfirmation is also a freshness checkpoint; once that attestation's configured window expires, the item becomes reviewable again. The scan is idempotent for an unchanged target/policy/evidence snapshot and only reopens a dismissed finding when its accepted evidence or policy version changes.

For each expired target the scanner writes an OPEN staleness review and a durable owner task for each active role that has an explicit OWNER grant on that exact target. An owner must be an active tenant member of that role in the current factory. If no active exact-target OWNER role exists, an UNASSIGNED task remains visible to reviewers; the Access section must be used to grant an accountable OWNER role before a decision can be made. A task is not silently discarded. The inbox is a persistent in-app work queue; this release does not claim that an external email, SMS or push notification was sent.

An owner who is not the scanner/requester can make one version-fenced decision. RECONFIRM writes the new `last_reconfirmed_at` checkpoint, immutable event and audit record; it does not overwrite the historical VERIFIED graph row or erase its provenance. MARK_STALE records the owner's decision and creates a pending `SET_STATE` proposal with proposed state `STALE`. The existing proposal approval/promotion workflow must materialize that change in a new immutable CBB version. If multiple OWNER roles were assigned, the first successful decision supersedes the other open tasks. General reviewers may still mark a finding stale or dismiss it, but they cannot perform the owner's reconfirmation.

The AI context resolver calculates an evidence-level retrieval relevance factor against the active blueprint version. Evidence whose only current ACCEPTed SUPPORTS links point to OPEN or MARKED_STALE targets is assigned factor `0.25`; evidence with at least one non-stale accepted supporting target keeps factor `1.0`. This factor is applied in the evidence selection order before the top-100 context limit and is recorded in the immutable context package as `retrievalRelevanceFactor`, `staleSupportingTargetCount` and `freshnessStatus`. It is a ranking penalty, not a deletion or a claim that historical evidence is false.

The review/request/event tables are tenant-RLS protected. Owner requests have same-scope blueprint/version/review foreign keys, current-target/version checks, maker-checker controls, a single guarded transition and an append-only event ledger. Reviewer closure supersedes outstanding owner tasks atomically. The PostgreSQL contract checks the RLS policies, forced RLS, indexes, triggers, policy-version checkpoint columns and event-required-at-commit guard.

## Terminology lifecycle

- Canonical terms come from the active immutable `business_terms` snapshot.
- Alias creation normalizes Unicode (NFKC), normalizes language identifiers, rejects self-aliases and refuses a mapping whose canonical term is absent or not VERIFIED/INFERRED in the current CBB dictionary. A new alias begins as PROPOSED. It may be verified or marked STALE with an optimistic version check; stale aliases are not silently reactivated.
- Alias identity is scoped by tenant, factory, normalized spelling, source system, and language. The unique index in `133_cbb_terminology_context.sql` and the application advisory lock use the same context key; importing `PO → Purchase Order` from ERP/en-US does not block a different qualified mapping for another source/language, while a duplicate in the exact same context is rejected.
- Alias listing and lookup require read access to the mapped canonical term, not just access to the alias row. Searching by alias must still resolve its canonical ACL even when the canonical term itself does not match the search text. Hidden canonical mappings are omitted.
- Resolution considers only VERIFIED/INFERRED direct terms and aliases. When source-system or language context is supplied, exact-context candidates outrank generic fallback candidates. If equally specific candidates map to different canonical terms, resolution returns an explicit ambiguous result rather than choosing arbitrarily. Proposed aliases are suggestions, not authoritative mappings.
- Each alias insertion/update/retirement generates a trigger-managed history snapshot. Alias mappings are client/factory scoped, not globally shared.

## Impact trace

For an ENTITY root, the trace follows directed, VERIFIED/INFERRED `business_relations` on the active version, prevents cycles using a visited UUID path, excludes targets with open conflicts, caps depth at five, and filters returned graph items through role ACLs. Additional links map a CBB object to a governed downstream reference such as an order, KPI or Analyst workflow.

External links are explicit references, not a claim that the referenced order/KPI/Analyst workflow's current state has been automatically fetched or validated. Producer domains should add/remove these references through their own reviewed lifecycle. Impact links are immutable and copied to a new version during rollback.

## Audited rollback

Rollback never moves the pointer back to an old row and never edits/deletes a historical CBB version. It locks the active blueprint, verifies the caller's expected current version and a same-blueprint historical source version, allocates a new version number, clones every CBB graph category with new IDs, remaps relations and process-step parents, restores evidence links, impact links, role ACLs and applicable open conflict reviews, then advances the current version pointer in the same transaction.

A reason is mandatory. `business_cbb_rollback_events` stores the from-version, restored-from-version, new to-version, actor, correlation ID and timestamp. The same transaction writes an audit event, so the graph pointer cannot commit without the rollback receipt and audit insert. Rollback is rejected when the current version has advanced since the caller read it.

## Database and tests

Migration `132_cbb_governance.sql` adds staleness review records, terminology aliases and append-only history, explicit impact links, rollback receipts, ACL change history, indexes, triggers and forced tenant RLS. Migration `133_cbb_terminology_context.sql` adds a source/language-aware unique key and context lookup index. Migration `246_cbb_configurable_staleness_owner_reconfirm.sql` adds per-node freshness policies, versioned owner tasks, append-only owner decisions and forced tenant RLS; API creation and resolution use the same context key and reject ambiguous equally specific mappings. The PostgreSQL contract lives in `services/api/test/cbb-governance.sql` and is run from `.github/workflows/api-postgres-ci.yml`. Focused application tests are in `services/api/src/cbb/cbb.governance.service.spec.ts` and `services/api/src/cbb/cbb.controller.spec.ts`; they cover role-hidden targets and evidence links, field redaction and proposal write checks, source/language-aware terminology lookup, canonical-term write permission on alias review, hidden-edge impact traversal, stale-review proposal creation, conflicting version guards, and audited rollback receipt creation.

Before production rollout, run the full API CI and PostgreSQL integration workflow at the exact branch head and apply migrations in the repository's supported order. No database was changed outside the CI disposable PostgreSQL environment by this documentation.


## CBB audit timeline and write-scope integrity

The /business-model/audit workbench is read-only and requires ai.business.review, an authenticated active factory session and visible active blueprint. The API accepts fixed CBB event categories and bounded pagination. It reads only allow-listed CBB event types from audit_events, requires INTERNAL data classification and reapplies target-level CBB ACL for graph-bound events. Blueprint-wide events require active-blueprint visibility.

The response is a safe projection, not the raw audit payload. It excludes source keys, source references, source URIs, content and graph hashes, metadata and arbitrary payload fields. Only selected outcome fields, actor/resource references, timestamps and correlation/request identifiers are returned. Factory scope comes from authenticated request context; legacy records are matched through payload.factoryId because earlier change/feedback/promotion writes stored factory context only inside JSONB.

CBB change-proposal, feedback and promotion writers now persist factory_id in audit_events.factory_id for new records. Existing historical rows are not rewritten. Audit scanning is bounded to the newest 1,000 candidate records per category selection.


## Research-source evidence intake bridge

The Evidence Intake & Linkage page exposes a reviewer-only directory of Research documents that currently satisfy source rights, current revision, stored-content and independent authenticity review. Both the directory and import endpoints require the AND-set `ai.business.review` + `research.review`; the ACL-filtered CBB target directory additionally requires `ai.business.read`. The UI only activates the Research intake panel when both review permissions are present. Import locks and rechecks the Research source and document snapshot, creates CBB evidence, links it to the ACL-authorized active blueprint target, and writes audit events atomically. It does not copy source bytes or extracted text. Imported CBB evidence is PROPOSED and RESTRICTED regardless of provider identity status; a Research ACCEPT decision must never be interpreted as a CBB claim approval. The directory and import APIs are GET /evidence/research-sources and POST /evidence/research-import under /v1/business-model. Import performs a target write-ACL recheck on the same database transaction client that creates the evidence and link. Target-level advisory locking is shared by authorization reads, grant replacement and revocation; revocation reads the target identity first, obtains that lock, then locks/deletes the grant to preserve a consistent lock order.
