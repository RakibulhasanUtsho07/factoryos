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
