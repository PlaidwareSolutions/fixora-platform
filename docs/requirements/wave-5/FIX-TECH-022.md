# FIX-TECH-022 - Technician: record a work task

**Status:** READY
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 22 of 24 (row added 2026-12-02 by the owner's decision on gap G-P2a-1; see `docs/execution/wave-5/execution-sequence.md`). May start now: every dependency is DONE.
**Priority:** P0
**Owner:** platform (client), with service-execution for the read the plan adds
**Participating domains:** Service Execution through the API
**Client applications:** Technician
**Dependencies:** FIX-TECH-008, FIX-TECH-009, FIX-TECH-011, FIX-TECH-016, FIX-SVC-002, FIX-SVC-003, FIX-SVC-004, FIX-SVC-005
**Required reading:** Technician App Specification (sections 1 to 8, 10, 11, 14, 16 to 22); Service Execution domain specification (invariant 3); API and Contract Specification section 14; Client Experience Standard; `docs/implementation/FIX-TECH-011-plan.md` (the parts screen, the nearest pattern); `docs/implementation/FIX-VS-005-plan.md` section 10.4 (gap G-P2a-1); `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-p2a-1-work-task-screen.md`

> Draft. The owner decided on 2026-12-02 that gap G-P2a-1 (no technician screen records a work task) is closed by a new requirement row, so the service-execution journey (FIX-VS-005, FIX-VS-006) can show the task on a real screen. The row and its place in the sequence are approved by the owner's decision and the merge of the pull request that adds this file. It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. No founder, legal or commercial value is invented here.

## Business Objective

Let the assigned technician record a work task they performed on the job, under the current customer-approved scope version, and see the tasks already recorded, so the work order carries the task history from the technician app rather than only from the API.

## User / Actor

The active technician assigned to the work order.

## Preconditions

- Every dependency is DONE.
- The work order has a current customer-approved scope version (invariant 3).

## Primary Flow

1. Open `/jobs/:id/tasks` from the job: list the tasks already recorded on the work order, newest first.
2. Enter what was done and when it was completed; the screen names the scope version the task will be recorded under.
3. Record the task through `RecordWorkTask` (`POST /api/v1/technician/work-orders/{workOrderId}/tasks`, FIX-SVC-002). The list shows it once the server confirms it.
4. After a refusal, the screen says what was refused and that nothing was saved.

## Business Rules / Invariants

- A task is recorded only under the current customer-approved scope version (Service Execution invariant 3); the server decides, and the client holds no such rule. Whether a task can be recorded now is stated by the server.
- Tasks are append-only history; there is no edit or delete in the app.
- The request carries the expected work-order version and an idempotency key, as the other Wave 5 technician commands do.
- The parts screen's optional link of a part to a task (`work_task_id`) may offer the tasks this screen lists; the plan decides.

## Policy Decisions

None known.

## Authorization

Server-side; the client never grants. Only the work order's assigned technician may record or read its tasks, as `RecordWorkTask` already enforces.

## API Contracts

`RecordWorkTask` exists. Set by the plan: a technician read of the work order's tasks (expected `GET /api/v1/technician/work-orders/{workOrderId}/tasks`, as FIX-TECH-011 added `GetInstalledParts`), and the additive read field that states whether a task can be recorded now.

## Events Published

None new. The task's existing hand-over and audit (FIX-SVC-004, FIX-SVC-005).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None expected: the task table exists (FIX-SVC-001). Set by the plan.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan against the Client Experience Standard, the Wave 5 offline decisions (OD-W5-12) and the existing command rules (expected version, idempotency key). Whether a task recorded offline joins the FIX-TECH-016 queue is set by the plan.

## Acceptance Criteria

- [ ] The assigned technician records a task from `/jobs/:id/tasks`; the stored task equals what the screen showed, under the current approved scope version.
- [ ] The screen lists the work order's recorded tasks from the server.
- [ ] A task is offered only when the server states it would be accepted now; a refusal is reported and nothing is saved.
- [ ] Another technician, or a technician no longer assigned, can neither record nor read the tasks.
- [ ] The job's navigation reaches the task screen, and the screen meets the FIX-TECH-019 accessibility checks.
- [ ] FIX-VS-005 and FIX-VS-006 Part 2b can record the task on this screen instead of through the route.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Editing or deleting a recorded task.
- Task templates, checklists or suggested tasks.
- The homeowner's or Operations' view of tasks.
- Price on a task (FIX-TECH-021 prices the scope, not the task).

## Open Decisions

None.

## Definition of Done

As the Wave 5 client requirement files, with independent review at tier STANDARD (presentation) and the server read at the tier the plan sets. DONE in the pull request that completes it (owner decision 2026-11-29).
