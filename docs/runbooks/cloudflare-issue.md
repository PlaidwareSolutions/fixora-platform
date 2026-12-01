# Cloudflare issue

**Owner:** platform (FIX-PROD-006). **Record:** `docs/implementation/FIX-PROD-006-plan.md`.
**Applies to:** every environment (one zone, two configurations: `deploy/cloudflare/README.md`).
**Last drilled:** never (FIX-PROD-004). **Escalation:** the platform on-call role; person not named
(FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

## Symptom

One of two shapes:

- **Edge:** the hosts under the zone answer with a Cloudflare error page (5xx with a Cloudflare ray
  ID), time out, or do not resolve, while the Railway services are healthy.
- **R2:** uploads, downloads or deletions of private objects fail with `PROVIDER_UNAVAILABLE`, 403
  or a CORS error, while the web hosts answer.

## Detection

| Signal | Where |
| --- | --- |
| Clients show the offline or error state; Cloudflare 5xx pages with a ray ID | users, the browser |
| The smoke fails at the public host while the Railway service's own logs show no request | `scripts/railway/smoke.mjs`, run by hand |
| `PROVIDER_UNAVAILABLE` from the storage adapter | `fixora-api`, `fixora-ai-worker` logs |
| Drift between the zone and its configuration | `node scripts/cloudflare/apply.mjs verify [--environment staging]` (read-only) |
| R2 bucket drift or a failed round trip | `node scripts/cloudflare/r2.mjs verify` and `prove` |
| Alert | **none yet**: no edge monitoring exists (OD-W11-22) |

## First five minutes

1. Check the Cloudflare status page and note the UTC start time.
2. Decide which shape it is: does the Railway service answer on its own Railway domain? The origin
   is still reachable around Cloudflare until origin lock-down (`CLOUDFLARE_ORIGIN_UNLOCKED`,
   OD-SEC-002-07); use that only to diagnose, never to send customers around the edge.
3. Run `apply.mjs verify` for the affected environment (read-only). A finding means the zone
   changed; nothing in this repository changes it on its own.
4. Do not run `apply.mjs apply` or `r2.mjs apply` until the cause is known.

## Steps

1. **Cloudflare incident on their side:** wait and follow their status page. Nothing in the zone is
   changed during their incident.
2. **Drift reported by `verify`:** find who changed the zone and when (the Cloudflare audit log).
   Restoring the configured state with `apply.mjs apply` is a live write: **[owner]**, recorded with
   the commit and the UTC time.
3. **DNS or proxy setting wrong after a change in this repository:** revert the pull request on
   `main`, then **[owner]** `apply.mjs apply` from the reverted commit.
4. **R2 failures:** follow `r2-upload-failure.md`; for missing objects, `r2-deletion-and-recovery.md`.
   `r2.mjs prove` confirms the round trip after the fix.
5. **Origin certificate or TLS errors between the edge and Railway:** check the Railway custom
   domain still shows its certificate as issued. Changing SSL mode or the custom domain is
   **[owner]**.
6. **Turning the proxy off, or pointing DNS straight at Railway, to get around the edge:** never
   without the owner. It removes every edge control the baseline counts on (`deploy/cloudflare`
   "The rules"). **[owner]**.

## Verification

- `apply.mjs verify` reports no finding other than the standing `CLOUDFLARE_ORIGIN_UNLOCKED`.
- `r2.mjs verify` and `prove` pass for the affected environment.
- The smoke passes at the public hosts (`scripts/railway/smoke.mjs`).

## Customers

Customers cannot reach the product while the edge is down. **[owner]** decides whether customers are
told and through which channel; the messaging providers do not depend on Cloudflare.
