# Messaging provider outage

**Owner:** engagement with platform (FIX-PROD-006). **Record:**
`docs/implementation/FIX-PROD-006-plan.md`. **Applies to:** an environment that sends real email
(`EMAIL_PROVIDER=resend`); email is the only external channel (no SMS or push adapter, OD-W7-03).
Which provider and account Production uses is OD-W11-06. **Last drilled:** never (FIX-PROD-004).
**Rehearsed:** locally and in CI with a stand-in for the provider (drills 10 and 11 of
`docs/implementation/FIX-PROD-004-plan.md`). **Escalation:** the engagement on-call role; person not
named (FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

## Symptom

Emails (confirmations, notices) do not arrive. In-app notices are unaffected.

## Detection

| Signal | Meaning |
| --- | --- |
| `engagement email refused by the provider`; code `PROVIDER_UNAVAILABLE` (a 429); attempt `FAILED_TRANSIENT`, then the notice `FAILED_FINAL` | the provider refused, nothing was sent. An email is **not** sent again by itself; the failure is escalated and opens a `NOTIFICATION_FAILURE` case |
| `engagement email outcome unknown`; code `PROVIDER_OUTCOME_UNKNOWN` (a 5xx, a timeout or a lost connection); the notice stays `SENT` and its attempt has no outcome | the email may or may not have gone out; **never sent again**, so nobody gets it twice |
| Audit action `engagement.notification.stale-sent`, once per notice when the attempt has been open too long | the only flag of an unknown outcome: no case is opened and nothing counts it, so somebody must look (FIX-PROD-004 plan, section 5; the query is in `account-erasure.md`) |
| `engagement.notification.failed_final` **rising** | failed notices, all kinds together; it never falls, so watch the change and not the level |
| `engagement.commands{operation,result,error_code}` | the command counter (log exporter until a sink exists) |
| The daily and monthly sending caps of the account reached | the provider refuses until the next period |
| The provider's public status page | provider |
| Alert | **none yet**; OD-W11-22 names failed notifications; the count above exists (G-ENG-005-3), no alert uses it |

## First five minutes

1. Provider-wide (status page, every send failing) or Fixora-side (one template, the caps)?
2. Note the UTC start time.
3. Do not resend anything by hand and do not change a delivery's state in the database.

## Steps

1. **Provider refusing (429):** waiting does not send those notices; each ended `FAILED_FINAL` with an
   Operations case, and is decided as in step 2. New notices go out once the provider accepts again.
2. **Outcome unknown:** those notices stay `SENT` without an outcome by design. A later delivery report
   for them is refused (`ENGAGEMENT_DELIVERY_FACT_UNMATCHED`), because Fixora never learned the
   provider's message id. Whether a notice is sent again is decided per notice by a person through
   Engagement's own commands with the audited staff script (OD-W7-19 A; Development and Staging today,
   a Production target is gap G-PROD-006-1). Until decided, a final failure stays `FAILED_FINAL` and nothing is resent.
3. **Caps reached:** **[owner]** decides whether to raise them (spend, provider plan).
4. **A rejected template or address:** a code or data fix through review; never a hand edit.

## Verification

New sends succeed; the `engagement.commands` error codes stop; each failed notice and each notice
without an outcome from the outage has a recorded decision.

## Customers

A missed email can matter (a confirmation, a time change). **[owner]** decides whether customers are
told another way; any statement is worded with counsel where it is a legal notice (OD-W11-14).
