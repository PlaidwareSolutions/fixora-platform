# Messaging provider outage

**Owner:** engagement with platform (FIX-PROD-006). **Record:**
`docs/implementation/FIX-PROD-006-plan.md`. **Applies to:** an environment that sends real email
(`EMAIL_PROVIDER=resend`); email is the only external channel (no SMS or push adapter, OD-W7-03).
Which provider and account Production uses is OD-W11-06. **Last drilled:** never (FIX-PROD-004).
**Escalation:** the engagement on-call role; person not named (FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

## Symptom

Emails (confirmations, notices) do not arrive. In-app notices are unaffected.

## Detection

| Signal | Meaning |
| --- | --- |
| `engagement email refused by the provider`; code `PROVIDER_UNAVAILABLE` (a 429); delivery `FAILED_TRANSIENT` | the provider refused; retried |
| `engagement email outcome unknown`; code `PROVIDER_OUTCOME_UNKNOWN` (a 5xx or a timeout); delivery `UNKNOWN` | the email may or may not have gone out; **never retried**, so nobody gets it twice |
| `engagement.commands{operation,result,error_code}` | the command counter (log exporter until a sink exists) |
| The daily and monthly sending caps of the account reached | the provider refuses until the next period |
| The provider's public status page | provider |
| Alert | **none yet**; OD-W11-22 names failed notifications, and no failed-notification gauge exists (gap G-PROD-006-3) |

## First five minutes

1. Provider-wide (status page, every send failing) or Fixora-side (one template, the caps)?
2. Note the UTC start time.
3. Do not resend anything by hand and do not change a delivery's state in the database.

## Steps

1. **Provider degraded:** transient refusals retry on their own; wait.
2. **Outcome unknown:** those deliveries stay `UNKNOWN` by design. Whether a notice is sent again is
   decided per notice by a person through Engagement's own commands with the audited staff script
   (OD-W7-19 A; Development and Staging today, a Production target is gap G-PROD-006-1). Until
   decided, a final failure stays `FAILED_FINAL` and nothing is resent.
3. **Caps reached:** **[owner]** decides whether to raise them (spend, provider plan).
4. **A rejected template or address:** a code or data fix through review; never a hand edit.

## Verification

New sends succeed; the `engagement.commands` error codes stop; each `UNKNOWN` delivery from the outage
has a recorded decision.

## Customers

A missed email can matter (a confirmation, a time change). **[owner]** decides whether customers are
told another way; any statement is worded with counsel where it is a legal notice (OD-W11-14).
