# CBB evidence-admissible change approval and promotion

## Purpose

The evidence review ledger records a CBB reviewer decision, but that decision must not independently mutate Business Blueprint state. This gate binds an accepted review to the exact CBB graph target and exact immutable blueprint version before any graph target can transition to VERIFIED.

## Enforcement points

The same service is invoked inside the transaction that changes a proposal from PENDING to APPROVED and inside the transaction that promotes an APPROVED proposal into a new immutable blueprint version. Promotion re-evaluates every live dependency; approval is not a durable authorization to ignore later evidence changes.

## Required evidence

A qualifying record must be linked using SUPPORTS to the exact tenant/factory, blueprint, proposal source version, target type and target ID. It must remain PROPOSED, have an immutable source key, have an ACCEPT decision in business_evidence_review_decisions for that same revision, and remain the highest revision for that source key. CONTRADICTS, RELATED_TO and SUPERSEDES links cannot independently satisfy the support requirement.

For Research-origin evidence the gate additionally requires RESTRICTED visibility; a current tenant-owned source with APPROVED access, permitted licence, non-empty rights basis and full-text storage permission; exact current source and rights revisions; a STORED document with content row; matching document/evidence content SHA-256 and extracted-text SHA-256; exact `RESEARCH_REGISTRY` source identity, source key, source record and immutable source-version snapshot; and the latest VERIFIED authenticity check with an independent ACCEPT review.

Any OPEN business_conflicts row for the target blocks VERIFIED state. Dismissed and resolved conflicts do not block. A target with no support evidence, an accepted but superseded revision, revoked rights, purged content, changed digests, stale authenticity or missing independent review fails closed.

## Transaction and lock order

The gate discovers candidates, locks Research source rows in UUID order, obtains source-key advisory locks in lexical order, then re-reads and share-locks only current evidence revisions. For Research records it next share-locks the current document/content rows and latest authenticity-check row. The caller then locks the active blueprint and checks the source version is still current before inspecting conflicts and writing the approval/promotion transition. This preserves the Research import/review source → source-key → evidence ordering and prevents a rights or newer-revision race from invalidating an in-flight promotion.

The gate never reads raw document content or extracted text and never mutates evidence, decisions, conflicts or graph rows. Evidence decisions remain append-only; graph changes still require the existing proposal approval and immutable-version promotion lifecycle.

## Initial object rule

A new object with no graph target ID cannot be VERIFIED in its ADD proposal. It must first be created as PROPOSED, receive a SUPPORTS link and an independent ACCEPT review, then be transitioned through a separate VERIFIED state proposal in the new active blueprint version.

## Verification

Unit coverage exercises CBB acceptance, no evidence, superseded source revision, Research rights/document/digest/authenticity revalidation, new-object fail-closed behavior and OPEN-conflict blocking. API CI and PostgreSQL CI remain required for the exact PR head; the branch is not release-accepted until independent review and browser acceptance are also recorded.


## SRS v2.1 traceability boundary

The gate is a bounded implementation slice related to the current SRS v2.1 requirement matrix:

| Requirement | Contribution from this change | Remaining acceptance boundary |
| --- | --- | --- |
| FR-CBB-04 (P0) — evidence provenance on nodes and relationships | An ACCEPTed immutable evidence revision must be linked as SUPPORTS to the exact factory/blueprint version and graph target before VERIFIED. | Full source coverage and all node/relationship mutation paths still need requirement-level acceptance evidence. |
| FR-CBB-05 (P0) — contradictory evidence creates a conflict or change proposal for review | An OPEN conflict for the exact target blocks VERIFIED approval/promotion. | Conflict detection completeness and all conflict-generation paths remain separate acceptance items. |
| FR-CBB-06 (P0) — authorized confirmation/rejection and audited changes | The proposal approval transaction requires the separate append-only evidence ACCEPT decision, and promotion repeats the live gate. | End-to-end role/UI, authorized rejection/edit/retire workflows, audit review and browser acceptance remain open. |
| FR-CBB-18 (P1) — template proposals cannot become VERIFIED without factory evidence or authorized confirmation | New objects cannot be created directly as VERIFIED; they must first exist as PROPOSED and receive independently ACCEPTed support before a separate VERIFIED state proposal. | Explicit template-origin classification and direct tests for every template ingestion path must be verified separately. |

This change does **not** claim closure of FR-CBB-20 (STALE marking, owner reconfirmation and retrieval-weight reduction), FR-CBB-22 (owner-role-approved rollback), NFR-CBB-05 (minimum change-precision threshold), or overall CBB/SRS acceptance. The repository's requirement evidence matrix remains the authority for those open items. A successful CI run proves the code/tests at that exact SHA only; it does not replace independent review, browser acceptance, deployment verification or Product/Architecture/Security sign-off.
