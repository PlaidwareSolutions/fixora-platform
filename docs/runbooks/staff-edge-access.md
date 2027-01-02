# Staff hosts behind Cloudflare Access

Owner: platform (FIX-SEC-005 Part 3, ADR-0015). Implementation record: `docs/implementation/FIX-SEC-005-plan.md` sections 14 and 15.

`operations-web` and `management-web` answer only to a request that carries Cloudflare Access's signed assertion for this team and application. Nobody reaches them without passing the Access sign-in first (the named staff emails of the policy `fixora-staff`), and the origin refuses everything else with `403`. The application's own sign-in, second factor and session rules still apply behind it.

## What the repository holds (and what it does not)

| Held in the repository | Not held (the owner's) |
| --- | --- |
| The four hostnames (`fixora-operations`, `fixora-management`, `fixora-staging-operations`, `fixora-staging-management` under `nawazcoded.me`), the manifests, the edge baseline, the team domain and the audience tag (neither is a secret) | The Railway and Cloudflare credentials, the sealed identity-provider values, the Access application and its policy |

Merging the change does not touch Railway or Cloudflare. Until the steps below are done the two staff services answer `403` to everything but `/health`, and no staff host resolves.

**Which hosts the Access application covers now.** The two Staging hosts. The two Development hosts were taken out of it on 2026-12-29; they have no DNS records. **Put both back into the application before their DNS records are made** (step 2, then step 3).

## Steps, in this order

1. **Seal the identity-provider values.** In Railway, on `operations-web` and on `management-web`, in **Development** and in **Staging**: create the variables `STYTCH_PROJECT_ID`, `STYTCH_SECRET` and `STYTCH_ENV`, with the same values as that environment's `fixora-api`. (With `PUBLIC_AUTH_PROVIDER=stytch` and no sealed values the service answers `/health` `503` and its deployment is not promoted.) Never paste them into a chat, a file or a pull request.
2. **Check the Access application.** In Cloudflare Zero Trust: one application covering every staff hostname that has, or is about to get, a DNS record (today the two Staging hosts; the two Development hosts must be put back before step 3 is run for Development); one policy, `fixora-staff`, **Allow**, naming the staff emails; no bypass policy, no service token, no other identity source than the one you chose. Confirm it before any DNS record goes live (step 3). The application's audience tag is the one in the manifests; if you ever recreate the application, the tag changes and the manifests and both environments must follow.
3. **Apply the manifests.** With the owner's Railway and Cloudflare credentials, for each environment: `node scripts/railway/apply.mjs plan --environment <environment>`, then `apply`, then `verify`; and then `node scripts/cloudflare/apply.mjs plan`, `apply`, `verify` with the same `--environment` (the Railway custom domains must exist first: Cloudflare's records point at them). `verify` reports a sealed name that is not set (`RAILWAY_DRIFT`) and any host or domain that differs. Remove every Railway-generated `*.up.railway.app` domain on the two staff services that `verify` lists (apply never deletes a domain); nothing may answer for them except the custom domain.
4. **The bypass check (AC-14, ADR-0015 decision 3).** The origin must refuse a request that went around the edge. For each of the four hosts, and for any generated `*.up.railway.app` domain still listed, send a request to Railway's own address for the custom domain (the target `apply` printed for the DNS record, never printed here) with the staff host's name as `Host` and as the TLS name, without any `Cf-Access-Jwt-Assertion` header:

   `curl -s -o /dev/null -w "%{http_code}\n" --resolve <host>:443:<ip of the Railway target> https://<host>/`

   Expect `403` for `/`, for a page (`/manage` or `/ops`), for `/api/v1/me` and for `/_next/static/x`, and `200` with a status word for `/health`. Record the four results below.
5. **The smoke.** `node scripts/railway/smoke.mjs --environment <environment>`: a staff host must show `PASS (2)` "sends a visitor with no session to the Access sign-in" and `PASS (8)` "(Access sign-in)". The smoke proves only the gate (Cloudflare answered with the team's sign-in); it passes with the application down, so step 6 is the page check. A `FAIL` saying "not behind Access" means the host answers without the gate: stop and fix the Access application before anything else.
6. **First sign-in.** As one of the named staff, open each host: the Access one-time PIN first, then the application's own sign-in and second factor. Record that each loaded. Staging: done on 2026-12-30, see "The first sign-in on Staging" below.

7. **Sessions survive a redeploy (Part 3c, ADR-0022).** After the apply, sign in on a staff host, redeploy that service in Railway, and reload: the page must still be signed in. If it signs you out, `REDIS_URL` is missing on the service (`verify` lists it) or Redis is unreachable (the session routes then answer 503, never a signed-in page). Staging: done on 2026-12-30, see below.

## Record (filled in by whoever runs the steps)

| Date (UTC) | Environment | Host | `/` | page | `/api/v1/me` | static | `/health` | Smoke (2) and (8) | Sign-in |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-30 | Staging | `fixora-staging-operations` | 403 | 403 (`/ops`) | 403 | 403 | 200 | PASS and PASS, at `1071bbe14` | 2026-12-30, about 16:05: home page loaded |
| 2026-12-30 | Staging | `fixora-staging-management` | 403 | 403 (`/manage`) | 403 | 403 | 200 | PASS and PASS, at `1071bbe14` | 2026-12-30, shortly after 16:05: home page loaded |
| not yet run | Development | both (not in the Access application, no DNS records) | | | | | | | |

The status codes are those of requests sent directly to the origin, around the edge (step 4).

**Staging, 2026-12-29, part of the way.** The certificates of the two Staging staff hosts were issued with the DNS records set to DNS only (next section). In that state every page answered `403` and only `/health` answered `200`. On 2026-12-30 (UTC) both records were proxied again and the gate was checked: the two rows above. The first sign-in (step 6) and the sessions over a redeploy (step 7) followed the same day. **Not done yet:** the 8-hour check, the other points listed below, and all of Development.

### The first sign-in on Staging (steps 6 and 7)

Reported by the owner and recorded from that report and from Railway's deployment times. All times are UTC.

| What | Result |
| --- | --- |
| Step 6, `fixora-staging-operations`, 2026-12-30 about 16:05 | Access one-time code, then Fixora's email code, then the 6 digits of the authenticator app. The home page loaded |
| Step 6, `fixora-staging-management`, shortly after | The same three steps. The home page loaded |
| The role behind the sign-in | Given by the owner-approved, logged bootstrap (`staff-script.md`, step 1) at 16:03:04: one role row and one audit row, actor `ops-bootstrap` |
| Step 7, both services | Redeployed at 16:07:53, up again at 16:08:45. After a reload both pages were still signed in |
| The 8-hour limit | **Open.** Due about 00:15 on 2026-12-31. Result: not yet recorded |

**How to read the 8-hour check.** The browser's cookie and the server's stored session both end 8 hours after the sign-in. So the page may simply ask for a sign-in again, without the message that names the 8-hour limit. Write down exactly what each host shows, and the time. Do not sign in again before the check, also not for an action that asks for a fresh sign-in: a new sign-in starts a new 8 hours. Cloudflare Access has its own session: if its page comes first, pass it, and then write down what Fixora shows.

**Not recorded yet for either host:** the setting up of the authenticator app as a step of its own, the cookie's `HttpOnly` mark seen in the browser's tools, and the refusals. The list, box by box, is in `docs/implementation/FIX-SEC-005-plan.md` section 17.

Until the table is filled, AC-14 is not met, rule R-1 stands and FIX-SEC-005 stays IN PROGRESS.

## The certificate of a staff host

**What happened on Staging (2026-12-29).** With the Cloudflare proxy on, Access answers the certificate authority's check in place of Railway. Railway's certificate for the host stays "issuing" and then fails. With the record on DNS only and one retry, both certificates were issued within about two minutes. Railway documents the same steps ([Troubleshooting SSL](https://docs.railway.com/networking/troubleshooting/ssl)).

**The manual step, for one host at a time.** The owner does it or approves it: with the proxy off, the edge is not in front of the host (`cloudflare-issue.md`, step 6).

1. In Cloudflare, set the host's traffic record to **DNS only** (grey). Change no other record.
2. Ask Railway again:

   `railway domain certificate retry <host> --service <service> --project <project> --environment <environment>`

3. While it is grey, check the origin: `403` for `/` and for a page, `200` for `/health` only. Anything else: go to step 5 at once. Nobody signs in while it is grey.
4. Wait until Railway shows the certificate as issued. Do not delete and add the domain again: the certificate authority limits how often it issues.
5. Set the record back to **Proxied** (orange), whether or not the certificate was issued.
6. Check the gate again: steps 4 and 5 of the list above. Write the date and the results in the record.

**It comes back.** Railway's certificates are valid for 90 days and are renewed when 30 days are left. The ones issued on 2026-12-29 are due for renewal from about **2027-02-27** and end about **2027-03-29**; Railway shows the exact dates. A renewal meets the same proxy, so expect it to fail the same way. The zone's encryption mode is Full, in which Cloudflare does not check the origin's certificate, so staff may notice nothing. Do not count on that: what Railway serves for a host after a failed renewal was not tested.

**Proposal for a permanent answer (G-SEC-005-10, not decided, not applied).**

| | A. Open only the certificate path (recommended, after a test) | B. Manual step, by date |
| --- | --- | --- |
| What | In the Access application, a public path override for `/.well-known/acme-challenge/*` on each staff host | The steps above at each renewal, with a dated reminder |
| Edge in front of the host | Always | Off for some minutes, for each host, about every 60 days |
| What becomes public | That one path. Access does not check it; the application still answers `403` there without an assertion | The hosting address is in public DNS for those minutes; the application still answers `403` |
| If it goes wrong | A pattern that is too wide opens more than the path | Forgotten, or left on DNS only |
| Work | Once, then the check below | Every renewal, by a person |

Cloudflare's [path override](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/#make-specific-paths-public) needs no second application and no Bypass policy. Everything outside the pattern stays behind Access. Cloudflare's warning: a matching request skips every Access check.

**Test A before relying on it.** Railway does not document which kind of check it uses. A helps only if the check is an ordinary web request to that path; a check made inside the TLS connection would end at Cloudflare and fail all the same.

1. The owner approves the override: step 2 of the list above and ADR-0015 allow named staff only, and both are amended with it.
2. Add it on **one** Staging host, with the record proxied.
3. In a private window: the path is not sent to the Access sign-in and shows no page of the application; `/`, a page, `/api/v1/me` and `/.well-known/other` are still sent there.
4. The proof is a certificate that Railway issues or renews while the record is proxied. A retry on a host whose certificate is still valid may prove nothing.
5. If it works, add the other staff hosts that are in the application. If it does not, remove the override and keep B.

**Until then: B**, first due about 2027-02-27.

## When something is wrong

- **Railway shows a staff host's certificate as "issuing" for more than an hour, or as failed.** Access is in front of the certificate check: see "The certificate of a staff host".

- **Every staff request is `403`.** The service has no `STAFF_EDGE_ACCESS_*` keys (a deployed service without them is closed), or they are not a valid pair. The service's log carries one `staff_edge_access_misconfigured` line naming the keys, never a value.
- **`503` on staff requests.** The service could not read the team's signing keys (`https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`): the network or the team domain. It tries again after five seconds.
- **`403` for a signed-in person.** The assertion is for another application (the audience tag differs) or has expired; `staff_edge_access_refused` lines count the reasons (`audience`, `issuer`, `expired`, `signature`...), never the assertion.
- **One tag for all staff hosts** (gap G-SEC-005-9): all four services check the same tag, so an assertion for any host in the application is accepted by the others. To separate them, create one Access application per host and give each service its own tag in its manifest.
