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

## Media jobs (FIX-DIAG-006, Part B)

`src/media/` holds the media half of the Diagnosis pipeline, composed only when `startAiWorker` is
given a `media` option or switched on by configuration (below); otherwise the process is the
unchanged placeholder above. Its tests run on fakes (`src/test-support/media-fakes.ts`) and, where
FFmpeg is on `PATH`, on the real toolkit; no transcription vendor is chosen (OD-W2-01).

- `ports.ts`: `MediaToolkit` (`probe`, `extractFrames`, `extractAudio`), `DerivedObjectWriter`,
  `TranscriptionProvider`. A read link and an object key are private and never logged.
- `pipeline.ts`: `ValidateMedia` (stage 2, the object itself), `ExtractFrames`, `ExtractAudio`,
  `TranscribeMedia`, then `CompleteMediaProcessing`. Each step first looks at what is recorded, so a
  retry, a repeat and a redelivery after a crash produce the one result; each is bounded by the step
  timeout; each state change is one short transaction through the Diagnosis application entry. The
  media limits are the founder's OD-W2-02 values (decided 2026-11-08), read from the four
  `DIAGNOSIS_MEDIA_*` variables of `src/media/limits-config.ts` (the same keys and values as
  `fixora-api`, per environment in `deploy/railway/<environment>.json`); with none set the admission
  refuses with `DIAGNOSIS_MEDIA_LIMITS_NOT_SET`, and a partial or malformed set refuses to start.
- `processor.ts`: the handlers of an event-job worker. It validates the `MEDIA_UPLOADED` envelope
  against the contract and the outbox row, runs the admission consumer `diagnosis.media-uploaded`
  under `consumeOnce`, then the pipeline. The last attempt's failure (`onExhausted`) records the
  failing step in `platform.job_failures` (`ai-media:<Step>`) and fails the asset in the same
  transaction, which appends `MEDIA_PROCESSING_COMPLETED`; a configuration refusal records the row
  only and leaves the asset retryable (FIX-DIAG-009, m3).
- `worker.ts`: `createMediaWorker` wraps both in the platform event-job worker on the `ai-media`
  queue (BullMQ attempts, back-off and per-job timeout). Every operating value is supplied by the
  composition; none has a default and no environment variable was added.

## Case processing on Staging without an AI provider (FIX-DIAG-009)

`DIAGNOSIS_PROCESSING` switches the media jobs and the case orchestration on from configuration
(`docs/implementation/FIX-DIAG-009-plan.md`). Unset or `off`, the process is the placeholder above,
line for line, and reads none of the keys below. `on` needs the five `storage` keys (the AI worker's
own token, sealed), the sixteen `DIAGNOSIS_PROCESSING_*` settings, the four media limits,
`DIAGNOSIS_AI_PROVIDER=none`, an environment other than production, and a working FFmpeg 5.1 or
later; anything less refuses to start, naming the key, the missing component or the failed self-test
step. `main.ts` passes `composeMediaFromConfiguration` (`src/processing.ts`), which builds:

- `src/media/toolkit/`: the real `MediaToolkit`. `ffmpeg` and `ffprobe` are **system binaries**
  found only in `/usr/bin` or `/usr/local/bin` (or `DIAGNOSIS_PROCESSING_TOOL_DIR` locally), checked
  and self-tested at start-up. Each call downloads the private object (bucket origin only, no
  redirect, size-capped) into its own temp directory, removed on every path. Photos are judged from
  their headers and never decoded (HEIC is kept as uploaded). Videos run with no shell and an empty
  environment, and every run, ffprobe included, carries the file-protocol, demuxer and decoder
  whitelists, a decode-time pixel cap, `-enable_drefs 0` and one thread; extraction maps `0:V:0`,
  stops at the duration limit and a byte bound, and strips metadata. The step timeout kills the tool.
- `src/media/derived-writer.ts`: the create-only writer over the platform byte store; it returns the
  stored object's size.
- The **route-only orchestrator** (`createRouteOnlyOrchestrator`): no provider. Every held case goes
  to a person once its media settles, a refused one at once; a case whose check allows is not
  analysed and nothing false is written (it is recorded as `AI_ORCHESTRATOR_NO_PROVIDER`).

Both Diagnosis events are routed to `ai-media` (`EVENT_QUEUE_ROUTES`), beside the main worker's
`core-jobs`. When a delivery has ended, `src/finished.ts` writes its finished marker; the main worker's
sweep reads it, so a lost job comes back and a finished one is never run again (G-OPS-004-7). `src/media/toolkit/toolkit-stub.test.ts`
proves the toolkit's controls with stand-in binaries in every run; the real-binary suites run where
FFmpeg is installed (CI installs it when this code changes).

## What is deliberately not here

- A transcription or vision provider in any deployed composition (OD-W2-01, OD-W2-09); AI cost
  guardrails (Initial Deployment Specification section 65).
- A queue consumer in the running placeholder: the BullMQ worker above is composed only through the
  `media` option or the processing switch. When work arrives, each job runs inside `runWithContext`
  (`@fixora/platform-observability`, FIX-PLAT-002) with the `correlation_id` and `causation_id` of
  its event, and a job that changes authoritative state runs as one `database.transaction(...)`
  through the owning domain's application operation (FIX-DATA-003).
- A health endpoint or readiness signal: the placeholder has no HTTP listener and no public ingress
  (Deployment Manifest section 11); Railway runs no HTTP check on it (FIX-DEP-001, decision D9).
- Telemetry: nothing here records a metric yet (FIX-OBS-002 conventions apply when work arrives).

## The orchestrator (FIX-DIAG-007, Part 1; built on a fake provider, not switched on)

`src/analysis/` drives a submitted case (specification amendment A-19). A delivery of
`DIAGNOSTIC_CASE_SUBMITTED` on `ai-media` runs the orchestrator job: it reads one snapshot of the case
(`GetOrchestrationPlan`) and runs the step the stored state calls for, each as a command with an
operation id derived from the event id and the step (a duplicate delivery or a crash replays):

- `SUBMITTED`: `StartMediaProcessing`.
- `MEDIA_PROCESSING`: a case that is held (the safety check refused it or named no active policy; or
  its media failed and was not replaced) goes to `RouteHeldCaseToReview` and stops, with no provider
  call; otherwise it waits (a retryable error) while an upload is still unfinished, then
  `StartAnalysis`.
- `ANALYZING`: the provider port (`MultimodalReasoningProvider`) is called with a timeout and bounded
  retries with back-off; its versioned answer is validated (`ValidateStructuredAIOutput`) and recorded
  with `RecordAIAnalysis`. A timeout, an error, a malformed or unsupported-schema answer and an
  unsupported-content answer never become a result: the case goes to review. An AI result stays at
  `PRELIMINARY_RESULT_READY`; nothing is published to the household (no rule turns an analysis into
  a recommendation yet).
- Terminal failure: one `platform.job_failures` row (`ai-media:RunOrchestrator`), and a case still
  `ANALYZING` is sent to review.

Every operating value (`callTimeoutMs`, `providerAttempts`, `backoffMs`, `readLinkSeconds`) comes from
the composition; none has a default, and the job bound must cover them. The only provider is a fake in
`src/test-support/`; no vendor name or SDK exists, and the real adapter is Part 2 (OD-W2-01 and an
Accepted AI provider ADR). It is composed only through `media.analysis`; no deployment passes it, and
the placeholder start-up is unchanged.
Telemetry: `diagnosis.orchestrator_steps`, `diagnosis.ai_call_duration`, `diagnosis.ai_usage_units`
(units, not money: no price list exists), `diagnosis.orchestrator_exhausted`.

## Recorded gap

No Wave 0 requirement gave this deployable work. FIX-REPO-002 recorded that no requirement owns the
AI-worker process bootstrap; FIX-DEP-001 narrowed the gap to the placeholder start-up. The media
jobs are now FIX-DIAG-006 (built, not switched on) and the orchestrator FIX-DIAG-007 Part 1 (built on a fake, not switched on; its real provider adapter is Part 2); what stays
unowned is the deployment side of switching them on: the `storage` and AI configuration of the
service and FFmpeg in its image (owner items). No owner is invented here.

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

## The real AI provider (FIX-DIAG-007 Part 2, ADR-0016), built and off

`src/analysis/real-provider/` is the only place a vendor is named: the adapter for
`MultimodalReasoningProvider` (plain `fetch`, no SDK; images by short-lived signed link; the model
returns its content only and the adapter writes the provider key, version ids and input references),
the committed, sourced price list (money in whole micro-US-dollars), the analysis prompt (its SHA-256
pinned) and the `diagnosisAi` configuration section.

- `DIAGNOSIS_AI_PROVIDER` is `none` unless set, and `none` composes no provider. `anthropic` needs
  `DIAGNOSIS_ANTHROPIC_API_KEY` (sealed in Railway) and the three registered version ids, or the
  process refuses to start; it is refused when `APP_ENV` is `production` until the signed vendor terms
  are recorded (OD-W2-09, `PRODUCTION_PROVIDER_TERMS_SIGNED`).
- A real provider is composed only by `resolveAnalysis` in `src/bootstrap.ts`, with the household's
  consents re-read before every send (a withdrawal sends nothing and routes the case to a person) and
  a per-case lease around the call. Nothing in `main.ts` passes `media`, so nothing runs yet.
- Telemetry: `diagnosis.ai_cost_micro_usd` (the $50 monthly ceiling is monitored on its sum),
  `diagnosis.ai_unpriced_calls`, `diagnosis.ai_sends_blocked`, with the units and latency of Part 1.
- Each billed answer is also stored through Diagnosis & AI's `RecordAiProviderCall` (FIX-DIAG-012):
  units and cost, no case and no person. A write that fails is counted in
  `diagnosis.ai_cost_record_failures` and logged, and the analysis goes on. Staff read the month's
  sum at `GET /api/v1/manage/ai-cost`.
- No test reaches the network: the adapter takes an injected `fetch`, and the tests replace the
  ambient one with a tripwire. Plan section 13 of `docs/implementation/FIX-DIAG-007-plan.md` has the
  decisions, the proof and the owner's steps.
