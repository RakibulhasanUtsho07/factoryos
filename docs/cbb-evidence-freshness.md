# CBB Evidence Freshness and Owner Reconfirmation

## Scope

This slice implements bounded SRS v2.1 FR-CBB-20 freshness, owner reconfirmation and retrieval suppression on top of the immutable evidence review ledger (migration 244) and the evidence-admissible approval/promotion gate (PR #496).

## Freshness definition

A record contributes to a target's freshness only when it is linked to the exact tenant, factory, blueprint, blueprint version, target type and target ID; the link is `SUPPORTS`; the immutable review ledger has an independent `ACCEPT` decision for that exact evidence revision; the evidence remains `PROPOSED`; its source key is non-empty; and no newer revision exists for the same source key. `CONTRADICTS`, `RELATED_TO`, unreviewed, rejected and superseded evidence do not keep a target fresh.

## Owner request and delivery

A stale finding and its `CBB.STALENESS_RECONFIRM_REQUESTED` outbox event are written in the same transaction. The notification consumer resolves active users with a target-level OWNER grant, falling back to the blueprint OWNER grant only when no target-level OWNER grant exists. It creates idempotent in-app `operational_notifications` records.

If no active OWNER ACL recipient is configured, notification handling fails and remains retryable through the outbox. The review stays `PENDING`; it is not marked delivered. This is an in-app inbox enqueue only. It does not claim external email/SMS/push delivery or proof that a person read the notification.

## Reconfirmation and stale state

Only a user holding the effective OWNER grant may select `RECONFIRM`. Reconfirmation requires a current latest-revision `SUPPORTS` link with an independent `ACCEPT` decision, source timestamp newer than the previously recorded freshness watermark (or target creation time), and timestamp inside the configured freshness window. The shared admissibility gate also revalidates current Research rights, document digests and authenticity.

For an already STALE graph target, successful reconfirmation creates a versioned `SET_STATE=VERIFIED` proposal. It does not modify the graph directly; the normal approval and promotion controls still apply. `MARK_STALE` also remains a versioned proposal. Historical blueprint versions are preserved. Staleness review status transitions are captured in tenant-scoped append-only history.

## Retrieval relevance

CBB business-map entity, relation, process and process-step retrieval excludes targets with an `OPEN` or `MARKED_STALE` review. Relations are also suppressed when either endpoint entity has an open/marked-stale review. A graph object whose actual state is `STALE` remains excluded until a separately approved and promoted VERIFIED proposal changes that state.

## Acceptance still required

Apply migration 247 in the target environment and verify the runtime `factoryos_app` grants/RLS behavior; configure OWNER ACLs and test active membership resolution; run the live workbench flow as an owner and verify inbox visibility/acknowledgement; complete independent migration/security review and Product/Architecture/Security sign-off. Unit/CI success does not substitute for these deployment and human acceptance gates.
