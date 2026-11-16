# FIX-TECH-003 - Implementation Record

**Requirement:** `docs/requirements/wave-4/FIX-TECH-003.md` (job-offer accept/decline; Wave 4, sequence 07, P0; client `apps/technician`; dependencies FIX-FUL-002, FIX-FUL-004, FIX-TECH-002 DONE). Review tier **STANDARD** (presentation; no server surface added).
**Branch:** `req/FIX-TECH-003-accept-decline`, worktree `/Users/nawaz/projects/fixora-tech003`.

## 1. Phase 1 plan

### 1.1 Understanding

TECH-002 shows the inbox and acts on nothing. This requirement adds the offer detail screen `/offers/[offerId]` and the two writes the server already owns: `acceptJobOffer` (acceptance and assignment in one transaction; a retry by the same technician returns the prior result) and `declineJobOffer`. The client displays the server's answer and decides nothing: the server's atomic acceptance is the only truth.

### 1.2 Operations used (no new route, no migration, no contract change)

| Operation (existing) | Use                                                                                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `getJobOffer`        | the detail, and the reconciliation read after a conflict or a reload                                                                           |
| `acceptJobOffer`     | accept, `Idempotency-Key` header, body `{}` (`DispatchCommandRequest` has no property)                                                         |
| `declineJobOffer`    | decline, same shape                                                                                                                            |
| `getAssignment`      | only when the offer reads `ACCEPTED` and no accept result is in hand (a reload with no stored intent): the assignment as the server reveals it |

The inbox (TECH-002) gains one link per **open** row to the detail; its own file still names neither write.

### 1.3 Decisions (product mechanics, adopted under the owner's 2026-11-03 rule; none is a founder, legal or commercial value)

- **D1 OD-W4-02 (decided, round 12): one technician at a time, 2 h expiry, 3 candidates.** The client holds none of these numbers. It shows the server's `expires_at` (as TECH-002 D2) and the server's refusal codes (`FULFILLMENT_OFFER_EXPIRED`, `FULFILLMENT_OFFER_ALREADY_ACCEPTED`). Under option A a technician normally has a single open offer per request; the race the e2e proves (two contexts, one request, two open offers) is the schema's permitted shape (FIX-FUL-001 D-7) and the case invariant 3 protects.
- **D2 Decline reasons: none exist, so none are offered.** The brief and the requirement expect a closed reason list "from the server". The contract's `DispatchCommandRequest` has no property, `TechnicianOfferResponse` carries no list, and FIX-FUL-001 D-7 records "No decline reason (OD-W4-10)". Fail closed: Decline sends an empty body, the screen renders no reason picker and **no free-text field** (no server source). The screen asks one confirmation ("Decline this offer?") because a decline is final for the offer. If the founder later decides a list, it needs a contract and domain change first; hand-off H-1. The unit test pins `declineBody()` to `{}` and the DOM test pins "no textarea, no text input".
- **D3 OD-W4-09 (open) fails closed: the detail shows only what the server's offer answer carries.** The detail view model is the TECH-002 `OfferView` allowlist (id, state, expiry, trade, postal code, windows) plus the request id, **held for one call only (`getAssignment`) and never rendered**. No street, name, phone, coordinate, price, distance or earnings. The assignment view is a second strict allowlist over `TechnicianAssignmentResponse` (assigned-at, trade, postal code, windows; the ids are never rendered). It says plainly that no customer name, address or contact is shown because the server has not released them to technicians. Hostile extra fields in a mocked answer are proven absent from the DOM.
- **D4 OD-W4-10 (open) fails closed: no cancel, no reschedule, no counter-offer.** None is built (the source scan pins the operation list). Scheduling the arrival window belongs to FIX-TECH-004; the assignment view says "Scheduling comes next and is not in this app yet" only as a statement that this screen offers no action, with no invented timing.
- **D5 Server-confirmed state is the only truth.** The screen is a function of `Detail` (below). "Accepted" renders only from a 200 of `acceptJobOffer` (or a replay of it) or a `getJobOffer` that reads `ACCEPTED`. While a request is out the screen says "Sending your acceptance. It is not confirmed yet." and offers no navigation that implies success. After a lost response it says "We could not confirm your acceptance. It is not final." with a "Check with Fixora" action that reuses the same key.
- **D6 Idempotency-key lifecycle (the reload story).**
  1. A tap on Accept or Decline reads the stored intent for `(offerId)`; if one exists its key is reused, otherwise a key (and correlation id) is created **and written to `localStorage` before the request is sent**.
  2. The send runs through `runCommand` with that intent: a timeout, a network failure, `IDEMPOTENCY_REQUEST_IN_PROGRESS`, a 429 or a 503 retry with the **same key** (3 attempts, the shared runner).
  3. A confirmed answer (200, replayed or not) or a **definitive** refusal (conflict, forbidden, not found, validation, key reused) **removes** the intent. A transient exhaustion keeps it (the state is "not confirmed").
  4. On load of the detail the stored intent is **reconciled** against `getJobOffer` (pure function `reconcile`): an intent with the offer `OFFERED` or (accept) `ACCEPTED` is resent with the stored key, which returns the prior result when the first request had committed (the server guarantees one assignment) and runs it once when it had not; a decline intent with the offer `DECLINED` is confirmed and removed; an intent with the offer `EXPIRED`, `WITHDRAWN` or any other state is removed and the server's state is shown. A second tab or a double tap finds the same stored intent and so the same key.
  5. The store holds the offer id, the action, the key and the creation time: no name, address or token. Entries older than 30 days (the idempotency retention of FD-14 statement 8, after which the server forgets the key) are dropped on read. The store is local and non-authoritative (Client Experience Standard sections 14 and 20); when storage is unavailable (private window, blocked) the screen works from memory and loses only the reload story, and the server state still wins on load. A different action is not started while an intent for the offer is unresolved.
  6. Double tap. The button is removed while a request is in flight and a ref guard makes a second synchronous click a no-op; this client-side protection is **unverified UI polish** (the app has no DOM test library by design, TECH-002 D15, and the Playwright double click cannot reach the guard). The **proven** protection is server-side idempotency: the e2e shows one assignment for a double tap regardless of what the client does. A new tap after a definitive refusal gets a new key. Intents are keyed by offer, not by user (known limitation: on a shared device a stale entry for another person's offer waits for the 30-day drop; that person's request is refused by the server and is never resent).
- **D7 Outcomes and their words (server codes, never message text).**

  | Server answer to Accept                                                                                  | State shown                                                                                                                                                                                          |
  | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | 200                                                                                                      | `accepted` with the assignment from the answer                                                                                                                                                       |
  | `FULFILLMENT_OFFER_EXPIRED`                                                                              | `expired`                                                                                                                                                                                            |
  | `FULFILLMENT_OFFER_ALREADY_ACCEPTED`                                                                     | `lost`: another technician accepted first                                                                                                                                                            |
  | any other 409 (`VERSION_CONFLICT`, `FULFILLMENT_WRITE_CONFLICT`, `FULFILLMENT_INVALID_STATE_TRANSITION`) | the offer is read again; its server state decides: `WITHDRAWN` -> `withdrawn` (no winner claimed), `EXPIRED` -> `expired`, `ACCEPTED` -> `accepted` with the assignment (same path as load), `DECLINED`/other -> `closed`, still `OFFERED` -> `conflict` ("this changed; try again") |
  | `FULFILLMENT_NOT_ELIGIBLE`, `FULFILLMENT_ELIGIBILITY_STALE`, `FULFILLMENT_ELIGIBILITY_UNDETERMINED`      | `refused`: "Fixora could not confirm you for this job. Nothing was accepted." with the support reference                                                                                             |
  | 403                                                                                                      | `forbidden`                                                                                                                                                                                          |
  | timeout, offline, unavailable after the retries                                                          | `unconfirmed` (intent kept)                                                                                                                                                                          |
  | anything else                                                                                            | the shared state view with the support reference                                                                                                                                                     |

  Every closed state (`lost`, `expired`, `closed`, `refused`) has a "Back to job offers" link; none is merged into another: a conflict is a conflict. Decline answers: 200 -> `declined`; the same table otherwise (`expired`/`closed` after a read).

  `lost` renders only on the server code `FULFILLMENT_OFFER_ALREADY_ACCEPTED`. An offer read as `WITHDRAWN` (on load or after a re-read) is `withdrawn`, with neutral copy, because the server withdraws offers for several reasons (sibling accepted, request cancelled, admission withdrawn) and exposes none. Reconcile may conservatively show "not final" for a moment after a load read of `ACCEPTED` (a resend that returns no answer); that is honest, as it states only what the client could not confirm.

- **D8 Open-offer rendering.** The detail polls nothing: it reads on load and after every action. The device clock may move an open offer to "Expired" for display (TECH-002 D2) and disables the actions then, but the server still decides: an accept sent at the edge is answered by the server.
- **D9 Offline.** Accept and decline are not offline-queued (Client Experience Standard section 12: offline mutations are allowlisted by operation type; these are not). A request with no connection is `unconfirmed` and the intent waits for the person.
- **D10 Reporting.** New funnel events `job_offer_opened`, `job_offer_accept_confirmed`, `job_offer_decline_confirmed` (names only, no ids); failures use the existing `load_failed`/error report.
- **D11 Accessibility.** One `h1` (the page's); state by text; one live region (`role="status"`) is mounted from the first render and only its text changes, so each state is announced; when the action buttons unmount, focus moves to the pending, unconfirmed, result or decline-confirmation region (`tabIndex=-1`); buttons 44 px, labelled by text; the decline confirmation is an in-page region, not a modal; axe on the main states.
- **D12 Route.** `/offers/[offerId]` (Next dynamic route, `useParams`), protected.

### 1.4 States

`loading` -> `ready` (open) -> `sending` (accept or decline in flight) -> `accepted` | `declined` | `lost` | `expired` | `closed` | `refused` | `conflict` | `unconfirmed` | `forbidden` | error. `ready` with a confirmation sub-step for decline. `unconfirmed` -> `sending` ("Check with Fixora").

### 1.5 Files expected to change

`apps/technician/src/{lib/offer-actions.ts(+test), lib/pending-intents.ts(+test), lib/routes.ts, lib/reporting.ts(+test), lib/source-scan.test.ts, components/job-offer-detail.tsx(+test), components/job-offers.tsx, app/offers/[offerId]/page.tsx, app/globals.css}`, `tests/e2e/src/specs/tech-003-accept-decline.spec.ts`, e2e harness additions (`tests/e2e/src/harness/fulfillment-fixtures.ts`, `index.ts`), `apps/api/src/test-support/e2e-server.ts` (composition and control endpoints only), this record and the requirement status line. No change to `apps/api` routes, `packages/*`, `contracts/*`, any domain, any migration or manifest.

### 1.6 E2E composition (TECH-002 hand-off F-1)

The E2E API replaces `stubFulfillmentRoutes()` with the REAL Fulfillment application, composed exactly as `bootstrap.ts` does (real policy adapter over the Trust & Risk facade, real candidate-pool adapter over the Supply facade and the Trust & Risk readers, the Diagnosis and Home Intelligence port adapters), plus the Fulfillment policy definitions in the declared set. New loopback control endpoints (test-only, like `/supply/fixture-policy`): `POST /fulfillment/policy` authors and activates the fixture eligibility-freshness version through Trust & Risk's own commands (a fixture value, not a founder value: the decided 5 minutes of OD-W4-14 is the shape, the e2e uses it), and `POST /fulfillment/offers` seeds the **inputs the domain does not own a route for yet** (a service request, the technician rows, their eligibility facts and one open offer each) by direct SQL in the e2e database, the same seeding the Part B integration suite performs. Everything under test (read, accept, decline, idempotency, the race, the assignment) then runs through the real routes, authorizer and PostgreSQL. If the wiring needs behaviour rather than composition it stops and is recorded as a hand-off.

### 1.7 Tests and the acceptance criteria

| Criterion                                                 | Test                                                                                                                                                                                                                                                              |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accept, decline, lost-race and expired states render      | unit `offer-actions.test.ts` (`outcomeOfAccept`/`outcomeOfDecline` table, reconcile, view-model allowlists, reason handling); component `job-offer-detail.test.tsx` (each state's markup, no free text, no address); mocked e2e (each state, hostile fields, axe) |
| A double-tap and a retry create one assignment (real API) | real e2e: two synchronous clicks send one request; a dropped response then "Check with Fixora" returns the prior result; the `fulfillment.assignments` row count for the request is 1                                                                             |
| Pending state survives a reload and reconciles            | unit `pending-intents.test.ts` (persist, reuse, expiry, unavailable storage) and `reconcile` table; real e2e: the response is dropped, the page is reloaded, the stored key is resent, the prior result shows, one assignment                                     |
| Two browsers accept the same offer; one wins              | real e2e: two contexts (two technicians, one request) race; exactly one `accepted`, the other `lost`; one assignment row; the loser's offer reads `WITHDRAWN`                                                                                                     |

Each key rule is broken by hand once and the named test must fail (section 3).

## 2. Hand-offs

- **H-1 decline reasons:** no closed list exists on the server (contract, DTO, domain). Decline sends no reason. A founder decision plus a contract and domain change is needed first; the requirement's "closed reason list the server provides" is satisfied vacuously and this record says so. **Decided 2026-11-16 (founder round 17): declines stay reason-free for the pilot; revisited when matching quality needs the data.**
- **H-2 OD-W4-09 and OD-W4-10** stay open and fail closed (no customer fields, no cancel or reschedule).
- **H-3** The fixture eligibility-freshness version and the SQL-seeded supply facts exist only in the E2E composition; the real world's seeding is FIX-VS-004.

## 2a. Fix round (STANDARD review: FIX ROUND REQUIRED)

| Finding | What changed |
| --- | --- |
| M1 withdrawn shown as a lost race | `lost` only on `FULFILLMENT_OFFER_ALREADY_ACCEPTED`; `WITHDRAWN` (load or re-read) is a new `withdrawn` state ("Withdrawn. Fixora took this offer back — another technician may have accepted, or the request was closed. You were not assigned."); mocked e2e pins withdrawn, race e2e accepts the two specific states (`lost` or `withdrawn`) by path, never a catch-all; reload of the loser asserts `withdrawn` |
| m1 spec ordering by luck | technician Playwright project `dependencies: ['chromium']` |
| m2 double-tap guard untested | reworded (D6.6): unverified polish; server idempotency is the proof; no jsdom harness added |
| m3 vacuous retry assertion | idempotency keys captured on `request` events (first and retry), asserted equal and at least two; replayed header and one assignment kept |
| m4 reconcile shows "not final" after ACCEPTED read | no code change; noted in D7 |
| m5 409 re-read ACCEPTED shown as closed | `settleAcceptedRead` is the one path for load and re-read; unit tests and a mocked e2e |
| m6 eligibility copy | `refused` carries a cause; undetermined/stale read "could not be confirmed right now" with the support reference |
| m7 accessibility | persistent live region with swapped text; focus moves to the status, pending or confirmation region; axe still run |
| m8 store hardening | read-merge-write on begin, memory fallback aged like storage, keyed-by-offer limitation noted (D6.6); unit tests |
| m9 flaky real expiry | no fixed sleep: waits (polling) until a bound past the server instant; a slow load ends in the fail-safe "not open" notice |
| m10 prototype keys | `closedCopy` uses `Object.hasOwn` with the fallback; hostile state unit tests |

## 3. Implementation record

### 3.1 What was built

`/offers/[offerId]` (protected): `lib/offer-actions.ts` (view-model allowlists, the two sends through the shared `runCommand`, outcome mapping by server code, `reconcile`), `lib/pending-intents.ts` (the persisted in-flight intent), `components/job-offer-detail.tsx` (the states of D4/D7), an "Open this offer" link on open inbox rows, three funnel events. E2E composition: the REAL Fulfillment application and routes replace the stub (`apps/api/src/test-support/e2e-server.ts`: composition exactly as the bootstrap's, the Fulfillment policy definitions in the declared set, `decidedValuesPolicies` on the Trust & Risk facade; no behaviour change) plus three loopback control endpoints (`/fulfillment/policy`, `/fulfillment/offers`, `/fulfillment/rows`; `e2e-fulfillment.ts` seeds the inputs no route creates yet).

### 3.2 Tests

- Unit (apps/technician): 126 passed + 1 todo in 14 files (new: `offer-actions.test.ts`, `pending-intents.test.ts`, `job-offer-detail.test.tsx`, source-scan, reporting).
- E2E `tech-003-accept-decline.spec.ts`: 11 mocked-origin tests (states, hostile fields, wire shape, axe) and 8 real-composition tests (double tap, lost response retry, reload with an uncommitted request, reload with a committed request, two-browser race, real decline, real expiry, foreign offer), axe on the main states.

### 3.3 Break-by-hand (each restored from a copy)

| Rule broken                               | How                                 | Test that failed                                                          |
| ----------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------- |
| One key across retries                    | the runner is not handed the intent | `offer-actions.test.ts` "retried with the SAME key"                       |
| The key is persisted before the send      | the store write removed             | `pending-intents.test.ts` "writes the key BEFORE" and "survives a reload" |
| A conflict is read again, never guessed   | a generic conflict mapped to `lost` | `offer-actions.test.ts` "any other conflict is read again"                |
| A stored intent is resent against OFFERED | `reconcile` returns `clear`         | `offer-actions.test.ts` reconcile table                                   |
| Strict allowlist                          | `...offer` spread in `toDetail`     | `offer-actions.test.ts` "copies exactly the allowlisted fields"           |
| Only "no answer" keeps the key            | `resolvesIntent` always true        | `offer-actions.test.ts` "NOT final and keeps the key"                     |

The double-tap guard (button removed while sending plus a ref guard) is belt and braces: removing only the ref guard does not fail the e2e because the button is gone after the first click; the one-request assertion pins the combination.

### 3.4 Not done

Decline reasons (H-1), customer fields (OD-W4-09), cancel and reschedule (OD-W4-10), scheduling (FIX-TECH-004).
