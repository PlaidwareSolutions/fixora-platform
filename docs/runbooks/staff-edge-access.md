# Staff hosts behind Cloudflare Access

Owner: platform (FIX-SEC-005 Part 3, ADR-0015). Implementation record: `docs/implementation/FIX-SEC-005-plan.md` sections 14 and 15.

`operations-web` and `management-web` answer only to a request that carries Cloudflare Access's signed assertion for this team and application. Nobody reaches them without passing the Access sign-in first (the named staff emails of the policy `fixora-staff`), and the origin refuses everything else with `403`. The application's own sign-in, second factor and session rules still apply behind it.

## What the repository holds (and what it does not)

| Held in the repository | Not held (the owner's) |
| --- | --- |
| The four hostnames (`fixora-operations`, `fixora-management`, `fixora-staging-operations`, `fixora-staging-management` under `nawazcoded.me`), the manifests, the edge baseline, the team domain and the audience tag (neither is a secret) | The Railway and Cloudflare credentials, the sealed identity-provider values, the Access application and its policy |

Merging the change does not touch Railway or Cloudflare. Until the steps below are done the two staff services answer `403` to everything but `/health`, and no staff host resolves.

## Steps, in this order

1. **Seal the identity-provider values.** In Railway, on `operations-web` and on `management-web`, in **Development** and in **Staging**: create the variables `STYTCH_PROJECT_ID`, `STYTCH_SECRET` and `STYTCH_ENV`, with the same values as that environment's `fixora-api`. (With `PUBLIC_AUTH_PROVIDER=stytch` and no sealed values the service answers `/health` `503` and its deployment is not promoted.) Never paste them into a chat, a file or a pull request.
2. **Check the Access application.** In Cloudflare Zero Trust: one application covering the four hostnames; one policy, `fixora-staff`, **Allow**, naming the staff emails; no bypass policy, no service token, no other identity source than the one you chose. Confirm it before any DNS record goes live (step 3). The application's audience tag is the one in the manifests; if you ever recreate the application, the tag changes and the manifests and both environments must follow.
3. **Apply the manifests.** With the owner's Railway and Cloudflare credentials, for each environment: `node scripts/railway/apply.mjs plan --environment <environment>`, then `apply`, then `verify`; and then `node scripts/cloudflare/apply.mjs plan`, `apply`, `verify` with the same `--environment` (the Railway custom domains must exist first: Cloudflare's records point at them). `verify` reports a sealed name that is not set (`RAILWAY_DRIFT`) and any host or domain that differs. Remove every Railway-generated `*.up.railway.app` domain on the two staff services that `verify` lists (apply never deletes a domain); nothing may answer for them except the custom domain.
4. **The bypass check (AC-14, ADR-0015 decision 3).** The origin must refuse a request that went around the edge. For each of the four hosts, and for any generated `*.up.railway.app` domain still listed, send a request to Railway's own address for the custom domain (the target `apply` printed for the DNS record, never printed here) with the staff host's name as `Host` and as the TLS name, without any `Cf-Access-Jwt-Assertion` header:

   `curl -s -o /dev/null -w "%{http_code}\n" --resolve <host>:443:<ip of the Railway target> https://<host>/`

   Expect `403` for `/`, for a page (`/manage` or `/ops`), for `/api/v1/me` and for `/_next/static/x`, and `200` with a status word for `/health`. Record the four results below.
5. **The smoke.** `node scripts/railway/smoke.mjs --environment <environment>`: a staff host must show `PASS (2)` "sends a visitor with no session to the Access sign-in" and `PASS (8)` "(Access sign-in)". The smoke proves only the gate (Cloudflare answered with the team's sign-in); it passes with the application down, so step 6 is the page check. A `FAIL` saying "not behind Access" means the host answers without the gate: stop and fix the Access application before anything else.
6. **First sign-in.** As one of the named staff, open each host: the Access one-time PIN first, then the application's own sign-in and second factor. Record that each loaded.

7. **Sessions survive a redeploy (Part 3c, ADR-0022).** After the apply, sign in on a staff host, redeploy that service in Railway, and reload: the page must still be signed in. If it signs you out, `REDIS_URL` is missing on the service (`verify` lists it) or Redis is unreachable (the session routes then answer 503, never a signed-in page).

## Record (filled in by whoever runs the steps)

| Date (UTC) | Environment | Host | `/` | page | `/api/v1/me` | static | `/health` | Smoke (2) and (8) | Sign-in |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| not yet run | | | | | | | | | |

Until the table is filled, AC-14 is not met, rule R-1 stands and FIX-SEC-005 stays IN PROGRESS.

## When something is wrong

- **Every staff request is `403`.** The service has no `STAFF_EDGE_ACCESS_*` keys (a deployed service without them is closed), or they are not a valid pair. The service's log carries one `staff_edge_access_misconfigured` line naming the keys, never a value.
- **`503` on staff requests.** The service could not read the team's signing keys (`https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`): the network or the team domain. It tries again after five seconds.
- **`403` for a signed-in person.** The assertion is for another application (the audience tag differs) or has expired; `staff_edge_access_refused` lines count the reasons (`audience`, `issuer`, `expired`, `signature`...), never the assertion.
- **One tag for all four hosts** (gap G-SEC-005-9): an assertion for any of them is accepted by the other three. To separate them, create one Access application per host and give each service its own tag in its manifest.
