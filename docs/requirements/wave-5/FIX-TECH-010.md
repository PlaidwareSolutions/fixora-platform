# FIX-TECH-010 - Evidence capture/upload

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 11 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Service Execution through the API; storage
**Client applications:** Technician
**Dependencies:** FIX-TECH-007, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-DATA-004, FIX-DEP-005, FIX-SEC-002
**Required reading:** Technician App Specification (sections 1 to 8, 10, 11, 14, 16 to 22); API and Contract Specification section 14; Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`; Client Experience Standard sections 15 to 17; FIX-HO-005 record (the capture and upload pattern)

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let the technician capture before, after and completion evidence and attach it to the work order through the media contract, so the service record is defensible.

## User / Actor

Approved, active technicians assigned to a visit.

## Preconditions

- Every dependency is DONE.
- Evidence classes and retention are decided or deferred (OD-W5-11).

## Primary Flow

1. Open `/jobs/:id/evidence`; request an upload, upload directly, confirm; show media states per the Client Experience Standard section 16.
2. Show the server-confirmed attachment; local evidence is not preserved evidence until uploaded and attached.
3. Ask for camera permission at the moment of use and handle denial.

## Business Rules / Invariants

- Signed URLs are short-lived and held in memory only; no object key or link reaches a URL, a log or browser storage.
- Evidence metadata may queue offline; the file is not evidence until the server attaches it (OD-W5-12).
- Media is compressed only where evidence requirements allow (Technician App Specification section 18).
- What the homeowner may see of this evidence is not decided here (OD-W5-10).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`AttachCompletionEvidence`, `GetCompletionEvidence`; the media upload-request and confirm routes (API section 19).

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local cache and drafts follow the Client Experience Standard and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour, realtime behaviour (polling or SSE through FIX-API-006), accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. Server-confirmed state is authoritative; a local action is pending until confirmed.

## Acceptance Criteria

- [ ] An upload round-trips and the attachment is shown only after server confirmation.
- [ ] A failed upload shows recovery and loses no metadata.
- [ ] No link or object key persists in client storage.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Completion (FIX-TECH-012).
- Homeowner viewing of evidence.
- The offline queue itself (FIX-TECH-016).

## Open Decisions

OD-W5-08, OD-W5-10, OD-W5-11, OD-W5-12.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.

## Note 2026-11-26 (planning, FIX-TECH-010 plan)

Recorded by the plan (`docs/implementation/FIX-TECH-010-plan.md`); the text above is unchanged.

- **Built:** the evidence screen (`/jobs/:id/evidence`, reached from the scope screen) adds one photo at a time: the technician says what it shows (before work, after work, scope change, completion), takes it with the device's camera or chooses it, and sends it; the screen asks Fixora for a slot, uploads the photo straight to private storage and asks Fixora to attach it. A photo is listed as attached only from the server's read, after the server checked the stored object. A failed step keeps the photo, what it shows and the slot on the page and offers "Try again", which attaches again, sends again on the same short link, or asks for a new slot, as the server's answer allows.
- **Server, one additive change:** the evidence read `GetCompletionEvidence` also states whether the evidence commands accept a photo now (`can_add_evidence`, by their own state rule) and the configured limits (`evidence_limits`, or null), so the screen holds no media rule.
- **Not built here:** viewing an attached photo (no read link exists, gap G-TECH-010-1); compression or resizing (the photo is sent as the device made it); an offline queue (FIX-TECH-016); anything about what completion needs (FIX-TECH-012, OD-W5-08).
