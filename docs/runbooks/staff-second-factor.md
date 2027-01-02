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
3. The person makes sure that nobody else can open their work mailbox. If a phone or computer was lost
   or stolen, they first change the mailbox password and sign the mailbox out on every device.
4. The owner removes the TOTP registration and ends the person's open sessions with the command below.
   The provider's dashboard (Users) shows the TOTP ID read only and has no button for it (seen
   2027-01-01). No Fixora table holds the registration.
5. The owner records the reset (date, environment, who asked, who checked, who removed it) in the
   operations log that OD-W2-05 uses for audited manual steps. No secret goes in it.
6. The staff member signs in and enrols again straight away (section 2). Old recovery codes no longer
   work.

### Removing the registration (the owner only)

`scripts/staff/staff-remove-authenticator.mjs` calls the provider's API, among others
[Delete a TOTP](https://stytch.com/docs/api/delete-user-totp), for one person per run. It needs the
project secret, which can change every user of that environment, so:

- Only the owner runs it, in their own terminal, with no screen sharing or recording.
- The secret is typed or pasted only at the command's hidden question; nothing is shown. Never put it
  on a command line, in a variable, a file, a chat or a ticket.
- Use an existing secret the owner holds. Do not rotate or delete one the services use.

It serves Development and Staging. Production is refused: stop and ask the engineering lead.

1. In the dashboard, open the Fixora project and the environment of the console the person could not
   enter. Copy its project ID (`project-test-...`). Both environments use the provider's test tier and
   the command cannot tell them apart, so check the environment's name here.
2. From the repository, run it with that environment's name:

   ```sh
   node scripts/staff/staff-remove-authenticator.mjs --environment staging
   ```

3. Answer its questions: the project ID, the secret, and the work email of the person confirmed in step
   2 of the support path. None of the three is shown while you type or paste. It stops unless exactly one user has that address.
4. Read what it found: the environment and project ID, the person, the number of authenticator entries and of open
   sessions. Compare the user ID with the one the dashboard shows for the person. Type `yes` only if
   all of it is right; anything else changes nothing.
5. Wait for `DONE`. It is said only after a fresh read shows no authenticator entry and no open session.
   After `NOT DONE` or `NOT PROVEN`, do not run it again at once: another run also removes an
   authenticator the person has set up since. First ask them, by the channel of step 2 of the support
   path, whether they have set one up.
   - They have: stop here.
   - They have not, and the command said that one was set up during the run: tell the engineering lead
     before anything else.
   - They have not, and it did not say so: run the command again. If that does not help, tell the
     engineering lead.
6. Clear the clipboard (copy any other text).

The person is signed out everywhere they used this account in that environment, also in the other
Fixora apps. The user, the email address and every other sign-in method stay. The command adds two
lines to the staff script's local audit file (`~/.local/state/fixora-staff/`): the provider's user ID,
counts and the result, never the secret or the email.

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
