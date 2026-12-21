# CBB evidence provenance, source links, revision history, and conflicts

**Scope:** Phase D, Round 25 — CBB evidence provenance, source links, version history, and conflict handling.  
**Implementation:** API and PostgreSQL contract in `services/api/src/cbb/cbb.evidence.service.ts`, `services/api/src/cbb/cbb.controller.ts`, and `migrations/131_cbb_evidence_provenance.sql`.  
**Status:** Backend slice implemented; verify the linked CI runs and environment-specific migration/integration checks before treating deployment acceptance as complete.

## Behaviour and traceability

| Requirement | Implementation / acceptance evidence |
|---|---|
| Preserve evidence origin | Evidence records retain `source_type`, `source_ref`, source timestamp, optional source system/record/version and URI, source key, SHA-256 content hash, evidence grade, confidence, visibility, metadata, actor, and creation time. |
| Make repeated ingestion safe | A source key identifies a source within a tenant/factory. Identical content is returned as an idempotent replay. Changed content requires the exact latest predecessor and creates the next immutable revision. A stale predecessor or mismatched source version is rejected. |
| Keep revision history | `GET /v1/business-model/evidence/:evidenceId/history` returns ordered revisions for the same source key. A history lookup is tenant/factory scoped and must use a visibility-specific route. |
| Connect evidence to CBB graph | `POST /v1/business-model/evidence/:evidenceId/links` records `SUPPORTS`, `CONTRADICTS`, `SUPERSEDES`, or `RELATED_TO` against the active blueprint/version and a typed graph target. Link rows are immutable and remember the exact blueprint version. |
| Surface source disagreements | A new contradiction link creates or updates an open review conflict for the graph subject. Replaying an existing link does not reopen a resolved/dismissed conflict. Further evidence can be appended to an open conflict. |
| Govern conflict resolution | Conflicts can be listed, their immutable history retrieved, and open conflicts resolved/dismissed using optimistic version checks, a reason, a resolution reference, and (for resolution) evidence attached to that conflict. |
| Enforce database-level integrity | Migration 131 adds revision/source constraints, scoped foreign keys, target/link validation, append-only triggers, conflict transition guards, conflict history, and forced row-level security for conflict history. |
| Record accountable actions | Evidence creation, link creation, and conflict decisions emit audit events with the authenticated tenant/factory and actor context. The audit and history contract must be checked in integration tests alongside the mutation. |

This document records the implemented contract and is not, by itself, a claim that every FactoryOS SRS requirement or the full product UI is complete.

## API surface

All routes below are under `/v1/business-model` and require the relevant IAM permission plus authenticated factory scope.

| Method and path | Permission | Purpose |
|---|---|---|
| `POST /evidence` | `ai.business.review` | Record evidence or append a new source revision. |
| `GET /evidence` | `ai.business.read` | List internal evidence with source/state/target filters and pagination. |
| `GET /evidence/restricted` | `ai.business.review` | List restricted evidence with the same filters. |
| `GET /evidence/:evidenceId/history` | `ai.business.read` | Read internal source revision history. |
| `GET /evidence/restricted/:evidenceId/history` | `ai.business.review` | Read restricted source revision history. |
| `POST /evidence/:evidenceId/links` | `ai.business.review` | Attach source evidence to a current CBB target. |
| `POST /evidence/:evidenceId/review` | `ai.business.review` | Record one reasoned, revision-fenced CBB decision on a proposed evidence revision. |
| `GET /versions` and `GET /versions/:versionId/map` | `ai.business.read` | Inspect blueprint version history and a selected version's graph. |
| `GET /conflicts` | `ai.business.read` | Filter and page through conflict reviews. |
| `GET /conflicts/:conflictId/history` | `ai.business.read` | Read append-only conflict decision history. |
| `GET /evidence/research-sources` | `ai.business.review` AND `research.review` | List only currently eligible Research source documents, with bounded pagination. |
| `POST /evidence/research-import` | `ai.business.review` AND `research.review` | Revalidate current Research rights/authenticity and the target write ACL, then atomically create restricted evidence, its target link, and audit events. |
| `POST /conflicts/:conflictId/decision` | `ai.business.review` | Resolve or dismiss an open conflict using its expected version. |

Evidence list results must apply the same tenant, factory, visibility, and target predicates to both the count and item queries. Returned evidence links must be limited to the requested graph target when a target filter is supplied.

## Data and safety contract

- A valid content fingerprint is a 64-character hexadecimal SHA-256 digest. Source timestamps must include an explicit timezone.
- Source URIs, when present, are normalized HTTP(S) URLs. A source reference may be non-URL identifiers such as ERP record keys; in that case the URI remains absent unless explicitly supplied.
- New source revisions are append-only. They link to the exact latest predecessor, advance revision numbers sequentially, and may not reuse the predecessor's content hash as a new revision.
- Evidence rows and evidence links are immutable; corrections require a new source revision or a new link rather than rewriting provenance.
- Evidence, graph targets, blueprints, conflict rows, and resolution evidence must belong to the authenticated tenant/factory scope. Evidence links bind to the graph version at creation and cannot silently follow a later promoted version.
- Evidence link creation, Research import and CBB review revalidate target write ACL inside the same database transaction as the evidence/link/review mutation and audit write. The controller does not rely on a separate preflight authorization transaction.
- ACL authorization checks, grants and revocations share the same target-scoped advisory lock. Mutation lock order is evidence row first, then target ACL lock, then graph-subject lock; Research-origin operations additionally lock the source row and source-key advisory before the evidence row. This makes a concurrent ACL revoke serialize with the committed link/import/review decision instead of racing a controller preflight.
- A denied target ACL aborts the transaction: ordinary link creation writes no link/audit; Research import rolls back any provisional evidence insert before recording its audit or link; CBB review records no decision or audit mirror.
- Conflict decisions use `expected_version` to prevent a stale reviewer from overwriting a newer decision. Resolution evidence must be attached to the conflict and scoped to the same factory.
- Conflict history is append-only and forced-RLS protected. Open-conflict uniqueness and transition rules are enforced in PostgreSQL as well as the application.
- Evidence content and metadata must be treated as untrusted input. Provenance records establish origin and integrity metadata; they do not by themselves prove that a source's claims are truthful.

## Validation

The implementation has focused service unit tests in `services/api/src/cbb/cbb.evidence.service.spec.ts` and a PostgreSQL schema contract in `services/api/test/cbb-evidence-provenance.sql`. The contract checks required columns, RLS, indexes, guard triggers, scoped foreign keys, and migration registration.

Before production rollout:
1. Apply migrations in the repository's supported migration order through `244_cbb_evidence_review_decisions`.
2. Run the CBB evidence service tests and PostgreSQL integration/contract suite against a real PostgreSQL instance.
3. Confirm restricted-evidence read paths and all mutation + audit/history guarantees under tenant/factory-scoped credentials.
4. Confirm CI is green for the exact branch head; a local or mock-only test pass is not a substitute for the PostgreSQL contract.

## Related CBB governance

Round 26 adds role-aware visibility, staleness review, canonical terminology aliases, impact tracing, and audited version rollback. See [CBB governance](cbb-governance.md) for SRS traceability, API permissions, data lifecycle and acceptance checks.

## Boundaries

This slice provides backend provenance, versioning, conflict governance, governed Research import and the CBB-owned evidence review UI/API. It does not imply that an external crawler, source authenticity verification service, legal rights review, or SRS-wide end-to-end acceptance is delivered unless separately implemented and tested.


## Governed import from the Research source registry

The CBB evidence workbench can import a Research source document's **provenance metadata only**. The directory and import endpoints require both factory-scoped `ai.business.review` and `research.review`; loading the ACL-filtered target directory additionally requires `ai.business.read`. It does not copy document bytes or extracted text. The import is available only to a reviewer in the authenticated tenant/factory context and requires all of the following to be current at the time of the transaction:

- The Research source is tenant-owned, APPROVED, has a non-empty rights basis, uses an allowed reuse licence, and has full-text storage permission enabled.
- The selected document is STORED, has a matching current source revision and rights version, and still has its protected content row.
- The latest authenticity check for that exact source/rights snapshot is VERIFIED and has an ACCEPT decision from a reviewer other than the checker.
- The selected CBB target is writable and belongs to the active blueprint version.

The source row is locked while the document, rights and authenticity gates are revalidated and the CBB evidence plus target link and audit events are committed in one transaction. The selected target's write ACL is revalidated inside that same transaction under a target-scoped advisory lock. ACL grant and revoke operations take the same lock before mutating grant rows, so a concurrent revoke cannot pass between authorization and evidence-link creation. A newer authenticity check that is pending, rejected or non-verified blocks import even when an older check was accepted. Repeated imports of the same immutable document snapshot are idempotent; a conflicting source version or digest is rejected.

Imported evidence is always **PROPOSED** and **RESTRICTED**. The Research authenticity acceptance establishes a provider identity match; it does not establish the truth of a claim about a CBB process or entity. The import stores the document digest, extracted-text digest, parser version and review provenance but never the document content. A CBB reviewer must assess and link the evidence through the normal governance lifecycle. Rights revocation later purges the Research document content according to the Research source lifecycle; the restricted CBB provenance record remains a digest-only historical receipt, not an entitlement to retrieve or reuse the document.

API additions: GET /v1/business-model/evidence/research-sources (reviewer-only eligible document directory) and POST /v1/business-model/evidence/research-import (reviewer-only atomic import and target linkage).


The eligible-document directory is paged with a maximum page size of 100 and a bounded offset (0–100,000). Its window count returns the exact total independently of the current page, so clients can distinguish a genuinely empty registry from a later page. The UI provides previous/next controls and retains the same tenant/factory and eligibility filters on every page.


## CBB-owned evidence review lifecycle

A CBB evidence review is separate from the Research provider-authenticity review and is not a Business Blueprint graph-state transition. Each immutable evidence revision may receive exactly one CBB decision: `ACCEPT`, `REJECT`, or `REQUEST_REVISION`. All decisions require a meaningful reason and the expected current revision number. Only `PROPOSED` evidence and the latest revision for a source key are eligible; a stale revision or second decision is rejected. Legacy evidence without a stable `source_key` cannot be reviewed until it is reconciled into an immutable source-keyed revision; the API, migration trigger and workbench fail closed for unkeyed rows.

Research-origin evidence must be reviewed by a CBB reviewer other than the importer. Before `ACCEPT`, the API rechecks that the tenant-owned Research source still has APPROVED reuse rights, a non-empty rights basis, an allowed licence and full-text storage permission; that the exact document is still STORED with its protected content row and matching source/rights versions and SHA-256 digests; and that the latest authenticity check for that exact snapshot is still VERIFIED and independently ACCEPTED. `REJECT` and `REQUEST_REVISION` remain available when rights or content have subsequently been revoked or purged so reviewers can record a safe disposition without retrieving the source bytes.

The evidence row is never updated by a review. The canonical decision is inserted into `business_evidence_review_decisions` in the same transaction as a timeline mirror audit event. Migration 244 enforces tenant RLS, a same-tenant/factory evidence foreign key, one decision per immutable evidence revision, actor/creator separation, latest-revision checks and UPDATE/DELETE rejection. The ledger stores only the decision, revision number, reason, coarse source type/origin, visibility, reviewer and timestamp; it never stores source bytes, extracted text, URI or digests. The audit event mirrors the action for the CBB timeline and retains `RESTRICTED` data classification when the evidence is restricted. The reviewer-only CBB audit feed still applies its allow-listed action filter and target-ACL projection; restricted events are never downgraded to INTERNAL. The evidence state remains `PROPOSED`, and `graphStateChanged=false`; any later authoritative CBB graph claim must go through the existing change-proposal/approval/promotion workflow.

API addition: `POST /v1/business-model/evidence/:evidenceId/review` requires `ai.business.review` and an authenticated factory context. The body is `{ decision, expected_revision_no, reason }`. The endpoint is idempotency-safe by rejecting a second decision for the same immutable evidence revision rather than rewriting its audit record.


Migration 244 registers `business_evidence_review_decisions` in tenant privacy inventory as excluded from generic export and blocked from erasure pending a separately reviewed category-specific policy. The PostgreSQL CBB evidence contract verifies its required columns, forced RLS, tenant policy, unique decision constraint, scoped foreign keys and immutable/insert guards.


Runtime database access is restricted to `SELECT` and `INSERT` on the review ledger; migration 244 revokes all direct privileges before granting those two permissions. If infrastructure provisions `factoryos_app` only after migration replay, run `scripts/security/grant-cbb-evidence-review-runtime-access.sql` after role creation. The script fails closed unless migration 244 and the runtime role both exist, then verifies that UPDATE/DELETE are not granted.


## Evidence-admissible VERIFIED change approval and promotion

A CBB change proposal that would set a graph target to `VERIFIED` must pass the evidence-admissibility gate both when it is approved and again when it is promoted. The gate is evaluated inside the same transaction as each state transition. Other proposed states and Blueprint-level lifecycle changes do not use this graph-target evidence gate.

At least one evidence record must satisfy all of the following conditions:

- An immutable `SUPPORTS` link is attached to the exact tenant, factory, blueprint, source blueprint version, target type and target ID named by the proposal.
- The same immutable evidence revision has one CBB review-ledger decision of `ACCEPT`; the evidence row remains `PROPOSED` because review disposition is separate from graph state.
- The source key is present and the accepted evidence remains the latest revision for that source key. Once a newer revision exists, an ACCEPT on an older revision is no longer admissible.
- A Research-origin record remains `RESTRICTED`, and its tenant-owned source still has current APPROVED reuse rights, an allowed licence, a rights basis, full-text storage permission, the same source/rights revisions, a STORED document/content row and matching content/extracted-text SHA-256 digests.
- The latest authenticity check still matches the imported check ID, is VERIFIED, and has an independent ACCEPT review.

An OPEN conflict on the exact graph target blocks VERIFIED promotion even when supporting evidence is accepted. A resolved or dismissed conflict does not block it. Research bytes and extracted text are never selected by this gate; only provenance, rights, document metadata and digests are read.

Lock order is Research source row(s), sorted source-key advisory locks, evidence row(s), Research document/content and latest authenticity-check rows, then the active blueprint row and target conflict row. The promotion path re-runs rights, source-revision, digest, latest-evidence and authenticity checks because those facts may change after proposal approval. A new object cannot be introduced directly as VERIFIED: create it as PROPOSED, attach accepted support evidence in the resulting version, then submit a separate VERIFIED state proposal.
