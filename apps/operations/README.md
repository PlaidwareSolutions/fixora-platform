# @fixora/operations-web

| Item            | Value                                                       |
| --------------- | ----------------------------------------------------------- |
| Directory       | `apps/operations`                                           |
| Railway service | `operations-web` (Deployment Manifest section 13)           |
| Form            | desktop-first responsive web application, restricted access |
| Specification   | `docs/03-apps/operations-app-specification.md`              |
| Local dev port  | 3003 (`pnpm --filter @fixora/operations-web dev`)           |

Created by **FIX-REPO-002** as a buildable Next.js skeleton; **FIX-OPSW-001** gives it its front
door: an access gate that admits only a signed-in staff account the server approves, and the shell
every later Operations screen sits inside. Record: `docs/implementation/FIX-OPSW-001-plan.md`.
**FIX-OPSW-005** adds the AI review queue and workbench (`/ops/ai-review`, `/ops/ai-review/{reviewId}`).
Record: `docs/implementation/FIX-OPSW-005-plan.md`. **FIX-OPSW-007** Part 1 adds the credential review queue
and workbench (`/ops/credentials`, `/ops/credentials/{technicianId}`). Record:
`docs/implementation/FIX-OPSW-007-plan.md`.
**FIX-OPSW-006** Part 1 adds the dispatch exception list and workbench (`/ops/dispatch`,
`/ops/dispatch/{requestId}`). Record: `docs/implementation/FIX-OPSW-006-plan.md`.
**FIX-OPSW-009** Part 1 adds the claims list and the claim workbench (`/ops/claims`,
`/ops/claims/{claimId}`); Part 2 the complaints and incidents of a work order and their screens
(`/ops/complaints`, `/ops/complaints/{complaintId}`, `/ops/incidents`, `/ops/incidents/{incidentId}`).
Record: `docs/implementation/FIX-OPSW-009-plan.md`.
**FIX-OPSW-008** adds the payment exceptions and the payment and payout workbenches (`/ops/payments`,
`/ops/payments/{paymentId}`, `/ops/payments/payouts/{payoutId}`). Record:
`docs/implementation/FIX-OPSW-008-plan.md`.

> **Rule R-1: this application must not go live and no staff member may use real data in it until
> FIX-SEC-005 is complete (it took over FIX-SEC-004 Part 4, W8-C3), the live proof (AC-14) is recorded
> and the host is behind Cloudflare Access with origin lock (ADR-0015).** FIX-SEC-004 Parts 1 (server
> enforcement) and 3 (the screens below) are built; its Part 2, the authenticator setting in the identity
> provider, was applied by the owner in both of the provider's test environments on 2026-11-08 (progress
> report, FIX-SEC-004 row). FIX-SEC-005 Part 1, the backend-for-frontend below, is built on its branch;
> its Part 3 (the edge binding and the live proof) is not done, and live was not verified. Records:
> `docs/implementation/FIX-SEC-004-plan.md`, `docs/implementation/FIX-SEC-005-plan.md`; runbook:
> `docs/runbooks/staff-second-factor.md`.

## The access gate (FIX-OPSW-001)

Since FIX-SEC-005 Part 2b the gate, its screens, the second-factor screens, the sign-in form, the draft
store, the notices, the reporter, the headers and the client services are the shared
`@fixora/staff-shell` (OD-W8-28 A), which Management uses too; this app passes its profile
(`src/lib/app-context.tsx`) and keeps its entry permission, navigation, admission reads, shell frame,
notice, settings and review screens.

Every page, including a path that does not exist, is inside one gate in the root layout
(`@fixora/staff-shell` `access-gate.tsx`). Nothing of the application renders until the server has said yes.
The decision is `gate()` in `@fixora/staff-shell` `gate.ts`, a pure function of whether sign-in is configured, the
session state and the server's answer to `getCurrentUserContext` (`GET /api/v1/me`, through
`@fixora/api-client`).

| Screen (`data-state`)                                             | When                                                                                                              |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `not_available`                                                   | sign-in is not configured for this deployment (no provider variables)                                             |
| `sign_in_required`                                                | no session; the form is shown in place, the address does not change                                               |
| `signed_out`                                                      | the person signed out                                                                                             |
| `session_expired`                                                 | the API refused the credential and one renewal failed; the shell is removed                                       |
| `provider_unavailable`                                            | the sign-in service cannot answer                                                                                 |
| `forbidden`                                                       | the server's permission list holds neither entry permission (a homeowner, for example), or 403                    |
| `not_registered`                                                  | the server knows no user for this sign-in                                                                         |
| `account_restricted`                                              | account status other than `ACTIVE`                                                                                |
| `second_factor_required`                                          | the server answers `AUTH_MULTI_FACTOR_REQUIRED` (its own screen, with enrolment or the code; not "sign in again") |
| `unavailable`, `offline`, `timeout`, `rate_limited`, `unexpected` | the server or network failed; retry, and the correlation id as the support reference                              |
| the shell                                                         | signed in, registered, `ACTIVE`, and either entry permission is in the server's list                              |

**Admission is two reads (FIX-SEC-004 D7, FIX-OPSW-001 hand-off H-10).** `GET /me` cannot say whether the
session has a second factor or is within the staff 8 hours, so after it grants, the gate also makes one
staff-only read that declares both rules and discards the data: the AI review queue
(`listHumanReviewQueue`) for a holder of `diagnostic.review.read`, otherwise the credential review queue
(`listTechnicianActivationReview`, one entry) for a person admitted by `credential.review.read` alone, so
no diagnosis read is sent for them. Its
`AUTH_MULTI_FACTOR_REQUIRED` opens the second-factor screen; its `AUTH_SESSION_TOO_OLD` (from any call,
`@fixora/staff-shell` `session-limit.ts`) signs the person out at the provider, drops what was typed and says that the
8-hour staff session ended, so the next sign-in is a new provider session.

## The second factor (FIX-SEC-004 Part 3)

`@fixora/staff-shell` `second-factor.tsx`, inside the gate's `second_factor_required` screen. It asks the provider
(through `@fixora/auth-client`'s `secondFactor`, implemented by the provider adapter only) whether the person
has an authenticator: if not, "Set up an authenticator app" shows the provider's key, QR image and recovery
codes, then asks for the first code; if so, it asks for the code. On success the gate asks the server again;
nothing here lets anyone through. States: loading, not available in this deployment (the development fixture),
not enabled in the provider project (Part 2 not done: fails closed with the support path), could not be
checked (retry), a wrong, expired or rate-limited code (inline, tied to the field, the code cleared), offline
(before any call), a conflict (another window enrolled), and the gate's own access-denied and session-ended
screens. The key, the recovery codes and the codes are held in component state only. A lost authenticator is
the support path of the runbook. The staff form uses the provider's login-only email send: it never creates a
provider user, and an unknown address gets the same answer as a known one (FIX-OPSW-001 M-1).

**The entry rule (founder round 32).** A person enters the shell when the server's list holds either
`diagnostic.review.read` (the reviewer key of the permission seed, migration 0024) or
`credential.review.read` (migration 0091); `OPERATIONS_ENTRY_PERMISSIONS` in `src/lib/access.ts`. Each
surface stays gated by its own key: the "AI review" entry and the `/ops/ai-review` pages need
`diagnostic.review.read`; the "Credential review" entry and the `/ops/credentials` pages need
`credential.review.read`. The home links only the surfaces the list allows and names no other. A person
who types the address of a surface their list does not allow gets the refusal state ("You do not have
access to this page", `src/components/require-permission.tsx`) and the screen is not mounted, so none of
its reads is sent. All of this is presentation only (ADR-0012 R19); the server authorises every call.
`src/lib/seed.contract.test.ts` ties both keys to the seed (declared, staff roles only, in no household
cell). The app holds no role name. The shell re-asks the server when the tab becomes visible, when the
browser comes back online, for a different person and on retry. Record:
`docs/implementation/FIX-OPSW-entry-rule-plan.md`.

## The AI review queue and workbench (FIX-OPSW-005)

`/ops/ai-review` lists the open reviews (`listHumanReviewQueue`) and the held cases waiting to be routed
(`listHeldCases`); `/ops/ai-review/{reviewId}` is the workbench of one review. Eight Diagnosis operations
are called, only from `src/lib/review/review-api.ts` (a scan enforces it): the queue, the held list, route,
start, the evidence read, complete, the safety close and the written result. Every command sends the case
version the queue showed and one `Idempotency-Key` per submission (reused on a retry, renewed when the
reviewer edits).

What is offered is `reviewOffer()` in `src/lib/review/offer.ts`, a pure function of the queue entry the
server returned and the signed-in user's id. A refused or escalated case offers the safety close only; a
case held for a person offers a written result (only with a usable upload and none arriving) and a
send-back; an ordinary review offers complete and send-back; a review another reviewer started is read only.
The server still decides every command, and every refusal has its own text (`src/lib/review/refusals.ts`).
No price field exists, the result form carries the duty that a result must not tell the household to do the
repair, and free text is not offered in production. The approved lists are held by the server and cannot be
read, so the guidance reference and the recommendation code are typed.

Evidence is read on a click only (the server audits every read). The links are held in memory, shown inline
only when `PUBLIC_EVIDENCE_ORIGIN` names the storage origin (`img-src` and `media-src` then name it), and
dropped at expiry; they never reach the address, a log, a report or storage (`read_url` appears in one file).

What a reviewer types is held in an in-memory draft store above the gate (`@fixora/staff-shell` `drafts.ts`), so it
survives the shell being removed. It is cleared on sign-out, never given to another person, and cleared when
access is refused for the person. The last access grant is kept when a re-ask ends `unavailable`, `timeout` or
`offline` (a notice shows and actions are switched off); every other denial removes the shell as before.

Not available to a reviewer through any route yet: the model output, the property context, the approved lists,
a single-review read. A review is taken over only when its named reviewer may not review the case (they asked for it
or belong to its household; Diagnosis A-57). A review whose named reviewer is gone cannot be finished by this screen
(plan M-8).

## The credential review queue and workbench (FIX-OPSW-007)

`/ops/credentials` lists the technicians a staff step is open for (`listTechnicianActivationReview`, paged
with "Show more", filtered by status), and opens any technician by identifier (an active one is listed
on its company's page only, G-OPSW-007-2). `/ops/credentials/{technicianId}` reads the technician, its own and its company's
credentials, the eligibility answer, and the blocks and override history of the technician and of its
company, all or nothing. The Supply, Identity and Trust & Risk operations are called only from
`src/lib/credentials/credential-api.ts`, with the review screens' mechanics (one `Idempotency-Key` per
submission, the expected version the last read returned, renewal once).

What is offered is `technicianOffer` and `credentialOffer` in `src/lib/credentials/offer.ts`, a
presentation copy of Supply's transition table that `offer.test.ts` holds to the domain's file: the four
steps, payment readiness, approve and reject, activate and suspend, start verification, verify and reject a
credential, the background check (refused while no provider is chosen), and the clear of an active block.
Every decision states its effect before "Confirm"; the server decides each one and every refusal has its
own text (`src/lib/credentials/refusals.ts`), the independence refusals included. Each reason is chosen
from the owner's approved list (`src/lib/reason-codes.ts`; founder round 34 item 4, G-OPSW-007-1 A), and
Supply refuses any other code.

The documents and the typed licence or policy detail (OD-SUP-007-01 A) are read on a click only (the
server audits every read), held in component state, and dropped at the earliest link expiry; links are
offered only at `PUBLIC_EVIDENCE_ORIGIN`, as downloads. The typed values appear in one component and never in
a report, an address, a log or storage (`src/lib/source-scan.test.ts`).

Clearing a block (`overrideEligibilityBlock`) is a staff power action: when the server answers
`AUTH_RECENT_SIGN_IN_REQUIRED` the app raises the "sign in again to confirm it is you" notice and the gate
shows the sign-in form in place (the FIX-MGMT-001 D10 precedent); what was typed is kept and the same request
is sent again after the sign-in. Rule R-1 applies: on stubs only.

### The onboarding legs around the review (FIX-OPSW-007 Part 2)

Every staff leg of the onboarding part of `docs/runbooks/staff-script.md` has its place on these screens;
`src/lib/credentials/onboarding.test.ts` reads the runbook's table and fails when a leg has none. Creating a
trade or a skill stays on the Management app, and the technician's own two steps on the technician app.

- **Create a company** (`/ops/credentials`). A repeat is safe only while the page is open: the server holds no
  rule against two companies of one name and no read finds one by its name (G-OPSW-007-4), so the page warns
  before every creation that the company may already exist.
- **One company** (`/ops/credentials/companies/{contractorId}`): its technicians in every status, its
  credentials, its blocks and their history, its case, and the invitation of its administrator. An account
  that may not read the company itself (an operations agent) sees the rest, without the company's name.
- **The invitation's one-time link** is shown once and lives in one component's memory. It goes when the person
  puts it away, leaves the page, signs out, or is signed out from another tab. The server side does not keep or
  write it: the forwarder answers `no-store`, holds no cache and logs nothing. With
  `PUBLIC_CONTRACTOR_APP_ORIGIN` (optional; exactly an https origin) the whole address is shown; without it, or
  with a value that is not one, the page shows the path and says where to open it.
- **Place a staff block** and **change a technician's skills** are power actions, with the fresh sign-in above.
  The skills are sent as the complete set, at the version that set was read at.
- **Change when a technician can work** is for a technician who cannot use their own page. It needs
  `technician.availability.override`; without it the times are shown only. The times are typed and shown
  in the zone of the person's own computer. The complete list is sent, in UTC,
  at the version it was read at, with a reason from a fixed list (an engineering proposal), which the server
  requires and records with the times before and after. A time that is over, or whose start is past, is named before it is added and
  is not refused, as the server does not refuse it. "Over" is judged by the browser's clock.
- **The case link** opens the credential case of the technician or the company, or shows the one that exists
  (`src/lib/credentials/case-link.ts`).

Each control is shown only with its own key (`src/lib/credentials/permissions.ts`), as presentation; the server
decides.

## The dispatch exception list and workbench (FIX-OPSW-006 Part 1)

`/ops/dispatch` lists the open dispatch exceptions as the server returns them
(`listOpenDispatchExceptions`: at most 50, oldest state change first, no paging; no age band is
invented). Any other request is opened there by its full identifier. `/ops/dispatch/{requestId}` reads the
request itself (`getDispatchRequest`: any state, the fields of a list entry), its candidates
(`getMatchCandidates`) and its work orders (`listWorkOrdersForServiceRequestAsStaff`), all or nothing, but for one case: when the server says that
the account may not see the work orders (`ops_agent` lacks `work-order.staff-read`), the rest is shown,
that section says so, and the takeover says that a visit under way cannot be seen (G-OPSW-006-6). While
a request waits for a person, the assign form can list the technicians of its trade and area
(`listTechniciansForRequest`, `dispatch.assign`), only when the person asks: each page is audited. Thirteen
Fulfillment and Service Execution operations are called, only from `src/lib/dispatch/dispatch-api.ts`, with
the review screens' mechanics (one `Idempotency-Key` per submission, renewal once, the person-bound retry).

What is offered is `dispatchOffer(state)` in `src/lib/dispatch/offer.ts`, a presentation copy of
Fulfillment's state rules that `offer.test.ts` holds to the domain's sources: `CREATED` start matching;
`MATCHING` list the candidates and escalate; `OFFERING` offer and escalate; `MANUAL_DISPATCH` assign (a
candidate or a technician by identifier; eligibility is checked again by the server, never waived), record a try
to reach the customer, and close the request because the customer asked;
`ASSIGNED` and `SCHEDULED` the takeover. The state and version are always those of the latest read of the
request, never of an earlier answer: after a command everything is read again, and actions are off while a
read is in flight, after a failed one and offline. Every action states its effect before "Confirm"; every refusal has its own text
(`src/lib/dispatch/refusals.ts`), `VERSION_CONFLICT` re-reads and nothing is resent automatically.
Each reason is chosen from the owner's approved list (`src/lib/reason-codes.ts`; founder round 34 item
4, G-OPSW-006-1 A), and Fulfillment refuses any other code from a person.

While a request waits for a person, staff record each try to reach the customer (`recordHomeownerContact`:
the way and what came of it, two closed lists, no field to type in) and close the request because the customer
asked (`closeServiceRequestBeforeWork`, a power action). The close is switched on only while the last thing the
customer said is a wish to close (`src/lib/dispatch/contact.ts`, held to Fulfillment's source by
`contact.contract.test.ts`); the server checks its own record again. Closing because the customer could not be
reached is not offered: the owner has not approved how many tries and how much waiting that needs, and the
screen says so. No number is in the code.

Staff can also ask the customer in the app if Fixora should go on looking (`askHomeowner`, G-ID-009-4): one fixed
question on the customer's page of the request, no text to type. It is off while a question waits for an answer.
An answer counts as a talk with the customer; no answer counts as nothing. What the customer said last comes
from the server (`homeowner_wish`), and a word this screen does not know is read as a missing one: the close
and the question stay off.

The takeover (`takeOverServiceRequest`) is a staff power action and cannot be undone: on
`AUTH_RECENT_SIGN_IN_REQUIRED` the app raises the "sign in again to confirm it is you" notice and the gate
shows the sign-in form in place, as for the credential screens' block clear; the typed code is kept and
the same request is sent again after the sign-in. A visit under way is refused by the server and the
screen says no operation resolves it today (OD-FUL-008-01). The link to an operations case is Part 2
(`src/lib/dispatch/case-link.ts`): one confirmed command opens the request's dispatch case or shows the
working one the server names, as a link to the case workspace, where a takeover is
proposed and carried out as a recorded manual action; while a case is linked the workbench withdraws its
own takeover (G-OPSW-006-5, option A). Rule R-1 applies: on stubs only.

## The claims list and the claim workbench (FIX-OPSW-009 Part 1)

`/ops/claims` lists the claims in one state as Trust & Risk returns them (`listClaims` by `status`: at
most 50, oldest opened first; the screen says when more exist), opens a claim by identifier, and opens a
new claim on a work order (optionally naming one of its incidents; nothing else is taken, OD-W6-16).
`/ops/claims/{claimId}` reads one claim with its evidence references and steps (`getClaim`). Nine Trust &
Risk operations are called, only from `src/lib/claims/claim-api.ts`, with the review screens' mechanics.
The pages mount on `risk.claim.read`; the case workspace links a `CLAIM` case here.

What is offered is `claimOffer(status)` in `src/lib/claims/offer.ts`, held by `offer.test.ts` to the
domain's chain: `OPEN` evidence and withdraw; `EVIDENCE_GATHERING` evidence, submit for review and
withdraw; `REVIEW` decide; `DECISION` the remediation step; `REMEDIATION` close; `CLOSED` nothing. The
remediation step has no content: no rework, refund, credit or insurance action exists here. While the
claim is not `CLOSED` the screen states that the payout of its work order is held (the OD-W6-16
placeholder) and shows no payout and moves no money (G-OPSW-009-2). The outcome is a typed code checked
against the contract's pattern; with no approved outcome list the server refuses every decision and the
refusal is shown (G-OPSW-009-1). Decide, close and withdraw are power actions: on
`AUTH_RECENT_SIGN_IN_REQUIRED` the gate's sign-in, then the same request with the same key. The opener's
decision and withdrawal are refused by the server in Production and shown. Rule R-1 applies: on stubs
only.

## Live refresh (FIX-OPSW-014; OD-W8-20 A)

The queue page and the case workspace open a status stream once their first read answered
(`src/lib/use-live-refresh.ts`): `streamOpsQueueEvents` and `streamOpsCaseEvents`, through this
application's own server like every call (the forwarder passes a declared stream through as it
arrives; the browser sends its cookie and holds no credential). A stream only says "read again":
every `sync` and every `changed` calls the screen's own read, and the reader hands over nothing a
notice carried, so nothing is shown that a read did not answer. There is no timer: a stream the
server ended is opened again at once; a broken or refused one is opened again when the browser is
back online, when the tab is visible again or on Refresh. One line says whether live refresh is
connected. The API mounts the two streams only where its three `API_SSE_*` values are set; without
them this application's server answers "no stream" and the screens work by Refresh as before. No
value is set by this application. Notices do not cross API processes yet: a case the worker opens is
seen at the next `sync`, Refresh, focus or reconnection (G-OPSW-014-1).

## The complaints and incidents (FIX-OPSW-009 Part 2)

Trust & Risk lists complaints and incidents by work order only, so `/ops/complaints` and
`/ops/incidents` read nothing until a work order identifier is typed (`listComplaints`, `listIncidents`:
at most 50, newest first; the screen says when more exist; G-OPSW-009-3). Each page also opens a new
record on a work order: a complaint with what it is about (the job, the technician or the contractor)
and a category from a list; an incident with a reason from a list and when it occurred (the time of
the person's own computer, sent as an instant). No text and no party is taken. The lists are the
working lists of 2026-12-02 (`src/lib/risk-lists.ts`), because no read gives the server's list: the server
refuses a code that is not on its active list, or every code while none is active, and the refusal is
shown (G-OPSW-009-4). `/ops/complaints/{complaintId}` offers the one step the state
allows (`complaintOffer` in `src/lib/complaints/offer.ts`, held by `offer.test.ts` to the domain's
machine: triage, investigate, propose a resolution, resolve, close), to a holder of
`risk.complaint.advance`; a step carries no content and each statement says nothing follows from it
(OD-W6-15 placeholder). `/ops/incidents/{incidentId}` shows the record; an incident has no step. Eleven
Trust & Risk operations are called, only from `src/lib/complaints/complaint-api.ts` and
`src/lib/incidents/incident-api.ts`, with the claim screens' mechanics and refusal texts. The pages
mount on `risk.complaint.read` and `risk.incident.read`; the case workspace links a `COMPLAINT` case to
its workbench. Rule R-1 applies: on stubs only.

The complaints page starts with what customers reported about completed work (`listOpenCustomerConcerns`,
Service Execution's staff read of FIX-HO-014 Part 3), for a holder of `work-order.staff-read`; anyone
else is told that their account cannot read it, and nothing is asked. It is oldest first, one page at a
time, with the job's state and the customer's own words in full (OD-HO-014-01: each read is audited by
the server). Once the server refuses the read, what was shown leaves the screen. "Open a complaint"
fills only the work order reference into the form and shows the complaints that job already has; it is
off while the form is being confirmed or sent. No statement can be marked as handled: it is listed until
the job is closed (G-HO-014-1), and the page says so. No count of it is on the home, which reads no
audited list (FIX-OPSW-011 D-12).

## The payment and payout workbenches (FIX-OPSW-008)

`/ops/payments` lists Commerce's open reconciliation items (`listReconciliationItems`: 50 a page, oldest
first; "Show more items" adds the next page and every later read takes the same pages again, so an item that
somebody works on stays; each item has a short reference, which a payment's page names too; of reports nobody could read it shows some, says of how many, and reads
all of them with `listUnreadableProviderEvents`) and the `PAYMENT` queue's cases (needs `ops-queue.read`; the page
says so without it), and opens a payment or a payout by identifier. `/ops/payments/{paymentId}` reads one
payment (`getPaymentAsStaff`): its holds, charge, refunds, disputes, requests to the provider, items and
payouts. `/ops/payments/payouts/{payoutId}` reads one payout (`getPayoutAsStaff`) and its payment. The
pages mount on `payment.staff-read`; `PAYMENT` and `PAYOUT` cases and a payment found by search link here.

Staff act straight from the payment (owner decision 2026-12-24). Twenty-eight Commerce staff commands are called,
only from `src/lib/payments/payment-api.ts`; none names a state. The list itself has three: closing an item
without a payment (`resolveUnmatchedReconciliationItem`, needs `payment.reconcile`), the end of an alert by two
people (`settleReconciliationItemOutside`), and a company's lost account (below). What is offered is
`src/lib/payments/offer.ts`, a presentation copy of Commerce's transition tables held to them by
`offer.test.ts`: charge, refund, ask the provider, confirm its answer, close an item; check, send and
retry a payout. "Charge again" is beside it in `charge-again.ts`: shown when the newest charge request is
over and the provider said it did not charge; whether the card may be charged again is the server's
answer. "Read the charge again" (`charge-check.ts`) is shown while an item says that a payout is missing
and shows a difference: the server sets the payout up only when the provider's amount equals the recorded
one. "Check the disputes" is shown while the payment reads `DISPUTED`; what the latest check found is
shown with the disputes, in the runbook's words (`dispute-check.ts`). Every action states its amount and effect before "Confirm". Every one but the payout check (whose
contract takes none) needs a reason, and the server requires two factors and a sign-in from the last 15
minutes. On `AUTH_RECENT_SIGN_IN_REQUIRED` the gate shows the sign-in form in place, then the
same request is sent with the same key.

- An answer that is not known yet is never shown as success: a 202 reads "Asked. The outcome is not known
  yet", a payout in `RELEASED` "has not reported it paid", and Confirm is offered only for an answer
  the server shows (`provider_answer`, `provider_read`), which the statement repeats.
- Amounts are read, typed and formatted only in `src/lib/payments/money.ts`, on `@fixora/money`; no total
  or balance is computed.
- Every refusal has its own text (`src/lib/payments/refusals.ts`), held to Commerce's codes. A person who
  closed a dispute item of a payout sees the button and the server's `SECOND_PERSON_NEEDED` refusal in
  words: the screen does not work out that rule.
- **The one thing kept in the browser** (`src/lib/payments/release-keys.ts`): the request key of a payout
  release or a refund with no final answer, with its version and reason (and a refund's amount), in this
  tab's `sessionStorage` (`fixora.ops.pending-requests`), bound to the person. The server recognises the
  request only by that key, so "Ask again" works after a reload and never makes a second release or refund;
  until it is answered no new one can be written beside it. It is removed when the request is answered for
  good, and at sign-out (here or in another tab) or a person change; it is never in a URL, a log or a
  report. Without it a pending release waits for a person and has no button.
- **A refund that did not go through** (`src/lib/payments/refund-offer.ts`, tested as a table): one the
  provider declined or did not take is sent again as one new refund, one that was never sent is withdrawn, and one whose outcome is unclear is
  checked with the provider. When that read shows it as paid, a person confirms exactly that read. A refund is
  tied to its request by `refund_id` only, never by its amount.
- **A charge that may have been made after all, and a hold of another amount than asked**
  (`src/lib/payments/read-offer.ts`, tested as a table): checked with the provider, then confirmed by naming
  exactly the read that is shown. A charge is confirmed when the provider shows it as made; a hold when it is
  gone, which ends the payment. Both steps are the same two forms as for a refund
  (`src/components/payments/provider-read-forms.tsx`), so what is sent and what is said about it exist once.
- **A lost refund is settled only by the server's answer to the same request,** never by a read: a refund on
  the record names no request, so two of one amount cannot be told apart (G-OPSW-008-6).
- **An alert that money may be in the wrong place** (`src/components/payments/settle-outside.tsx`,
  `settleReconciliationItemOutside`; `docs/implementation/FIX-COM-005-alerts-plan.md`): one person cannot
  close it. In the place of the close form, on the payment and in the list, one person states how it ended at
  the provider (`src/lib/payments/outside.ts`), and another confirms or that person takes it back. The page
  follows the server's `outside` and works out nothing itself; a statement that something overtook is shown as
  such.
- **A lost customer record or company account** (`src/lib/payments/lost-records.ts`, plan section 4c). When
  the provider's answer was lost, staff look for the record, confirm the one that was found, or send the
  same request again: `recoverCustomerRecord` on the payment's page (`payment.reconcile`),
  `recoverPayeeAccount` on the list (`payee.onboard`). "None found" is always shown as no proof. One press
  is one request: these two take no `Idempotency-Key`, and nothing is sent again by itself.
- **A company's setup address** may come with the answer to "send again". It is shown once, as text to
  copy (`src/components/payments/setup-address.tsx`), and is never a link, stored, logged or reported.
  When it was lost or ran out, a holder of `payee.onboard` makes a new one on the company's page
  (`src/components/payments/company-payment-setup.tsx`, `renewPayeeOnboardingAddress`; G-COM-002-11 a): one
  press is one request, and a member of the company is refused by the server.
- **The start of a company's payment setup** (`startPayeeOnboarding`; G-COM-002-7) is in the same section, for
  a holder of `payee.onboard`. What the section offers follows `getPayeeSetup` (`payment.staff-read`): the start
  for a company without an account, a plain sentence instead of a button where the environment withholds it, a
  link to the payments page while an open item comes first, and a new address once the account is there. A
  repeated start makes no second account: the server repeats its open request. Without `payment.staff-read` only
  the new address is offered.

Rule R-1 applies: on stubs only, test money only.

## Configuration

Runtime keys as for every web client (`.env.example`). The keys below are optional to the application:
it starts without them. The manifests of Development and Staging carry the public ones. Public:
`PUBLIC_API_BASE_URL` (the API origin; with the identity provider only this application's server
calls it), `PUBLIC_AUTH_PROVIDER` (`none`, `fixture` in development only, or the identity provider),
`PUBLIC_EVIDENCE_ORIGIN` (FIX-OPSW-005, hand-off H-11: the origin of the signed evidence links; without
it the review screens show counts and types, not media) and `PUBLIC_CONTRACTOR_APP_ORIGIN`
(FIX-OPSW-007: the contractor application's origin, before the path of an invitation link; without it the
screen shows the path only). Server only, required together with the
identity provider (FIX-SEC-005): `STAFF_APP_ORIGIN` (this application's exact public origin),
`STYTCH_PROJECT_ID`, `STYTCH_SECRET` (sealed by the owner) and `STYTCH_ENV`; and, on a local machine
and in the browser suite only, `STAFF_PROVIDER_API_ORIGIN` (a loopback stub of the provider's API,
refused unless `APP_ENV=development` and no `RAILWAY_*` variable is set, so never on a deployed service,
Development included). Without them the app shows `not_available` and calls nothing;
`/health` still answers, and answers 503 when the provider is selected without its server keys.

### The edge check (FIX-SEC-005 Part 3; ADR-0015)

The request hook (`src/proxy.ts`) runs the edge check first, on every request but `/health` (the
hosting platform's probe does not come through the edge), static assets included: the request must
carry a valid Cloudflare Access assertion (`Cf-Access-Jwt-Assertion`: RS256, signed by a key the
team's own endpoint publishes, issued by the team for this application's audience tag, inside its own
validity window). Anything else is answered `403 Forbidden` with no detail, or `503` when no signing
key could be read at all, before a page, a session route or the forwarder is reached, so a request
that goes around the edge to the hosting platform's address gets nothing. Server-only keys, set
together, neither a secret: `STAFF_EDGE_ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`) and
`STAFF_EDGE_ACCESS_AUDIENCE`. Without them a deployed service (any `RAILWAY_*` variable) and every
environment but Development refuses every request; only a local machine in Development runs with the
check off. A refusal is written to standard error as one structured line per reason at most every ten
seconds (`staff_edge_access_refused`, the service, a closed reason, a count), never anything of the
request. The check stands in front of, never instead of, this application's own sign-in, second
factor and session rules. The verifier is `@fixora/platform-security/edge-access`; the shared
composition is `staffAppEdgeAccess` of `@fixora/platform-auth-stytch/staff-app`. No hostname is bound
yet: binding, the manifests and the live proof follow the owner's OD-W8-13 actions.

## The backend-for-frontend (FIX-SEC-005 Part 1; ADR-0013 option C)

With the identity provider the browser never holds a provider session. This application's Next.js
server does:

- `src/app/session/[[...action]]/route.ts` serves the sign-in routes (`GET /session`,
  `POST /session/email-code`, `POST /session/email-code/confirm`, `GET /session/second-factor`,
  `POST /session/second-factor/enrolment`, `.../enrolment/confirm`, `.../challenge`,
  `POST /session/sign-out`), and `src/app/api/v1/[...path]/route.ts` forwards the nine operations of
  `src/lib/server/forwarded-operations.ts` (the ones this app calls; a scan keeps the two equal) to
  `fixora-api` server to server with `Authorization: Bearer <session JWT>`. Anything else is 404 and
  reaches nothing. Both hand the request to `@fixora/platform-auth/staff-session`; the vendor calls are
  `@fixora/platform-auth-stytch`'s server adapter, composed in `src/lib/server/staff-session.ts`.
- The browser holds one cookie, `__Host-fixora-ops`: `Secure`, `HttpOnly`, `SameSite=Strict`, host-only,
  its lifetime the time left of the 8-hour staff session. Its value is a random key of the server's
  in-memory session store, renewed at sign-in, and removed at sign-out, when the provider ends the
  session and when the API answers `AUTH_SESSION_TOO_OLD`. With `REDIS_URL` set the store is Redis and the
  entries are sealed under a key only the cookie holds, so a restart or a second replica keeps the
  sessions (FIX-SEC-005 Part 3c, ADR-0022); without it a restart of the process signs every staff member out
  (G-SEC-005-2), and a Redis that cannot answer makes the session routes answer 503.
- Every state-changing request (`POST` and the other non-`GET` methods) must carry `Origin` equal to
  `STAFF_APP_ORIGIN` and, when the browser sends it, `Sec-Fetch-Site: same-origin`; otherwise 403 and
  nothing is called. Every answer is `Cache-Control: no-store`. Nothing logs a token, code, secret or
  address.
- In the browser, `@fixora/auth-client/server-session` talks only to `/session`, and the API client
  calls this origin with `credentials: 'same-origin'`. No vendor SDK is loaded, and the CSP's
  `connect-src` is `'self'`. Signed evidence links are still fetched by the browser from the storage
  origin; nothing uploads through the layer, and the only answers passed through as they arrive are
  the two status streams of live refresh (below).
- The API, its CORS policy and its lack of CSRF controls do not change; the API still decides every
  factor, age and recency rule. The layer grants nothing.

## Not working live yet, and why

The shell is proven in the repository, not on a deployed environment. Missing (FIX-SEC-005 Part 3 and
the owner actions of OD-W8-13): a hostname for `operations-web` behind Cloudflare Access with origin
lock (ADR-0015), the variables of "Configuration" on the service, and the AC-14 live proof. With the
backend-for-frontend the staff origin needs no entry in `API_CORS_ALLOWED_ORIGINS` and none in the
identity provider's authorised domains, because the browser calls neither (FIX-SEC-005 plan section 7,
to be confirmed with the owner before the cue). The server enforces staff multi-factor and the 8-hour
staff session on every `/manage` route (FIX-SEC-004 Part 1). Rule R-1 above applies.

## Pages hold no data

The gate is a client component, so a server component's output would travel in the document to a visitor who
is not admitted. Every component file under `src/app/` except the root layout is therefore a client component
(`'use client'`), not async, with no data import: a scan enforces it (`src/lib/source-scan.test.ts`). A page holds
no data and no text about a person; protected data is read through the API, which authorises it.

## Session and tokens

The application's server keeps the provider session (ADR-0013 option C, FIX-SEC-005; see "The
backend-for-frontend" above); the browser holds only the HttpOnly cookie. Fixora code writes nothing to
`localStorage`, a script-readable cookie, a URL, a log or a report, and nothing to `sessionStorage` but the
request key of a payout release or a refund with no final answer (FIX-OPSW-008, above; the development fixture also
keeps its test token there) (`src/lib/source-scan.test.ts`, `@fixora/staff-shell` `reporting.ts`). Staff sessions
are started at 8 hours (OD-HO-001-04 item 7) and the server refuses an older one (FIX-SEC-004 Part 1,
OD-OPSW-001-04 option (a)). Only the email-code method is offered, with the authenticator app as the
second factor, and the email send is login-only. The test provider is refused outside
`PUBLIC_APP_ENV=development`.

## Analytics catalogue (FIX-OPSW-015)

Every report goes through the redacting reporter (`@fixora/staff-shell`, `createReporter`): a kind, a closed
name, a route with no identifier, a closed state and, on an error, the correlation id that joins it to the
server's logs. Any other field drops the report, so no case text, name, address, code or identifier of a
record leaves the page. No vendor is chosen, so nothing is sent outside development (OD-W8-26 A). The
server's events and audit rows stay the record of what happened. `report-catalog.test.ts` compares the report
names and the action names below with the source: none missing here, none left over. It does not compare the
kind, the route, the time or the state.

| Name                              | Kind   | Route                   | When                                                                                                                                              | State                                  |
| --------------------------------- | ------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `access_denied`                   | error  | first path segment      | the gate refused the person (shell)                                                                                                               | the refusal                            |
| `access_check_failed`             | error  | first path segment      | the gate could not ask the server (shell)                                                                                                         | the failure                            |
| `sign_in_failed`                  | error  | `/`                     | a sign-in step was refused (shell)                                                                                                                | the failure                            |
| `second_factor_enrolled`          | funnel | `/ops`                  | an authenticator was set up (shell)                                                                                                               |                                        |
| `second_factor_verified`          | funnel | `/ops`                  | the second factor was confirmed (shell)                                                                                                           |                                        |
| `second_factor_failed`            | error  | `/ops`                  | a second-factor step was refused (shell)                                                                                                          | the reason                             |
| `session_limit_reached`           | error  | first path segment      | the server ended a staff session for its age (shell)                                                                                              |                                        |
| `queue_opened`                    | funnel | the list's route        | a list screen opened (section 15): AI review, credentials, dispatch, exceptions, a queue, claims, complaints, incidents, payments                 |                                        |
| `case_opened`                     | funnel | the record's list route | a record screen opened (section 15): a review, a technician, a company, a request, a case, a claim, a complaint, an incident, a payment, a payout |                                        |
| `queue_list_load_failed`          | error  | `/ops`                  | the home's queue counts could not be read                                                                                                         | the refusal                            |
| `review_count_load_failed`        | error  | `/ops`                  | the home's AI review count could not be read                                                                                                      | the refusal                            |
| `queue_load_failed`               | error  | `/ops/queues`           | a queue's cases could not be read                                                                                                                 | the refusal                            |
| `case_take_submitted`             | funnel | `/ops/queues`           | a take from the queue was accepted                                                                                                                | `take:ok`                              |
| `case_take_refused`               | error  | `/ops/queues`           | a take from the queue was refused or failed                                                                                                       | `take:refused` or `:failed`            |
| `case_load_failed`                | error  | `/ops/cases`            | the case could not be read                                                                                                                        | the refusal                            |
| `manual_actions_load_failed`      | error  | `/ops/cases`            | the case's manual actions could not be read                                                                                                       | the refusal                            |
| `timeline_load_failed`            | error  | `/ops/cases`            | the timeline, or a later page of it, could not be read                                                                                            | the refusal                            |
| `case_age_load_failed`            | error  | `/ops/cases`            | the case's age could not be read                                                                                                                  | the refusal                            |
| `staff_list_load_failed`          | error  | `/ops/cases`            | the assignee list could not be read                                                                                                               | the refusal                            |
| `audit_trail_load_failed`         | error  | `/ops/cases`            | an audit trail could not be read                                                                                                                  | the refusal                            |
| `case_assigned`                   | funnel | `/ops/cases`            | a take or an assignment was accepted (section 15)                                                                                                 | `<action>:ok`                          |
| `case_action`                     | both   | `/ops/cases`            | another case command was accepted (funnel); any case command was refused or failed (error)                                                        | `<action>:ok`, `:refused` or `:failed` |
| `manual_action_started`           | funnel | `/ops/cases`            | a manual action was proposed or authorized (section 15)                                                                                           | `<action>:ok`                          |
| `manual_action_execution_sent`    | funnel | `/ops/cases`            | the server accepted an execution; its outcome is not known yet                                                                                    | `execute:ok`                           |
| `manual_action_rejected`          | error  | `/ops/cases`            | a manual action step was refused or failed (section 15)                                                                                           | `<action>:refused` or `:failed`        |
| `review_load_failed`              | error  | `/ops/ai-review`        | the review lists could not be read                                                                                                                | the refusal                            |
| `ai_review_completed`             | funnel | `/ops/ai-review`        | an action that ends a review was accepted (section 15)                                                                                            | `<action>:ok`                          |
| `review_action`                   | both   | `/ops/ai-review`        | a review was started or routed (funnel); any review action was refused or failed (error)                                                          | `<action>:ok`, `:refused` or `:failed` |
| `credential_load_failed`          | error  | `/ops/credentials`      | the queue, a later page of it, a technician's or a company's record, the skills or the working times could not be read                            | the refusal                            |
| `credential_review_completed`     | funnel | `/ops/credentials`      | a credential decision was accepted (section 15)                                                                                                   | `<action>:ok`                          |
| `credential_action`               | both   | `/ops/credentials`      | a company, an invitation or a case was made or cancelled (funnel); any command of these screens was refused or failed (error)                     | `<action>:ok`, `:refused` or `:failed` |
| `dispatch_load_failed`            | error  | `/ops/dispatch`         | the exceptions or a request could not be read                                                                                                     | the refusal                            |
| `dispatch_override_completed`     | funnel | `/ops/dispatch`         | a dispatch command was accepted (section 15)                                                                                                      | `<action>:ok`                          |
| `dispatch_action`                 | both   | `/ops/dispatch`         | a case was opened about a request (funnel); any dispatch command was refused or failed (error)                                                    | `<action>:ok`, `:refused` or `:failed` |
| `needs_person_load_failed`        | error  | `/ops/exceptions`       | the needs-person records could not be read                                                                                                        | the refusal                            |
| `refused_completions_load_failed` | error  | `/ops/exceptions`       | the refused completions could not be read                                                                                                         | the refusal                            |
| `rejection_paths_load_failed`     | error  | `/ops/exceptions`       | the rejection paths could not be read                                                                                                             | the refusal                            |
| `ended_assignments_load_failed`   | error  | `/ops/exceptions`       | the ended assignments could not be read                                                                                                           | the refusal                            |
| `job_failures_load_failed`        | error  | `/ops/exceptions`       | the job failures could not be read                                                                                                                | the refusal                            |
| `search_performed`                | funnel | `/ops/search`           | a search was answered (section 15)                                                                                                                | `<key kind>:ok`, never the text        |
| `search_refused`                  | error  | `/ops/search`           | a search was refused or failed                                                                                                                    | `search:refused` or `:failed`          |
| `claim_load_failed`               | error  | `/ops/claims`           | the claims or a claim could not be read                                                                                                           | the refusal                            |
| `claim_action_completed`          | funnel | `/ops/claims`           | a claim command was accepted (section 15 `claim_state_changed`)                                                                                   | `<action>:ok`                          |
| `claim_action`                    | error  | `/ops/claims`           | a claim command was refused or failed                                                                                                             | `<action>:refused` or `:failed`        |
| `reported_problems_load_failed`   | error  | `/ops/complaints`       | the problems customers reported could not be read                                                                                                 | the refusal                            |
| `complaint_load_failed`           | error  | `/ops/complaints`       | the complaints or a complaint could not be read                                                                                                   | the refusal                            |
| `complaint_action_completed`      | funnel | `/ops/complaints`       | a complaint command was accepted                                                                                                                  | `<action>:ok`                          |
| `complaint_action`                | error  | `/ops/complaints`       | a complaint command was refused or failed                                                                                                         | `<action>:refused` or `:failed`        |
| `incident_load_failed`            | error  | `/ops/incidents`        | the incidents or an incident could not be read                                                                                                    | the refusal                            |
| `incident_action_completed`       | funnel | `/ops/incidents`        | an incident was opened                                                                                                                            | `open_incident:ok`                     |
| `incident_action`                 | error  | `/ops/incidents`        | opening an incident was refused or failed                                                                                                         | `open_incident:refused` or `:failed`   |
| `payment_load_failed`             | error  | `/ops/payments`         | the open items, the payment cases, a payment or a payout could not be read                                                                        | the refusal                            |
| `payment_action_submitted`        | funnel | `/ops/payments`         | a payment or payout command was accepted; an accepted request to the provider is not its outcome                                                  | `<action>:ok`                          |
| `payment_action`                  | error  | `/ops/payments`         | a payment or payout command was refused or failed                                                                                                 | `<action>:refused` or `:failed`        |
| `payment_exception_resolved`      | funnel | `/ops/payments`         | an item was closed, or a confirmed provider answer was applied (section 15)                                                                       |                                        |
| `live_refresh_connected`          | funnel | the screen's route      | a queue's or a case's status stream connected                                                                                                     |                                        |
| `live_refresh_lost`               | error  | the screen's route      | a status stream was lost; Refresh still reads                                                                                                     |                                        |

The actions (`<action>` in a state): `take`, `assign`, `escalate`, `note`, `resolve`, `close`; `propose`,
`authorize`, `execute`; `route`, `start`, `complete`, `conclude`, `safety_close`, `send_back`;
`create_company`, `invite_administrator`, `cancel_invitation`, `place_block`, `revise_skills`, `override_availability`,
`start_verification`, `verify_credential`, `reject_credential`, `confirm_step`, `payment_readiness`, `approve`,
`reject_technician`, `activate`, `suspend`, `background_check`, `clear_block`; `start_matching`,
`generate_candidates`, `offer`, `take_over`, `ask_customer`, `record_contact`, `close_asked`, `open-case`; `open_claim`, `record_evidence`, `decide_claim`,
`claim_review`, `claim_remediation`, `claim_close`, `claim_withdraw`; `open_complaint`, `complaint_triage`,
`complaint_investigate`, `complaint_propose`, `complaint_resolve`, `complaint_close`; `open_incident`; `capture`, `refund`,
`ask_provider`, `confirm_answer`, `close_item`,
`state_item_outside`, `confirm_item_outside`, `withdraw_item_outside`, `evaluate`, `release`, `retry`, `ask_release_again`,
`ask_refund_again`, `charge_again`, `check_charge`, `send_same_again`, `start_payout_again`, `send_refund_again`, `withdraw_refund`, `check_refund`, `check_refund_list`,
`confirm_refund_paid`, `confirm_refund_failed`, `record_found_refund`, `take_back_found_refund`, `propose_refund_given_back`, `confirm_refund_given_back`, `withdraw_refund_given_back`, `check_charge_request`, `confirm_charge_made`, `check_hold`, `confirm_hold_gone`, `confirm_hold_made`, `confirm_hold_raised`,
`free_kept_hold`, `propose_kept_hold_charge`, `confirm_kept_hold_charge`, `withdraw_kept_hold_charge`,
`check_reported_charge`, `confirm_report_false`, `confirm_not_taken`,
`look_record`, `confirm_record`, `repeat_record`, `check_disputes`, `start_company_setup`, `new_setup_address` (the last two from a company's
page, so with the route `/ops/credentials`).

Section 15 names that are not sent, and why: `sla_risk_viewed`, because no goal for a case's age has been set
(OD-W8-05), so no screen shows a risk; `manual_action_completed`, because the screen learns that an execution was accepted and not
how it ended. The two evidence reads (review media, credential documents) show their refusal and send no
report: a source rule keeps the reporter out of the files that hold signed links.

## What is deliberately not here

Everything below is owned by later requirements and must not be added ahead of them:

- Every other queue, the case workspace, search and the other journeys of the specification (later
  requirements); the AI review queue and workbench are FIX-OPSW-005, the credential review queue and
  workbench FIX-OPSW-007, the dispatch exception list and workbench FIX-OPSW-006, the claims list and
  workbench FIX-OPSW-009, the payment and payout workbenches FIX-OPSW-008.
- A step-up screen of its own for power actions (FIX-OPSW-007's block clear and FIX-OPSW-006's
  takeover use the shared notice and the gate's sign-in form) and a recovery-code screen for a lost
  authenticator (the runbook's support path stands in).
- Staff provisioning, search, notifications, analytics beyond the reporter.
- Design tokens and UI components (`@fixora/design-system`, `@fixora/ui`, client requirements).
- The startup call that loads this client's configuration and its delivery to the browser. Typed
  configuration exists (`@fixora/platform-config`, FIX-PLAT-001): `.env.example` names the server
  runtime variables of the Next.js process and the `PUBLIC_*` values a browser may receive; both
  arrive with the client requirement that first consumes a value. Browser-bundle guardrails exist
  (FIX-SEC-001): the architecture suite rejects a browser-bound module that imports server
  configuration, Node-only code or `process.env`, or that names a `NEXT_PUBLIC_` key, and
  `pnpm bundles:check` inspects the built output after `pnpm build`.
- Health check path, deployment output mode, headers and edge configuration (FIX-OBS-001,
  FIX-DEP-001, FIX-DEP-004). FIX-SEC-002 declares this client's edge controls in
  `platform/security/edge/baseline.json` (applied at Cloudflare by FIX-DEP-004) and lets the API
  answer this client's browser calls only once its origin is listed in the API's
  `API_CORS_ALLOWED_ORIGINS`; the origin itself is an owner decision per environment.

## Boundaries

- Business rules and authoritative state live in the backend domains, never here (Architecture
  Constitution sections 16 and 17). Client caches, when they exist, are derived and may be stale.
- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- Only public, non-secret configuration may reach the browser bundle.
- Dependencies are declared only when the skeleton actually imports them; shared packages are
  added by the requirements that use them.

## Tests

`pnpm --filter @fixora/operations-web test` runs the unit, component, integration and contract tests.
`pnpm --filter @fixora/operations-web test:e2e` runs `e2e/` (Playwright over `next start` of the built app;
build first with `pnpm --filter @fixora/operations-web build`). The provider's backend API and the API are
real-shaped stubs served by HTTP servers inside the Playwright worker, which the app's server calls
(FIX-SEC-005); four consecutive loopback ports from `OPERATIONS_E2E_PORT_BASE` (3121 by default).
`e2e/specs/session-transport.spec.ts` proves the transport (AC-11, AC-12). `e2e/specs/baseline.spec.ts`
(FIX-OPSW-015) checks every page in every state; a new page needs a row in `e2e/screens.ts`, or it fails.
Root `pnpm test:e2e` builds and runs it with the shared harness's suites. The review journeys use a stateful,
real-shaped stub of the Diagnosis routes (`e2e/review-stub.ts`) that checks the bearer, the `Idempotency-Key`
and the closed set of body fields, run with axe (WCAG 2.2 AA rules) on every data screen. The credential
journeys (`e2e/specs/credentials.spec.ts`) use `e2e/credential-stub.ts`, a stateful stub of the Supply and
Trust & Risk staff routes held to the same checks plus the query. The dispatch journeys (`e2e/specs/dispatch.spec.ts`) use
`e2e/dispatch-stub.ts`, a stateful stub of the Fulfillment and Service Execution staff routes held to the
same checks. The stubs prove this
app, not the provider or the API; `apps/api/src/ops-review-chain.integration.test.ts` drives the same chain
against the real pipeline and the real `Authorizer`. Observability: reports go to the browser console in development and nowhere when deployed.
