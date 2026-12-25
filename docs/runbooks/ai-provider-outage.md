# AI provider outage

**Owner:** diagnosis-ai with platform (FIX-PROD-006). **Record:**
`docs/implementation/FIX-PROD-006-plan.md`. **Applies to:** an environment that runs the real
provider (`DIAGNOSIS_AI_PROVIDER=anthropic`). Production refuses the real provider until the
provider terms are signed (OD-W2-09; `apps/ai-worker/src/analysis/real-provider/config.ts`), and
whether AI runs in the pilot is OD-W11-06. **Last drilled:** never (FIX-PROD-004). **Escalation:**
the diagnosis on-call role; person not named (FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

## Symptom

A homeowner's video is accepted, but its AI draft does not arrive; the case waits longer for review.
No customer-facing result is ever made up: a case the AI cannot analyse goes to a person.

## Detection

| Signal | Where |
| --- | --- |
| `orchestrator job failed` (retried, back-off up to `DIAGNOSIS_PROCESSING_MAX_ATTEMPTS`) and `orchestrator job exhausted` | `fixora-ai-worker` logs |
| Error codes `AI_PROVIDER_FAILED` (429, 5xx; retryable), `AI_PROVIDER_TIMEOUT`, `AI_PROVIDER_BUSY`, `AI_PROVIDER_REJECTED` (other 4xx) | the same lines |
| `diagnosis.orchestrator_exhausted`, `diagnosis.ai_call_duration`, `diagnosis.ai_sends_blocked`, `diagnosis.case_state_age` | telemetry (log exporter until a sink exists) |
| Exhausted jobs in `platform.job_failures` | `listJobFailures` |
| The provider's public status page | provider |
| `fixora-ai-worker` has no health check (gap) | |
| Alert | **none yet** (OD-W11-22) |

## First five minutes

1. Is it the provider (429 or 5xx across cases, the status page) or Fixora (one case, a rejected
   request)?
2. Note the UTC start time and the error codes seen.
3. Do not raise the retry settings or switch providers in a hurry: both are configuration reviewed
   like code.

## Steps

1. **Provider degraded or down:** the orchestrator retries within its budget and then fails the
   analysis; the case goes to the human review queue (`diagnosis-review.md`, the OD-W2-05 fallback).
   Make sure the review queue is being worked.
2. **A long outage:** **[owner]** may turn processing off (`DIAGNOSIS_PROCESSING`) so new cases wait
   in `ai-media` instead of exhausting (the AI worker's jobs of the two diagnosis events wait there while
   processing is off; the case timeline is not affected).
3. **A rejected request (`AI_PROVIDER_REJECTED`) on many cases:** a Fixora change or a provider
   change; the fix is a code change. Never edit a case by hand.

## Verification

New cases get a draft again; `diagnosis.orchestrator_exhausted` stops rising; the review queue drains.

## Customers

Results take longer. **[owner]** decides whether customers are told; no statement about safety or
quality is made without the review of `diagnosis-review.md`.
