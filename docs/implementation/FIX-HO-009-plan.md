# FIX-HO-009 - Implementation Record

**Requirement:** `docs/requirements/wave-4/FIX-HO-009.md` (Assignment and appointment tracking; Wave 4, sequence 10 of 14, P1; client Homeowner). Review tier **STANDARD** (presentation). Client only: no server change, no migration, no contract change, no new dependency.
**Branch:** `req/FIX-HO-009-assignment-tracking`, worktree `/Users/nawaz/projects/fixora-ho009`, from `origin/main` `760736b1` (FIX-HO-008 merged).
**Not for release:** every word written here is plain chrome (state names and what is and is not yet true). There is no price, payment, ETA, position or promise of a person or time. The window and every listed choice are the server's data, shown as it arrived.

## Decisions in force

| OD       | Status                           | How this lane uses it                                                                                                                                                                                                                                                                    |
| -------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OD-W4-04 | **Decided** (round 12, option A) | Arrival windows of 2 hours, two reschedules per side then a person. The client holds none of these numbers: the window is the server's, the replacement windows are listed by the server, and a used-up allowance arrives as `FULFILLMENT_RESCHEDULE_LIMIT` and is shown, never counted. |
| OD-W4-09 | **Open** (fails closed)          | What the homeowner sees of the technician. The technician allowlist is EMPTY (`lib/tracking/technician.ts`): no field is shown whatever the server sends. Deciding the OD adds one table row per field and nothing else.                                                                 |
| OD-W4-10 | **Open** (fails closed)          | Cancellation. No cancel control exists unless the server's answer lists reason codes; the reason labels are a copy table over the provisional closed list, an unlisted code reads "Another reason"; no consequence, fee or penalty is mentioned.                                         |

## 1. Check of the requirement against the contract (what is, and is not, there)

| Requirement says                                  | Contract today                                                                                                                                                                    | Decision                                                                                                                                                                                                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GetAssignment` shows the technician              | `getAssignment` is a **technician** operation (`/technician/service-requests/{id}/assignment`, permission `technician.appointment.read`). No homeowner read returns a technician. | The homeowner client does not call it. Technician card = empty allowlist (above). **Hand-off H-2.**                                                                                                                                         |
| Show the appointment window                       | `getAppointment` needs an appointment id; `ServiceRequestResponse` (id, state, state_changed_at, trade_code, postal_code, version) carries none and no homeowner list exists.     | The id travels in the address: `/diagnose/request?request=<uuid>&appointment=<uuid>`. Without it the request state shows and no appointment is asked for. A malformed id is ignored. **Hand-off H-1.**                                      |
| Reschedule and cancel "only as the server allows" | `AppointmentResponse` carries no allowance. The reschedule body needs a window, the cancel body a reason code; the client may not invent either.                                  | PROVISIONAL `allowed_actions` on the appointment answer, read as `unknown` (the `booking_offer` pattern of FIX-HO-008 H-1): `{ reschedule: { windows: [...] }, cancel: { reason_codes: [...] } }`. Absent or malformed: no action. **H-3.** |
| Replacement appointment                           | `rescheduleAppointmentAsHomeowner` returns "the replacement appointment" (`AppointmentCommandResponse`), possibly with its own id.                                                | Only the answer's id is used, to read the appointment again; the address moves to it. What is shown is always the server read.                                                                                                              |

## 2. Information architecture

One screen grows: `/diagnose/request` (moved from `components/booking` to `components/tracking`, same route and test ids). It shows the request progress card (as before) and, for an ASSIGNED or SCHEDULED request with a valid `appointment` id, the appointment panel below it. No new route, no edit of the shared routes file (`lib/tracking/href.ts` builds the address).

## 3. Progress states (request)

| Server state                      | Outcome                    | Words                                                              |
| --------------------------------- | -------------------------- | ------------------------------------------------------------------ |
| CREATED, MATCHING, OFFERING       | matching                   | Looking for a technician (polled)                                  |
| MANUAL_DISPATCH                   | manual                     | A person is looking at your request (honest manual dispatch; polled, it becomes assigned) |
| ASSIGNED                          | assigned                   | A technician is assigned; when the server says there is no current visit (an explicit `null`): no visit time is set for this request yet, and a link to the calendar |
| SCHEDULED                         | scheduled                  | Your appointment is scheduled                                      |
| UNFULFILLED / CANCELLED / unknown | none / cancelled / neutral | as FIX-HO-008                                                      |

Matching, manual, assigned and scheduled are polled at the HO-008 cadence (`POLL.ceilingMs`, visible tab only, re-armed); the others are terminal for the client. Realtime is FIX-API-006's and is not used.

## 4. Appointment states and the allowlist

`readAppointment(raw, requestId)` copies `id`, `state`, the window and the allowance only; an appointment whose `service_request_id` is not the request on screen is neutral. State table (total, `Object.hasOwn`): UNSCHEDULED, SCHEDULED/CONFIRMED (scheduled), EN_ROUTE/ARRIVED (under way, words only; progress is FIX-HO-010), RESCHEDULED (replaced), CANCELLED, NO_SHOW (closed), anything else neutral. Actions exist only for `scheduled`, and then only as listed.

## 5. Reschedule and cancel: intent lifecycle

- Choose from the server's list; submit; one call at a time (guard); the button stays focusable (`aria-disabled`).
- One `Idempotency-Key` per attempt, kept in the intent book across retries of the same appointment and choice; a changed choice gets a new key; reschedule and cancel are separate steps.
- Pending until the server answers: the old window stays, the polite status says "Sending your change. Please wait." and nothing says "confirmed". Success: "Fixora confirmed ..." and a re-read (reschedule moves the address to the returned id).
- A definitive refusal (4xx other than 408, 425, 429) resolves the intent (`settleIntent`, as HO-008), so a repeat is a new submission with a new key; a transient failure keeps the key and shows the shared state.
- Refusals are read by code: RESCHEDULE_LIMIT, APPOINTMENT_OVERLAP / WINDOW_INVALID, INVALID_STATE_TRANSITION / PRECONDITION_NOT_MET, policy unavailable; any other definitive refusal reads generically. Each sentence says what the code proves and "Nothing was changed."; message text is never read.
- Cancel has a confirm step (reason, then "Confirm cancellation", with "Keep the appointment").

## 6. Accessibility

Heading focus on every mode change and on a refusal (`useStepFocus`); polite status region present before any change so it is announced; radio groups in fieldsets with legends; axe on every main state in e2e.

## 7. Tests (and break-by-hand)

| Rule                                                  | Named test                                                                                                       | Break by hand                           |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Unknown state is neutral; inherited names too         | `appointment-view.test.ts` state table; `request-view.test.ts`                                                   | remove the `Object.hasOwn` guard        |
| Actions only when listed and only for a scheduled one | `appointment-view.test.ts` allowance; `tracking-views.test.tsx` panel; e2e "hidden unless the server lists them" | read the allowance for every state      |
| One bad item drops the whole list                     | `appointment-view.test.ts` "one malformed item"                                                                  | keep valid items                        |
| Technician fields only from the table; table empty    | `technician.test.ts`; e2e hostile fields                                                                         | copy a field not in the table           |
| Another request's appointment is never shown          | `appointment-view.test.ts`; e2e "another request"                                                                | drop the `service_request_id` check     |
| Key kept on transient, resolved on definitive/success | `intent-lifecycle.test.ts`; e2e 503 retry; e2e refusal new key                                                   | `book.record` instead of `settleIntent` |
| Pending until confirmed                               | e2e "pending until the server answers"; `tracking-views.test.tsx` status                                         | show "confirmed" while sending          |
| Refusals by code, neutral                             | `action-refusal.test.ts`; e2e refusal                                                                            | read `failure.message`                  |
| No price, ETA, position, storage, spread              | `lib/tracking/source-scan.test.ts`; e2e price scan                                                               | add the word "fee" to any string        |
| Reload matches the server                             | e2e state loop, reschedule and cancel reloads                                                                    | cache the answer in state across keys   |

## 8. Hand-offs

- **H-1.** The server (Fulfillment read side) should expose the appointment id of a request to its homeowner, for example `appointment_id` on `ServiceRequestResponse` or a homeowner `GET /service-requests/{id}/appointment`. Until then the id must come in the address. The server should also expose the request's CURRENT appointment id, so that a client holding an old id can follow a replacement made by the other side or another device (a replaced appointment's screen cannot name its successor).
- **H-2.** OD-W4-09 decided, then a homeowner-visible technician projection (the allowlist rows are added in `lib/tracking/technician.ts`).
- **H-3.** `allowed_actions` on `AppointmentResponse`, or a contract shape that carries the same, in the Fulfillment API lane. The client enforces exactly these rules (`lib/tracking/appointment-view.ts`); a server author must meet all of them:
  - Shape: `allowed_actions: { reschedule: { windows: [{ starts_at, ends_at }, ...] }, cancel: { reason_codes: [ "CODE", ... ] } }`.
  - A window item has `starts_at` and `ends_at`, each a string of at most 40 characters that `Date.parse` accepts, and `ends_at` is strictly after `starts_at`.
  - A reason code matches `/^[A-Z0-9_]{1,64}$/`.
  - Each list has at most 50 items (HO-008's `booking_offer` cap is 200; the client's own cap is recorded here, a deliberate difference). More than 50 drops the list.
  - Duplicates are rejected, as in HO-008: a repeated window (same start and end) or a repeated reason code drops that list.
  - One malformed item drops THAT list only; the reschedule and cancel lists are independent of each other.
  - An empty list means that action is not offered; so does an absent, null or non-object value.
  - Extra fields anywhere are ignored, never refused, and never shown.
  - The allowance is read only when the appointment state is SCHEDULED or CONFIRMED; for every other state it is ignored whatever it lists.
  - The appointment's `service_request_id` must equal the request on screen, or the whole appointment is not shown.

## 9. Fix round (STANDARD review: accept with minors)

| Finding | What changed |
| ------- | ------------ |
| m1 | `readList` now rejects duplicate windows and duplicate codes (the list is dropped); the 50-item cap is kept and recorded; H-3 expanded to the complete rule list above; unit tests for extra fields, duplicates in each list and the cap. |
| m2 | The replaced copy no longer says "Reload": "A new time was set for it. The request screen shows the current state."; H-1 now asks for the request's current appointment id. |
| m3 | `lib/tracking/after-action.ts`: after a confirmed reschedule or cancel the request is read again (the panel gets `onChanged`), so the request card never sits beside a contradicting appointment card. Unit test. |
| m4 | `changes()` is true for `manual` (the state that becomes assigned); section 3 and the `changes()` test updated. |
| m5 | The panel takes `focusOnMount` after "Back to your appointment" (heading focus); pure `takesFocus` test and an e2e focus assertion. No DOM library exists for component tests (D15), so the focus effect itself is proved in e2e. |
| m6 | `afterReschedule` follows the replacement id only when it is a UUID and differs from the current one; otherwise it retries the current appointment in place. Unit test. |
| m7 | Neutral appointment text is "We could not show this appointment." (no retry exists, so no "try again"). |
| m8 | `apps/homeowner/README.md` updated: assigned and scheduled are tracked states; the `booking_outcome_viewed` values match the code. |
| m9 | (a) EN_ROUTE and ARRIVED read "Your technician is on the way or has arrived." (b) the tracking source scan bans `cancelServiceRequest`. (c) the reschedule-limit refusal shows the support reference and a support link. *(Superseded by FIX-HO-010: the `underway` outcome was split into `enroute` and `arrived`, each with its own copy.)* |
