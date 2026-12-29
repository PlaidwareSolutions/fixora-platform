# FIX-TECH-005 - Implementation Record

**Requirement:** `docs/requirements/wave-4/FIX-TECH-005.md`. **Lane:** technician client only. No server change, no migration, no contract change, no location capture.

## 1. Phase 1 plan

### 1.1 Understanding

On the appointment detail (FIX-TECH-004) a technician taps "I'm on my way" (`markTechnicianEnRoute`) and later "I've arrived" (`markTechnicianArrived`). Each is an explicit tap; the screen shows the server-confirmed state; a refusal shows the server's reason by code only; a tap made offline is queued locally with its original time and re-validated by the server on reconnect. The client holds no policy: it does not know which states allow a transition.

### 1.2 What the contract and the Fulfillment code carry (read, not assumed)

| Fact | Source | Consequence |
| --- | --- | --- |
| Both operations take `DispatchCommandRequest`: an object with `additionalProperties: false` and no properties ("a dispatch command with no input beyond the path"). Response `AppointmentCommandResponse` = `{ appointment }`. | `contracts/api/openapi.yaml` (`markTechnicianEnRoute`, `markTechnicianArrived`, `DispatchCommandRequest`) | The body is `{}`. There is NO field for a position or a time. Original time cannot travel (D5, H1). |
| The server's moves: `CONFIRMED -> EN_ROUTE` (en route), `EN_ROUTE -> ARRIVED` (arrived); only the assigned technician; location is not involved. A move outside the table refuses `FULFILLMENT_INVALID_STATE_TRANSITION` (409); an ended assignment or another aggregate not in shape refuses `FULFILLMENT_PRECONDITION_NOT_MET` (409, `details.precondition`); a non-assigned caller `FULFILLMENT_ACTOR_NOT_PERMITTED` (403); a replay of the same key returns the stored result. | `domains/marketplace-fulfillment/.../appointment-operations.ts`, `appointment-commands.ts`, `fulfillment-rule-errors.ts` | The client must NOT restate "CONFIRMED allows en route". It displays the codes (D3, D6). |
| `AppointmentResponse` carries no allowed-action field; no address; no time zone. | openapi | Offer source is provisional and fails closed (D2). Times are UTC (TECH-004 A1). |
| `Permissions-Policy: geolocation=()` already ships on every technician response. | `lib/security-headers.ts` | The browser cannot prompt even if code asked (defence in depth for D1). |

### 1.3 Decisions

| # | Decision | Basis |
| --- | --- | --- |
| D1 | **No location of any kind** (OD-W4-05 open, fail-closed option A): no permission prompt, no geolocation call, no `UpdateOperationalLocation`; the transitions are explicit taps; the request body is `{}`. A source scan pins that no file names `navigator.geolocation`, `getCurrentPosition`, `watchPosition`, `permissions.query` or `UpdateOperationalLocation`; an e2e wraps the geolocation API in the page and asserts zero uses across the flows. | OD-W4-05; requirement AC 2 |
| D2 | **The offer source.** Nothing in the appointment data proves a transition is offered (the contract has no allowance; the server's state table is not the client's to copy). The two taps are therefore gated EXACTLY like TECH-004's reschedule and cancel: the provisional `allowed_actions` section is read through the same own-property, array, exact-word allowlist, extended with two provisional words `MARK_EN_ROUTE` and `MARK_ARRIVED` (deliberately not the state names `EN_ROUTE` and `ARRIVED`, which the allowlist drops). With no such section, **neither tap is ever offered** (fail closed). The wire names are provisional (hand-off H2). The scan still forbids deriving an action from a state word. | OD-W4-10 fails closed; TECH-004 D3 |
| D3 | **Arrival is offered from the confirmed response.** After a confirmed en-route the settled view shows the appointment the server returned and the actions THAT response allows (so `MARK_ARRIVED` appears only if the server's answer carries it). The screen says "Marked en route. Fixora confirmed it." only after the 200; before that it says "not confirmed yet". | spec "pending until confirmed" |
| D4 | **Navigation hand-off** (OD-W4-06, no routing vendor, no ETA): when, and only when, the server sent `customer_disclosure.address`, the card shows "Open this address in maps": a plain `https://www.google.com/maps/search/?api=1&query=<address>` link, `target=_blank`, `rel="noopener noreferrer"`. It is a link, not an integration: no SDK, no coordinates, no device location, no route request; the note says Fixora does not read or send the technician's location. The link is built by ONE audited helper `lib/maps-link.ts` (`mapsLinkFor`): trim, 1 to 300 characters, `encodeURIComponent` of the WHOLE address plus the characters it leaves alone (`!'()*`), no other interpolation. **The TECH-004 href pin is amended deliberately and narrowly:** the detail's only hrefs are `ROUTES.*` or the single `mapsHref`, assigned exactly once as `mapsLinkFor(d?.address)`; no file other than the helper contains a maps URL; the helper's only template interpolations are the fixed prefix and the encoded text; no `tel:`/`mailto:`/`sms:`, and no href reads a disclosure field directly. The map provider is a link target the technician chooses to follow (it receives the address they tap), stated on the page. | OD-W4-06, OD-W4-09; TECH-004 H2 (i) |
| D5 | **Withdrawn 2026-11-27 by FIX-TECH-016 Part 2** (G-TECH-016-3 option A; `docs/implementation/FIX-TECH-016-plan.md` section 10): both taps now refuse offline and keep nothing; a tap queued by this design is deleted unsent. As built in Wave 4: **Offline queue (journey 7).** The existing action-intent store (write-before-send, same key and exact payload on retry) gains two persisted flags: `offline` (the tap was made while `navigator.onLine` was false; never cleared) and `sent` (false only while queued). The **original time is the intent's `createdAt`** (device clock, shown in UTC with the label). Only the two progress taps queue (a reschedule or cancel is never queued: they are edits of a future window, not facts). A tap while offline writes the intent first, sends nothing, and shows "queued on this device ... not been sent and not confirmed" with the original UTC time, a mounted live-region announcement, and a "Try sending now" button. On the browser's `online` event (or on loading the screen while online with a queued tap) the stored intent is sent with its stored key, `markSent` first so a reload shows "not confirmed", never "unsent". The server decides staleness: a refusal of a queued tap shows the refusal copy PLUS "This was your tap from <time>, made while you were offline. It was not merged. Review the appointment below.", with the server's re-read state; success shows "You tapped this while offline, at <time> ... Fixora recorded it when it received it, which may be later". Nothing is merged silently, and the device's online flag is only a hint (a send that gets no answer is "not confirmed" with the same key). **How the original time travels: it cannot** (the body has no field); the queued tap is sent as a fresh command on reconnect and the server stamps its own time; the original time is shown to the technician locally for honesty (hand-off H1). | journey 7; contract |
| D6 | **Settled states reuse TECH-004's machinery** (settled union, intent store, `resolvesIntent`, same NO_ANSWER kept-key set incl. `unexpected` and `aborted`). New settled kinds by code only: `en_route`, `arrived` (confirmed); `not_allowed` for `FULFILLMENT_INVALID_STATE_TRANSITION` ("Fixora does not allow that step for this appointment in the state it holds"); `precondition` for `FULFILLMENT_PRECONDITION_NOT_MET` ("a condition that step depends on is not met. It does not say which here", `details` never read); any other conflict stays `reread`; 403 is `forbidden` (neutral); no answer keeps the key. After `not_allowed` or `precondition` the appointment is re-read and the SERVER's state is shown. A definitive refusal resolves the intent. Copy claims no cause the code does not prove (not "too early", not "cancelled", not "ended"). | TECH-004 D8 |
| D7 | Accessibility and focus follow TECH-004: a live region mounted from the first render whose text changes; the new state takes focus when it replaces the controls; a queued or unconfirmed state shown from a stored intent on first load does NOT take focus (`initial`); axe on the main states; UTC labels on every time. | Client Standard |
| D8 | **Out of scope, untouched:** ETA (OD-W4-06 option A: none), cancel/reschedule additions or consequences (OD-W4-10), disclosure policy (OD-W4-09), background location, findings and completion (Wave 5). | OD-W4-05/06/09/10 |

### 1.4 Files

New: `lib/maps-link.ts`, `lib/connectivity.ts`, `lib/maps-link.test.ts`, `tests/e2e/src/specs/tech-005-enroute.spec.ts`, this record. Changed: `lib/action-intents.ts` (two kinds, `offline`, `sent`, `markSent`), `lib/appointments.ts` (two provisional allowance words), `lib/appointment-actions.ts` (`sendProgress`, `settleEnRoute`, `settleArrived`, two codes, two settled kinds), `components/appointment-detail.tsx`, the matching tests, `lib/source-scan.test.ts` (the amended href pin, the no-location pin), the requirement status (IN PROGRESS).

### 1.5 Tests and acceptance criteria

| Criterion | Test |
| --- | --- |
| En-route and arrival round-trip (pending until confirmed) | e2e "en route then arrived: key stored first, empty body, server-confirmed states, no location"; unit `appointment-actions.test.ts` "the en-route and arrival taps" |
| No permission, no coordinates | scan "no geolocation"; e2e geolocation wrapper asserts 0 uses and the body is exactly `{}` |
| Offline queue replays or surfaces a conflict | e2e queue -> reconnect -> re-validate -> stale refusal reviewed; accepted; no-answer-after-reconnect keeps key and original time; unit `action-intents.test.ts` offline block |
| Offer only when the server says | unit `appointments.test.ts`, `appointment-detail.test.tsx`; e2e absent, empty, hostile, state-named, one-sided |
| Maps link only with an address, never raw | unit `maps-link.test.ts` (hostile table); component; e2e hostile address; scan pin |
| Refusal shows its code's honest copy | unit settle table; component copy; e2e `not_allowed`, `precondition`, forbidden |
| Accessibility baseline | e2e axe on the offer, the pending, the confirmed, the refused, the queued and the maps states |

## 2. Hand-offs

| # | Hand-off | To |
| --- | --- | --- |
| H1 | **The en-route and arrival requests carry no time field**, so an offline tap's original time cannot be sent. The server stamps `enRouteAt`/`arrivedAt` from its own clock when the queued tap arrives, which may be later than the tap. The technician sees the original time locally and a note saying so. If the arrival time matters to the homeowner tracking or to disputes, the contract needs an optional client-observed time on `DispatchCommandRequest` (and a server rule for how stale it may be); a founder/ops question, not decided here. | Fulfillment contract owner; founder if a rule is needed |
| H2 | **No allowed-action field exists on an appointment.** The two taps read the provisional `allowed_actions` words `MARK_EN_ROUTE` and `MARK_ARRIVED`, so **today the taps are never offered against a real server**: the feature is built and tested but dark until the server (or a contract change) states the allowance. When it does, `lib/appointments.ts` is the one file to change if the words differ. The alternative, offering en route when the state is `CONFIRMED`, would restate the server's table in the client and was refused. | OD-W4-10 owner; Fulfillment contract (FUL-004/005 follow-up) |
| H3 | OD-W4-05 (location) and OD-W4-06 (ETA) stay open: no location, no ETA, no routing vendor. B for location needs counsel, a retention class and a flag; the screen would need a consent step then. The maps link names a map provider site only because a link needs a target; a different target (`geo:` or the platform's default maps) is a one-line change in `lib/maps-link.ts` if the founder prefers. | Founder with counsel |
| H4 | The TECH-003 key semantics hand-off (TECH-004 H6) is unchanged and not touched here. | TECH-003 follow-up |

## 3. Implementation record

### 3.1 What was built

The detail gained the two taps, the maps link, the queued state and the refusal states described in D1 to D7. Library modules hold every rule (`action-intents.ts`, `appointment-actions.ts`, `maps-link.ts`, `connectivity.ts`); the component renders. Operations used: the TECH-004 set plus `markTechnicianEnRoute` and `markTechnicianArrived`.

### 3.2 Break-by-hand (each restored from a copy)

| Rule broken | How | Test that failed |
| --- | --- | --- |
| The address is encoded into the one parameter | raw interpolation of the address | `maps-link.test.ts` (both tests) |
| A tap is offered only when the server allowed it | `MARK_EN_ROUTE` gate replaced with `true` | `appointment-detail.test.tsx` "offers each tap only when the server allowed it" |
| An action is never read from state names | `EN_ROUTE` and `ARRIVED` added to the allowlist | `appointments.test.ts` "reads exactly MARK_EN_ROUTE and MARK_ARRIVED" |
| A queued tap is cleared only by sending | `markSent` made a no-op | `action-intents.test.ts` "markSent clears only queued" |
| An offline tap is recorded as offline and queued | `begin` ignores the flag | `action-intents.test.ts` "keeps the ORIGINAL tap time" and "markSent ..." |
| An invalid transition is its own state | mapped to `reread` | `appointment-actions.test.ts` "each refusal code is its own state" |
| No time or position can ride in the body | body carries `createdAt` | `appointment-actions.test.ts` "no body field can carry a position or a time" |
| No location API is ever used | a `getCurrentPosition` call added | `source-scan.test.ts` (the schedule files pin) |
| An offline tap queues instead of sending | `isOnline()` always true | e2e the three offline-queue tests |

## 4. Fix round (STANDARD review: accept with minors)

| Finding | What changed |
| --- | --- |
| 1 (Major) `mapsLinkFor` threw `URIError` on a lone surrogate, in render | The helper refuses a string that is not well formed (`isWellFormed()`), and the encode is also wrapped in try/catch returning undefined, so render-time code never throws on server data. Unit hostile table gains `'1 A St \uD800'`, a lone low surrogate and others (all undefined, none throw); one e2e case renders a surrogate address with no maps link and no page error. |
| m2 queued copy overclaimed | Now says it is sent when the device is back online with this screen open, or the next time the screen is opened. Component test asserts the words. |
| m3 offline-review note only for two kinds | The note ("your tap from <time> ... made while you were offline. It was not merged.") renders for every non-success settled kind when `queuedAt` is set (limit, overlap, window_invalid, invalid, forbidden, changed/reread, precondition, not_allowed). Component test covers all of them and the success kinds. The `failed` state (a transport-level failure view, no server refusal) deliberately does not claim "not merged". |
| m4 weak maps scan | Every technician source file (lib, components, src/app, proxy.ts) outside `lib/maps-link.ts` is banned from `https?://` literals (none existed, so no allowlist). The structural href pin is unchanged. |
| m5 location scan bypasses | A bare `\bgeolocation\b` check (comments stripped) runs over the same widened file set; the only exception is `lib/security-headers.ts`, whose Permissions-Policy value DENIES it (`geolocation=()`). |
| m6 auto-send on load took focus | The `sending` state carries an `initial` flag, set only when a stored unsent tap is sent by the load itself; `takesFocus` is false for it (as for unconfirmed). The settled answer still takes focus. Component test. |
| 6, 7 (notes) | Finding 6 is an observation only. Finding 7 is addressed by m6. |

## Note 2026-12-28 on D4 (OD-W4-09, recommendation A, built off)

The server can now send `customer_disclosure.address`, behind a switch that is off and that Production refuses, so the maps link appears where it is on. The rule of the link is unchanged, except that it takes the longest address the contract allows (640 characters). Plan: `docs/implementation/customer-disclosure-plan.md`.
