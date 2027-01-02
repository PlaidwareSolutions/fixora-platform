# Staff second factor and the 8-hour staff session

| Item | Value |
| --- | --- |
| Owner | platform (FIX-SEC-004) |
| Implementation record | `docs/implementation/FIX-SEC-004-plan.md` |
| Applies to | Fixora staff using the operations console (`apps/operations`, Railway service `operations-web`) |
| Owner approval needed | Part 2 (the TOTP setting in the identity provider, section 4); resetting a staff member's authenticator (section 3) |

**Rule R-1 still stands.** `operations-web` is not live and no staff member may use real data in it
until Parts 1 to 4 of FIX-SEC-004 are merged, the Part 2 setting is on in the environment, and the
live proof (AC-14) is recorded. This runbook describes the controls as built; it does not lift R-1.

## 1. What the server enforces

Every route under `/api/v1/manage` refuses, before anything is read:

| Situation | Stable code | What the person sees |
| --- | --- | --- |
| The session began more than 8 hours ago, or the provider did not say when (OD-HO-001-04 item 7) | `AUTH_SESSION_TOO_OLD` | Signed out, with "Your staff session reached its 8-hour limit"; a new sign-in starts a new session |
| The session does not show two distinct known factor kinds with at least one authenticator (an authenticator-app code or a passkey); an email code with a password or with OAuth is not enough, and a passkey alone counts as one | `AUTH_MULTI_FACTOR_REQUIRED` | "A second sign-in step is required": set up an authenticator app, or enter its code |
| A staff power action (assigning roles, reinstating or closing a user, approving or activating a policy, placing or releasing a legal hold) without a sign-in in the last 15 minutes (item 6) | `AUTH_RECENT_SIGN_IN_REQUIRED` | Sign in again |

The values (8 hours, 15 minutes) are the founder's and live in `platform/auth/src/recent.ts`. Each
refusal is counted by operation and code in the API's refused-requests counter; no code, secret or
token is logged.

## 2. How a staff member enrols

1. Sign in to the operations console with the work email code. (The staff form never creates an
   account at the identity provider: an unknown address gets the same "code sent" answer and its
   code is refused.)
2. The console asks the server for access. If the server answers `AUTH_MULTI_FACTOR_REQUIRED`, the
   second-factor screen opens.
3. **First time:** choose "Set up an authenticator app". Scan the QR code, or type the key, into an
   authenticator app. Keep the recovery codes shown on that screen somewhere safe: they are shown only
   once. Enter the six-digit code the app shows and choose "Confirm and continue". An unconfirmed
   setup lapses after 10 minutes; start again.
4. **Every later session:** enter the six-digit code from the app.
   The first enrolment is trust on first use: whoever holds a fresh session of the account can enrol.
   Once an authenticator is set up, the console never starts another enrolment; replacing it goes
   through the support path (section 3).
5. The console asks the server again; the review screens open only when the server accepts the
   session.

If the screen says setting up is "not available yet", the identity provider project does not offer
authenticator apps in this environment (Part 2 not done): nothing was created; tell the engineering
lead.

## 3. Lost authenticator (support path)

There is no self-service recovery screen (FIX-SEC-004 D13).

1. The staff member tells their administrator (today: the engineering lead and the owner).
2. The administrator confirms who the person is by a channel other than the console (for example a
   call to a known number). Never by the email address alone.
3. The owner removes the TOTP registration through the provider's API, as below. The provider's
   dashboard (Users) shows the TOTP ID read only and has no button for it (seen 2027-01-01). No
   Fixora table holds the registration.
4. The owner records the reset (date, environment, who asked, who checked, who removed it) in the
   operations log that OD-W2-05 uses for audited manual steps. No secret goes in it.
5. The staff member signs in and enrols again (section 2). Old recovery codes no longer work.

### Removing the registration (the owner only)

The call is the provider's [Delete a TOTP](https://stytch.com/docs/api/delete-user-totp):
`DELETE /v1/users/totps/{totp_id}`, with the project ID and the project secret. The project secret
can change every user of that environment, so:

- Only the owner runs these steps, in their own terminal, with nobody watching the screen and no
  recording or screen sharing.
- The secret is pasted only at curl's hidden password prompt. Never put it on the command line (so
  never write `--user <project ID>:<secret>`), in a variable, a file, a chat or a ticket.
- Use an existing secret the owner holds. Do not rotate or delete one the services use.

These steps are for Development and Staging. Both use the provider's test tier, so a `test` ID alone
does not say which of the two it is. Production is not covered: stop and ask the engineering lead.

1. **Right environment.** In the dashboard, open the Fixora project and the environment of the console
   the person could not enter. Copy its project ID; it starts with `project-test-`. Anything else:
   stop.
2. **Right person.** In the same environment, under Users, find the person by their work email and copy
   their user ID (`user-test-...`).
3. **Look before changing anything.** Put the two IDs in, run it, and paste the secret when curl asks
   for the password; nothing is shown while you paste:

   ```sh
   curl -qsS --user '<project ID>' 'https://test.stytch.com/v1/users/<user ID>' |
     jq '{status_code, error_type, user_id, emails: [.emails[]?.email], totps: [.totps[]? | {totp_id, verified}]}'
   ```

   Go on only if `status_code` is 200, `user_id` is the one you copied, `emails` shows exactly the
   person confirmed in step 2 of the support path, and `totps` has an entry. An empty `totps` with
   status 200 means there is nothing to remove. An empty `totps` with any other status means nothing:
   the call failed.
4. **Remove.** Take the `totp_id` from that answer, not from a message. Enter the secret again:

   ```sh
   curl -qsS --request DELETE --user '<project ID>' 'https://test.stytch.com/v1/users/totps/<TOTP ID>' |
     jq '{status_code, error_type, user_id}'
   ```

   Expect `status_code` 200 and the same `user_id`. Repeat for each entry if there was more than one.
   Use only this path: a `DELETE` on `/v1/users/<user ID>` deletes the whole user.
5. **Check after.** Run the command of step 3 again. Expect `status_code` 200, the same person, and
   `totps` empty (`[]`). If there was no answer to step 4, this check tells you whether it worked.
6. Clear the clipboard (copy any other text) and close the terminal window.

**Follow-up (recommended, not built):** a command of its own in `scripts/staff`, beside
`staff-sign-in.mjs`, which already asks for the same project ID and hidden secret. Steps done by hand
can hit the wrong person or environment. The command should ask for the secret once, accept the test
tier only, take one person per run by work email and stop unless exactly one user matches, show what
it found and wait for a typed `yes`, remove only TOTP entries, check afterwards, and write the local
audit lines without the secret or the email. Until it exists, the steps above are the supported path.

A recovery code may be accepted by the provider, but the console does not offer a recovery-code
screen; using one is not a supported path until a requirement adds it.

## 4. The order of the parts, and the owner's Part 2 steps

The founder fixed the order (OD-OPSW-001-03, round 6 item 1): **Part 1** server enforcement; **Part 2**
the TOTP setting (owner, at the lead's cue); **Part 3** the enrolment and challenge screens; **Part 4**
the backend-for-frontend (ADR-0013 amendment). Between Part 1 and the Part 2 setting, staff cannot pass
any staff route; that is intended (R-1 bars real use anyway).

Part 2, when the lead gives the cue, in the identity provider dashboard of the Plaidware account, for
Development first and Staging when Part 1 is deployed there:

1. Open the Fixora project and select the environment (the Test environment Development uses).
2. In the frontend SDK configuration, enable the **TOTP** (authenticator app) product. Change nothing
   else.
3. Confirm Email OTP is still enabled.
4. Do **not** add the `operations-web` origin or set any variable on `operations-web` (hand-off H-3,
   barred by R-1).
5. Tell the lead the date and the environment; the lead records it in the progress report and the
   FIX-SEC-004 plan.

## 5. Second tab or device

A second tab shares the provider session of the first. A second device is a separate provider
session with its own start time and its own second factor. If one session is revoked (sign-out, or
the 8-hour limit), only that session ends; the next server call from it is refused and the console
shows the sign-in screen.
