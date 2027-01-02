# Authentication provider outage

**Owner:** customer-identity with platform (FIX-PROD-006). **Record:**
`docs/implementation/FIX-PROD-006-plan.md`. **Applies to:** an environment with
`AUTH_PROVIDER=stytch`; Production refuses Stytch's test environment. **Last drilled:** never
(FIX-PROD-004). **Escalation:** the platform on-call role; person not named (FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

## Symptom

Nobody can sign in or have a session checked: homeowners, technicians, contractors and staff alike.
Requests that need a session answer 503 `AUTH_PROVIDER_UNAVAILABLE` (retryable). It fails closed: no
request is let through without a verified session, and there is no session cache or bypass.

## Detection

| Signal | Where |
| --- | --- |
| 503 `AUTH_PROVIDER_UNAVAILABLE` on authenticated routes (a provider 429, 5xx, timeout of 5 s or malformed answer) | API responses |
| `http.server.requests` by `status_class` (5xx rising); `http.server.denied` counts only 401 and 403 | API telemetry |
| Log `authentication provider call failed` with `operation`, `outcome` and `http_status` | API logs; the staff applications' logs for a staff sign-in step |
| `auth.provider.calls` by `operation` and `outcome` | API only, and only when its log level is `debug`, until a metrics vendor is chosen. The staff applications' counts **cannot be seen today** (they log from `info`): use their log lines |
| Operations app, Job failures: `browser-sign-in-homeowner`, `-contractor` or `-technician`, code `BROWSER_SIGN_IN_FAILURES_REPORTED` | Those three sign in from the browser straight at the provider, and their app reports a failed step. **No app sends these reports yet.** See "A record of failing browser sign-ins" below |
| Log `browser sign-ins are failing, as the apps report it` with `app`, `failure` and `reports` | API logs, at most one line per app and kind in 10 minutes |
| The provider's public status page | provider |
| Alert | **none yet**: nobody is messaged (OD-W11-22: error-rate spikes) |

## First five minutes

1. Confirm the 503s carry `AUTH_PROVIDER_UNAVAILABLE` and that `/health/ready` is 200 (the database is
   fine). Read `outcome` in the log line: `credentials_rejected` is a Fixora-side cause (step 3 below);
   `provider_error`, `timeout`, `unreachable` and `throttled` point at the provider or the way to it;
   `unreadable` is an answer Fixora does not know (for example a disabled project, or a mistyped code under a name that is not listed): read `http_status`.
2. Check the provider's status page.
3. Note the UTC start time.
4. Do not loosen any authentication or authorization rule, and do not add a bypass, flag or test
   account: fail-closed is the rule (CLAUDE.md, ADR-0014).

## Steps

1. **Provider degraded or down:** wait; every request recovers on its own once the provider answers.
2. **Staff work during the outage:** staff cannot sign in either, so the audited staff script cannot
   be used. Anything urgent waits, or **[owner]** decides what is postponed and what customers are told.
3. **A Fixora-side cause** (a rotated or expired credential): **[owner]** sets the right value in the
   service's variables (`deploy/railway/README.md`); never in the repository.

## A record of failing browser sign-ins

The record is a hint: it comes from people's own browsers and nobody has confirmed it. In a full outage staff may not be
able to open the list at all.

1. **Sign in to that app yourself, once, with a test account.** This is the only proof, in both directions.
2. It fails: look at the provider's status page. If the provider is fine, compare the app's web address and public key with
   what the provider is set to accept. **[owner]** changes a setting there.
3. It works: it was somebody's connection or browser, a false report, or a fault that is over.

- **A record that has long been open says nothing about now.** Single unconfirmed reports can keep it open, and a real fault
  that begins then looks the same. So do step 1 for an old open record too.
- **A closed record is not a repair.** It closes when no report came for 24 hours, for example because nobody tried. The
  fault is over only after step 1 worked in that app.
- **No record is no proof that all is well.** It needs several reports within an hour, and some faults are never reported: a
  code that was sent and does not arrive, a provider call that never answers, a phone without a connection, an app without
  a public key.

## Verification

Sign-in works for each audience, tried once in each app; the 5xx share of `http.server.requests` falls back.

## Customers

Nobody can use the product while it lasts. **[owner]** decides whether and how customers are told.
