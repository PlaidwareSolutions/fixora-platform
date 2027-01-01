# FIX-SEC-005 - Staff session backend-for-frontend and edge access for both staff applications

**Status:** IN PROGRESS (Parts 1, 2a, 2b and 3a merged; Part 3b built in the repository: the four hosts, the manifests and the edge baseline, with the live proof still to run by the owner, runbook `docs/runbooks/staff-edge-access.md`; 3c the session store; plan `docs/implementation/FIX-SEC-005-plan.md` sections 14 and 15)
**Wave:** 8 - Operations Hardening
**Sequence:** unnumbered row (`-`) at the head of the Wave 8 sequence (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). First of the minimal Operations surface before invited users (OD-W8-16 A); runs beside FIX-OPS-001.
**Priority:** P0
**Owner:** platform
**Participating domains:** none written. Customer & Identity (`GetCurrentUserContext`, staff roles; read only); the authentication port in `platform/auth`
**Client applications:** Operations (`apps/operations`, `operations-web`) and Management (`apps/management`, `management-web`)
**Dependencies:** FIX-SEC-004 (Parts 1 and 3), FIX-OPSW-001, FIX-OPSW-005, ADR-0013, ADR-0014, ADR-0015; OD-W8-13 (owner actions, for the live proof), OD-W8-28
**Required reading:** `docs/requirements/wave-2/FIX-SEC-004.md` (Part 4, AC-11 to AC-14, rule R-1) and `docs/implementation/FIX-SEC-004-plan.md` (section 6, the Constitution check); `docs/requirements/wave-2/FIX-OPSW-001.md` and its plan (rule R-1, hand-offs H-3, H-10); `apps/operations/README.md`; ADR-0013 (the option C amendment), ADR-0014, ADR-0015; `platform/security/edge/baseline.json`; Architecture Constitution sections 3, 14, 16 and 31; Initial Deployment Specification section 5.5 and its 2026-09-27 amendment; `docs/execution/wave-8/outline.md` (G-2, H-1, W8-C3); `docs/execution/wave-8/founder-decisions-needed.md` (OD-W8-13, OD-W8-28)

> Draft written with correction W8-C3 (`docs/execution/wave-8/outline.md` section 8), approved in founder round 23 (2026-11-27) (OD-W8-01 A, the new-row form; `docs/01-business/founder-decisions/founder-round-23.md`); the catalog row lands in the same change. **READY for planning.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2.6). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Amendment note (2026-11-27, W8-C3).** This row takes **FIX-SEC-004 Part 4** (the backend-for-frontend of ADR-0013 option C) together with its acceptance criteria **AC-11, AC-12 and AC-14**, and extends them from `operations-web` to `management-web`. FIX-SEC-004 stays DONE for Parts 1 and 3 (Part 2 is the owner's setting); its own requirement file still lists Part 4, AC-11, AC-12 and AC-14 and is a merged requirement, so it is not edited here. The status-line amendment of FIX-SEC-004 ("DONE for Parts 1 to 3; Part 4 moved to FIX-SEC-005") is a follow-up recorded in the Wave 8 outline (section 8), landed by the reconciliation that owns merged requirement files. FIX-SEC-004 AC-13 provides for this move.

## Business Objective

Lift rule R-1: give both staff applications the server-held staff session of ADR-0013 option C and bind them behind Cloudflare Access with origin lock (ADR-0015), so that staff may use real data in the Operations and Management applications.

## User / Actor

Fixora staff signing in to `operations-web` or `management-web`; the owner, who performs the OD-W8-13 actions at the lead's cue.

## Preconditions

- Every dependency is DONE. FIX-SEC-004 Parts 1 and 3 are merged; its Part 2 setting is on in the environment of the live proof.
- OD-W8-28 adopted (A): the FIX-OPSW-001 gate, settings and draft store become a shared client package; each app hosts its own backend-for-frontend inside its Next.js server; no new deployable.

## Primary Flow

1. Write `docs/implementation/FIX-SEC-005-plan.md`, including the written Constitution and Initial Deployment Specification check FIX-SEC-004 Part 4 asked for, now for both applications, and its result. If the check finds a new deployable is needed, the plan stops and the owner is asked (an ADR).
2. Extract the shared staff shell (OD-W8-28) and use it in both applications.
3. Build the backend-for-frontend in each application (FIX-SEC-004 Part 4, items 2 to 5): the Next.js server holds the provider session; the browser holds only an HttpOnly first-party cookie; the server calls `fixora-api` server to server with `Authorization: Bearer`; the API, its CORS policy and its lack of CSRF controls do not change.
4. The cookie: `Secure`, `HttpOnly`, `SameSite`, `Cache-Control: no-store`, a lifetime bounded by the staff session limit, removed at sign-out and on the server's refusal for age; a CSRF control on the application's state-changing routes (the plan chooses origin check or double-submit token).
5. Correct the stale lines of `apps/operations/README.md` (lines 21 to 22) and record the binding for each staff host in the edge baseline once OD-W8-13 is done.
6. At the lead's cue, the owner binds the hostnames, the Cloudflare Access policies and the allow-lists (OD-W8-13); then the live proof (AC-14) is recorded for both applications.

## Business Rules / Invariants

- Rule R-1 stands until this row is merged, the AC-14 live proof is recorded for both hosts and both hosts are behind Cloudflare Access with origin lock (ADR-0015).
- No session material appears in a log, URL, analytics event or error message, including each application server's logs and health route.
- The five clients and three backend deployables stay five and three.

## Policy Decisions

None. The session age limit, the factor rules and the recent-sign-in window are ADR-0014's; this row changes none of them.

## Authorization

Server-side, unchanged: every staff route authorizes with the staff factor and session rules and, for power actions, a sign-in within 15 minutes (ADR-0014). The backend-for-frontend carries the credential; it grants nothing.

## API Contracts

No new API route. Each application's server route layer is internal to that application.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- The strict nonce CSP and `frame-ancestors 'none'` of FIX-OPSW-001 stay; no third-party script on either origin.
- Streaming and upload paths keep working (signed media links are fetched by the browser from the storage origin; the plan states what, if anything, must be proxied).
- Reviewed at tier HIGH; `/security-review` before the pull request is marked ready.

## Acceptance Criteria

- [x] AC-11 (from FIX-SEC-004): in both applications the browser holds an HttpOnly first-party cookie and no script-readable provider session; the API receives `Authorization: Bearer` from the server only; a browser test proves the provider cookies are not readable by `document.cookie` after sign-in.
  Evidence: `apps/operations/e2e/specs/session-transport.spec.ts` and `apps/management/e2e/specs/session-transport.spec.ts`, "AC-11", passed in CI run 52978685468 on `main` at `a69a60279` (jobs `browser (4)` and `browser (3)`); `docs/implementation/FIX-SEC-005-plan.md`, sections 5 and 12.4. The identity provider is a stand-in in these tests; the real one is AC-14, which is open.
- [x] AC-12 (from FIX-SEC-004): each application's state-changing routes carry the CSRF control, and the cookie is removed at sign-out and on a refusal for age.
  Evidence: the same two files, the tests named "AC-12" (a foreign or missing origin, sign-out, the refusal for age), the same run and jobs.
- [x] The written Constitution and Initial Deployment Specification check is in the plan with its result (no new deployable, or the owner asked).
  Evidence: `docs/implementation/FIX-SEC-005-plan.md`, section 2. Result: no new deployable is needed for either application, and the owner is not asked for one.
- [ ] AC-14 (from FIX-SEC-004, extended): live proof against the real identity provider project for both applications (sign-in, enrolment, challenge, a refusal for a session older than the limit, and the HttpOnly session), recorded once the owner's variables, the Part 2 setting and the OD-W8-13 actions exist; until then the record says live was not verified and R-1 stands.

## Tests

Set by the plan, following the FIX-SEC-004 test list (the cookie and CSRF helpers; Playwright over `next start` for both applications with a real-shaped provider and API stub). Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Changing ADR-0014's factor, session-age or recent-sign-in rules, or whether a passkey counts as two factors.
- Choosing a hostname or an Access policy value (OD-W8-13: owner actions).
- A new deployable (would need an ADR and the owner).

## Hand-offs Carried In

- FIX-SEC-004 Part 4, AC-11, AC-12, AC-14 and AC-13's provision for the move (`docs/requirements/wave-2/FIX-SEC-004.md`).
- Outline H-1 (case review behind rule R-1) and G-2 (rule R-1 held open by a row marked DONE).

## Open Decisions

OD-W8-13 (owner actions), OD-W8-28 (adopted A).

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-SEC-004 record: plan recorded with its Constitution check, independent review at tier HIGH, `/security-review` before ready, CI on the exact head, contracts, manifests and docs updated, completion record with the AC-14 live proof or the statement that it is not yet verified. DONE only by the reconciliation after merge to `main`; rule R-1 is lifted only when AC-14 is recorded and both hosts are behind Cloudflare Access.
