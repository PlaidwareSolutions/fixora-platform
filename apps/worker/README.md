# @fixora/worker

| Item            | Value                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| Directory       | `apps/worker`                                                                                          |
| Railway service | `fixora-worker` (Deployment Manifest section 13)                                                       |
| Kind            | Node.js process, compiled with `tsc` to `dist/`                                                        |
| Purpose         | general asynchronous work: outbox dispatch, notifications, reconciliation, scheduled jobs, projections |

Created by **FIX-REPO-002** as a buildable process skeleton: an entry point that exports nothing,
the shared `@fixora/tsconfig/node.json` preset and the shared `@fixora/eslint-config` `node`
lint preset.

## What is deliberately not here

- The outbox dispatcher and retry visibility (FIX-EVT-003), consumer idempotency (FIX-EVT-004)
  and Redis/BullMQ namespaces (FIX-DATA-005).
- No `start` or `dev` script. A skeleton must not pretend to be a running process, so no fake
  server, queue consumer or hollow runtime loop exists here. The script arrives with the
  requirement that gives this deployable real work.
- The startup call that loads and validates this process's configuration. Typed configuration
  exists (`@fixora/platform-config`, FIX-PLAT-001) and `.env.example` names the variables this
  deployable requires; the call arrives with the process bootstrap (a recorded gap, FIX-REPO-002 record).
  Health signals (FIX-OBS-001), Redis and R2 access (FIX-DATA-005, FIX-DATA-004), Railway
  configuration (FIX-DEP-001). Secret and environment conventions exist (FIX-SEC-001; root
  `README.md`, "Secrets and environment"); `pnpm secrets:scan` guards the tracked tree.
- The database handle. PostgreSQL access exists (`@fixora/platform-database`, FIX-DATA-001):
  the worker bootstrap owner (a recorded gap, FIX-REPO-002) composes `databaseSection`, creates the handle with `createDatabase` from the
  loaded section and the root logger, and closes it on shutdown; `.env.example` names
  `DATABASE_URL`. Source-controlled migrations exist (FIX-DATA-002): `pnpm db:migrate` applies
  them to the database named by `DATABASE_URL` before this process starts, as a separate step the
  deployment requirements wire (FIX-DEP-007), never at startup; the bootstrap asserts the
  baseline with `assertSchemas()` and creates no structure itself. The transaction foundation
  exists (FIX-DATA-003): a job that changes authoritative state runs as one
  `database.transaction(...)` through the owning domain's application operation; nothing here
  opens one yet. Readiness (FIX-OBS-001) arrives with its owner.
- The root logger and the job context. Structured logging and correlation exist
  (`@fixora/platform-observability`, FIX-PLAT-002): the bootstrap that owns this process creates
  the logger from the loaded runtime configuration and a sink, and the consumer loop runs each
  job inside `runWithContext` with the `correlation_id` and `causation_id` the carrier stored
  plus the job identifiers; that loop and the carrier are the unowned bootstrap gap, FIX-EVT-003
  and FIX-DATA-005.

## Recorded gap

No Wave 0 requirement explicitly owns the worker process bootstrap (start script, queue consumer
loop, graceful shutdown). FIX-EVT-003, FIX-DATA-005 and FIX-OBS-001 each add a piece of worker
behaviour but none is the process foundation. FIX-REPO-002 records this in its implementation
record and does not invent an owner.

## Boundaries

- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- It will import domain public contracts, `platform/` capabilities and `packages/` only
  (Repository & Workspace Specification section 6). It never imports a domain repository or
  infrastructure implementation and never writes another domain's tables.
- Vendor SDKs stay behind platform adapters (Architecture Constitution section 14).
- Dependencies are declared only when the skeleton actually imports them.
