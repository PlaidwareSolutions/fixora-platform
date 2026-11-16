# FIX-HO-010 - Implementation Record

**Requirement:** `docs/requirements/wave-4/FIX-HO-010.md` (Technician ETA/status; Wave 4, sequence 12 of 14, P1; client Homeowner). Review tier **STANDARD** (presentation). Client only: no server change, no migration, no contract change, no new dependency, no new write.
**Branch:** `req/FIX-HO-010-technician-eta-status`, worktree `/Users/nawaz/projects/fixora-ho009`, from `origin/main` `c43cd02e` (FIX-TECH-005 merged).
**Not for release:** every word is plain chrome. There is no ETA of any kind (no estimate, no minutes, no "soon"), no position and no name of a person.

## Decisions in force

| OD       | Status                | How this lane uses it                                                                                                                                                                                                                      |
| -------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OD-W4-06 | **Open** (fails closed) | No ETA source. The screen renders no ETA, and does not call `getTechnicianEta` (it can only answer `available: false`; nothing it returns could be shown). Deciding the OD later adds the call and one row. |
| OD-W4-05 | **Open** (fails closed) | No map, no live location, no position. The words say so ("This is not live tracking").                                                                                                                                                  |
| OD-W4-09 | **Open** (fails closed) | The technician allowlist stays EMPTY (HO-009). Nothing technician-shaped reaches the DOM.                                                                                                                                                  |

## 1. Check of the requirement against the contract

| Requirement says                                   | Contract / server today                                                                                                                                                                                                                                 | Decision                                                                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "On the way" and "arrived" from authoritative events | The appointment's own `state` (`AppointmentResponse.state`, a string) is authoritative: the Fulfillment state machine moves `CONFIRMED -> EN_ROUTE` (`markTechnicianEnRoute`) and `EN_ROUTE -> ARRIVED` (`markTechnicianArrived`), and the vocabulary holds both words (`domains/marketplace-fulfillment/.../vocabulary.ts`). The request itself stays `SCHEDULED`. | **No provisional field is needed**, and none is invented. The status is the existing `state` value, read through the existing total table (HO-009 D4). HO-009 had one outcome `underway` for both; this lane splits it into `enroute` and `arrived`. |
| Subscribe by polling or SSE                        | FIX-API-006 delivered the SSE foundation and mounted **no stream**; the contract has no `/events` route and no `text/event-stream` response.                                                                                                           | Polling only, HO-009's refresh loop (`POLL.ceilingMs`, visible tab only, re-armed while the request is assigned or scheduled). Hand-off H-1.                                                              |
| ETA only if a source is decided                    | OD-W4-06 open. `getTechnicianEta` exists and answers `{ available: false, reason }` by design.                                                                                                                                         | Never called; no ETA word is written anywhere in the tracking sources (pinned, section 5).                                                                                                               |
| Stale or unknown state shown honestly              | `useRevalidatingLoad` already marks a failed refresh over data as `stale`.                                                                                                                                                              | For an en-route or arrived appointment a stale read says "We don't have a recent update on this visit. What is shown is the last we received." with "Try again"; a stale non-progress card keeps HO-009's text. |
| Dropped connection degrades to polling then stale  | No connection exists (no SSE).                                                                                                                                                                                                          | Polling is the only transport; a failed poll is the stale notice. The acceptance line is met by polling alone.                                                                                           |

## 2. Wire contract: the status read

There is **no new field**. The client's reading of the existing `AppointmentResponse.state`, which a server author must meet, is (all enforced in `lib/tracking/appointment-view.ts`):

- `state` is a required string, matched **exactly and case-sensitively** against an own-property table (`Object.hasOwn`); anything else (`en_route`, `EnRoute`, `''`, a number, `null`, absent, an inherited name such as `toString`) is the neutral outcome, which shows no progress claim.
- `EN_ROUTE` means "on the way"; `ARRIVED` means "arrived". These two words, and only these, produce those claims. A time, a window, an `allowed_actions` entry (including the TECH-005 provisional words `MARK_EN_ROUTE` and `MARK_ARRIVED`), a request state or any other field never produces them.
- A single string cannot repeat or conflict. Conflict is handled where two sources exist: the appointment's `service_request_id` must equal the request on screen, or the whole appointment is not shown (HO-009), and the appointment panel is shown only while the request itself is `ASSIGNED` or `SCHEDULED`; a request that reads cancelled (or any other state) shows no appointment, so an `EN_ROUTE` appointment beside a cancelled request claims nothing.
- Actions (reschedule, cancel) exist only for the `scheduled` outcome; `enroute` and `arrived` show none whatever `allowed_actions` lists.
- Realtime, when a stream is later mounted, must send a notice that makes the client read this appointment again; a notice carries no state (FIX-API-006 D4).
- Technician fields, a position, an ETA, a price or any extra field is ignored and never shown, even when sent.

## 3. Screen

One screen, the same as HO-009 (`/diagnose/request`, appointment panel); no new route.

| Outcome (appointment `state`) | Title                              | Text                                                                                                                       |
| ----------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `enroute` (`EN_ROUTE`)        | Your technician is on the way      | Fixora's record shows your technician has set out. This is not live tracking. |
| `arrived` (`ARRIVED`)         | Your technician has arrived        | Fixora's record shows your technician has arrived.                                                                         |

The appointment window still shows (it is the server's, labelled by HO-009's `windowLabel`, which prints the browser's zone name). No new time is rendered by this lane. The polite status region and heading focus are HO-009's. Progress is told in words, never by colour alone; no technician name, no map.

## 4. Offline, a11y, flags, ops fallback

Offline or a failed poll: the last server read stays with the stale notice (section 1). Accessibility: the existing labelled section, focusable heading and polite region; axe in e2e on both new states. No feature flag exists (owner decision 2026-11-02). Ops fallback: with no status the screen shows the appointment window only.

## 5. Tests (and break-by-hand)

| Rule                                                              | Named test                                                                                               | Break by hand                                    |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `EN_ROUTE`/`ARRIVED` map to their own outcomes; nothing else does | `appointment-view.test.ts` state table; malformed, absent, inherited and wrong-case states are neutral    | map `CONFIRMED` to `enroute`                     |
| The claim comes from the state alone                              | `appointment-view.test.ts` "never from a window, an action or a time"                                    | derive `enroute` from a started window           |
| No action while en route or arrived                               | `appointment-view.test.ts` `canChange`; e2e                                                              | `canChange` true for `enroute`                   |
| Copy only from the outcome; no ETA word                           | `tracking-views.test.tsx` copy test; `source-scan.test.ts` "no ETA ... in any copy"                      | add "soon" to a string                           |
| Dark by default                                                   | e2e against today's shapes: no state field of progress renders only HO-009's card; unknown state neutral | render progress words for an unknown state       |
| Stale says it does not have an update                             | `tracking-views.test.tsx`; e2e (stub fails the poll)                                                     | drop the stale branch                            |
| Hostile fields never reach the DOM                                | e2e `ho-010-technician-status.spec.ts` (technician, eta, position)                                              | copy `eta` into the view                         |

## 6. Hand-offs

- **H-1 (realtime).** FIX-API-006 mounted no stream. When the Fulfillment domain mounts `GET /api/v1/appointments/{id}/events`, the client replaces the 60-second poll for this panel with a notice-driven read of the same resource; the read and the table do not change.
- **H-2 (ETA, OD-W4-06).** The founder decides the source. Until then `getTechnicianEta` is not called by the client. If option B (technician-entered) is chosen, a contract block for a validated optional `eta` on the appointment read is written in that lane with the full field-by-field rules; this lane writes no placeholder for it.
- **H-3 (poll cadence).** The en-route to arrived change is seen within the 60-second ceiling (HO-009's engineering setting, not a business value). If the founder wants a shorter perceived delay, a per-state cadence is a product decision; none is invented here.
- **H-4 (times in the browser zone).** `windowLabel` formats the window in the browser's zone with its short name; the response carries no zone for the property. Unchanged by this lane; a property-zone decision belongs to whoever owns the windows.
- **H-5 (no write).** Nothing in "Set by the plan" implied a write; none was built.
- **H-6 (enumerate the states).** The contract's `AppointmentResponse.state` is an open `type: string`. Server work should enumerate the appointment states in `openapi.yaml` so the client's two-word table is no longer the only pin.
- **H-7 (the arrived card goes away).** Once the technician starts work and the request leaves `ASSIGNED` or `SCHEDULED`, the whole appointment panel disappears (HO-009 gating, fail-closed), so the homeowner loses the "arrived" card. Whether a later state keeps showing it is a product decision for the founder queue.
