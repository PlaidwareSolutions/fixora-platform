# G-OPS-004-10: an open incident is the first thing staff see (plan and record)

**Status:** built on `req/operations-incident-first` (server) and `req/operations-incident-first-screens` (screens); independent review at tier HIGH pending.
**Decided by:** a part-owner, 2026-12-26: an injury or safety incident should alert staff right away and open an urgent case (`docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`, answer 2). The question covered only "an injury or safety incident". Treating **every** recorded incident as urgent, also property damage, theft or loss, is engineering's reading, and so is "on the staff screens" for "alert".
**Extends:** `docs/implementation/G-OPS-004-9-plan.md`, which opened the case but left it last in its queue.
**Not covered:** email, text message and on-call. They stay open as G-OPS-004-10.
**Merge and deployment:** the server part and the screens merge together, the server part first, and the API is deployed before the staff app. A staff app that meets an older API says that incidents could not be checked (D-10).

## 1. What changes

| Before                                          | After                                                                                                                  |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| A new incident case is last in the Safety queue | Open incident cases come before all others: untaken ones first, then taken ones, the oldest at the top of each group   |
| It looks like any other case                    | It says "Urgent: incident"                                                                                             |
| The staff home only counts it                   | A notice at the top of the staff home, until somebody takes the case; an open home page shows it within about a minute |

## 2. Decisions

Each is the recommended option taken under the part-owner's standing instruction.

- **D-1. "Urgent" is worked out, not stored.** A case is urgent when it is about an incident and is neither resolved nor closed. No severity scale and no priority field is added.
- **D-2. The server sorts.** The order is in the query, before the page limit: open incidents nobody has taken, then taken ones, then all other cases. A new incident therefore reaches the first page past any number of other cases and of taken incidents. **Its limit:** untaken incidents are oldest first, so the newest waits behind them if there are more than a page of them (50, at most 100); the home still counts it. The order holds for every filter of the queue page.
- **D-3. "Newest first" keeps incidents first too,** in the same groups and oldest first within each. The choice changes the order of the other cases only.
- **D-4. A taken incident case stays before all ordinary cases,** because it is still open, but behind every untaken incident. It leaves the notice.
- **D-5. The queue list answers two more facts per queue:** how many urgent cases nobody has taken, and when the newest of them was opened. Both are needed: if one is taken while another arrives, the count alone does not change.
- **D-6. The notice needs no new right.** The home reads the queue list only for a holder of `ops-queue.read`, and the server refuses everybody else. The notice links to the untaken cases of that queue.
- **D-7. The home reads itself again.** About every 60 seconds while the page is in view, and at once when it comes back into view. The Refresh button keeps the focus during every read and ignores a press while one is in flight. One read at a time; after a failed read the wait doubles, up to five minutes; nothing is read in a hidden tab, offline or after signing out. The page says when it last read, and promises "within about a minute" only while its last read succeeded. This is the one exception to OD-W8-20 A (no polling interval) and covers the home only. 60 seconds is an engineering figure, not a response time. The Safety queue's stream is still used where it exists. A read never extends the sign-in: the session check sends no duration.
- **D-8. It is spoken once.** A screen reader hears the notice when a new incident appears. Reading the page again says nothing, and neither does a case being taken. The focus never moves.
- **D-9. No migration, route, permission, event or job.** Two fields are added to one answer.
- **D-10. Unknown is not zero.** When the counts are missing (an older API) or the first read fails, the home says that incidents could not be checked. When a later read fails, a notice that was there stays and says when it was last read; without one, the home again says that incidents could not be checked.
- **D-11. The mark does not say "safety".** An incident may be a theft or damage, so the mark is "Urgent: incident" and the notice says that it may involve an injury.
- **D-12. An operations agent may take the case but may not open the incident** (`risk.incident.read` is an administrator's). To a person who may assign the case, it says so, names the form and the `platform_admin` mark in its list, and asks to tell that person: once assigned, the case leaves the home's notice and no message is sent. No permission changes.

## 3. What "right away" still does not mean

- **Nobody is reached away from the screens** (G-OPS-004-10).
- **An open home page needs up to about a minute,** plus the moment the worker takes to open the case. The worker opens it, and live notices do not cross from the worker to the API (G-OPSW-014-1). After failed reads it can take longer, and the page then says so.
- **A hidden tab or an unattended computer shows nothing** until somebody looks at it.

## 4. Tests

| Rule                                                                                                                                                        | Test                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Incidents first across a full page, for both orders and with filters; untaken before taken, also behind 100 taken ones; a resolved one is back in its place | `case-commands.integration.test.ts`                            |
| Taken, resolved and closed cases leave the count; the newest time is of an untaken case                                                                     | `case-commands.integration.test.ts`                            |
| Over HTTP: the order and the two facts; a person without the key is refused and learns nothing                                                              | `operations-routes.integration.test.ts`                        |
| The mark is text; an ended incident case has none                                                                                                           | `queues.test.tsx`, `cases.test.tsx`, `e2e/specs/cases.spec.ts` |
| When it is spoken and when it is not                                                                                                                        | `urgent.test.ts`                                               |
| When the home reads again: the interval, the hidden tab, the backoff, one read at a time                                                                    | `reread.test.ts`                                               |
| Arrival without a click, by the stream and by the timer; taken; no right; a failed read; an older API; 320 px, dark, contrast                               | `e2e/specs/incident-notice.spec.ts`                            |
