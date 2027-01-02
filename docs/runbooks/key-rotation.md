# Changing a key or a secret

**Owner:** platform (TM-I-10 in `docs/05-platform/security-threat-model.md`, FIX-PROD-006). **Applies to:** Development and Staging. Production does not exist yet; its two kinds are marked.

> **Status: not tried.** Written on 2027-01-01 from the code and the deployment files. "Not known" means that the repository does not say it: look it up at the provider before you start, and add the answer here.

This document holds names of settings only. Never write a value here, in a pull request, in a chat or on a command line. This repository is public: dates, end dates and where a key is kept belong in the owner's private record, not here.

## Who may do it

| Step | Who |
| --- | --- |
| Make, seal, revoke or delete a key at a provider, Railway, Cloudflare or GitHub | **[owner]** only |
| Say which services use it, watch the deployment, run the checks, write the record | the engineer on duty |

In Railway, Cloudflare, Stripe and Stytch open, change and delete only what is Fixora's. Before the first step, say aloud which project and which environment is on the screen.

## Before you start

1. **Planned or leaked?** Planned: pick a quiet hour and follow the order below. Leaked: start now, tell the platform on-call role, and use "If a key has leaked".
2. Find the kind in the tables below. Note every service that holds it.
3. Look at the three "not known" questions of that kind at the provider: can two keys be valid at once, who is told, does the old one end by itself.
4. Check that the service is healthy now. A fault that was there before must not be taken for a fault of the new key.

## The general order

**Two keys can be valid at once.** No outage is expected:

1. **[owner]** Make the new key beside the old one, with the same reach and no more. Note it in the private record.
2. **[owner]** Set it in Railway on **every** service of that row, as a sealed variable with the same name. A sealed value cannot be read back, so the owner keeps the old one until step 5.
3. Each changed service is deployed again. Wait until every one runs.
4. Run the checks of that row.
5. **[owner]** Only now revoke the old key at the provider. Run the checks once more: this shows that nothing still used it.

**Only one key is valid at a time.** Between the change at the provider and the end of the last deployment, calls with the old key fail. Plan for that gap, tell staff, and do steps 2 to 4 without a pause.

**To go back:** before step 5, seal the old value again on the same services. After step 5 there is no way back: make another new key and start again.

**What happens with a wrong value:**

- A **missing** or badly formed one stops the start, and the message names the setting, never the value. What each service does then: `railway-service-outage.md`.
- A **well-formed but wrong** one starts normally and fails only when it is used. So a green deployment proves nothing about the key. Only the check in the row does.

`node scripts/railway/apply.mjs verify --environment <name>` shows whether a sealed name is **present**. It never reads the value and cannot tell old from new.

## If a key has leaked

| Kind | What to do |
| --- | --- |
| Two keys can be valid at once: file storage, both pairs | Put the new one in first and revoke the old one as soon as the checks pass. It takes minutes longer and avoids an outage |
| The provider may keep only one, or it is not known: sign-in, AI, label reading, e-mail, payments | Look at the provider. If it can hold two, as above. If not, **[owner]** replaces it at once and accepts the gap |
| A webhook secret (e-mail, payments) | **[owner]** replaces it at the provider and in Railway in one go. Refused reports are sent again |
| Partner signing, unsubscribe links | The overlap would keep the leaked key valid, so do not use it. Partner: staff disable the integration; **[owner]** seals the new secret as under "Partner signing", steps 1 and 2; staff add the new reference **and retire the leaked one in the same step**; only then is the integration set up, tested and switched on again. With the two in separate steps both would sign for 7 days. Unsubscribe: seal the new key **alone** on both services; links already sent stop working |
| `DATABASE_URL`, `REDIS_URL` | The steps are not written here: call the platform on-call role and the **[owner]**. Neither store may have a public address, so first check that it has none: `node scripts/railway/apply.mjs verify --environment <name>` reports one, and the owner removes it |
| A key of a tool | **[owner]** revokes it at once. No running service uses it |

After it: look in the provider's own log for what the old key was used for.

## Keys of the running services

The names are those of `sealedVariables` in `deploy/railway/development.json` and `staging.json`. A name in the list is not proof that a value is set.

| Kind and settings | Services | In use | Two at once | How to see that it worked |
| --- | --- | --- | --- | --- |
| **Sign-in (Stytch):** `STYTCH_SECRET`; `STYTCH_PROJECT_ID` and `STYTCH_ENV` go with it and are not secret | `fixora-api`, `operations-web`, `management-web`, the same values | yes | Fixora holds one. At Stytch: not known | sign in and out as a homeowner and on both staff applications; no `AUTH_PROVIDER_UNAVAILABLE` |
| **Public sign-in token:** `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`. Public by design; change it only when the Stytch project changes | `homeowner-web`, `technician-web`, `contractor-web` | yes | not known | the sign-in page of each of the three sends a code |
| **File storage:** `R2_ACCESS_KEY` with `R2_SECRET_KEY`, always as a pair | `fixora-api` and `fixora-worker` | yes | yes: each token is separate | "File storage" below |
| **File storage of the AI worker:** the same two names, **its own token**, never the pair above | `fixora-ai-worker` | yes: `DIAGNOSIS_PROCESSING` is `on` in Development and Staging | yes | "File storage of the AI worker" below |
| **Diagnosis AI:** `DIAGNOSIS_ANTHROPIC_API_KEY` | `fixora-ai-worker` | no: provider `none` | not known | `ai-provider-outage.md`, Verification |
| **Label reading:** `LABEL_READING_PROVIDER_API_KEY`, **its own key with its own spend limit** | `fixora-api` | no: provider `none` | not known | one made-up label is read. The limit has to be set on the new key too |
| **E-mail, sending:** `EMAIL_PROVIDER_SECRET` | `fixora-worker` | no: provider `none` | Fixora holds one. At the provider: not known | one message to a test address arrives |
| **E-mail, reports:** `EMAIL_PROVIDER_WEBHOOK_SECRET` | `fixora-api` | no | Fixora holds one | a delivery report is accepted |
| **Payments:** `PAYMENT_PROVIDER_SECRET`; `PAYMENT_PUBLISHABLE_KEY` is not secret | `fixora-api`, `fixora-worker`, the same value | no: provider `unselected`; live keys are refused by the code | Fixora holds one. At Stripe: not known | a test payment is held and released |
| **Payment reports:** `PAYMENT_WEBHOOK_SECRET` | `fixora-api` | no | Fixora holds one. "Payment reports" below | a report is accepted |
| **Partner signing:** `INTEGRATION_SECRET_TEST_RECEIVER` and later names that start with `INTEGRATION_SECRET_` | `fixora-api`, `fixora-worker`, the same value | only for the partner run | **yes, built in** | "Partner signing" below |
| **Unsubscribe links:** `ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS` | `fixora-api` checks, `fixora-worker` signs | no, and **not in any deployment file yet** | **yes, built in** | "Unsubscribe links" below |

### Sign-in

The three services are deployed one after another. If Stytch does not accept two secrets at once, sign-in fails on each of them until its deployment has finished, and requests of people who are already signed in fail too: the API asks Stytch about every session. `authentication-provider-outage.md` tells what they see. What a new secret does to existing sessions at Stytch is not known. Fixora has no session key of its own to change: a staff session is sealed with a key made from that person's own cookie (ADR-0022).

### File storage

1. **[owner]** In Cloudflare, make a new R2 token: Object Read & Write, this environment's bucket only, with an end date. The operations token cannot make tokens.
2. **[owner]** Keep the old pair until the end.
3. **[owner]** Prove the new pair **before** Railway gets it, from a checkout of this repository:
   - `pnpm install` and `pnpm build` first. The script uses the built packages and refuses without them.
   - It reads `R2_<ENVIRONMENT>_ACCESS_KEY` and `R2_<ENVIRONMENT>_SECRET_KEY`, for example `R2_STAGING_ACCESS_KEY` and `R2_STAGING_SECRET_KEY`. These are not the names of step 4.
   - Enter each one so that it stays out of the shell history and off the screen: type `read -rs R2_STAGING_ACCESS_KEY`, press Enter, paste the value, press Enter, then `export R2_STAGING_ACCESS_KEY`. The same for the other one. Never write the value in the command.
   - `node scripts/cloudflare/r2.mjs prove --environment staging`.
   - `node scripts/cloudflare/r2.mjs prove --isolation` needs the pairs of **both** Development and Staging, four variables. Without the pair of the other environment leave it out and say so in the record: a sealed value cannot be read back.
   - Close the terminal window afterwards. That forgets the values.

   Small proof files stay in the bucket; that is expected. On Production only the owner decides to run it.
4. **[owner]** Seal both halves on `fixora-api` and `fixora-worker`. Change both halves before the service is deployed: one old and one new half is a wrong key.
5. Upload a picture as a made-up homeowner and open it again. `PROVIDER_REJECTED` with provider `r2` means a wrong pair (`r2-upload-failure.md`).
6. Wait at least 15 minutes, then **[owner]** revoke the old token. Links that were signed with the old pair live up to 900 seconds; whether a link outlives its token at R2 is not known.

### File storage of the AI worker

Nothing that is stored depends on the key. But with a wrong pair this service starts normally, and new files are not processed. So do it by itself, in a quiet hour, and stay until step 4 is done.

1. **[owner]** Make a new token of its own, with the same reach as above. Never use the pair of `fixora-api`.
2. **[owner]** Prove it **before** Railway gets it, as in step 3 above, with the same variable names.
3. **[owner]** Seal both halves on `fixora-ai-worker` before it is deployed.
4. At once, add one picture to a made-up case and watch it being processed. `media job failed` in the log: **[owner]** seals the old pair again immediately. The tries that are left can then still succeed (not tried).
5. **[owner]** Revoke the old token.

### Payment reports

Fixora checks a report against one secret only.

- **A new address at the provider has a secret of its own.** With `PAYMENT_WEBHOOK_SECRET` changed, reports to the old address are refused, and the other way round.
- Stripe's messages can carry several signatures while a secret is being changed, and the check accepts any that fits. How long Stripe keeps the old secret, and how that is started, is not known here.
- A refused report is sent again for up to 3 days. Use `payment-provider-outage.md` ("The reports are refused or stay away") to check, and `payment-webhook-resend.md` for older ones. Never use the command line's resend.
- Remove the old address only after a report to the new one was accepted.

### Partner signing

**These steps are for a real partner. There is none yet.** They do not work for the test receiver, which knows one secret only, under the fixed name `INTEGRATION_SECRET_TEST_RECEIVER`. Never change that one this way, and never delete it while `INTEGRATION_SCRIPTED_PARTNER` is on: both services need it to start. To change it, **[owner]** switches `INTEGRATION_SCRIPTED_PARTNER` to `off` on both, seals the new value under the same name on both, and switches it on again.

For a real partner:

1. **[owner]** Make a random secret of at least 32 bytes. Seal it under a **new** name that starts with `INTEGRATION_SECRET_` on both services. The name has to be in `sealedVariables` of both first: that is a pull request.
2. Wait until both services run with it, and give it to the partner. How that is done safely is not decided.
3. Staff with the right add the new reference on the Management screen. From now on messages carry both signatures, for 7 days (`INTEGRATION_SECRET_ROTATION_OVERLAP_MS`). After that only the new one is used, without a deployment.
4. The partner changes to the new secret within those 7 days and **confirms it**. Send a test delivery: it is acknowledged. During the 7 days that does not show which of the two the partner used.
5. Only after that, staff retire the old reference, and **[owner]** deletes the old variable from both services.

To go back before step 5: retire the **new** reference. Three secrets at once are refused.

Test 7 of `apps/api/src/vs-012-partner-integration.integration.test.ts` covers the two signatures inside Fixora. Its receiver knows both secrets, so it says nothing about the partner's side.

### Unsubscribe links

Not in use. Before the first use the name has to be added to `sealedVariables` of both services, by pull request.

The setting holds one or two keys, **the new one first**, the earlier one second. Each has a short id and at least 32 random bytes; the exact form is in `domains/engagement/src/domain/value-objects/unsubscribe-token.ts`.

1. **[owner]** Seal "new, old" on **`fixora-api` first**. Wait until it runs: it now accepts links of both keys.
2. **[owner]** Seal the same on `fixora-worker`. New links are signed with the new key. In the other order, people get links that the API refuses.
3. Press the link of a test message from before the change, and of one from after it. Both have to work.
4. Keep the old key as long as a link lives (`ENGAGEMENT_UNSUBSCRIBE_LINK_LIFETIME`, not decided). So do not change this key twice within that time: the setting has no third place, and the oldest links would stop working.

To go back after step 2: seal "old, new" on `fixora-worker`, and leave both keys on `fixora-api`.

## Database and Redis

| Setting | Held by | What is known |
| --- | --- | --- |
| `DATABASE_URL` | `fixora-api`, `fixora-worker`, `fixora-ai-worker`, as a reference to Railway's `postgres` | Nobody types the value. **The steps are not written here: call the owner** |
| `REDIS_URL` | the same three, `operations-web` and `management-web`, as a reference to Railway's `redis` | The same. Staff sessions are kept in Redis (ADR-0022): while it cannot be reached staff pages do not work, and if its content is lost all staff sign in again |
| `DATABASE_MIGRATION_URL` | `fixora-api`, **Production only** | The migration login. The pre-deploy step reads it, no running process does |

For the two Production logins the way is described, and not tried. **[owner]** sets a login's new password with `\password <role>` as the database's administrator (`deploy/railway/README.md`, "The two database logins") and then changes the variable. PostgreSQL keeps one password for a login, so new connections with the old one fail at once. For the migration login that matters only during a release. For the application login it is an outage until the services run again.

## Keys of the tools

None of these is used by a running service, so they can be changed at any time between two runs of the tool. A mistake stops the tool and not the product.

| Key | Used by | How to change it | How to see that it worked |
| --- | --- | --- | --- |
| **`fixora-ops`**, read as `CLOUDFLARE_API_TOKEN` and, for R2, as `CLOUDFLARE_R2_API_TOKEN` | the scripts in `scripts/cloudflare` | **[owner]** makes a new token with the same permissions, checks, then deletes the old one. What it may do is decided in `docs/implementation/FIX-DEP-005-plan.md`, section 2.1 | `node scripts/cloudflare/apply.mjs verify` and `node scripts/cloudflare/r2.mjs verify`, each with `--environment development` and `staging` |
| **`MERGE_QUEUE_TOKEN`** | the merge queue in GitHub Actions | **[owner]** `docs/implementation/merge-queue-2026-12.md`, section 5, with the same permissions | the next labelled pull request is merged. Without a token the queue does nothing, which harms nothing |
| **`OPENAI_API_KEY`** | `engineering-phase1-review.yml`, which is started by hand | **[owner]** new key, then replace the secret. Delete it if the workflow is no longer used | start the workflow once |
| **`GITHUB_TOKEN` of the progress page** | the Cloudflare Worker `fixora-progress-site` | **[owner]** `scripts/progress-site/README.md`, "Worker secret" | the live section of the page shows no `LIVE_GITHUB_HTTP_401` and no `LIVE_TOKEN_MISSING` |
| **`TELEGRAM_BOT_TOKEN`**, if it is set | the same Worker | **[owner]** the same command with this name | the alert line says `ALERT_SENT` or `ALERT_NOTHING_DUE` |
| **The Railway sign-in** | `scripts/railway` | **[owner]** sign out and in again | `node scripts/railway/apply.mjs verify --environment development` |

Cloudflare changes the signing keys of its staff sign-in by itself, and Fixora fetches the new ones (`platform/security/src/edge-access.ts`). Nothing is to be done.

## When a key is due

- A token with an end date. Proposal: change it at least two weeks before that date.
- How often the others are changed has not been decided.
- Proposal: change a key at once when someone who could read it leaves, or when it was seen where it does not belong.

## Record

After every change the owner writes the setting, the environment, the date, the end date and the result of the checks in the **private** record. Nothing of it goes in this repository. What a change taught about the steps is corrected here, without a date.
