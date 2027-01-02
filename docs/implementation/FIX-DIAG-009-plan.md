# FIX-DIAG-009 - Implementation Record (Diagnosis case processing on Staging without an AI provider)

**Requirement:** `docs/requirements/wave-4/FIX-DIAG-009.md` (READY; IN PROGRESS on this branch). Wave 4 sequence 14, lane A. Review tier HIGH (it parses untrusted homeowner video and adds a binary to a deployable).
**Branch:** `req/FIX-DIAG-009-case-processing`, worktree `/Users/nawaz/projects/fixora-diag009`, from `docs/wave-4-exit-readiness` at `43c96470`; `origin/main` merged in at `046510e5` (founder round 20 and FIX-COM-001). Not pushed; no pull request yet. **Revised after the independent HIGH and security review (section 11)**: sections 2 to 9 describe the code as it now is.
**Decisions that bind (not reopened):** founder round 20 D-3 (2026-11-24): Staging checks and prepares uploaded videos, a person writes every result, the AI provider stays off, Production unchanged; the owner seals the storage keys on `fixora-ai-worker` at the lead's cue, seal then apply. OD-W2-02 (round 8, wired by FIX-VS-002 F-1): 500 MiB per object, 60 seconds, the five content types, video up to 1080p in H.264 or HEVC. Founder rounds 4 and 5 (a case held for a person reaches a reviewer; a reviewer's result needs a processed upload, A-27). OD-W2-05 (the reviewer leg stays on the audited staff script). ADR-0016 (the AI provider port; nothing here selects one). The owner's standing rules: plan-approval gate removed, recommended options adopted at once.
**Builder's brief:** `docs/execution/wave-4/exit-readiness-plan.md` section 3.1 and gap G-1.

## 1. Understanding: facts read on this branch

| Fact | Where |
| --- | --- |
| `fixora-ai-worker` runs on Staging as the placeholder: `main.ts` calls `startAiWorker` with no `media` option, so it logs `fixora-ai-worker started (placeholder: no AI or media processing)` and consumes no queue | `apps/ai-worker/src/main.ts`, `bootstrap.ts` |
| A case leaves `SUBMITTED` only through `startMediaProcessing`, whose only caller is the orchestrator; the held-case route accepts only `MEDIA_PROCESSING`; the orchestrator routes a held case to review itself once no upload is pending | `analysis/orchestrator.ts` (the `SUBMITTED` and `MEDIA_PROCESSING` branches), `domains/diagnosis-ai/src/domain/state-machines/transitions.ts` |
| The orchestrator cannot be composed while `DIAGNOSIS_AI_PROVIDER` is `none`: `resolveAnalysis` throws unless a test injects a provider. A provider-less mode does not exist | `bootstrap.ts` `resolveAnalysis` |
| `routeHeldCaseToReview` refuses a case whose stored check allows and whose media did not fail (`DIAGNOSIS_CASE_NOT_HELD`); `startAnalysis` refuses a case whose check does not allow (`DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED`); `recordAIAnalysis` with a failure reason moves `ANALYZING -> REVIEW_REQUIRED` and publishes `HUMAN_REVIEW_REQUESTED` | `safety-operations.ts`, `worker-commands.ts` |
| A reviewer's result needs at least one verified, processed upload and none still arriving (A-27) | `safety-operations.ts`, `docs/runbooks/diagnosis-review.md` step 5 |
| The real `MediaToolkit` and `DerivedObjectWriter` adapters do not exist; CI runs the pipeline on fakes. Every media kind, photos included, goes through `toolkit.probe` | `media/ports.ts`, `media/pipeline.ts` |
| `EVENT_QUEUE_ROUTES` is empty; `not-switched-on.test.ts` pins it empty and pins `DIAGNOSIS_AI_PROVIDER=none` in every manifest | `platform/queues/src/topology.ts`, `analysis/not-switched-on.test.ts` |
| Only the AI worker consumes `MEDIA_UPLOADED` and `DIAGNOSTIC_CASE_SUBMITTED`; no `core-jobs` consumer reads either, so routing them to `ai-media` takes nothing from another consumer. **Wrong, corrected 2026-12-24 (G-OPS-004-7): the Operations timeline reads both on `core-jobs`** | search of `domains/`, `apps/worker/`, `platform/` |
| FIX-DIAG-006 review m3 (open): a configuration refusal (`DIAGNOSIS_MEDIA_LIMITS_NOT_SET`) is retried and then `onExhausted` forces the asset to terminal `FAILED`; the existing integration test pins that behaviour | `docs/implementation/FIX-DIAG-006-plan.md` line 113, `media/processor.ts`, `media-pipeline.integration.test.ts` |
| FIX-DIAG-006 m6: `apps/worker`'s redispatch sweep does not know `diagnosis.media-uploaded` | same plan |
| `fixora-ai-worker` has 0.5 vCPU and 512 MiB, no `storage` variables, no sealed R2 credentials, and one sealed name (`DIAGNOSIS_ANTHROPIC_API_KEY`); the media limits are wired | `deploy/railway/development.json`, `staging.json` |
| Railway builds every service with its default builder (Railpack) from the repository root; there is no Dockerfile and no Railpack or Nixpacks file in the repository | `docs/implementation/FIX-DEP-001-plan.md` D6, repository search |
| `scripts/railway/rules.mjs` accepts on a backend only the keys of the sections its `bootstrap.ts` composes (`sections: [...]`), plus a per-service platform list; a sealed name must be such a key; `apply.mjs` never writes a sealed name and reports a sealed name absent live only while a selector (`stytch`, `anthropic`) holds | `scripts/railway/rules.mjs`, `apply.mjs` |
| The API composes the optional `storage` section all-or-none (`optionalStorageSettingsFrom`), and `apps/worker` composes the privacy export all-or-none, refusing a partial set by key before anything opens (the pattern this requirement follows) | `platform/storage/src/optional-config.ts`, `apps/worker/src/bootstrap.ts` |
| The homeowner app records video with a type taken from the server's allowed list (`video/mp4` or `video/quicktime`); browsers record H.264 into MP4 | `apps/homeowner/src/lib/capture/camera.ts`, `limits.ts` |
| FFmpeg 8.1.2 (`ffmpeg`, `ffprobe`) is on this machine at `/usr/local/bin`. A synthetic 60-second 1080p H.264 clip (43 MB): key-frame extraction of 8 frames took 0.3 s at 61 MB peak resident memory; the mono 16 kHz audio track 0.2 s at 17 MB | measured in the scratchpad with `/usr/bin/time -l` |

## 2. Decisions

Rows marked **(review)** were changed or added by the security review of 2026-11-24 (section 11).

| # | Topic | Decision | Rejected alternatives | Why |
| --- | --- | --- | --- | --- |
| D-1 | m3, settled first **(review m10)** | (a) **Start-up:** with processing on, the four `DIAGNOSIS_MEDIA_*` limits are required; without them the start is refused by key, so a composition built from configuration never meets `DIAGNOSIS_MEDIA_LIMITS_NOT_SET`. The per-asset path is therefore **unreachable** in a deployment. (b) It is kept only as a guarded, documented fail-safe for a composition passed by hand: a configuration refusal (`MEDIA_CONFIGURATION_REFUSALS`) records the `ai-media:ValidateMedia` row and leaves the asset `UPLOADED` instead of failing it for good. It is **not** retried by itself: the job id is the event id, so a re-add is a no-op while BullMQ keeps the failed job, and the redispatch sweep does not know this consumer (H-2). An operator's re-publish after the failed job is gone admits it | A new asset state (schema change); a re-queue job | The asset was never admitted; only configuration was missing |
| D-2 | Route-only orchestration | `createRouteOnlyOrchestrator` shares the drive loop with the provider orchestrator (stored-state reads, step operation ids, stale-delivery guard, telemetry) and holds **no provider, settings, store or consent port**. `SUBMITTED -> MEDIA_PROCESSING`; a refused case is routed at once; a case held for a person (or with failed media) is routed once no upload is pending (FIX-DIAG-007 review M2) | A "null provider" object | One loop, so the rules cannot drift |
| D-3 | The case whose check allows **(review m9)** | **No analysis is started and nothing false is written.** The domain's failure vocabulary (`TIMEOUT`, `PROVIDER_ERROR`, `MALFORMED_OUTPUT`) is a closed enum of the registered event `HUMAN_REVIEW_REQUESTED` v1 (`failure_reason`); a new value is a contract change (a v2 under the canonical event catalog's rule for semantic changes) and very likely a database change, outside this requirement. No transition takes an allowed case from `MEDIA_PROCESSING` to a person (`routeHeldCaseToReview` refuses a case that is not held, `DIAGNOSIS_CASE_NOT_HELD`). So the route-only worker leaves the case in `MEDIA_PROCESSING`, records `AI_ORCHESTRATOR_NO_PROVIDER` at once in `platform.job_failures` (`ai-media:RunOrchestrator`, not retried: nothing can change it), counts `diagnosis.ai_sends_blocked{reason=no_provider}`, and the runbook tells the engineer what to do. Impossible on Staging while no safety policy is active (every case is held). Its `failAnalysis` writes nothing either | `StartAnalysis` then `PROVIDER_ERROR` (the first version: a false history once a policy is active); a new failure reason (a contract change) | An honest history; the founder's round-4 rule (reviewer-published results only) holds |
| D-4 | Composition and the switch **(review M5, m7)** | `DIAGNOSIS_PROCESSING` (`off` or `on`, no default) lives in its own section, the **only** processing key read while it is unset or `off`: the process is then today's placeholder and every storage and processing key is ignored, present or absent, well-formed or not. With `on`, `startAiWorker` loads the `storage` and `diagnosisProcessing` sections and `mediaProcessingFrom` validates all of them together; any missing or invalid key, unset media limits, a selected provider, or `APP_ENV=production` refuses the start, naming each key. `main.ts` passes `composeMediaFromConfiguration`, called only with the switch on | Validating partial sets in every switch state (the first version: a sealed variable staged before the plain values would have stopped the service at its next deploy) | The owner can seal at any time; nothing changes until the switch flips |
| D-5 | No provider | With the switch on, a selected provider refuses the start (`CONFIG_INVALID` on `DIAGNOSIS_AI_PROVIDER`, naming OD-W2-09). `resolveAnalysis` keeps every refusal it had and accepts route-only only with the provider `none` | Composing the real provider when selected | The requirement's first rule |
| D-6 | Queue routes | `EVENT_QUEUE_ROUTES` gains exactly `media_uploaded` and `diagnostic_case_submitted` to `ai-media` | Routing only while the switch is on | Events wait in `ai-media` until the worker is on. **Corrected 2026-12-24 (G-OPS-004-7): "nothing else reads them" was wrong. The Operations timeline reads both, so each now goes to `core-jobs` and `ai-media`** |
| D-7 | The binary **(review m3, m6)** | FFmpeg is a **system binary**, never an npm package. Found only in `/usr/bin` or `/usr/local/bin`, or in one explicit absolute directory for local development (`DIAGNOSIS_PROCESSING_TOOL_DIR`, refused if relative or inside `node_modules`, and refused in a deployed manifest); `PATH` is never read. At start-up: the demuxer, every accepted decoder and the two encoders are checked, then the **real command lines run once on an embedded 5,365-byte clip** (self-test); any failure refuses the start naming what failed. Supported: **FFmpeg 5.1 or later** (Debian bookworm's package; the options used, `-fps_mode` the newest, exist from 5.1). Railway gets it through `RAILPACK_DEPLOY_APT_PACKAGES=ffmpeg` on `fixora-ai-worker` only | `ffmpeg-static`; a Dockerfile; resolution from `PATH` (a `node_modules/.bin` could supply the tool) | No npm dependency; the lockfile is unchanged |
| D-8 | Argument construction **(review M1, m1, m2, m4)** | `spawn(absolutePath, args, { shell: false, env: {} })`; arguments only from constants, the call's file names and validated integers. **Every run, ffprobe included, carries before `-i`:** `-threads 1 -protocol_whitelist file -format_whitelist mov,mp4,m4a,3gp,3g2,mj2 -codec_whitelist <video and audio decoders> -max_pixels <long and short edge each rounded up to 64, multiplied: 1920 x 1088, round 2 M-B> -enable_drefs 0`; decoding runs add `-xerror` and an input `-t` at the duration limit, map `0:V:0` (capital V: never an attached picture) or `0:a:0`, drop `-an/-vn -sn -dn`, strip `-map_metadata -1 -map_chapters -1 -fflags +bitexact -flags:v/a +bitexact`, and stop at an output `-fs`. Standard error is kept (64 KiB) only to classify a whitelist or pixel-cap refusal; never logged. `SIGKILL` targets the child only: `ffmpeg` and `ffprobe` do not fork, so the child is all of the work (m4) | Running FFmpeg on the signed link; a process-group kill (nothing to kill beyond the child) | Section 3; the lists verbatim are in `ffmpeg-args.test.ts` |
| D-9 | Input **(review m5)** | The adapter downloads the private object through its signed link, from the configured R2 origin only, no redirect, stopped at `DIAGNOSIS_MEDIA_MAX_SIZE_BYTES` (announced or streamed), into a fresh `mkdtemp` directory removed on every path; stale directories are removed at start-up. Every file-system failure becomes a fixed, path-free `AI_MEDIA_TOOL_FAILED` with no cause | One shared download per asset | Isolation over bandwidth |
| D-10 | What a probe accepts **(review M1, M4, m12)** | **Photos never reach FFmpeg.** A JPEG or PNG is judged from its header (frame header, IHDR): a declared size above `DIAGNOSIS_PROCESSING_MAX_IMAGE_PIXELS` is `MEDIA_UNSUPPORTED`, an unreadable header `MEDIA_CORRUPT`. **HEIC** is verified by its ISO BMFF `ftyp` brand (`heic`, `heix`, `heim`, `heis`, `hevc`, `hevx`), never decoded, and **kept as uploaded**: `PROCESSED`, no derived object, counted as usable evidence by the evidence floor (verified, processed, active), with the closed outcome `kept_as_uploaded` on the `ValidateMedia` step metric and log line (there is no note column; adding one is a migration, outside this requirement). A **video** goes to ffprobe: the MOV/MP4 demuxer only; every video stream an allowed codec (`h264,hevc`) with long edge at most 1920 and short edge at most 1080 in either orientation; an audio stream with another codec is **ignored** (round 2, M-A: the file is probed and extracted from a stream copy of the video and its first accepted track, and ends `PROCESSED` without derived audio when no track is accepted); an attached picture or a subtitle stream refuses it; the length is the longest of the container's, the streams' and the **last video packet's end** (a separate packet probe, round 2 m-C), so a header that understates the length is not believed. A run refused by a whitelist or the pixel cap is `MEDIA_UNSUPPORTED`, any other failure `MEDIA_CORRUPT` | Trusting the declared type; a pixel budget (lets 3840x540 through); decoding photos | OD-W2-02 enforced in the pipeline, beta checklist item 17 |
| D-11 | Frames and audio | Key frames only, at least `duration / frameCount` apart, at most `DIAGNOSIS_PROCESSING_FRAME_COUNT`, scaled to `..._FRAME_MAX_EDGE_PIXELS`, JPEG; the first audio track as mono 16 kHz PCM WAV, `null` without one. Each derived object at most `..._MAX_DERIVED_BYTES` | Full decode | Measured: 0.94 s and 62 MB for a 60-second 1080x1920 clip |
| D-12 | Failure mapping | Probe failures are rejections (`MEDIA_CORRUPT`, `MEDIA_UNSUPPORTED`); extraction failures `AI_MEDIA_TOOL_FAILED`, `AI_MEDIA_OUTPUT_TOO_LARGE`, `AI_MEDIA_SOURCE_UNAVAILABLE`, `AI_MEDIA_SOURCE_REFUSED`, `AI_MEDIA_STEP_TIMEOUT`: bounded retries, then `FAILED`, which routes the case to a person. Never a crash loop | Exiting on a tool failure | FIX-DIAG-006's failure path |
| D-13 | Derived-object writer | Create-only `PUT` then `HEAD`; the stored size is returned | Returning the written size | Port contract |
| D-14 | Values **(review m12, m14)** | Engineering values chosen here, labelled, configurable, pending the founder where a founder value would apply: concurrency **1** (the field's maximum, one tool at a time in 512 MiB), 10 attempts, back-off 5 s to 120 s, job bound 900 s, step 180 s, retention 1 day, read link 600 s, 8 frames, 1280-pixel frame edge, 8 MiB per derived object, **audio codecs `aac,opus`** (phones and browsers record these), **photo cap 100,000,000 pixels**. The **decided OD-W2-02 values** carried: types (five), 500 MiB, 60 s, video codecs `h264,hevc`, 1080p as edges 1920 and 1080. **Not decided and recorded as lead item L-3:** the register lists "the video container types and the 1080p/codec checks" as open inside the decision; the containers (MP4, QuickTime) and the reading of 1080p as two edges are engineering readings of decided words, configurable | Defaults in code | Every operating value is a variable |
| D-15 | Seal, then apply **(review M5)** | `rules.mjs` names `R2_ACCESS_KEY` and `R2_SECRET_KEY` as the AI worker's sealed variables and refuses a manifest with `DIAGNOSIS_PROCESSING=on` missing any storage, processing or limit variable, or with a provider selected. `apply.mjs` refuses **only** to write `DIAGNOSIS_PROCESSING=on` for a service whose sealed R2 names are not live; every other change applies as usual, before or after the seal. `verify` reports the missing names as drift only while the switch is `on` | The first version's environment-wide refusal (it blocked unrelated lanes) | The owner may seal at any time |
| D-16 | m6 (redispatch sweep) | Not built; H-2 | Adding both consumers to the sweep | The orchestrator leaves no consumer marker. **Built 2026-12-24 by G-OPS-004-7: the AI worker writes a finished marker for each of its two deliveries, and the sweep reads it** |
| D-17 | The switch ships `off` **(review m13)** | The requirement says the switch takes effect when it merges; it ships `off` and is flipped in its own one-line change after the owner's seal, Development first. More conservative: the merge and the automatic deploy change nothing in a running environment, and the flip is a separate, reviewable step with the owner's cue recorded | Shipping `on` | The owner's seal comes first |

## 3. Security analysis of media handling

| Threat | Control | Test |
| --- | --- | --- |
| A file lies about its type | Kind, demuxer and codec read from the content; photos by their headers; videos only through the MOV/MP4 demuxer | `probe-rules.test.ts`, `image-header.test.ts`, `toolkit-stub.test.ts`, toolkit integration (non-video file sent as video) |
| A crafted file reaches a decoder we do not need **(M1)** | `-codec_whitelist` with exactly `h264,hevc,aac,opus` on every run, ffprobe included (ffprobe opens decoders for every stream, so the whitelist must be on the probe too); `-format_whitelist` the MOV/MP4 demuxer only; photos never reach FFmpeg | toolkit integration (MPEG-4 in MP4, Matroska, attached picture: refused), `ffmpeg-args.test.ts` |
| An attached picture taken for "the video" **(M1)** | Probe and extraction agree: a video is a non-attached video stream; extraction maps `0:V:0`; an attached picture refuses the object | `probe-rules.test.ts`, toolkit integration (cover art) |
| A decompression or dimension bomb **(M1, m12)** | Size bounded while downloading; edges checked at probe; `-max_pixels` caps every decode, including a stream that changes resolution mid-way; photos' declared size checked from the header, never decoded; `-threads 1` | toolkit integration (1920x1088, 3840x540, mid-stream 2560x1440 never decoded, JPEG and PNG bombs) |
| An external reference opens another file **(M1)** | `-enable_drefs 0` on every run (also the demuxer default); `-protocol_whitelist file` | toolkit integration: a MOV whose data reference is a Mac alias naming a FIFO; the positive control (references enabled) blocks on it, the toolkit's runs do not |
| A header understates the length **(M1)** | The length is the last packet's end when longer; decoding stops at the input `-t` anyway | `probe-rules.test.ts`, toolkit integration (70 s file whose headers say 5 s) |
| Endless decode or output **(m1)** | Input `-t`, output `-fs`, `-frames:v`, step timeout and `SIGKILL`, capped standard output | toolkit integration (byte bound, 70 s file under a 10 s limit), `run.test.ts`, `toolkit-stub.test.ts` (hang, flood) |
| Metadata leaks into derived objects **(m2)** | `-map_metadata -1 -map_chapters -1`, bitexact flags | toolkit integration: title, comment, location and encoder tags absent from frames and audio |
| The tool reaches the network | Input is a local file; `-protocol_whitelist file`; `env: {}`. **Not enforced by the operating system**: nothing but FFmpeg's own whitelist stops a compromised process from opening a socket (section 3a) | `run.test.ts`, `ffmpeg-args.test.ts` |
| Injection | No shell; no outside value as an argument | `run.test.ts`, `ffmpeg-args.test.ts` |
| A tool from an unexpected place **(m3)** | Fixed system directories or one explicit absolute directory; never `PATH`, never `node_modules` | `toolkit-stub.test.ts`, `processing-config.test.ts`, `manifest.test.mjs` |
| An FFmpeg too old for the options **(m6)** | Start-up self-test on the embedded clip | `toolkit-stub.test.ts`, `processing.test.ts`, toolkit integration |
| Temp files leak, or a path leaks **(m5)** | One `mkdtemp` per call, removed on every path; stale ones removed at start-up; file-system errors become a fixed code with no cause | `toolkit-stub.test.ts` (every outcome; a lost work root) |
| Derived objects made public | Signed create-only `PUT` under server-built keys | `derived-writer.test.ts` |
| Memory on 512 MiB | Concurrency 1; streaming download; key frames only; 62 MB peak locally for a 60-second 1080x1920 clip | measured (section 9) |

### 3a. Residual risk of the storage credential and the tool (review M2; lead item L-1 for the Production readiness list)

- **The credential's reach.** R2 tokens are scoped per bucket, not per prefix. The AI worker's token (its own, FIX-DEP-005 D10) can read and write **every object of that environment's bucket**: diagnosis media, Supply credential documents and privacy exports, not only `diagnostics/`.
- **The tool runs as the worker's user.** An exploit inside FFmpeg runs with the same uid as the Node process and can read the parent's environment (`/proc/<ppid>/environ`), which holds that R2 key and `DATABASE_URL`. The child's empty environment does not prevent this.
- **In place:** the demuxer, decoder and protocol whitelists; the pixel, size, duration, output and time caps; no shell; one thread; temp isolation. **Not in place:** any operating-system confinement. "No network from the tool" is FFmpeg's own protocol whitelist, not a sandbox.
- **Privilege drop, investigated, not added.** `spawn` accepts `uid` and `gid`, which works only when the worker runs as root; whether Railway's Railpack image runs the process as root is not known here, and the child would also need ownership of its temp directory. A drop that works on one host and silently not on another is the half-working sandbox the review warned against, so none is added.
- **Before Production, options:** a separate bucket for raw media and derived objects (so the media token reaches nothing else); running the tool under a different uid, or with a seccomp or namespace sandbox (for example bubblewrap or nsjail, if the platform allows); a prefix-scoped credential if the provider gains one.
- **Accepted for Development and Staging** on synthetic data only, the same footing as the privacy export's token (`docs/runbooks/account-erasure.md`, Activation record).

## 4. Configuration matrix

Storage: `R2_ACCOUNT_ID`, `R2_BUCKET`, `STORAGE_SIGNED_URL_TTL_SECONDS` (manifest) and `R2_ACCESS_KEY`, `R2_SECRET_KEY` (sealed). Settings: the sixteen `DIAGNOSIS_PROCESSING_*` values. Limits: the four `DIAGNOSIS_MEDIA_*`.

| `DIAGNOSIS_PROCESSING` | Storage | Settings | Limits | Provider | `APP_ENV` | FFmpeg | The process |
| --- | --- | --- | --- | --- | --- | --- | --- |
| unset or `off` | anything (none, some, all, malformed) | anything | as today | as today | any | any | **Today's placeholder**, line for line; storage and processing keys are not read |
| `off` | sealed names present, plain values not yet applied | none | set | `none` | staging | any | Placeholder (the owner sealed early; a staged sealed-variable change needs no deploy) |
| `off` | all five | all | set | `none` | staging | any | Placeholder (after the first apply) |
| `on` | all five | all | set | `none` | development or staging | present, components present, self-test passes | **Media jobs and route-only orchestration on `ai-media`** |
| `on` | none or some | any | any | any | any | any | Refused: `CONFIG_MISSING` per absent storage key |
| `on` | all | some absent or invalid | any | any | any | any | Refused, naming each setting |
| `on` | all | all | unset | any | any | any | Refused, naming the four limits |
| `on` | all | all | set | `anthropic` | any | any | Refused: `CONFIG_INVALID DIAGNOSIS_AI_PROVIDER` |
| `on` | all | all | set | `none` | production | any | Refused: `CONFIG_INVALID DIAGNOSIS_PROCESSING` (Production unchanged, review m7) |
| `on` | all | all | set | `none` | development or staging | absent, missing a component, or failing the self-test | Refused, naming what is missing or the step that failed |

A later Production activation must: drop the production refusal in `mediaProcessingFrom` and its test; answer the residual-risk options of section 3a; add a production manifest (FIX-DEP-003) with its own token; and have the safety policy and the reviewer surface of the beta checklist in place.

## 5. Test matrix

| Criterion or rule | Test |
| --- | --- |
| AC-1 a case reaches `REVIEW_REQUIRED` with its video `PROCESSED`, no staff call | `media/real-adapters.integration.test.ts` (real bootstrap switched on by variables, real FFmpeg, real R2 adapter on a loopback bucket, real publisher, PostgreSQL; a HEIC photo in the same case kept as uploaded); `analysis/route-only.integration.test.ts` |
| AC-2 switch off is the placeholder | `bootstrap.test.ts` (unset, off, off with everything, off with only the sealed names, unset with malformed values: identical log lines, composer never called) |
| AC-3 m3 | `media-pipeline.integration.test.ts` (fail-safe), `media/processing-config.test.ts` (start-up) |
| AC-4 no provider | `processing-config.test.ts`, `bootstrap.test.ts`, `not-switched-on.test.ts` |
| AC-5 real adapters | `media/toolkit/toolkit.integration.test.ts` (real binary), `media/toolkit/toolkit-stub.test.ts` (every run, stand-in binaries) |
| M1 | `ffmpeg-args.test.ts` (exact lists), `probe-rules.test.ts`, `image-header.test.ts`, toolkit integration (eight crafted inputs) |
| M3 | `toolkit-stub.test.ts`; `scripts/ci-prepare.test.mjs`, `scripts/ci-media-tools.test.mjs`, `scripts/check-ci-workflow.test.mjs` |
| M4 | `toolkit-stub.test.ts`, `real-adapters.integration.test.ts` |
| M5 | `bootstrap.test.ts`, `processing-config.test.ts`, `scripts/railway/manifest.test.mjs` |
| m9 | `route-only.integration.test.ts` |
| Railway rules | `scripts/railway/manifest.test.mjs` |
| Runbooks | `domains/diagnosis-ai/src/contracts/runbook.test.ts` |

## 6. Open decisions

None needs the founder to build or to switch on Staging. Lead items: L-1 (section 3a, Production readiness), L-2 (HEIC: kept as uploaded with no derived object; whether a reviewer's browser can show it is to be seen on Staging), L-3 (D-14: the container and 1080p readings).

## 7. Staging activation runbook

Development first, as the rehearsal, then Staging. The owner's steps need no deploy and can happen at any time before step 3.

1. **Owner, any time:** in the Cloudflare dashboard, create a **separate** account-owned R2 API token for `fixora-ai-worker` in this environment: Object Read & Write, "Apply to specific buckets only", the environment's bucket only (`fixora-development-private` or `fixora-staging-private`), with an expiry (FIX-DEP-005 D10: the AI worker gets its own token, so it can be revoked without touching the API or the worker). In Railway, on `fixora-ai-worker` of that environment, create the sealed variables `R2_ACCESS_KEY` and `R2_SECRET_KEY` from it. A staged sealed-variable change needs no deploy and changes nothing while the switch is off.
2. **Lead:** `node scripts/railway/apply.mjs plan --environment <env>`, then `apply`, then `verify` (0 findings). This writes the plain storage values, the settings, the switch at `off` and `RAILPACK_DEPLOY_APT_PACKAGES=ffmpeg`; it can run before or after step 1. Railway rebuilds the AI worker with FFmpeg; it still logs `fixora-ai-worker started (placeholder: no AI or media processing)`.
3. **Lead, at the owner's cue:** a one-line change setting `DIAGNOSIS_PROCESSING` to `on` in `deploy/railway/<env>.json`; merge; `apply` (it refuses, `seal first`, if step 1 is not done); `verify`.
4. **Verify after:** the log shows `fixora-ai-worker media toolkit` with the FFmpeg version (5.1 or later), `fixora-ai-worker analysis` with `ai_provider: none` and `analysis: route-only`, then `fixora-ai-worker started (media processing)`. A refusal names the key, the missing component or the self-test step.
5. **Owner's cue for Staging, the synthetic case:** a new case with a short synthetic video (and, to see the HEIC path, an iPhone photo of nothing personal). With no staff call the video is `PROCESSED`, the case `REVIEW_REQUIRED`, the review listed; the reviewer leg of `docs/runbooks/diagnosis-review.md` gives the homeowner a result. Record the case id and the log lines.
6. **To undo:** set the switch back to `off` and apply. To cut access entirely, revoke the AI worker's token in Cloudflare; nothing else is affected.

## 8. Hand-offs and lead items

| ID | Item | Owner |
| --- | --- | --- |
| H-1 | Closed by the review fix: CI installs FFmpeg in one conditional step when media code changes (section 9) | done |
| H-2 | FIX-DIAG-006 m6: the redispatch sweep does not know `diagnosis.media-uploaded`; a job lost from Redis leaves its asset `UPLOADED`. Review m11, verified: a case held for a person (Staging today) **is** in the held listing while in `MEDIA_PROCESSING`, so a lost media job leaves it listed with uploads in progress (it can be routed, not concluded); a lost case-submitted job leaves the case in `SUBMITTED`, which the listing does not show; and an allowed case (D-3) stays in `MEDIA_PROCESSING` and is not held. The latter two are found by their open job failure rows or the case's age; the runbook step is in `diagnosis-review.md` step 2. Not built: an age condition in the listing would need a new hold reason (an API contract change) to be routable, and routing an unheld case is refused by the domain | lead (a Diagnosis follow-up) **Closed 2026-12-24 by G-OPS-004-7 for a lost job: the sweep sends it again.** |
| L-1 | Section 3a: the credential's reach and the tool's confinement, before Production | lead, Production readiness |
| L-2 | HEIC kept as uploaded: whether the reviewer's browser shows it | lead, at the Staging run |
| L-3 | D-14: the containers and the 1080p reading, engineering readings pending the founder | lead |
| H-4 | Railway: `RAILPACK_DEPLOY_APT_PACKAGES` and the 512 MiB peak with a real phone clip, at the first Development apply | lead, at activation |
| H-5 | The Staging run sheet: the staff `route-to-review` step is no longer needed | FIX-VS-004 Part 2 |
| H-6 | 2027-01-01, small, blocks nothing. The check of the media tools at start must fit into one `DIAGNOSIS_PROCESSING_STEP_TIMEOUT_MS` as a whole. When it runs out of time, the refusal says that the self-test failed and that FFmpeg 5.1 or later is required, so a slow computer reads like a wrong tool. To do: say that the time ran out. Seen in tests only, with the limit at one second; an environment has three minutes | Engineering |
| H-7 | 2027-01-01, small, blocks nothing. The redispatch sweep knows the stall limit of 3 and not a worker's number of attempts. With a setting below 3 attempts it can record a job that lost its worker as `UNKNOWN`; the record itself is written. To do: give the sweep the worker's limit | Engineering |

## 9. What CI runs, and what is not verified here

- **Every CI run** (unit suites, `pnpm test`): the stand-in binary suite `toolkit-stub.test.ts` proves origin and redirect refusal, the announced and streamed size caps, temp-directory cleanup on success, failure, abort and timeout, the timeout kill (the process is gone), bounded output, the exact argument lists as the binary receives them, the empty environment, the error mapping, the tool resolution and the self-test; with the argument, probe, header, configuration and runner unit tests.
- **When the change touches `apps/ai-worker/src/media/**`, `src/processing*`, `src/test-support/**` or `scripts/ci-media-tools.mjs`** (a pull request's diff against its base, or a push's own commit): the step `pnpm ci:media-tools` installs the distribution's `ffmpeg` with apt right after `pnpm ci:prepare`, so the real-binary suites (`toolkit.integration.test.ts`, `real-adapters.integration.test.ts`, the FFmpeg case of `processing.test.ts`) run. Otherwise they are skipped with a stated reason and the step costs nothing. One step in the existing job, no new job.
- **FFmpeg on this machine:** 8.1.2 in `/usr/local/bin`; every real-binary test ran against it on the exact head (section 10).
- **Not verified:** Railway's builder and Railpack's apt variable; Debian's or Ubuntu's FFmpeg build (the minimum, 5.1, was not run here); memory on Railway's 0.5 vCPU and 512 MiB (measured locally only: 62 MB peak for a 60-second 1080x1920 H.264 clip, 17 MB for its audio, 8 MB for a packet-level probe); a real phone or browser recording; whether the Railway container runs as root (section 3a).

## 10. Completion record

### First build (before the review)

Commits `7151b6e0` to `c2086a3c`; battery all 0; `workspace:test` 1408; ai-worker 161 unit and 76 integration; 18 of 18 breaks failed as required. Superseded by the review round below.

### After the security review (exact head of this round)

**Commits:** `046510e5` (merge of `origin/main`: founder round 20 and FIX-COM-001; no conflict), `4975834f` (the review fixes), and the commit carrying this record.

**Checks, read from real output:** `pnpm install --frozen-lockfile --offline` 0 (lockfile unchanged); `pnpm build` 54 of 54; `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test:architecture`, `pnpm run contracts:validate`, `pnpm run events:validate`, `pnpm run bundles:check` all 0; `check-planning-docs` 136 files; `check-ci-workflow` OK; `pnpm run workspace:test` 1417 passed, 0 failed (Railway manifest tests 280 of 280, CI script tests included). Unit: `@fixora/ai-worker` 181 (22 files, the stand-in binary suite among them), `@fixora/platform-queues` 41, `@fixora/platform-storage` 44, `@fixora/domain-diagnosis-ai` 390. Integration (PostgreSQL `fixora_test_diag009`, Redis db 3): `@fixora/ai-worker` 77 passed, 2 skipped (the "FFmpeg absent" stand-ins), 8 files; `@fixora/platform-queues` 11; `apps/api` `diagnosis-journey` 7 of 7.

**Real binary on the exact head:** FFmpeg 8.1.2 (`/usr/local/bin/ffmpeg`, `/usr/local/bin/ffprobe`): `toolkit.integration.test.ts` 12 of 12, `real-adapters.integration.test.ts` 1 of 1, the FFmpeg case of `processing.test.ts`.

**Broken by hand, each named test failed: 36 of 36.** m3 fail-safe; m3 start-up limits; D-5; M5 (a) off reads keys; M5 (b) environment-wide apply guard; M5 (b) drift while off; the switch-on seal guard; the FFmpeg image rule; the media wait; m9 no analysis started; file protocol; **M1** decoder whitelist, decode-time pixel cap (the first attempt passed: FFmpeg keeps the first frame's output size, so the test now counts frames), `0:V:0`, external references, packet length, codec allowlist in the judge, photo bomb; m12 edges; **M4** HEIC kept; m1 input `-t`; m2 metadata; m3 PATH; m5 path-free errors; m6 self-test; m7 production; m14 concurrency; empty environment; kill on abort; link origin; temp cleanup; streamed size bound; stored size; queue route; the CI media scope.

**Status:** IN PROGRESS on this branch. DONE only by the reconciliation after merge to `main`.

## 11. Review record (tier HIGH with security review, one independent reviewer, 2026-11-24)

Verdict: no Blocker, five Majors, fifteen minors (m1 to m15); do not merge until the security gaps are closed. Confirmed sound by the reviewer: process execution, the download path, derived objects, the placeholder claim. Citations checked: FIX-DEP-005 D10 (the AI worker's own token) and the homeowner capture screen offering photos with the server's types (`capture-views.tsx` 401 to 407, `capture-screens.tsx` 738) are correct. m11's premise is partly wrong: a case held for a person **is** in the held listing while in `MEDIA_PROCESSING` (the listing filters on hold reasons, not on media); what the listing does not show is a case whose case job was lost (`SUBMITTED`) and an allowed case (not held).

| Item | Outcome |
| --- | --- |
| M1 | Fixed: the input bounds on every run including ffprobe (`-threads 1`, file protocol, MOV/MP4 demuxer, `-codec_whitelist h264,hevc,aac,opus`, `-max_pixels`, `-enable_drefs 0`); `0:V:0`; `-sn -dn`, no attachments; photos by header and never decoded; packet-level length. Eight crafted inputs tested (attached picture, zero streams, external reference with a FIFO and a positive control, mid-stream resolution change, PNG and JPEG bombs, understated duration, MPEG-4 in MP4, a non-video file sent as video) |
| M2 | Conformed to FIX-DEP-005 D10: a separate token per environment for the AI worker; residual risk recorded (section 3a and the Activation record in `diagnosis-slice.md`); lead item L-1 and beta checklist item 19. Privilege drop investigated and not added (section 3a) |
| M3 | (a) `toolkit-stub.test.ts`, every run; (b) one conditional CI step `pnpm ci:media-tools` after `pnpm ci:prepare`, only on a media change (section 9); local real-binary run on the exact head (section 10) |
| M4 | Fixed: HEIC verified by its `ftyp` brand, kept as uploaded, processed, usable evidence, `kept_as_uploaded` outcome; JPEG and PNG dimension caps from the header; H-3 withdrawn |
| M5 | Fixed: off ignores every storage and processing key; the apply guard narrowed to switching on; drift only while on; matrix rows added |
| m1, m2, m3, m4, m5, m6, m7 | Fixed as D-8, D-7, D-9, section 4 (minimum FFmpeg 5.1; production refused) |
| m8 | Covered by M5 (matrix row; a staged sealed variable needs no deploy) |
| m9 | Fixed by not starting an analysis (D-3); the vocabulary is a closed enum of a registered event, a new value would be a contract change |
| m10 | Documented honestly (D-1): the per-asset path is unreachable in a deployment and not self-retrying |
| m11 | Registered with the runbook step (H-2, `diagnosis-review.md` step 2); an age condition would need a new hold reason and a routable state |
| m12 | Fixed: edges 1920 and 1080 in either orientation; decided and engineering values separated (D-14, L-3) |
| m13 | Recorded (D-17) |
| m14 | Fixed: concurrency 1 in the section and the rules |
| m15 | This section |

## 12. Confirmation pass (round 2, 2026-11-24)

Verdict: the security fixes are confirmed; the change is safe to merge with the switch off. Two Majors concerned legitimate uploads; both are fixed and proven with the real binary.

**M-B, what the real binary did before the fix** (FFmpeg 8.1.2, the round-1 arguments with `-max_pixels 2073600`): true-portrait 1080x1920 **failed in both codecs**. ffprobe exited 0 while logging "Picture size 1088x1920 exceeds specified max pixel count 2073600", and the frames run exited 234 (H.264) and 244 (HEVC) with no frame, so the asset would have ended `FAILED` after its retries. Landscape 1920x1080 passed in both. libavcodec checks the coded, aligned size (1080 rounds up to 1088). **Fix:** `decodePixelCap(long, short)` rounds each configured edge up to 64 and multiplies them (1920 x 1088 = 2,088,960): a formula of the two configured edges, not a fixed number. `judgeProbe` still enforces the exact edges. The start-up self-test also decodes a true-portrait 1080x1920 frame in H.264 (2,062 bytes) and in HEVC (3,822 bytes), small enough to embed.

**M-A.** ffprobe was verified to **exit 1** on any stream whose decoder is not whitelisted (an LPCM track in a MOV: "Codec (pcm_s16le) not on whitelist"), with or without `-select_streams` or `-nofind_stream_info`. The ffmpeg CLI lists such a stream and does not decode it. So the probe now works in this order:
1. FFmpeg's own inventory (`-loglevel info`, no output file). It refuses, before any probe, a cover picture, a subtitle or attachment stream, or a video codec off the list.
2. When an audio track's codec is not accepted, a stream copy (`-c copy`, nothing decoded) of `0:V:0` and the first accepted audio track, if any. The probes and extractions then read that copy.

An unaccepted audio track is never a reason to refuse the video. `audioIndex` names the first accepted track; with none, the video ends `PROCESSED` without derived audio. The inventory line format (`Stream #0:N[...]...: Audio: codec`) is the same from FFmpeg 5.1 to 8; if no line can be read, the file is probed as it is.

**m-C.** The stream probe lists streams only. A second probe lists the packets of the video stream alone, one short csv line each, bounded at 4 MiB (about 200,000 packets). An overflow there means `MEDIA_UNSUPPORTED` (far too long), not corrupt. A 30-minute 60 fps clip (108,000 packets) is probed with its length.

**m-D.** The stand-in suite asserts every argument list literally.

**m-E.** The stale comment in `apply.mjs` and the README's seal sentence are corrected. The `DIAGNOSIS_AI_PROVIDER=anthropic` selector names only `DIAGNOSIS_ANTHROPIC_API_KEY`.

**m-F.** The CI media scope is `apps/ai-worker/**`, `domains/diagnosis-ai/**`, `platform/storage/**`, `platform/queues/**` and the install script.

**m-G, the HEIC limit stated.** Any file whose first box is `ftyp` naming an HEVC-coded HEIF brand is kept as uploaded and counted as evidence **without decoding**:
- a forged brand passes this check;
- only the general object size limit applies; the 15 MB photo cap of OD-W2-02 is still open (beta checklist item 17; built 2027-01-01, in force once its setting is applied);
- the file is shown only to a staff reviewer, as the original.

**Decided:** a file kept as uploaded must have been declared `image/heic`. A HEIF body declared as JPEG or PNG is `MEDIA_UNSUPPORTED`. A declared video sniffed as a photo, or the reverse, was already refused by the family check. Tested end to end.

**m-H.** The held-listing comment is corrected. Filtering on the hold in SQL is registered (H-Scale) for before a safety policy is activated; while none is active, every case in `MEDIA_PROCESSING` is held.

### Final argument lists

`IN` = `-threads 1 -protocol_whitelist file -format_whitelist mov,mp4,m4a,3gp,3g2,mj2 -codec_whitelist h264,hevc,aac,opus -max_pixels 2088960 -enable_drefs 0`. `<in>` is `input`, or `clean.mov` when a stream copy was made.

- Inventory (ffmpeg): `-nostdin -hide_banner -loglevel info IN -i input`
- Stream copy (ffmpeg, only with an unaccepted audio track): `-nostdin -hide_banner -loglevel error IN -i input -map 0:V:0 [-map 0:<accepted audio index>] -c copy -map_metadata -1 -map_chapters -1 -fs <max object bytes> -f mov clean.mov`
- Stream probe (ffprobe): `-v error -hide_banner IN -print_format json -show_entries format=format_name,duration:stream=index,codec_type,codec_name,width,height,duration:stream_disposition=attached_pic -i <in>`
- Packet probe (ffprobe): `-v error -hide_banner IN -select_streams V:0 -show_entries packet=pts_time,duration_time -print_format csv=p=0 -i <in>`
- Frames (ffmpeg): `-nostdin -hide_banner -loglevel error -xerror IN -filter_threads 1 -skip_frame nokey -t 60 -i <in> -map 0:V:0 -an -sn -dn -map_metadata -1 -map_chapters -1 -fflags +bitexact -flags:v +bitexact -vf select='isnan(prev_selected_t)+gte(t-prev_selected_t,<gap>)',scale=w='min(iw,1280)':h='min(ih,1280)':force_original_aspect_ratio=decrease -fps_mode vfr -frames:v 8 -fs 67108864 -c:v mjpeg -q:v 4 -f image2 frame-%03d.jpg`
- Audio (ffmpeg): `-nostdin -hide_banner -loglevel error -xerror IN -t 60 -i <in> -map 0:<accepted audio index> -vn -sn -dn -map_metadata -1 -map_chapters -1 -fflags +bitexact -flags:a +bitexact -ac 1 -ar 16000 -fs 8388608 -c:a pcm_s16le -f wav audio.wav`

### Evidence, round 2 (exact head)

`origin/main` merged again (FIX-SVC-002; one conflict in `scripts/railway/rules.mjs`, both rule blocks kept). Checks: install 0 (lockfile unchanged), build 54 of 54, lint, format:check, typecheck, test:architecture, contracts:validate, events:validate, bundles:check all 0; `workspace:test` 1420 of 1420 (Railway manifest 283); `check-ci-workflow` OK; planning docs 137. Unit: `@fixora/ai-worker` 189 (22 files; the stand-in suite 13), `@fixora/platform-queues` 41, `@fixora/platform-storage` 44, `@fixora/domain-diagnosis-ai` 390. Integration: `@fixora/ai-worker` 82 passed, 2 skipped (the "FFmpeg absent" stand-ins), with the real-binary suites 18 of 18 on FFmpeg 8.1.2. Broken by hand: 8 of 8 (M-A two, M-B two, m-C, m-G, m-E, m-F).

