# FIX-DIAG-008 - Diagnosis & AI: raw-media retention and deletion (Part D)

**Status:** DONE
**Wave:** 2 - Diagnosis  
**Sequence:** 14 of 20  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI (intent, hard delete, deletion consumers); Trust & Risk (veto consumer, additive, its own tests); Customer & Identity (`USER_DELETION_DUE` and `CONSENT_WITHDRAWN` consumed)  
**Client applications:** none  
**Dependencies:** FIX-DIAG-004, FIX-DIAG-006, FIX-DATA-007, FIX-DATA-004, FIX-RISK-002, FIX-ID-004, ADR-0017  
**Required reading:** `docs/adr/ADR-0017-deletion-with-legal-holds.md`; ADR-0011 (S6, P1, "Account deletion", "Retention expiry"); FD-14 statements 2, 5 and 8 and follow-up F-6; `platform/retention/README.md`; FIX-DIAG-004 (Part D text, now this file) and FIX-DIAG-006 records; FIX-RISK-002 record (hold query); Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`)

This file is Part D of `docs/requirements/wave-2/FIX-DIAG-004.md`, cut from it as that file's Business Objective requires. Nothing is added to the scope of Part D except what ADR-0017 (founder, 2026-11-10) requires of every deleting consumer.

## Business Objective

Delete raw diagnosis media one year after the case closes (FD-14 statement 5) and delete personal media and personal data on account deletion (FD-14 statement 2), without ever deleting what a legal or claim hold preserves, using the two-phase protocol of ADR-0017.

## User / Actor

No end-user actor. System actors: the retention intent operation, the deletion consumers, the hard-delete pass (Diagnosis) and the veto consumer (Trust & Risk), each registered in the system-actor registry (ADR-0012).

## Preconditions

- FIX-DIAG-004 (events), FIX-DIAG-006 (derivative lineage `source_asset_id`, retention classes on rows), FIX-DATA-007 (registry, audit contract D16), FIX-DATA-004 (storage adapter) and FIX-RISK-002 (holds, policy) are DONE.
- ADR-0017 is Accepted (2026-11-10).
- OD-0011-2 (deletion timing and erasure semantics) is ANSWERED: counsel approved the implemented default (round 14, 2026-11-11); see "Policy Decisions".

## Trigger

(a) A raw-media row's window ends (retention registry run); (b) `USER_DELETION_DUE` for a user with Diagnosis data; (c) `CONSENT_WITHDRAWN` for media capture, audio or AI training.

## Primary Flow

1. **Retention class.** Register the raw diagnosis media class (one year after the case closes or is cancelled, FD-14 statement 5) in `@fixora/platform-retention` as a reviewed registry change, **deferred** with `blockedBy` OD-0011-2 (lead ruling Q-8): it flips to active, with its window entered from FD-14 statement 5 and its operation bound, together with the owner's first activation of a veto-window policy version. Its operation lives in Diagnosis and performs phase 1 only (below) for expired raw rows, and its audit wording says "intents recorded".
2. **Phase 1, intent (Diagnosis).** Record a deletion intent (tombstone row in the `diagnosis` schema: subject user, data class, asset or case scope, reason `RETENTION_EXPIRY` or `ACCOUNT_DELETION`, requested-at) through Diagnosis's own operation and append the intent event through the transactional outbox in the same transaction. Bytes and rows are untouched; the asset moves to `DELETION_PENDING`.
3. **Phase 2, veto window (Trust & Risk).** A Trust & Risk consumer (idempotent, under `consumeOnce`) reads each intent, checks the subject's holds in its own schema and records a veto or a clearance in its own schema, published back as an event. The window length is the policy value `trust-risk.deletion-veto-window` (initial 24 hours, founder, ADR-0017). With no ACTIVE version the consumer records nothing and retries: fail closed.
4. **Phase 3, hard delete (Diagnosis).** A pass deletes only intents that carry a recorded clearance, are past the window and carry no veto: R2 object deletion through the FIX-DATA-004 adapter, then the row marked `DELETED`, one audit record (FIX-DATA-007 D16). A veto freezes the intent until the hold is released; release re-opens it.
5. **Account deletion.** The consumer of `USER_DELETION_DUE` (`diagnosis.user-deletion-due`) records intents for the user's personal media and personal data, keeping anonymised property facts (FD-14 statement 2). Diagnosis photos are personal media and go with it (OD-DIAG-001-02).
6. **Consent withdrawal.** The consumer of `CONSENT_WITHDRAWN` for media capture, audio and AI training; what withdrawal does to stored media is OD-DIAG-004-01 (default keeps data and blocks new use; no deletion intent).
7. Every consumer runs under `consumeOnce` with the name `<domain>.<handler>`.

## Failure Flows

- Hold query or veto record unreadable, or no active veto-window policy version: no deletion, retried (S6).
- R2 delete failing: the row stays `DELETION_PENDING`, retried; never marked deleted without confirmation.
- Veto: the intent is frozen, nothing is deleted.

## Diagnosis photos (founder decision, 2026-11-04, round 2)

Diagnosis photos are treated like key frames: they are kept with the home record and are not subject to the one-year raw-media deletion of FD-14 statement 5; they are deleted, with the other personal media, when the homeowner's account is deleted (FD-14 statement 2), unless they are anonymised property facts. The retention class and the deletion consumer therefore separate three kinds of object: raw video (and its audio) deleted one year after close; key frames, **photos**, transcript and confirmed findings kept with the home record; everything personal deleted on account deletion. A legal or claim hold overrides all of it. Counsel may still review this reading (brief question 8; OD-DIAG-001-02).

**The extracted audio track stays open.** FD-14 statement 5 names raw video and audio and lists what is kept (key frames, the transcript and confirmed findings); the extracted track is not named, so the default reading is that it is deleted at one year with the raw media and with personal media on account deletion. FIX-DIAG-006 already marks it `DIAGNOSTIC_RAW_MEDIA`.

## Policy Decisions

`trust-risk.deletion-veto-window` (ADR-0017; initial value 24 hours, founder) and the one-year raw-media window (FD-14 statement 5) are data, never code literals. With no ACTIVE version of the veto-window policy no intent reaches hard delete in any environment. **Nothing is deleted in any real environment until OD-0011-2 is decided**: no version is activated in a real environment until the owner activates one.

## Authorization

System actors only; no end-user route is added.

## API Contracts

None.

## Events Published

Diagnosis: the deletion-intent event, the deletion-completed event (names in the plan). Trust & Risk: the veto and clearance events. All registered contracts with `pii_classification` and `retention_class`.

## Events Consumed

`USER_DELETION_DUE`, `CONSENT_WITHDRAWN` (Diagnosis); the deletion-intent event (Trust & Risk); the veto and clearance events (Diagnosis).

## Background Jobs

The retention class operation (phase 1 for expiry) in `fixora-worker`'s retention job; the hard-delete pass.

## Data Changes

Migration for the intent table (`0044` and `0045`, one per owning schema, renumbered from 0042 and 0043 at the merge of FIX-FUL-002 Part A; renumber again if another lane lands first), Trust & Risk veto/clearance table, registry and contract files, retention registry entry, policy definition.

## R2 Objects

Deletes `original` and `audio` objects at expiry and personal media on account deletion; photos, key frames and processed outputs only on account deletion. All private.

## Idempotency

Intents are unique per (asset, reason); consumers use `consumeOnce`; a repeated hard-delete pass over a deleted asset is a no-op; deleting an already-absent R2 object is success.

## Concurrency

Intent creation compare-and-sets on the asset's `deletion_status`; the hard delete re-reads the recorded veto in its own transaction before acting.

## Audit Requirements

Audit: each hard-delete batch (FIX-DATA-007 D16 contract), each consumer run. System actor by id. FIX-DIAG-008 takes over from FIX-DIAG-005 the audit row of a media deletion and a hold failure that fails closed with a stable retryable code.

## Observability

Intents open, vetoed, overdue past the window; R2 delete failures; veto-window policy missing. Counts and codes only, never a key or an identifier.

## Security / Privacy

No media, key or signed link in logs or events. Sensitive R2 objects stay private.

## Acceptance Criteria

- [x] AC-01 The retention operation creates intents for raw media of a case closed or cancelled before the cutoff the job passes (the registry window applied by the caller), and not for a younger case, a draft or derived media; the class is registered deferred and never bound before OD-0011-2.
- [x] AC-02 No hard delete happens while a hold is active (veto recorded), while the hold query fails, or while no veto-window policy version is ACTIVE.
- [x] AC-03 A hold placed during the window produces a veto and the object survives; releasing the hold re-opens the intent.
- [x] AC-04 R2 delete failure leaves `DELETION_PENDING`; a retry completes; never `DELETED` without confirmation.
- [x] AC-05 The audit row of a media deletion exists and holds no object key and no user id.
- [x] AC-06 `USER_DELETION_DUE` records intents for personal media and personal data and keeps anonymised property facts; a duplicate delivery is processed once.
- [x] AC-07 Photos, key frames, transcripts and confirmed findings survive retention expiry and go only on account deletion; raw video and extracted audio go at one year.
- [x] AC-08 Nothing is deleted in a real environment while OD-0011-2 is open (no ACTIVE veto-window version; proven by a test that the fail-closed path leaves bytes and rows untouched).
- [x] AC-09 The Trust & Risk consumer is idempotent, writes only its own schema and publishes its decision through the outbox.
- [x] AC-10 `pnpm events:validate` passes with the new registered events.

## Unit Tests

Intent builders; window arithmetic via the registry; hard-delete eligibility function.

## Integration Tests

Phase 1 to 3 end to end on real PostgreSQL with a fake object store; veto during the window; release re-opens; duplicate delivery; fail-closed on no policy.

## Contract Tests

Event schema and example validation; retention registry validation.

## Failure Tests

Hold query failure, veto read failure, R2 delete failure, crash between R2 delete and the row update.

## Out of Scope

- Property media (FIX-HOME-005 part B) and account deletion orchestration (FIX-ID-006); they use the same protocol.
- Training use of media; home sale media pass-on (FD-14 statement 6).
- Choosing the OD-0011-2 timing or any erasure semantics.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-0011-2 | Deletion timing and erasure semantics | ANSWERED: counsel approved the implemented default (round 14, 2026-11-11) | Activation now waits only on the owner executing the runbook steps |
| OD-DIAG-001-02 | Extracted audio track (default deleted at one year) | Founder with counsel | Final class of the extracted track |
| OD-DIAG-004-01 | What consent withdrawal does to stored media | Founder with counsel | The withdrawal consumer beyond "block new use" |

## Definition of Done

- [x] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [x] Migrations tested
- [x] Contracts updated: event schemas and registry, retention registry
- [x] Tests pass: unit, integration, contract and failure tests listed above
- [x] Observability added; no sensitive content in logs, events or analytics
- [x] Docs updated: package and app READMEs, runbook
- [x] Independent review recorded at tier HIGH; `/security-review` run
- [x] Progress report updated on the branch; DONE only by the reconciliation after merge

## Completion Record (Operating Manual section 20)

Requirement: FIX-DIAG-008, raw-media retention and deletion (Part D of FIX-DIAG-004), under ADR-0017 and the lead rulings Q-1 to Q-10 and the fix-round rulings M1, M2 and minors 1 to 7 (`docs/implementation/FIX-DIAG-008-plan.md`, sections 10 to 12). The requirement is single-part: DONE ships in its pull request.

Implemented: the two-phase tombstone protocol. Diagnosis records intents (`diagnosis.deletion_intents`), publishes `DIAGNOSIS_MEDIA_DELETION_REQUESTED`, stores Trust & Risk's answers and hard-deletes only cleared intents past their window (object through the private-bucket adapter, then the row, one audit record and `DIAGNOSIS_MEDIA_DELETED`). Trust & Risk reads the decided `trust-risk.deletion-veto-window`, vetoes on a hold, and its sweep is the authoritative late check and the re-open. Account deletion (media, photos, personal data with the case shell kept) and consent withdrawal (block-new-use flag only) are consumers. The retention class `diagnosis-raw-media` is registered deferred. **Everything is built switched off:** no deployable composes the consumers, the sweep or the pass, and with no ACTIVE veto-window version no intent can clear (OD-0011-2 stays honoured). Activation is an owner action (`docs/runbooks/diagnosis-media-deletion.md`).

Files changed: `domains/diagnosis-ai` (deletion operations, consumers, events, retention operation, repository, vocabulary, one retryable error), `domains/trust-risk` (protocol, decision repository, veto-window policy), `platform/storage` (additive `ObjectStore.delete`), `platform/retention` (registry class, README), `platform/events` (six system actors, registry v15), `packages/event-types`, contracts and registry, both deployables' declared-policy lists, test doubles, specs, READMEs, runbook.

Migrations: `0044_diagnosis-deletion-intents.sql` (owner `diagnosis-ai`; guard keeps identity and protocol fields fixed outside their transitions, final once `DELETED`, no delete, no truncate) and `0045_risk-deletion-decisions.sql` (owner `trust-risk`; one-way moves, no delete, no truncate). Expand only. Provisional numbers, renumbered from 0042 and 0043 at the merge of FIX-FUL-002 Part A; renumber again if another lane lands first.

Contracts/events: five registered v1 events (`DIAGNOSIS_MEDIA_DELETION_REQUESTED`, `DIAGNOSIS_MEDIA_DELETED`, `TRUST_RISK_DELETION_VETOED`, `_CLEARED`, `_REOPENED`), payload types, six system actors (registry v15), policy `trust-risk.deletion-veto-window` (snapshot and context schema), no API route.

Tests run/results: the complete lane battery at the final head, all steps green (lint, format, typecheck, architecture, unit, build, bundles, contracts:validate, test:contract, events:validate, db:validate, integration on PostgreSQL 16 and 18, recovery, planning, e2e). New suites: the worker end-to-end protocol suite (fail-closed on no version, placeholder and invalid values asserting `RISK_INPUT_SOURCE_UNAVAILABLE`; the full protocol; a mid-window hold; re-open with a fresh window; out-of-order re-open; sweep starvation; duplicate delivery of every event; a stale generation sent end to end; failed storage; account deletion; consent), the crash-after-delete suite, the guard suites of both migrations, the architecture test of the Trust & Risk consumer, and the strengthened hold-port scan. Mutation (break-by-hand) of every guard added: caught.

Deployment/config changes: none. No Railway variable, no service, no environment; nothing composed.

Security/observability: security review CLEAN; HIGH review findings fixed (M1, M2, minors). Private R2 only, no object key, link or person in any log, event or audit record; the hard delete re-checks the bucket and the confirmed row count. Counts and codes only; no new metric names beyond the retention job's (the class is deferred).

Decisions: OD-0011-2 (erasure timing and semantics) is answered (counsel round 14, 2026-11-11), so activation waits only on the owner executing the runbook steps; still open: OD-DIAG-001-02 (extracted audio track, default deleted at one year); OD-DIAG-004-01 (what withdrawal does to stored media, default keeps data and blocks new use).

ADRs created/needed: none created; ADR-0017 applied. No new ADR needed.

Known follow-ups: composing the consumers, sweep and pass (owner-cued deployment change); the `RetentionHoldPort` of FIX-DIAG-002 is retired but not removed; nothing reads the block-new-use flag; the hold tolerance from clearance to a successful delete is ADR-0017's accepted residual and is unbounded while storage fails (runbook). Property media (FIX-HOME-005 part B) and account deletion (FIX-ID-006) use the same protocol.

Progress report: updated (the Next-requirement cell names the branch; DONE is set by the reconciliation after merge).
