# @fixora/ai-worker

| Item            | Value                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------ |
| Directory       | `apps/ai-worker`                                                                                                   |
| Railway service | `fixora-ai-worker` (Deployment Manifest section 13)                                                                |
| Kind            | Node.js process, compiled with `tsc` to `dist/`; `pnpm --filter @fixora/ai-worker start` runs `dist/main.js`       |
| Purpose         | specialised media and AI processing: media handling, transcription, vision and multimodal inference, AI evaluation |

Created by **FIX-REPO-002** as a buildable process skeleton: the shared `@fixora/tsconfig/node.json`
preset and the shared `@fixora/eslint-config` `node` lint preset. Given a **placeholder start-up** by
**FIX-DEP-001** (decision D10), so that the `fixora-ai-worker` service exists and connects in
Development; it still does no AI or media work.

## What runs here

`src/main.ts` starts `startAiWorker` (`src/bootstrap.ts`) and stops it on `SIGTERM` or `SIGINT`; a
signal that arrives before start-up completes exits 1 at once, since no work is in flight yet. The
bootstrap loads and validates the configuration through `@fixora/platform-config` (the `runtime`,
`database` and `redis` sections; a missing or malformed variable refuses to start with the standard
findings on standard error, never a value, before anything is opened), creates the root logger from
the runtime identity with a standard-output sink, the database handle (asserting the fourteen-schema
baseline with `assertSchemas()` and creating no structure; migrations run before this process as a
separate step) and the Redis store of `@fixora/platform-queues` (`createRedisStore`, not the BullMQ
connection: nothing here consumes a queue), pings Redis, logs one line,
`fixora-ai-worker started (placeholder: no AI or media processing)`, and waits for the signal; then it
closes the store and the database and logs `fixora-ai-worker stopped` (only after a successful start;
a close that fails after a start-up error is logged and the start-up error is kept). No URL or other
secret is logged: the two adapters reveal theirs only where the connection is made.

Variables: `.env.example` names them (runtime, `DATABASE_URL`, `REDIS_URL`, all required, none
defaulted). Real values live in Railway service configuration per environment and in an untracked
`.env` locally. Secret and environment conventions are FIX-SEC-001's (root `README.md`, "Secrets and
environment"); `pnpm secrets:scan` guards the tracked tree.

## What is deliberately not here

- Media and AI processing (the Diagnosis requirements, Wave 2) behind the provider adapters of
  FIX-PLAT-008, with its R2, AI-provider and media-limit configuration; AI cost and media guardrails
  (Initial Deployment Specification sections 65 and 66). System dependencies such as FFmpeg arrive
  with that processing. None of this has an owner yet (recorded gap below).
- A queue consumer: no BullMQ worker, no job loop and no `runWithContext` around jobs. When work
  arrives, each job runs inside `runWithContext` (`@fixora/platform-observability`, FIX-PLAT-002) with
  the `correlation_id` and `causation_id` the carrier stored, and a job that changes authoritative
  state runs as one `database.transaction(...)` through the owning domain's application operation
  (FIX-DATA-003).
- A health endpoint or readiness signal: the placeholder has no HTTP listener and no public ingress
  (Deployment Manifest section 11); Railway runs no HTTP check on it (FIX-DEP-001, decision D9).
- Telemetry: nothing here records a metric yet (FIX-OBS-002 conventions apply when work arrives).

## Recorded gap

No Wave 0 requirement gives this deployable work. FIX-REPO-002 recorded that no requirement owns the
AI-worker process bootstrap; FIX-DEP-001 narrows the gap to the placeholder start-up above, so what
remains unowned is AI and media processing itself and its R2 and AI configuration. No owner is
invented here.

## Tests

`pnpm --filter @fixora/ai-worker test` runs the unit tests (an incomplete or malformed configuration
is refused before anything is opened, naming the keys and never a value; a start-up failure logs no
stop line; a signal before start-up completes exits 1, and one after it aborts the bootstrap).
`pnpm --filter @fixora/ai-worker test:integration` runs the smoke test against the PostgreSQL named
by `DATABASE_URL` (the dedicated test database, under the shared marker guard of
`@fixora/platform-database/testing`) and the Redis named by `REDIS_URL`: the placeholder asserts the
baseline, pings Redis, logs its start line, stops on the signal and closes everything (the Redis
store is wrapped so its close is observed), and no URL appears in its logs; a failed start-up keeps
its own error when a close fails too. It fails closed without either variable.

## Boundaries

- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- It imports domain public contracts, `platform/` capabilities and `packages/` only (Repository &
  Workspace Specification section 6). It never imports a domain repository or infrastructure
  implementation and never writes another domain's tables.
- Vendor SDKs stay behind platform adapters (Architecture Constitution section 14): Redis is reached
  only through `@fixora/platform-queues`, PostgreSQL only through `@fixora/platform-database`.
- Dependencies are declared only when the code actually imports them.
