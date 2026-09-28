/**
 * fixora-worker entry point (`apps/worker`).
 *
 * FIX-REPO-002 establishes this deployable workspace only: it compiles to `dist/`, typechecks and
 * lints through the shared tooling packages. The outbox dispatcher arrives with FIX-EVT-003,
 * Redis/BullMQ coordination with FIX-DATA-005 and health signals with FIX-OBS-001. No Wave 0
 * requirement explicitly owns the worker process bootstrap itself (start script, queue consumer
 * loop, shutdown); that gap is recorded in the FIX-REPO-002 implementation record, not resolved
 * here.
 *
 * There is deliberately no `start` or `dev` script yet. A skeleton must not pretend to be a
 * running process; the script arrives with the requirement that gives this deployable real work.
 */
export {};
