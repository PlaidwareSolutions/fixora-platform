# Diagnosis slice (the Wave 2 exit proof)

**Owner:** diagnosis-ai (FIX-VS-002). **Record:** `docs/implementation/FIX-VS-002-plan.md` (Part 1 sections 1 to 5, Part 2 section 7). **Decisions:** OD-W2-01, OD-W2-04, OD-W2-05, OD-W2-09, OD-W2-10, OD-W2-12 and founder rounds 14 to 16.

This runbook says what proves the homeowner diagnosis slice, where each proof runs, how the lead runs the two proofs that cost or touch real systems, and what still stands between the slice and invited users. It sets no safety wording, hazard, threshold, price or list: those are the founder's and counsel's. Nothing here switches a provider on; the switch is the lead's, at run time.

## The proofs and where they run

| Proof | Where | Who runs it | Evidence |
| --- | --- | --- | --- |
| Server journey, three safety paths, consent withdrawal (Part 1) | CI (`apps/api/src/diagnosis-journey.integration.test.ts`) | CI | Green run; one correlation id from the first request to the last row |
| The AI-publish guard (A-51) | CI (`application.integration.test.ts`, the journey, the matrix) | CI | A code off the governed list is refused on the worker path in every environment |
| The mobile browser journey on Staging, real storage, export and pending deletion (Part 2) | Staging, by hand | The lead | `pnpm --filter @fixora/e2e-tests test:e2e:staging` output plus the case id and correlation id it annotates |
| The controlled real-provider run (Part 2, step 5) | A laptop with the sealed key, by hand | The lead | The one JSON record the harness prints |
| The smoke check (AC-07) | Development and Staging at the last Wave 2 merge | The lead | `node scripts/railway/smoke.mjs --environment <development|staging>` output on the merged pull request |

Neither hand-run proof is in CI, and neither runs by default: each refuses or skips until its own explicit opt-in variable is set.

## The state of Staging as shipped (read before any run)

- `DIAGNOSIS_AI_PROVIDER` is `none` in both manifests (pinned by `not-switched-on.test.ts`). No analysis runs.
- No safety policy is active, so a submitted case is **held for a person**, never analysed. The questions, wording and notices are the server's placeholders, marked not for release.
- **Case processing (FIX-DIAG-009).** `MEDIA_UPLOADED` and `DIAGNOSTIC_CASE_SUBMITTED` are routed to `ai-media` for the AI worker, and also to `core-jobs`, where the case timeline reads them (G-OPS-004-7). While `DIAGNOSIS_PROCESSING` is `off` on `fixora-ai-worker` (the state at merge) nothing consumes them on `ai-media`: they wait in the queue, a submitted case stays `SUBMITTED`, and the held-case route (diagnosis-review.md step 2) refuses it. Once the owner has sealed the two R2 credentials of the AI worker's own token on `fixora-ai-worker`, the storage and processing variables are applied and the switch is `on` (Activation record below), the worker checks and prepares each uploaded video with FFmpeg (key frames and the audio track to the private bucket), keeps a photo as uploaded, and routes the case to review by itself: no staff `route-to-review` call is needed. The events that waited are then processed. Cases submitted before the route existed (their event went to `core-jobs`, for example `c159d494`) never move: use a new case.
- **Media limits are wired (FIX-VS-002 F-1).** The decided OD-W2-02 values are the four `DIAGNOSIS_MEDIA_*` variables of `fixora-api` and `fixora-ai-worker` in both manifests (`deploy/railway/<environment>.json`), applied by `scripts/railway/apply.mjs`. If the variables are not live on the service, `RequestMediaUpload` refuses with `DIAGNOSIS_MEDIA_LIMITS_NOT_SET` and the journey stops at its upload step: check them first. Two other preconditions of the upload step are not limits: the API composes no object store until a deployment wires the `storage` variables (refusal `DIAGNOSIS_STORAGE_UNAVAILABLE`), and `homeowner-web` needs `PUBLIC_STORAGE_ORIGIN` (item 9 and the lead items of the FIX-VS-002 plan, section 9).
- No recommendation code list is supplied by any composition, so an AI result cannot be published (A-51), by design.

## Activation record: diagnosis case processing (FIX-DIAG-009, founder round 20 D-3)

In the style of the privacy-export record (`account-erasure.md`). Development first, then Staging; Production is unchanged and refuses the switch.

- **What it composes.** With `DIAGNOSIS_PROCESSING=on` on `fixora-ai-worker`: the media jobs (real FFmpeg toolkit, create-only writer to the private bucket) and the route-only orchestrator on `ai-media`. No AI provider. With the switch unset or `off` the worker is the placeholder and reads none of the storage or processing keys, so the owner may seal at any time, and a staged sealed-variable change needs no deploy.
- **Credential.** The AI worker gets its **own** account-owned R2 token per environment (FIX-DEP-005 D10): Object Read & Write, that environment's bucket only, an expiry; never the API's pair. It can be revoked alone.
- **Order.** Seal (any time) -> `apply` with the switch `off` (any time) -> the one-line switch change at the owner's cue -> `apply` (refused, `seal first`, until the two sealed names are live) -> `verify` -> the synthetic case. Full steps: `docs/implementation/FIX-DIAG-009-plan.md` section 7.
- **What the token can reach, and the residual risk (accepted for Development and Staging, synthetic data only).** R2 tokens scope per bucket, not per prefix: the process that parses untrusted video can read and write **every object of that environment's bucket**, diagnosis media, Supply credential documents and privacy exports included. FFmpeg runs as the same user as the worker, so an exploit inside it could read the worker's environment (`/proc/<ppid>/environ`), including this key and `DATABASE_URL`; the tool's empty environment does not prevent that. In place: the demuxer, decoder and protocol whitelists, the pixel, size, duration, output and time caps, no shell, one thread, temp isolation, photos never decoded. **Not enforced by the operating system:** "no network from the tool" is FFmpeg's own protocol whitelist, not a sandbox. Before Production (beta checklist item 19): a separate bucket for raw media and derived objects, the tool under another user or a seccomp or namespace sandbox, or a prefix-scoped credential if the provider gains one.
- **Photos.** JPEG and PNG are checked from their headers and never decoded. A HEIC photo (any file whose first box is `ftyp` with an HEVC-coded HEIF brand, declared `image/heic`) is kept as uploaded and counted as evidence without decoding: a forged brand passes, only its size is checked (the general limit; when it is added, at most 15 MB once `DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES` is applied, checklist item 17), and the file is shown only to a staff reviewer, as the original. A HEIF body declared as JPEG or PNG is refused.
- **Audio.** An audio track whose codec is not accepted (LPCM, AC-3, AMR, a second spatial track) is ignored: the video is prepared from a stream copy without it and ends `PROCESSED`, with derived audio only from an accepted track.
- **What is recorded.** The start lines name the FFmpeg version and `analysis: route-only`; each step's outcome is a closed value (`kept_as_uploaded` for a HEIC photo); failures are `platform.job_failures` rows (`ai-media:<Step>`, `ai-media:RunOrchestrator`).
- **To undo.** Switch `off` and apply; revoke the token to cut access entirely.

## Running the Staging browser journey (lead)

Preconditions the spec cannot create: a **synthetic** homeowner account on Staging (an address like `kfnawaz+fx...`, owned by the owner; never a real person), already with a household and a saved home in the open pilot zone. Nothing real is entered.

```sh
export FIXORA_STAGING_E2E=RUN_AGAINST_STAGING_SYNTHETIC_DATA_ONLY
export FIXORA_STAGING_HOMEOWNER_EMAIL=...        # the synthetic account
export FIXORA_STAGING_HOMEOWNER_PASSWORD=...     # typed from a password manager, never written to a file
pnpm --filter @fixora/e2e-tests exec playwright install chromium   # once
pnpm --filter @fixora/e2e-tests test:e2e:staging
```

Without the first variable every test skips (the state in CI). Trace, screenshot and video are OFF in this config on purpose: a Playwright trace records typed values and would write the password into `test-results`; `scripts/staging-e2e-config.test.mjs` fails if that changes. A failure is read from the list output and the annotations. The origin is the homeowner host named by `deploy/cloudflare/staging.json`; any other origin is refused. The spec was first executed against Staging on 2026-11-22 (run record below).

What the seven steps prove: S1 mobile sign-in; S2 intake and safety questions with the server's outcome (held, never a stop); S3 consent, people check, a fake-camera recording uploaded to the real private store, one submit on a double press; S4 the progress screen and no result for a held case; S5 no storage origin, key or household words in any URL, console line or API body; S6 export includes the Diagnosis section and a deletion request stays pending (still recorded after a reload, the case still readable); S7 the account is left as found (request cancelled, consent withdrawn).

The run annotates the **case id** and the **submit correlation id**. AC-03 on Staging is the lead tracing that id through the API log, the audit row, the outbox row and, for the escalation path, the worker log (the browser cannot read those). A failure at S3 with status 4xx on the upload request is the media-limits gap above, not a defect in the spec.

### Run record: 2026-11-22, Staging at `014f00d4` (AC-02)

`pnpm --filter @fixora/e2e-tests test:e2e:staging`: 7 passed (S1 to S7), synthetic homeowner, Pixel 7 profile. Smoke on the same commit: Development 50 passed, 0 failed; Staging 50 passed, 0 failed.

| Item | Value |
| --- | --- |
| Case id | `c159d494-1458-4fa8-89e9-cbf23007bb63` |
| Submit correlation id | `cbfa8583-e5b0-4069-b809-9c611d587895` |
| Safety outcome | Held for a person (no active policy) |
| API log | `SubmitDiagnosticCase` result `ok` on that correlation id |
| Audit row | `diagnostic-case.submit` on `diagnostic_case`, same case and correlation id |
| Outbox row | `fixora.diagnosis_ai.diagnostic_case_submitted`, same case and correlation id, published |
| Export request | `c6202226-27e0-4ec6-853d-52d89360372a`, `READY`; the downloaded archive's Diagnosis section names the case |
| Deletion request | Recorded, still recorded after a reload, cancelled by S7; nothing deleted |

What the first runs changed: the homeowner upload origin and the mobile layout (#374, #375), the privacy export composition on Development and Staging (#376), and two waits in the spec (it reloaded or pressed again before the server had answered, which cancels a request on a real network). Earlier failed runs left synthetic cases for the same account; they are leftovers of the kind described under Cleanup.

Before a re-run after a failure: withdraw the Photos and video consent and cancel any deletion request on `/account/privacy` (S7 does both on a passing run, and S3 expects the consent not to be given).

### Cleanup (nothing is deleted by the run)

Deletion is not active (OD-0011-2: the owner activates it at the lead's cue) and retention values are unset, so the run leaves synthetic leftovers: the case, the stored clip in the private bucket and the export archive. They hold no real data. Record the case id and the object count in the run evidence, and the owner removes them through `diagnosis-media-deletion.md` and `r2-deletion-and-recovery.md` when deletion is active. Do not delete rows or objects by hand.

## The reviewer leg (alpha script, OD-W2-05)

Follow `diagnosis-review.md`: a named engineer drives the review routes as a `platform_admin` principal with a recent second factor; every step is audited. The Operations queue (FIX-OPSW-001 and FIX-OPSW-005) is built but not usable by staff until its rule R-1 is met. With processing switched on (FIX-DIAG-009) the case reaches the review queue by itself with its video `PROCESSED`, and the reviewer leg runs from step 1 of `diagnosis-review.md` (start, then `conclude-with-result`); with it off, the case is not yet in `MEDIA_PROCESSING`, the route step does not apply, and the reviewer leg is proved in CI (journey J2).

## The controlled real-provider run (lead; step 5)

One analysis of a **committed synthetic case** (`apps/ai-worker/src/analysis/real-provider/synthetic-case.ts`: invented text, no photograph, no person) through the real adapter. It spends a few cents against the $50 monthly limit (OD-W2-12), once per invocation. It calls no publish command and touches no database.

```sh
pnpm --filter @fixora/ai-worker run build
export APP_ENV=development                       # or staging; production is refused
export FIXORA_REAL_PROVIDER_RUN=ONE_CALL_SYNTHETIC_MEDIA_ONLY_SPEND_ACCEPTED
export DIAGNOSIS_AI_PROVIDER=anthropic
export DIAGNOSIS_ANTHROPIC_API_KEY=...           # the sealed key, read from the secret store for this shell only
export DIAGNOSIS_AI_MODEL_VERSION_ID=<uuid of the registered ModelVersion>
export DIAGNOSIS_AI_PROMPT_VERSION_ID=<uuid of the registered PromptVersion>
export DIAGNOSIS_AI_RULE_VERSION_ID=<uuid of the registered RuleVersion>
# optional: a signed link to a synthetic picture you made and own (the adapter sends derived images by link only)
# export FIXORA_REAL_RUN_SYNTHETIC_IMAGE_URL=...
pnpm --filter @fixora/ai-worker run real-run
```

Refusals (exit 2, one line, before any network use): `REAL_RUN_NOT_OPTED_IN`, `REAL_RUN_PRODUCTION_REFUSED`, a configuration refusal naming keys (never values), `REAL_RUN_SECOND_CALL`, `REAL_RUN_GEO_NOT_US`, `REAL_RUN_IMAGE_URL_INVALID` (the picture link must be `https:`). A failed call exits 1 with the adapter's stable code. If the governance premise fails after the call, the record is still printed (spend is never unaccounted), it shows `governanceListsNoCode: false`, and the exit is 3. The record (stdout) holds the registered and served model, the three version ids, `inference_geo: us`, tokens, cost in micro-USD, the outcome, the codes the model produced, the host (never the link) of an optional picture, and a publication check: every produced code and every round-16 interim code is tested with the predicate the publish commands use against the governance the deployed composition builds, and `governanceListsNoCode` says none is approved. That a code off the list is then refused by `PublishPreliminaryResult` (`DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED`) is proved in CI over the real composition options (`apps/api/src/composition/diagnosis.integration.test.ts`), not by this run. This does not use the deployed worker and does not touch Railway: the key stays in the lead's shell. The harness never reads the manifests; the flip of `DIAGNOSIS_AI_PROVIDER` in a deployed environment is a separate act of the lead and is not needed for this run.

Attach the record, with the model it served and the cost, to the run evidence. If the served model differs from `claude-sonnet-5-5`, stop and tell the owner (a new price row and a reviewed change are needed first).

### Run record: 2026-11-22, `APP_ENV=staging`, at `8095bda7` (step 5)

One invocation of `pnpm --filter @fixora/ai-worker run real-run` from the owner's own shell, with a dedicated key `fixora-controlled-run` created in the Fixora Test (US) workspace (7-day expiry, entered at a hidden prompt, never written to a file). A first attempt refused before any network use (`CONFIG_MISSING DIAGNOSIS_ANTHROPIC_API_KEY`: the key line had not taken), spent nothing, and is not counted.

| Field | Value |
| --- | --- |
| Registered and served model | `claude-sonnet-5-5` and `claude-sonnet-5-5` (match: no stop) |
| `inferenceGeo`, `calls`, `withImage` | `us`, 1, false (text-only synthetic case) |
| Tokens | 804 in, 185 out |
| Cost | 3804 micro-USD (about 0.4 US cents) |
| Outcome | `RESULT_READY`; three hypothesis codes, no finding codes |
| Publication check | `approved: []`, `governanceListsNoCode: true` (no code is on a governed list, so nothing could be published: A-51 holds by design) |
| Version ids | Run labels only (the three records are not registered): model `e4004a04-e286-4ce9-88a6-5eb8a192b9b0`, prompt `b2e07505-016a-4ee0-bbb0-ecd523612d4e`, rule `b29b4833-91b4-43ee-875b-832a662456db` |

Afterwards the owner disabled the key in the console (confirmed on the keys page) and removed the saved copy. The deployed provider is still off (`DIAGNOSIS_AI_PROVIDER` is `none` in both manifests); registering the three versions and the flip remain separate, reviewed steps.

## The AI rollout record (FIX-DIAG-011)

Since FIX-DIAG-011 the deployed AI worker runs as the **active AI rollout** of its environment (`GET /api/v1/manage/ai-rollouts`), read before each call; the three `DIAGNOSIS_AI_*_VERSION_ID` variables belong to the controlled run above only. What an operator must know:

- **Nothing can become active yet.** The first rollout of an environment sets a model, and every model switch waits for the owner's decision on how the approval is recorded (OD-DIAG-011-01). Until then the real provider sends nothing even when selected.
- **A prompt change needs a code deploy and an approval.** The prompt lives in the adapter's code; the worker accepts a rollout only when its prompt checksum is the SHA-256 of the prompt it sends. Deploy the new prompt first, then register its version (`POST /api/v1/manage/ai-versions/prompts`), propose the rollout, and have a second `platform_admin` approve it. **Between the deploy and the approval every case fails closed to a person** (the worker records a provider failure and the case goes to the review queue); plan the change for a quiet time and watch `ai_sends_blocked{reason="rollout"}`.
- **Evidence.** The rollout's `evidence_reference` holds a document or ticket id only (no spaces, no free text, never personal data).

## The smoke check (AC-07)

At the last Wave 2 merge, on Development and then Staging: `node scripts/railway/smoke.mjs --environment <environment> [--sha <commit>]`. Post its output on the merged pull request. It is read-only; this lane did not run it.

## Beta entry checklist

The slice is **not** ready for invited users. Each item below is open or conditional, tied to its register ID in `docs/execution/wave-2/founder-decisions-needed.md` (unless noted). Nothing is waived by FIX-VS-002.

| # | Item | Register ID | State |
| --- | --- | --- | --- |
| 1 | Counsel's concrete safety values: stop answers, review thresholds, guidance wording and approved guidance references | OD-W2-04, OD-W2-07 | Interim values exist in test environments only (founder round 16); a release composition refuses them; counsel's lists are owed |
| 2 | Counsel-approved recommendation codes and result templates; an empty list approves nothing | OD-W2-04 (A-29, A-30) | Open; no composition lists a code |
| 3 | The result-to-code mapping (an AI result to a recommendation code), the "H-Result" gap | H-Result: a plan ID (FIX-VS-002 plan section 4), not a register ID | Open. The guard (A-51) makes an unmapped AI publish impossible; the mapping itself needs the founder and counsel |
| 4 | The reviewer surface staff can use: FIX-OPSW-001 and FIX-OPSW-005 and their rule R-1 (staff multi-factor enforced, session transport) | OD-W2-05, OD-OPSW-001-01 to -06, OD-OPSW-005-01 to -03 | Alpha uses the script; the beta needs the surface |
| 5 | Vendor terms meeting FD-14 statement 7 in writing and `PRODUCTION_PROVIDER_TERMS_SIGNED` flipped by a reviewed change | OD-W2-09 | Owner self-review adopted (round 16); production refuses the provider until then |
| 6 | The AI vendor choice | OD-W2-01 | Decided 2026-11-09 (Anthropic, `claude-sonnet-5-5`) |
| 7 | AI spend ceiling revisited before the beta | OD-W2-12 | $50 monthly, monitored; revisit before beta |
| 8 | Media limits wired into the composition (and the capture screens) | OD-W2-02 | Decided 2026-11-08; wired as the `DIAGNOSIS_MEDIA_*` variables of both manifests (finding F-1 closed in code; applied to both environments 2026-11-17). Open inside it: audio types, per-kind photo/video limits (plan section 9.3) |
| 9 | The orchestrator switched on: queue route, storage variables, provider, FFmpeg. **The API half is built** (FIX-VS-002 Part 2, plan section 10): `fixora-api` composes the Diagnosis object store from the five `R2_*`/`STORAGE_*` variables. **The AI-worker half without a provider is built** (FIX-DIAG-009, founder round 20 D-3): both events are routed to `ai-media`; `fixora-ai-worker` carries the storage keys (its own token's two credentials sealed), its processing settings, `RAILPACK_DEPLOY_APT_PACKAGES=ffmpeg` and the switch `DIAGNOSIS_PROCESSING`, `off` at merge; with it `on` the real FFmpeg toolkit prepares each video and the route-only orchestrator routes every case to a person. The activation is in the Activation record above. Not built: the AI provider flip (item 18) | FIX-DIAG-006, FIX-DIAG-007 D-13/D-14, FIX-VS-002, FIX-DIAG-009 (owner and lead items) | API half built; AI-worker half without a provider built, switched off until the owner's seal and cue; the provider not switched on in any environment |
| 10 | ADR-0013 transport for the homeowner app, and whether registration is screened by risk before the beta | OD-W2-10 (ADR-0013 consequence 3, OD-0011-1) | Open; asked with this checklist |
| 11 | Activation of erasure (the deferred raw-media retention class and account deletion) | OD-0011-2 (activation, the owner's cue); OD-W2-11 (hold check before deletion, decided 2026-11-10) | OD-W2-11 decided; OD-0011-2 activation not yet given, so deletion stays pending |
| 12 | Data export format and timing, and the counsel confirmations still queued | OD-W2-08, OD-W2-07 | Approach decided (round 15); values owed |
| 13 | Minimum evidence a case needs before it may be submitted, and the maximum wait before a case is returned | OD-DIAG-002-02, OD-DIAG-003-01 (wait half) | Open |
| 14 | Estimates stay out of Wave 2 | OD-W2-06 | Decided: no figures |
| 15 | The Staging run of this slice and the smoke record | No register entry; plan-tracked (FIX-VS-002 plan P2-3, P2-9) | Run 2026-11-22: 7 of 7 on Staging, smoke 50 of 50 in both environments (run record above) |
| 16 | Invited real users | No register entry; the owner's call (requirement Out of Scope) after items 1 to 5, 8 to 11 | Out of scope of FIX-VS-002 |
| 17 | Before any invited user, the OD-W2-02 remainder lands: per-kind size caps (15 MB photos; 500 MB video TOTAL per case), the audio format and count, and codec/resolution (1080p H.264/HEVC) enforcement in the processing pipeline. The flat per-asset ceiling is an interim | No register entry; plan-tracked (FIX-VS-002 plan sections 9.3 and 9.4) | Partly built 2027-01-01 (`docs/implementation/B-17-photo-and-video-limits-plan.md`): 500 MB for all videos of a case holds with the release; 15 MB per photo holds once `DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES` is applied (it is in the manifests only). Open: the audio format and count, and the counts of videos and photos apart (13 files of either kind) |
| 18 | The controlled one-request real-provider call on synthetic media (FIX-VS-002 Primary Flow step 5) and the `DIAGNOSIS_AI_PROVIDER` flip | OD-W2-01, OD-W2-09, OD-W2-12 | Call run 2026-11-22: one request on synthetic media, served model matched, `inference_geo` us, 3804 micro-USD (run record above). Not done: registering the three versions and the `DIAGNOSIS_AI_PROVIDER` flip. Owner decision 2026-11-22: Wave 2 was not held open for them |
| 19 | Before Production: the media worker's storage reach and confinement (FIX-DIAG-009 plan section 3a, lead item L-1): a separate bucket for raw media and derived objects, the tool under another user or a sandbox, or a prefix-scoped credential | No register entry; plan-tracked (FIX-DIAG-009 L-1) | Open; accepted for Development and Staging on synthetic data |

## What is not decided here

The values in checklist items 1, 2, 3, 12 and 13, and the choice in item 10. Do not invent them in a script, a template or a reply.
