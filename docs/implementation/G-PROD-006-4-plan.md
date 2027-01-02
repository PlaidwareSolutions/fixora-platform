# G-PROD-006-4 - Plan (a signal when sign-ins fail in the browser)

**Status: option A, approved by the engineering lead. The API and worker part is built (section 7, step 1); no app sends
a report yet.** Read on `main` at `efd6453aa`. **Review tier: HIGH** (a route that needs no sign-in, beside the sign-in
path). The part for Fixora's own servers is built: `FIX-PROD-006-plan.md`, section 3.1. FIX-PROD-006 stays IN PROGRESS.

## 1. What exists

| App | Steps the browser sends straight to the provider | What the app does with a failure |
| --- | --- | --- |
| Homeowner | Email code (send, confirm), password (sign in, sign up, set, reset), passkey, resume after a page load | The sign-in form reports `sign_in_failed`; the sign-up, reset, address and passkey pages show it only |
| Contractor, technician | Email code (send, confirm), resume after a page load | The sign-in form reports `sign_in_failed` |
| Operations, Management | None. The app's own server asks the provider | A log line and a count on the server (section 3.1 of the FIX-PROD-006 plan) |

- **What the browser knows.** `packages/auth-client/src/adapters/stytch.ts` turns every failure into one of seven words:
  `invalid`, `expired`, `rate_limited`, `unavailable`, `cancelled`, `not_supported`, `weak_password`. `unavailable`
  covers the provider being down or unreachable, its script not loading, and a web address or public key it does not accept.
- **Where it goes.** To the app's reporter, which writes to the console in Development and nowhere else.
- **What reaches Fixora.** Nothing from these steps. The API asks the provider about every request that carries a
  session, so a full outage shows there as 503 and log lines. A fault that only the browser meets does not.
- **Alerts.** None. No monitoring service is chosen (G-9). The Operations page "Service exceptions" has the list "Job
  failures", where G-PROD-006-5 and G-COM-002-5 already open one record for a fault of a provider.
- **The limit of any screen.** Staff requests are checked at the same provider. In a full outage nobody can open the
  list; it helps when staff can still sign in. For a full outage only a message sent from outside helps: G-9.

## 2. Options

| | A. The app tells our API (recommended) | B. The provider's own event data | C. Our server tests the provider | D. Our server does the sign-in |
| --- | --- | --- | --- | --- |
| What it sees | What the browser meets: script, web address, public key, outage | Every failure that reached the provider; not one that never got there | Outage and our own secret, which the API's log lines already show. Not the browser's faults | Everything, as for staff |
| Abuse | Anybody can send. Bounded in section 3 | Low | None | A new target for guessing codes |
| Personal data | None | Its webhook carries the whole user record. What an event log entry holds is not fully documented | None | The address and the code pass our server |
| Cost | No new service | A Datadog or Loki service | Its secret in the worker as well | No new service |
| Effort | Medium | Medium, after a vendor choice | Small | Large: three apps, ADR-0013 |

**Why not B as the default.** The provider's public documents (read on 2026-12-31) describe webhooks for a user who was
created, changed or deleted, and none for a failed sign-in. Failures stand in its event log: 30 days in its dashboard, or
streamed to Datadog or Grafana Loki only. We found no documented way for our server to read it. It needs a vendor, a
retention period and a privacy decision, so it needs an owner. It can come with G-9. **C** adds little. **D** is a
change of architecture.

## 3. Option A

**The signal.** `POST /api/v1/auth/sign-in-failures`, no sign-in needed, answer always 202 for a well-formed body. Three
fields, each from a closed list; anything else is refused with 400 and stored nowhere:

- `app`: `homeowner`, `contractor`, `technician`
- `step`: `code_send`, `code_confirm`, `password`, `passkey`, `resume`
- `kind`: `unavailable`, `not_supported`, `rate_limited`, `send_refused`

A wrong or expired code, a wrong or weak password and a cancelled passkey are ordinary and are never sent.
`send_refused` is an `invalid` answer when a code is asked for: nobody has typed a code yet, so it may be our fault.

**Privacy (tests hold each line).** No address, phone number, code, password, token, user, session or page-load id, no
free text and no words of the provider.

- The request carries **no session**. The API client adds none where the contract asks for none, and a test holds this
  while a session is still held.
- The app builds the body from the closed lists and never copies the provider's answer into it.
- It gets a correlation id of its own, never the one of the person's action. The record gets one made by the server.
- Fixora's API log keeps no IP address, and this changes nothing there. The network in front of the API sees the
  address of the sender, as for every request.
- This is an operational signal, not analytics: the rule that the reporter's session id never reaches the API
  (OD-W7-21) stays, and the reporter is not used.

**Abuse and limits.** The signal is a hint, never a fact, and decides nothing about a person.

| Risk | Answer |
| --- | --- |
| Flooding | Every report is counted in memory, so a flood of one kind pushes no other out. What it causes is bounded: per app and API instance at most one opening and one renewal of the record in 10 minutes, one at a time (after a failed one, again after a minute at the earliest) |
| Filling the log | At most one line per app and kind in 10 minutes, with the count, at `warn`: visible at today's level. The API also writes its usual line per request at `info`, as for every route; the edge limit bounds that |
| A false record | Possible. At most three records exist (one per app), and each says that it comes from browsers and is not confirmed |
| Hiding a real fault | A record is unconfirmed and proves nothing about now. The runbook asks for a real sign-in |
| Limits per sender | Fixora's rate limiter counts signed-in people only. A limit per IP address belongs at the edge and waits for the owner's numbers (OD-SEC-002-01); the address is not taken into the signal |

**False alarms.** One person with a blocker or a bad connection also gets `unavailable`. So a record opens only after
**3 reports of `unavailable` or `not_supported` for one app within 60 minutes** on one instance. A page load sends each
step and kind once, so one person must load the page three times. Each instance counts for itself and starts again at a
restart: with N instances up to 2N + 1 reports can be needed. A higher number would stay silent in a pilot with few
people; the price is a record that is now and then about one person's connection. A report that cannot be sent is not
kept for later, so a phone that was offline tells nothing. `rate_limited`, `send_refused` and everything at the passkey
step are counted and logged and open no record. **One** report of `unavailable` or `not_supported` moves the last time
of a record that is open, so a lasting fault with few people does not close; it opens nothing.

The 3, the 60 minutes, the 10 minutes, and the 24 hours below are **demo values for the owner** (OD-W11-22).

**In the code.**

1. `packages/auth-client`: `observeSignIn(provider, tell)` wraps a provider. One place sees every step, also those
   that do not go through the session controller. A failing `tell` changes no outcome and is never waited for.
2. The three apps' `sign-in-provider.ts`: use it. Not with the test sign-in.
3. `apps/api`: the route, the log line, the counter `auth.browser_sign_in.failures` (`app`, `step`, `kind`;
   visible only at `debug`, as every count is until G-9), and the record.
4. `apps/worker`: a small job closes a record after 24 hours without a new report. Closed means "no more reports", not
   "repaired".

The path stands under `/api/v1/auth`, where the edge baseline already allows requests without a sign-in.

## 4. How staff see it

On the list that exists: Operations, "Service exceptions", "Job failures". Job type `browser-sign-in-homeowner`,
`-contractor` or `-technician`; code `BROWSER_SIGN_IN_FAILURES_REPORTED`. No new screen, table or permission. The text
above the list says that such a row is unconfirmed and asks staff to try a sign-in. A closed record is kept for one year
under the existing class `resolved-job-failure`, so no retention period is chosen. The runbook
`docs/runbooks/authentication-provider-outage.md` gets the row, and what to look at: the web address and the public key
at the provider, then its status page. Nobody is messaged until G-9.

## 5. When the checklist row is met

The row stays open until the technician app is in. Its own words then decide: if they ask that a person is told, it stays
blocking until G-9 and says what is built. The engineering lead decided this; no criterion is narrowed. The proof:

| | Proof | Where |
| --- | --- | --- |
| 1 | Every step of the three apps sends the right kind, or nothing for an ordinary refusal | Stubs: unit tests and the browser suites |
| 2 | No personal data: body, headers, log lines, count and record are searched for an address, a code, a token and a user id, also while a session is still held | Stubs and PostgreSQL |
| 3 | The bounds, the 3 in 60 minutes, one record per app, closing after 24 hours; a failing or slow API changes nothing in the sign-in | Stubs and PostgreSQL |
| 4 | With the provider's address blocked in a tester's own browser, three page loads with an attempt in one app open the record that staff see. No setting is changed | **Staging** |

**Only a live provider can show** which error names it sends for a web address or a key it does not accept. A name that
the adapter does not know reads as `invalid`; when a code is asked for, `send_refused` catches it, at a password it
stays unseen. These stay unseen as well: a code that was sent but never arrives, a provider call that never answers, an
app without a public key, and being limited while a sign-in is resumed.

## 6. ADR, contract, migration

- **ADR: not needed.** No new service, store, vendor or trust in a client: the signal decides nothing. B or D would need one.
- **Contract: yes.** One new operation in `contracts/api/openapi.yaml` and the generated client. No event.
- **Migration, permission, new variable, provider setting: none.** These values are constants until the owner sets them.
- **Threat model:** one new row for a route without a sign-in.

## 7. Order

1. API route, record, worker job and contract, with the threat-model and runbook rows. **Built.**
2. The wrapper and the homeowner and contractor apps. An API without the route answers 404, which the app ignores.
3. The technician app, once its files are free (they are held by #959).
4. Staging proof, then the checklist row.
