# CBB process-owner-approved rollback

**SRS scope:** FR-CBB-22 (P1)  
**Migration:** `245_cbb_owner_approved_rollback.sql`  
**API implementation:** `services/api/src/cbb/cbb.governance.service.ts` and `cbb.controller.ts`  
**UI:** `/business-model/governance`, Rollback tab

## Contract

A rollback is no longer a single-step action. A reviewer may request a rollback, affected process owners make explicit decisions, and a reviewer executes it only after every required owner role has approved.

The service treats every process row in both the active snapshot and the selected restoration snapshot as affected. It does not infer that two processes are identical from display name or the free-form `owner_ref`; they remain separately governed versioned graph objects.

## Owner resolution

The owner authority is a CBB ACL grant with:

- `target_type = 'PROCESS'`
- `target_id = business_processes.id`
- `field_name IS NULL`
- `access_level = 'OWNER'`
- matching tenant and factory

Every OWNER role grant on each affected process creates one approval requirement. If a process has no OWNER grant, or its assigned role has no active tenant member other than the requester assigned globally or to the relevant factory, request creation fails closed. The requester can never approve or reject their own request, even when they also hold the process OWNER role. If several OWNER roles are assigned to one process, every such role must decide; one role cannot approve for another. Any active non-requester member of the exact role who also has the `ai.business.review` permission can provide its one decision.

Blueprint-level EDIT/OWNER access remains necessary to create or execute a request, but never substitutes for process OWNER approval.

## State machine

| State | Meaning | Allowed next state |
|---|---|---|
| PENDING | One or more owner decisions are outstanding | PENDING, APPROVED, REJECTED, STALE |
| APPROVED | Every captured requirement has one APPROVE decision | EXECUTED, STALE |
| REJECTED | At least one owner role rejected | Terminal |
| STALE | The active version changed before completion or the request can no longer be applied | Terminal |
| EXECUTED | New immutable CBB version and rollback receipt committed | Terminal |

Requests without any process objects in either snapshot are created as APPROVED because no process owner requirement applies. A rejected or stale request is not reopened; submit a new request against the current version.

Each owner decision includes a reason of at least 10 characters and is immutable. The request row's state/version is guarded by a database trigger; all status changes advance its optimistic version exactly once.

## API

All endpoints are under `/v1/business-model` and require authenticated factory scope.

| Method | Path | Purpose |
|---|---|---|
| GET | `/versions/rollback-requests` | Requests visible to the requester and current members of captured owner roles. |
| POST | `/versions/rollback-requests` | Create request with `source_version_id`, `expected_current_version_id`, reason, optional correlation ID. |
| POST | `/versions/rollback-requests/:requestId/decision` | Submit `requirement_id`, `decision` (APPROVE/REJECT), `expected_version`, and reason. |
| POST | `/versions/rollback` | Execute with `approval_request_id`, source/current version IDs, and the exact reason/correlation captured by the request. |

The read endpoint returns only the request initiator and members of its snapshotted OWNER roles. Each requirement includes its process/snapshot identity, assigned role, current decision, and whether the caller is currently eligible to decide.

## Transaction and concurrency rules

1. Request creation locks the active blueprint, checks the source version is in that blueprint, and captures owner ACL rows while holding the same sorted per-process advisory locks used by ACL grant/revoke operations.
2. Owner decision locks the active blueprint before the request row, checks the request's optimistic version and current-version fence, then obtains the process ACL lock. The decision is accepted only when the caller has active membership, active user status, the exact factory/global role assignment and the live OWNER ACL grant on that versioned process.
3. Repeated decisions for the same requirement are rejected by both service validation and a unique database key. A REJECT closes the request; all requirements must APPROVE for transition to APPROVED.
4. Execution locks the active blueprint and request, compares the current version, selected restore version, original reason and correlation ID, then obtains all affected process ACL locks in deterministic order. It compares the live OWNER role set with the immutable request snapshot and requires one APPROVE row for every requirement.
5. The graph copy, current-version pointer advance, request consumption to EXECUTED, immutable rollback receipt, and audit event commit in one transaction. Any failure rolls the entire operation back.

The request/requirement/approval tables have forced tenant RLS and explicit tenant isolation policies. Owner requirements and decisions reject UPDATE/DELETE. The request table permits only guarded state transitions; its scope, source/current versions, reason, requester and correlation cannot be rewritten.

The database independently enforces the authorization lifecycle rather than relying only on the NestJS service:

- A request INSERT must bind `requested_by` to transaction-local `app.user_id`, an active tenant membership, the active blueprint's current version, and any explicit blueprint EDIT/OWNER ACL. An initially APPROVED request is allowed only when both snapshots contain no process rows.
- An owner-requirement INSERT is allowed only from the request creator while the request is PENDING, and must match a live process row in one of the two snapshots, an exact process-level OWNER ACL role, and at least one active non-requester member of that role.
- An approval INSERT must bind `approver_user_id` to `app.user_id`, reject the requester, and recheck active user/membership plus the exact live process OWNER grant while holding the same per-target advisory lock as ACL mutations.
- A PENDING-to-APPROVED transition rechecks the complete live OWNER role set against the immutable requirement snapshot and requires an APPROVE decision for every requirement. PENDING-to-REJECTED requires a stored REJECT decision. Direct table UPDATE therefore cannot bypass the owner-vote requirement.


## Verification

The API unit tests cover missing process owner assignments, rejection of callers outside the assigned OWNER role, final approval completing a request, refusal to execute a pending request, and successful rollback consumption. The PostgreSQL contract checks all three tables' forced RLS/policies, request state guard, scoped process and role foreign keys, and immutable decision triggers.

CI at the PR's exact head, independent review, live browser acceptance, migration application and deployed runtime-role verification are separate gates. Until those gates pass, the requirement evidence matrix intentionally retains FR-CBB-22 as Partial / not accepted.
