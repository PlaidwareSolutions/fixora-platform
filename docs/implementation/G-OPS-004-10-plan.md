# G-OPS-004-10: an open incident is the first thing staff see (plan and record)

**Status:** in progress on `req/operations-incident-first` (server) and `req/operations-incident-first-screens` (screens); independent review at tier HIGH pending.
**Decided by:** a part-owner, 2026-12-26: an incident should alert staff right away and open an urgent case (`docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`, answer 2).
**Extends:** `docs/implementation/G-OPS-004-9-plan.md`, which opened the case but left it last in its queue.
**Not covered:** email, text message and on-call. They stay open as G-OPS-004-10.

## 1. What changes

| Before | After |
| --- | --- |
| A new incident case is last in the Safety queue | Open incident cases come first, the oldest of them at the top |
| It looks like any other case | It says "Urgent: safety incident" |
| The staff home only counts it | A notice at the top of the staff home, until somebody takes the case |

## 2. Decisions

Each is the recommended option taken under the part-owner's standing instruction.

- **D-1. "Urgent" is worked out, not stored.** A case is urgent when it is about an incident and is neither resolved nor closed. No severity scale and no priority field is added.
- **D-2. The server sorts.** The order is in the query, before the page limit, so an incident that is older or newer than a full page of other cases still reaches the first page. It holds for every filter of the queue page.
- **D-3. "Newest first" keeps incidents first too,** and the oldest incident stays on top. The choice changes the order of the other cases only.
- **D-4. A taken incident case stays first in the queue,** because it is still open. It leaves the notice.
- **D-5. The queue list answers two more facts per queue:** how many urgent cases nobody has taken, and when the newest of them was opened. Both are needed: if one is taken while another arrives, the count alone does not change.
- **D-6. The notice needs no new right.** The home reads the queue list only for a holder of `ops-queue.read`, and the server refuses everybody else. The notice links to the untaken cases of that queue.
- **D-7. Live refresh is the one the queue page uses.** The home opens the stream of the Safety queue and reads its counts again on each notice. No timer is added.
- **D-8. It is spoken once.** A screen reader hears the notice when a new incident appears. Reading the page again says nothing, and neither does a case being taken.
- **D-9. No migration, route, permission, event or job.** Two fields are added to one answer.

## 3. What "right away" still does not mean

- **Nobody is reached away from the screens** (G-OPS-004-10).
- **An open home page can lag.** The worker opens an incident's case, and live notices do not cross from the worker to the API (G-OPSW-014-1). The page therefore shows a new incident when its stream reconnects, when the person returns to the tab, or on Refresh. The longest wait is the stream's lifetime, which the owner sets for each environment. Where streams are not switched on, only the tab, a lost and regained connection, and Refresh do it.
- Closing that gap needs messages between the processes (Redis), which G-OPSW-014-1 keeps for a change of its own.

## 4. Tests

| Rule | Test |
| --- | --- |
| Incidents first across a full page, for both orders and with filters; the oldest incident on top; a resolved one is back in its place | `case-commands.integration.test.ts` |
| Taken, resolved and closed cases leave the count; a released one returns; the newest time is of an untaken case | `case-commands.integration.test.ts` |
| Over HTTP: the order and the two facts; a person without the key is refused and learns nothing | `operations-routes.integration.test.ts` |
| The mark is text; an ended incident case has none | `queues.test.tsx`, `cases.test.tsx` |
| When it is spoken and when it is not | `urgent.test.ts` |
| Live arrival, taken, no right, 320 px, dark, contrast | `e2e/specs/incident-notice.spec.ts` |
