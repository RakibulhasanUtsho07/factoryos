# CBB governance: access control, staleness, terminology, impact tracing, and rollback

**Scope:** Round 26, Phase D — CBB access control, staleness, terminology, impact trace, and audited rollback.  
**Requirements:** FactoryOS AI SRS v2.1 FR-CBB-06 and FR-CBB-07 (P0), FR-CBB-10, FR-CBB-11 and FR-CBB-12 (P1), FR-CBB-22 (P1), plus the CBB immutable-version invariant documented in `migrations/014_cbb_business_model.sql`.  
**Implementation:** `services/api/src/cbb/cbb.governance.service.ts`, `services/api/src/cbb/cbb.controller.ts`, `services/api/src/cbb/dto/cbb-governance.dto.ts`, `migrations/132_cbb_governance.sql`, `migrations/245_cbb_owner_approved_rollback.sql`.

## Requirement-to-implementation traceability

| Requirement | Delivered contract | Verification |
|---|---|---|
| FR-CBB-06 — inspect and retire stale items; audit changes | Staleness scans store review candidates; a reviewer can mark an item stale by creating a pending `SET_STATE` proposal, reconfirm it, or dismiss it. The underlying immutable graph row is not edited in place. | `CbbGovernanceService` unit tests; PostgreSQL schema contract. |
| FR-CBB-07 — tenant isolation | Every governance read/write is tenant/factory scoped; new governance tables have forced RLS and tenant policies; explicit role grants are scoped to the factory. | `services/api/test/cbb-governance.sql`; API PostgreSQL CI. |
| FR-CBB-10 — terminology dictionary and source variants | Client dictionary reads the current version's `business_terms`; aliases map source-system/language variants to an existing canonical term. Alias review is version-checked, verifies the canonical term still exists in the active dictionary, requires write access to that canonical term, and keeps append-only history. | Alias unit tests and audit/history triggers. |
| FR-CBB-11 — impact tracing | Directed CBB entity relations are traversed to a bounded depth, and both the relation and each downstream entity must pass the caller's object-level ACL before traversal continues; hidden edges cannot be used as a side channel to discover downstream nodes. Explicit, version-bound links expose external PROCESS, RULE, TERM, EXCEPTION, KPI, ORDER, ANALYST_WORKFLOW and SYSTEM references. | Service tests; SQL constraints and access checks. |
| FR-CBB-12 — role-based Business Profiles | `business_acl` grants READ/EDIT/OWNER at target or field level; graph/process reads, change proposals, conflicts, conflict history, terminology, staleness reviews, version lists, rollback history and blueprint summaries are constrained by the active caller's tenant membership and factory/global roles. Alias rows are visible only when their canonical term is visible. Access grant/revoke actions are recorded in ACL history and audit events. | Service/controller tests and ACL-history schema contract. |
| FR-CBB-22 — owner-approved rollback | A two-step rollback request snapshots the OWNER ACL roles for every process in the active and restore snapshots. Every captured owner role must approve once before execution; approval and request state are versioned/audited, and execution rechecks the current version and complete OWNER assignment set before creating a new immutable version. | Owner approval unit tests; append-only/RLS PostgreSQL contract; exact-head API and PostgreSQL CI; browser/deployment gates remain separate. |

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
| `GET /versions/rollback-requests` | `ai.business.read` | Lists requests visible to the requester and members of the captured process OWNER roles, including per-process approvals. |
| `POST /versions/rollback-requests` | `ai.business.review` | Creates a version-fenced request and snapshots every PROCESS OWNER ACL role from both snapshots; fails closed when an affected process has no active OWNER role member. |
| `POST /versions/rollback-requests/:requestId/decision` | `ai.business.review` | Allows an active member of the exact assigned process OWNER role to append one APPROVE/REJECT decision for its requirement using an optimistic request version. |
| `POST /versions/rollback` | `ai.business.review` | Executes only an APPROVED request whose source/current versions, reason, correlation and exact process OWNER assignments still match; creates a new immutable version and consumes the request. |
| `GET /rollback-history` | `ai.business.read` | Lists immutable rollback receipts with actor, from/restored/to version IDs, reason and correlation ID. |
| `GET /audit` | `ai.business.review` | Returns an allow-listed, category-filtered CBB audit timeline for the authenticated factory; legacy rows match using payload.factoryId and target ACL is checked before return. Raw audit payloads are never exposed. |

## Access-control semantics

- A CBB read still requires the baseline `ai.business.read` permission. Governance writes require `ai.business.review`.
- The service resolves active tenant membership and factory-scoped or tenant-wide role assignments. Target-level ACL rules can limit a particular node/process/term; field-level rules can redact named fields.
- To keep existing tenant deployments compatible, a target with **no explicit ACL entries** retains baseline IAM-authorized visibility. Once object-level ACL entries exist for a target, only callers with a matching role grant can see it. A field with explicit grants is omitted for unmatched roles.
- Business Map reads filter protected entities and relations and remove edges whose endpoints are not visible. Process-list/detail reads apply their target grants too. Proposal/conflict list responses are filtered by target ACL; conflict history checks the subject ACL before returning history. Proposal approval/rejection also checks field-level EDIT/OWNER grants for the proposal payload, not only a generic review permission. Evidence search checks an explicitly requested target before querying, and returned source links are redacted when their graph target is not visible. Staleness rows and rollback history require readable blueprint scope and filter stale target records by role ACL. Blueprint summary and version-list endpoints do not return content when the active blueprint is hidden. Internal/restricted evidence retains its separate permission boundary.
- ACL grants and revocations create append-only `business_acl_history` snapshots and transaction-bound audit events. The new history table uses forced RLS. Reviewers can inspect those changes in `/business-model/audit` by selecting the `ACCESS` category; the Access page links to that timeline without exposing review-only audit data to read-only users.
- Scope is never accepted from caller-supplied tenant/factory headers. The service uses the authenticated request context and checks targets against the active blueprint version before granting access.

## Staleness lifecycle

The scan is deterministic and bounded by a reviewer-supplied age threshold (1–3650 days). For each VERIFIED/INFERRED entity, relation, process, process step, rule, term, or exception in the current version it finds the latest linked source timestamp. If there is no linked source timestamp it falls back to the object's creation timestamp. Old evidence is a review signal, not proof that the object is wrong.

A scan creates/refreshes an OPEN review record. A stale decision does **not** directly update an immutable CBB row; it creates a pending `SET_STATE` proposal with proposed state `STALE`. The existing proposal approval/promotion workflow must materialize that new state in a new CBB version. A concurrent reviewer with an outdated `expected_version` receives a conflict instead of overwriting a newer decision.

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


## Process-owner approval workflow (FR-CBB-22)

Migration `245_cbb_owner_approved_rollback.sql` adds a request state record, an immutable owner-requirement snapshot and an append-only decision ledger. The existing direct rollback route is now an execution endpoint, not an authorization shortcut.

1. **Request.** A reviewer with `ai.business.review` and blueprint write access submits a restore version, expected current version and reason. The service locks the active blueprint, verifies both versions belong to that blueprint, then locks process ACL targets in sorted order. It snapshots every process row in both the active and requested restore versions, together with each role that has a target-level `business_acl` grant of `OWNER` (`target_type='PROCESS'`, `field_name IS NULL`). Each captured OWNER role must have at least one active tenant member with global or matching factory role assignment. Missing owner assignment or a role with no active members blocks request creation.
2. **Owner decision.** Each requirement is one (process version, process ID, OWNER role) tuple. Any active member of the exact role may approve or reject once. The service rechecks active user/membership, factory scope and the live OWNER grant while holding the same advisory lock used by ACL grant/revoke operations. Each decision includes a meaningful reason and is inserted into the append-only approvals ledger. A request remains PENDING until every requirement has one APPROVE decision; one REJECT closes it as REJECTED. A request with no affected processes is APPROVED at creation because no process-owner approval is applicable.
3. **Execution.** The executor still needs the reviewer permission and blueprint write access. The transaction locks the active blueprint and approval request, verifies that the request is APPROVED and matches the exact current/restore versions, reason and correlation ID, then re-locks all process ACL targets and compares the live OWNER assignment set with the immutable requirement snapshot. Every requirement must have an APPROVE decision. Any missing decision, rejected request, changed current version or changed owner-role set fails closed. Successful execution creates a new immutable graph version, writes the rollback receipt and audit event, and advances the request to EXECUTED in the same transaction.
4. **History and isolation.** Requests have a versioned, guarded state machine (PENDING → PENDING/APPROVED/REJECTED/STALE; APPROVED → EXECUTED/STALE). Core request terms cannot be rewritten. Owner requirements and approval decisions reject UPDATE/DELETE; all three new tables have forced tenant RLS and explicit tenant policies. A rejection is final for that request; the initiator must create a new request to try again.

The requester and members of captured OWNER roles can see a request; other factory readers cannot use the request list to enumerate owner approvals. The generic blueprint OWNER/EDIT permission only allows a reviewer to initiate/execute the operation—it does not substitute for an affected process owner's approval. An approver must both hold the exact OWNER role grant for the affected versioned process and remain an active tenant member assigned to that role. Where the active and restored snapshots contain different version-specific process IDs, both process rows are treated as affected; this is deliberately conservative and avoids assuming process identity from names or free-form `owner_ref` values.

The API uses `POST /versions/rollback-requests`, `GET /versions/rollback-requests`, `POST /versions/rollback-requests/:requestId/decision`, and the approval-gated `POST /versions/rollback`. The PostgreSQL contract verifies request transition guards, process/role composite foreign keys, forced RLS, tenant policies and immutable decision triggers. FR-CBB-22 remains Partial in the requirement matrix until exact-head CI, independent review, live-browser acceptance and deployment/migration verification are completed; passing CI alone is not requirements acceptance.

## Database and tests

Migration `132_cbb_governance.sql` adds staleness review records, terminology aliases and append-only history, explicit impact links, rollback receipts, ACL change history, indexes, triggers and forced tenant RLS. Migration `245_cbb_owner_approved_rollback.sql` adds the process-owner request/requirement/decision workflow with forced tenant RLS and append-only decision records. Migration `133_cbb_terminology_context.sql` adds a source/language-aware unique key and context lookup index; API creation and resolution use the same context key and reject ambiguous equally specific mappings. The PostgreSQL contract lives in `services/api/test/cbb-governance.sql` and is run from `.github/workflows/api-postgres-ci.yml`. Focused application tests are in `services/api/src/cbb/cbb.governance.service.spec.ts` and `services/api/src/cbb/cbb.controller.spec.ts`; they cover role-hidden targets and evidence links, field redaction and proposal write checks, source/language-aware terminology lookup, canonical-term write permission on alias review, hidden-edge impact traversal, stale-review proposal creation, conflicting version guards, and audited rollback receipt creation.

Before production rollout, run the full API CI and PostgreSQL integration workflow at the exact branch head and apply migrations in the repository's supported order. No database was changed outside the CI disposable PostgreSQL environment by this documentation.


## CBB audit timeline and write-scope integrity

The /business-model/audit workbench is read-only and requires ai.business.review, an authenticated active factory session and visible active blueprint. The API accepts fixed CBB event categories and bounded pagination. It reads only allow-listed CBB event types from audit_events, requires INTERNAL data classification and reapplies target-level CBB ACL for graph-bound events. Blueprint-wide events require active-blueprint visibility.

The response is a safe projection, not the raw audit payload. It excludes source keys, source references, source URIs, content and graph hashes, metadata and arbitrary payload fields. Only selected outcome fields, actor/resource references, timestamps and correlation/request identifiers are returned. Factory scope comes from authenticated request context; legacy records are matched through payload.factoryId because earlier change/feedback/promotion writes stored factory context only inside JSONB.

CBB change-proposal, feedback and promotion writers now persist factory_id in audit_events.factory_id for new records. Existing historical rows are not rewritten. Audit scanning is bounded to the newest 1,000 candidate records per category selection.


## Research-source evidence intake bridge

The Evidence Intake & Linkage page exposes a reviewer-only directory of Research documents that currently satisfy source rights, current revision, stored-content and independent authenticity review. Both the directory and import endpoints require the AND-set `ai.business.review` + `research.review`; the ACL-filtered CBB target directory additionally requires `ai.business.read`. The UI only activates the Research intake panel when both review permissions are present. Import locks and rechecks the Research source and document snapshot, creates CBB evidence, links it to the ACL-authorized active blueprint target, and writes audit events atomically. It does not copy source bytes or extracted text. Imported CBB evidence is PROPOSED and RESTRICTED regardless of provider identity status; a Research ACCEPT decision must never be interpreted as a CBB claim approval. The directory and import APIs are GET /evidence/research-sources and POST /evidence/research-import under /v1/business-model. Import performs a target write-ACL recheck on the same database transaction client that creates the evidence and link. Target-level advisory locking is shared by authorization reads, grant replacement and revocation; revocation reads the target identity first, obtains that lock, then locks/deletes the grant to preserve a consistent lock order.
