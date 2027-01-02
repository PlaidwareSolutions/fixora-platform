# AI provider outage

**Owner:** diagnosis-ai with platform (FIX-PROD-006). **Record:**
`docs/implementation/FIX-PROD-006-plan.md`. **Applies to:** an environment that runs the real
provider (`DIAGNOSIS_AI_PROVIDER=anthropic`). Production refuses the real provider until the
provider terms are signed (OD-W2-09; `apps/ai-worker/src/analysis/real-provider/config.ts`), and
whether AI runs in the pilot is OD-W11-06. **Last drilled:** never (FIX-PROD-004).
**Rehearsed:** locally and in CI with a stand-in for the provider (drills 8 and 9 of
`docs/implementation/FIX-PROD-004-plan.md`). **Escalation:** the diagnosis on-call role; person not
named (FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

## Symptom

A homeowner's video is accepted, but its AI draft does not arrive; the case waits longer for review.
No customer-facing result is ever made up: a case the AI cannot analyse goes to a person.

## Detection

| Signal | Where |
| --- | --- |
| `orchestrator step` with step `RunMultimodalAnalysis` and outcome `error` or `timeout`, then step `RecordAIAnalysis` with `failure_recorded` | `fixora-ai-worker` logs |
| The field `failure` of the same `error` and `timeout` lines. `AI_PROVIDER_FAILED`: a 429, a 5xx, a lost connection or an answer that is no JSON, one line per attempt. `AI_PROVIDER_TIMEOUT`: no answer in time, one line per attempt. `AI_PROVIDER_REJECTED`: the provider or Fixora's own check refused the request (another 4xx, too much text, no versions), one line. `AI_PROVIDER_NO_INPUT`: the case had nothing to send and the provider was not called, one line. `UNKNOWN`: any other fault, an engineer looks. The line never holds the provider's own words | the same lines |
| The same step `RecordAIAnalysis` with outcome `malformed`: the provider answered something unreadable | the same lines |
| **Not a signal of this outage:** `orchestrator job failed` and `orchestrator job exhausted`. The outage is handled inside the job, which succeeds, so these stay silent; they mean another fault (`AI_PROVIDER_BUSY`: another worker holds the same case) | the same logs |
| More cases in `REVIEW_REQUIRED` without an analysis | the human review queue |
| `diagnosis.orchestrator_exhausted`, `diagnosis.ai_call_duration`, `diagnosis.ai_sends_blocked`, `diagnosis.case_state_age` | telemetry (log exporter until a sink exists) |
| The provider's public status page | provider |
| `fixora-ai-worker` has no health check (gap) | |
| Alert | **none yet** (OD-W11-22) |

## First five minutes

1. Is it the provider (429 or 5xx across cases, the status page) or Fixora (one case, a rejected
   request)?
2. Note the UTC start time and the outcomes seen.
3. Do not raise the retry settings or switch providers in a hurry: both are configuration reviewed
   like code.

## Steps

1. **Provider degraded or down:** the worker tries again within the same job, then records the failure;
   the case goes to the human review queue (`diagnosis-review.md`, the OD-W2-05 fallback) and **stays
   there**: it is not analysed again when the provider returns. Make sure the review queue is being
   worked.
2. **A long outage:** **[owner]** may turn processing off (`DIAGNOSIS_PROCESSING`) so new cases wait
   in `ai-media` for the provider instead of going to a person (the AI worker's jobs of the two diagnosis
   events wait there while processing is off; the case timeline is not affected). It is a variable of
   `fixora-ai-worker`: the change redeploys that service, and the manifest has to say the same.
3. **`AI_PROVIDER_REJECTED` on many cases:** the provider refuses the key or the request, or Fixora's
   own check refused it before sending (too much text, no versions). Check the key first; otherwise it
   is a Fixora change or a provider change, and the fix is a code change.
   **`AI_PROVIDER_NO_INPUT` on many cases:** the cases have no usable picture or transcript, so look at
   the media steps, not at the provider. Never edit a case by hand.

## Verification

New cases get a draft again, with no new `RunMultimodalAnalysis` outcome `error` or `timeout`; the review
queue drains.

## Customers

Results take longer. **[owner]** decides whether customers are told; no statement about safety or
quality is made without the review of `diagnosis-review.md`.
