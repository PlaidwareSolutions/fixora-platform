# FIX-TECH-004 - Implementation Record

**Requirement:** `docs/requirements/wave-4/FIX-TECH-004.md`. **Lane:** technician client only. No server change, no migration, no contract change.

## 1. Phase 1 plan

### 1.1 Understanding

A technician sees their upcoming appointments (a polled schedule), one appointment's detail, may reschedule or cancel when the server allows it, and sets their own availability (OD-W4-11, decided round 12). The client displays what the server states and holds no policy: no lead time, no overlap rule, no reschedule allowance, no "after assignment" rule.

### 1.2 What the contract carries (read, not assumed)

| Fact | Source | Consequence |
| --- | --- | --- |
| `AppointmentResponse` = `id, service_request_id, state, window_starts_at, window_ends_at, version`. "No technician, address or position." | openapi `AppointmentResponse` | Address and contact are not in any appointment response today. Area comes from the one server read that carries it, `getAssignment` (`postal_code`), as TECH-003 does. |
| No time zone on any appointment, offer or availability response. `time_zone` exists only on the homeowner-side property geography. | openapi (grep) | A1: every instant renders in **UTC with an explicit "UTC" label**, and every time the technician types is read as UTC and labelled so. Never a guessed market zone. Hand-off H1. |
| No "allowed actions" field. | openapi | A2: see D3. |
| `getAppointment` needs `service-request.read` (a homeowner-side key); the technician list needs `technician.appointment.read`. | openapi descriptions | D2: detail reads `getAppointment`; a 403 falls back to the technician's own list and picks the row by id; absent there is "not available to you". |
| Reschedule body = `{starts_at, ends_at}` (length must equal the decided arrival window, a server rule); cancel body = `{reason_code}` from a provisional closed list (OD-W4-10). | openapi + Fulfillment source | The client sends what the person typed; the server validates length, lead time, overlap and the reason list. |
| `setTechnicianAvailability` replaces the whole list at `expected_version`, answers a `TechnicianResponse` (no windows). | openapi | Save sends the complete list; the screen re-reads `getTechnicianAvailability` to show what the server holds. |

### 1.3 Operations used (all existing)

`listMyAppointments`, `getAppointment` (reads); `getAssignment` (area, detail only); `rescheduleAppointmentAsTechnician`, `cancelAppointmentAsTechnician`, `setTechnicianAvailability` (writes); `getTechnicianAvailability` (read); the TECH-001 self reads for the technician id.

### 1.4 Decisions

| # | Decision | Basis |
| --- | --- | --- |
| D1 | Routes `/schedule`, `/schedule/[appointmentId]`, `/availability`; header links Schedule and Availability. Schedule polls with the TECH-002 poller (30 s, visible-only, manual Refresh, "Last updated", visible refresh-failed notice, a good answer stays under a failed poll). | TECH-002 D1 |
| D2 | Detail: `getAppointment`; on `forbidden` fall back to the list. The view model is a strict allowlist (`toView`): id, state, window start and end, version, the held request id (one `getAssignment` call, never rendered), the optional server-carried sections of D3 and D4. | OD-W4-04, A-5 |
| D3 | **Reschedule and cancel render only when the response carries a server allowance** (`allowed_actions`, an array of exactly the strings `RESCHEDULE` and `CANCEL`; anything else is dropped). The contract carries no such field, so today **no action renders** (fail closed, OD-W4-10 open). The wire name is provisional: when the contract gains an allowance, the allowlist follows it (hand-off H2). The client never infers an action from the appointment state. | OD-W4-10 fails closed; spec "server decisions displayed" |
| D4 | **Address and contact render only when the response carries them**, read from an optional `customer_disclosure` object, each of `address`, `contact_name`, `contact_phone` taken only if an own string (trimmed, non-empty, at most 300 characters) and shown as plain text. The contract carries none today, so none renders (OD-W4-09 open). The wire name is provisional (H2). The client has no "after assignment" rule: presence in the response is the whole signal. Every other key (hostile or not) is ignored. | OD-W4-09 fails closed |
| D5 | State words: `STATE_COPY` over the eight Fulfillment appointment states, read with `Object.hasOwn`; any other word (including `__proto__`) reads "Fixora reports a status this app does not recognise." The state is the server's; the screen never says why. | TECH-002 m10 |
| D6 | Intents for reschedule, cancel and availability share one generic store (`action-intents.ts`): `Idempotency-Key`, correlation id, action, subject id and the **exact request payload**, written before the send and resent unchanged (same key and same body is what the server replays). A different action or a different payload while one is unresolved is refused locally ("blocked"). Only a definitive answer resolves the key ("no answer" and an unreadable answer keep it; fix round m4). 30-day drop (FD-14). Storage guarded; memory fallback. | TECH-003 D6 |
| D7 | A stored intent found on load is **never resent automatically**: the screen shows "not confirmed" with a "Check with Fixora" button that resends the stored key and body (an old, forgotten edit must not fire by itself). Differs from TECH-003 on purpose; recorded. | safety |
| D8 | Settled states by code only: `FULFILLMENT_RESCHEDULE_LIMIT` (allowance used), `FULFILLMENT_APPOINTMENT_OVERLAP` (overlap with another of yours), `FULFILLMENT_APPOINTMENT_WINDOW_INVALID` ("the server did not accept that window", no reason claimed), `FULFILLMENT_INVALID_STATE_TRANSITION` or any conflict (re-read, show the server's state, no reason), forbidden/not found (neutral), validation (neutral), no answer (unconfirmed, key kept), otherwise the shared failure view with the support reference. Success shows the appointment the server returned. | TECH-003 D3 |
| D9 | Cancel reasons offered: `SCHEDULING_CONFLICT`, `OTHER` (the subset of the server's provisional list that reads sensibly from a technician; the server may refuse any code). Hand-off H3. | OD-W4-10 |
| D10 | Availability editor: the person edits a list of windows (start, end, entered as UTC), Save sends the complete list at the read `version`. Structural checks only (both instants parse, end after start, at most 200): no lead time, no minimum length, no overlap policy on the client. Pending until confirmed; on success the server's own windows are re-read and shown; `VERSION_CONFLICT` shows "changed elsewhere, not saved" and loads the server's list; a refusal reads neutrally. The screen says plainly: availability is your intent to work, it assigns no job and creates no appointment. | OD-W4-11, Supply invariant 5 |
| D11 | Accessibility: a mounted polite live region whose text changes; focus moves to the new state when buttons are replaced; axe on main states; labelled inputs; `time` elements with the UTC instant. | Client Standard |
| D12 | No new storage beyond the generic intent store; source scans extended (operations list, storage whitelist, no console, no free text except the typed datetime fields, no address-like name outside the allowlist module). | TECH-001 scans |

### 1.5 Files

New: `lib/appointments.ts`, `lib/appointment-actions.ts`, `lib/action-intents.ts`, `lib/availability.ts`, `lib/time.ts`; `components/appointments.tsx`, `appointment-detail.tsx`, `availability.tsx`; `app/schedule/page.tsx`, `app/schedule/[appointmentId]/page.tsx`, `app/availability/page.tsx`; unit tests beside each; `tests/e2e/src/specs/tech-004-schedule.spec.ts`. Changed: `routes.ts`, `app-shell.tsx`, `source-scan.test.ts`, the requirement status.

### 1.6 Tests and the acceptance criteria

| Criterion | Test |
| --- | --- |
| Schedule and detail render from server state | unit `appointments.test.ts`, `appointments.test.tsx`; e2e "schedule renders server states and survives reload" |
| Availability round-trips | unit `availability.test.ts` (send, settle, draft); e2e round-trip with pending gate and retry with the same key |
| Address and contact only when carried | unit `toView` hostile-field table; e2e carried vs not carried vs hostile |
| Actions only when allowed; intents | unit `appointment-actions.test.ts`, `action-intents.test.ts`; e2e hidden / allowed round trip / idempotent retry |
| Accessibility baseline | e2e axe on schedule, detail, form, availability |

## 2. Hand-offs

| # | Hand-off | To |
| --- | --- | --- |
| H1 | **No time zone on any appointment, offer or availability response.** Every instant renders in UTC with the label and typed times are read as UTC (A1). When the contract carries the market zone (the property geography has `time_zone`; a technician-side equivalent does not exist), `lib/time.ts` is the one place to change. | Fulfillment / Supply contract owners; founder if a rule is needed |
| H2 | **The contract carries no address, contact or allowed-action field on an appointment.** The screen reads two provisional optional sections (`customer_disclosure`, `allowed_actions`) and renders nothing when they are absent, which is today's case: address and contact never appear and reschedule and cancel are never offered until the server states them. The wire names are provisional; an OD-W4-09/10 contract change must name them (and, if it differs, `lib/appointments.ts` is the only file to change). The area is read from `getAssignment` (`postal_code`), as TECH-003 does. Field-for-field transcription of the provisional reads (`lib/appointments.ts`, HO-009 bar): (a) `allowed_actions` is read only as an own property (`Object.hasOwn`, never the prototype) and only when it is an array; anything else (string, object, number, absent) yields no action; (b) each element is kept only when it is a string exactly equal to `RESCHEDULE` or `CANCEL`; every other element is dropped; (c) repeated words are deduplicated (a set), so `["CANCEL","CANCEL"]` is one `CANCEL`; (d) `customer_disclosure` is read as an own property and must be a non-null, non-array object, otherwise the section is null; (e) of it only `address`, `contact_name` and `contact_phone` are read, each as an own string, trimmed, 1 to 300 characters, otherwise that field alone is undefined; (f) the fields are independent: a bad `address` does not drop a good `contact_name`; (g) when none of the three fields survives, the whole section is null (not an empty object), and the screen then says only that none is shown; (h) every other key is ignored and the results are frozen; (i) the screen renders the three values as text only and builds no link from them. | OD-W4-09 and OD-W4-10 owners; FUL-002/005 contract |
| H3 | The cancel reason list the client offers (`SCHEDULING_CONFLICT`, `OTHER`) is a subset of the server's provisional closed list, chosen for a technician's side. OD-W4-10 should decide the technician reason list and whether the server returns it. | OD-W4-10 |
| H4 | `getAppointment` needs a request-side permission; the screen falls back to the technician list when it is refused. A technician-scoped single read would remove the fallback. | Fulfillment |
| H5 | The reschedule window length is a server rule (the arrival window); the client does not know it, so the technician types both ends. A server-provided length or a slot picker would be a better entry. | OD-W4-04 follow-up |

## 3. Implementation record

### 3.1 What was built

Technician app only: the schedule (`/schedule`, polled with the TECH-002 poller), the appointment detail (`/schedule/[appointmentId]`) with server-allowed reschedule and cancel, and the availability editor (`/availability`). Library modules hold every rule (`appointments.ts` allowlists and copy, `appointment-actions.ts` sends and settle table, `action-intents.ts` the persisted key and payload store, `availability.ts` list building and settle table, `time.ts` UTC); components only render.

### 3.2 Tests

Unit (vitest): `time`, `appointments`, `action-intents`, `appointment-actions`, `availability` (lib) and `appointments`, `appointment-detail`, `availability` (components), plus the extended `source-scan.test.ts`. E2E `tests/e2e/src/specs/tech-004-schedule.spec.ts`: 22 tests against stubbed routes, axe on every main state.

### 3.3 Break-by-hand (each restored from a copy, TZ=America/Chicago)

| Rule broken | How | Test that failed |
| --- | --- | --- |
| Address and contact only through the allowlist | the section returned as the server sent it | `appointments.test.ts` "takes only the three text fields" and "is null when absent or ..." |
| No action inferred from the state | `allowed` derived from `SCHEDULED` | `appointments.test.ts` "never infers an allowance from the state" and "copies exactly the allowed fields" |
| One key across retries | the runner not handed the stored intent | `appointment-actions.test.ts` "reschedule sends the stored window and key" |
| The key and body are persisted before the send | the store write removed | `action-intents.test.ts` "writes the key and the exact payload BEFORE anything is sent" |
| A different body never reuses a stored key | `begin` compares the action only | `action-intents.test.ts` "a different action or a different body is not started" |
| State copy by own keys | bracket read | `appointments.test.ts` hostile-key tests, `appointments.test.tsx` "unknown or hostile state" |
| A conflict is read again, never guessed | conflict mapped to `overlap` | `appointment-actions.test.ts` "a conflict, whatever its code, is read again" |
| A window refusal claims no reason | mapped to `overlap` | `appointment-actions.test.ts` "each known code is its own state" |
| The complete list at the read version | `expected_version` hard-coded | `availability.test.ts` "builds the whole list at the read version" |
| Only a definitive answer resolves the key | `resolvesSave` always true | `availability.test.ts` "settles by code ..." |
| Times in UTC, never the device zone | `timeZone` removed | `time.test.ts` and the card and editor component tests |

### 3.4 Decisions that moved during the build

- The detail reads the area from `getAssignment`, because the appointment carries none.
- D7 (a stored intent is never resent by itself) is covered by e2e "a reload with an unresolved intent ...".
- The header wraps (`flex-wrap`) so five links do not overflow a 320 px screen (caught by the responsive e2e).
- The settled "changed" copy says the server did not accept the request "as it stands" and claims no cause.

### 3.5 Not done

No server, contract or migration change. No external calendar sync (out of scope). Real-composition e2e for these screens is not possible: the E2E composition has no Fulfillment appointment seeding.

## 4. Fix round (STANDARD review verdict: FIX ROUND REQUIRED)

| Finding | What changed |
| --- | --- |
| M1 availability "changed somewhere else" for any 409 | `settleSave` returns `conflict` (the "changed somewhere else" copy and the draft-replacing re-read) ONLY for the code `VERSION_CONFLICT` (the platform-database code the Supply route declares; the lead ruling called it `SUPPLY_VERSION_CONFLICT`, which does not exist on the wire). Any other 409 (`SUPPLY_WRITE_CONFLICT`, `SUPPLY_IDEMPOTENCY_MISMATCH`, unknown) is a new `not_accepted` state with neutral copy that keeps the draft and does not re-read. Settle tests for both codes plus an unknown one; component test that the typed draft survives beside the notice. |
| M2 appointment title claimed "This appointment changed" | The `reread`/`changed` title and its live-region announcement are now "Fixora did not accept that request"; the re-read card and honest body copy are kept. State mapping (`reread`) unchanged. Component, announcement and e2e pins updated. |
| m1 "has not sent / has not offered" | Notes reworded to "No address or contact is shown here." and "No change can be made from here." |
| m2 empty availability asserted policy | "Fixora holds no availability windows for you." |
| m3 isDirty seconds | `isDirty` compares both sides at the UTC minute (`toUtcInput`). Residual: a save that follows an edit of ANOTHER row still sends held windows at minute precision (the editor shows minutes only). |
| m4 unknown outcome dropped the key | `unexpected` and `aborted` (a malformed 2xx, an ambiguous 5xx, an abort) join the kept-key set, so they show the unconfirmed state and the same key is reused. Tests updated (the "failed" example is now a definitive 404). **Hand-off H6:** TECH-003 (`offer-actions.ts`) has the identical inherited NO_ANSWER set; align it in a follow-up (not touched here). |
| m5 H2 transcription | Completed above under H2 (a) to (i). |
| m6 scan list hard-coded | The TECH-004 file set is derived from `lib/` and `components/` as everything not named as earlier-era (two-way: a listed earlier file that vanishes fails; a new file is scanned by default). New pin: the detail builds no `tel:`, `mailto:` or `sms:` and its only hrefs are `ROUTES.*`. |
| m7 unparseable time | `whenUtc` returns "Time unavailable" instead of the raw string. Unit test. |
| m8 unencoded id in the link | `encodeURIComponent` on the appointment id; component test with a hostile id. No new e2e (the e2e mock cannot route a hostile id to a neutral state without new handlers); the component test pins the encoding. |
| m9 focus on first load | The unconfirmed state shown from a stored intent on first load carries `initial: true` and does not take focus (detail and availability); in-session transitions still do. Tests on `takesFocus`. |

## Note 2026-12-28 on H2 and D4 (OD-W4-09, recommendation A, built off)

The contract now names the section: `customer_disclosure` on `getTechnicianAppointment`, with `address` and the optional `contact_name` and `contact_phone`, exactly the names this screen reads. They are no longer provisional, and the screen changes only in one sentence. The section is present only where the switch is on (Development and Staging, made-up homes) and only while the server's rules hold. Nothing fills the two contact fields. A second field, `customer_disclosure_status`, says that the address cannot be told now; the page then says so and keeps the time and the actions. An address may be as long as the contract allows (640 characters). Plan: `docs/implementation/customer-disclosure-plan.md`.

## Dated note (2026-12-30): A1, D10 and H1 are replaced, a technician never counts UTC

Owner's standing instruction of 2026-12-30 (screens as easy as possible) and the review of the staff screens' times: the technician app shows and takes the technician's own times in the zone of the technician's own device, with the zone named. The text above is kept as it was; it no longer holds in these points.

- **A1.** Every time is in the zone of the device with its short name ("Sat, Jan 5, 9:00 AM CST"), except the times of a job or a visit whose area's zone the server states (FIX-TECH-020 D-16), which stay in that zone. No market zone is guessed: the zone of the device is said to be that.
- **D10.** The availability list is typed in the zone of the device, named above the fields. A time in the hour the clocks jump over is refused with its own words; of an hour that comes twice the first is taken, and said. A time nobody changed goes back exactly as it came: with its seconds, as the second of two equal hours, and also when the device has changed its zone since. When the zone changes while the form is open, the form follows: untouched times are written anew, and the technician is asked to check the typed ones before anything is sent. This also closes the residual of m3.
- **Reschedule.** The new arrival window is typed in the zone of the device. When the job's area has another clock time, the form says what the window is there. When the device changes its zone while the form is open, the form names the new one and asks to check the times; a window is never sent in a zone the form did not name.
- **H1** stays open for the server: the list of appointments and the availability still carry no zone, so they are in the zone of the device.
- A credential's expiry is a day, kept as its midnight in UTC: only that day is shown, read in UTC.

What is sent and stored are instants, as before. Where a browser cannot tell the zone of its device (it answers `Etc/Unknown` or nothing), the times are shown and read in UTC and the screen says UTC. One set of rules serves the staff applications and this one: `packages/shared-types/src/local-time.ts`. The zone of the device is read in one module, `lib/zoned-time.ts`; the source scan holds that.
