# deploy/cloudflare/

The Cloudflare edge of Fixora's non-production environments, as source-controlled data (FIX-DEP-004,
decisions D1 to D16 in `docs/implementation/FIX-DEP-004-plan.md`). It binds the public roles of the
Deployment Manifest to hostnames and sets what the edge does in front of them; the controls
themselves come from the FIX-SEC-002 edge baseline, `platform/security/edge/baseline.json`, which is
read and never forked. Only `development.json` exists: Staging is prepared by the rules and written
by FIX-DEP-002 (D1, pending the owner's confirmation in OD-DEP-004-07); production is refused.

## development.json

| Field                         | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `environment`                 | `development` (or `staging`; anything else is `CLOUDFLARE_ENVIRONMENT`).                                                                                                                                                                                                                                                                                                                                                                     |
| `baseline`                    | Always `platform/security/edge/baseline.json` (D3).                                                                                                                                                                                                                                                                                                                                                                                          |
| `zone.name`, `zone.id`        | `nawazcoded.me`, `adb68d29eba67e604eb1a63ca8568aa7`: the owner's **temporary** zone (OD-DEP-004-01, 2026-11-01), in the owner's personal Cloudflare account, Free plan, full setup, until the product domain is chosen. The ID is not secret. No account ID, token or secret is ever written here.                                                                                                                                           |
| `zone.dedicatedNonProduction` | `true`: the zone holds non-production only, so the zone-wide settings below may be written. The owner accepted that they could break his placeholder application, and removed it and its apex record; his `www` record is DNS only, so the proxy settings do not reach it.                                                                                                                                                                   |
| `hosts`                       | One entry per public role (`null` while unbound). `homeowner-web` at the apex `nawazcoded.me`; `technician-web`, `contractor-web` and `fixora-api` at `fixora-technician.`, `fixora-contractor.` and `fixora-api.nawazcoded.me` (OD-DEP-004-02). `operations-web` and `management-web` stay `null` while their access mechanism (OD-SEC-002-06) is open (D9).                                                                                |
| `foreignRecords`              | Records in the zone that are not Fixora's and are declared so `verify` does not report them: the owner's `www` CNAME. They are never changed or deleted.                                                                                                                                                                                                                                                                                     |
| `tls`                         | The D7 settings, exactly: `ssl_automatic_mode: custom` (Cloudflare may not move the zone to Full (strict), which fails against a Railway origin), `ssl: full`, `always_use_https: on`, `min_tls_version: 1.2` (an engineering choice the owner may change, OD-DEP-004-06).                                                                                                                                                                   |
| `cache`                       | The cache rule(s) the baseline asks for on the bound roles: `bypass` on `fixora-api`. Web hosts get none: Cloudflare's default caches static files only, which is the baseline's `static-only` (D10).                                                                                                                                                                                                                                        |
| `interimAcceptance`           | The owner's **Development-only** acceptance (OD-DEP-004-05, "recommended on all", 2026-11-01) of each control that would otherwise run on a provider default, by name (`originLock`, `originTlsUnauthenticated`, `managedWaf`, `rateLimit`, `bodyLimit`, `healthExposure`, `secureHeaders`, `browserIntegrityCheck`), and every baseline surface the bindings expose. It can never name `accessMechanism`, and is refused in a Staging file. |

There is **no WAF content** here and none is written: the WAF sensitivity and action (OD-SEC-002-02)
and the Cloudflare plan the managed rulesets depend on (OD-SEC-002-03) are open (D11). Rate limits,
the edge body limit, the Turnstile widget, secure headers and `/health` exposure are hand-offs that
depend on OD-SEC-002-13 (D2).

**What is not in the file.** The DNS record values. Each bound host's records are read at run time
from Railway's own answer (`railway domain status <host> --json`): the route CNAME to Railway's
per-domain target, **proxied** (at the apex too, flattened by Cloudflare); Railway's ownership TXT
at its `verification.dnsHost`, and any `_acme-challenge.<host>` record, **DNS only** (D6). They are
never invented, never committed and never printed (the TXT carries Railway's verification token).

## The rules

`scripts/cloudflare/rules.mjs` holds them; `scripts/cloudflare/cloudflare.test.mjs` proves each with
a deliberate violation (`pnpm test` runs it). The configuration is refused (`apply.mjs` exits 1 and
calls nothing; `scripts/railway/apply.mjs` refuses too) when:

| Code                           | Refused                                                                                                                                                                      |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_IDS`               | a zone ID that is not 32 lower-case hex, a name that is not a domain, one set without the other, `plaidware.com` or a Railway domain as the zone, an unknown field           |
| `CLOUDFLARE_ZONE`              | `dedicatedNonProduction` not a boolean; at run time a zone that does not answer its name or is not active (exit 2), a zone-wide write without `dedicatedNonProduction: true` |
| `CLOUDFLARE_ENVIRONMENT`       | an environment other than `development` and `staging`, or one the baseline does not list                                                                                     |
| `CLOUDFLARE_BASELINE`          | another baseline path; at run time a baseline `validateEdgeBaseline` refuses, or an unbuilt `@fixora/platform-security` (exit 2)                                             |
| `CLOUDFLARE_HOST`              | a role missing from `hosts`; a hostname on a private service; a name that is not the apex or one label below the zone; under a refused zone; bound twice                     |
| `CLOUDFLARE_ACCESS_UNRESOLVED` | a hostname on `operations-web` or `management-web` while OD-SEC-002-06 is open (D9)                                                                                          |
| `CLOUDFLARE_UNRESOLVED`        | a bound role whose controls would run on a provider default with neither a decision nor an interim acceptance (D13)                                                          |
| `CLOUDFLARE_INTERIM`           | an acceptance in Staging, naming another decision or environment, missing an open control or an exposed surface, or naming `accessMechanism`                                 |
| `CLOUDFLARE_TLS`               | `tls` other than the four D7 values                                                                                                                                          |
| `CLOUDFLARE_CACHE`             | `cache` other than the bypass rule(s) the baseline gives the bound roles                                                                                                     |
| `CLOUDFLARE_DNS`               | a foreign record declared on a routing or support name                                                                                                                       |

`verify` adds the live rules: TLS settings and Configuration Rules setting TLS (`CLOUDFLARE_TLS`);
each Railway record present with its value, proxied or DNS only as above and carrying the
`fixora FIX-DEP-004` comment, no A, AAAA or CNAME record on an undeclared name, no record of ours
left behind (`CLOUDFLARE_DNS`); the bypass rule present, no cache-everything rule or Page Rule on a
bound host (`CLOUDFLARE_CACHE`); no `under_attack`, no Bot Fight Mode, no challenge on the API host
and no Configuration Rule raising `security_level` (`CLOUDFLARE_CHALLENGE`); no Origin Rule,
redirect, Worker route or forwarding Page Rule it did not write on a bound host
(`CLOUDFLARE_FOREIGN_RULE`); a 403 on any read is `CLOUDFLARE_SCOPE`, never a pass. A rule that
does not test the host counts as matching every host. `CLOUDFLARE_PLAN_LIMIT` is raised by the WAF
translation once its decisions exist. Two lines are standing, reported on every run without
failing while the interim acceptance covers them: `CLOUDFLARE_ORIGIN_UNLOCKED` per bound role (every
bound host is reachable around Cloudflare through Railway's edge until OD-SEC-002-07), and the WAF
decisions still open. Cloudflare's own Free Managed Ruleset rule is reported as a provider default,
never as an OD-SEC-002-02 answer, and never removed.

## scripts/cloudflare/apply.mjs

```text
CLOUDFLARE_API_TOKEN=... node scripts/cloudflare/apply.mjs plan     # read; print the calls apply would make
CLOUDFLARE_API_TOKEN=... node scripts/cloudflare/apply.mjs apply    # make them
CLOUDFLARE_API_TOKEN=... node scripts/cloudflare/apply.mjs verify   # read-only: the rules against the live zone
```

Exit codes: 0 ok, 1 findings or an incomplete apply, 2 usage error or guard refusal.

**The token** (D16) is a user API token the owner created (My Profile, API Tokens), limited to the
one zone, stored in the macOS keychain as `fixora-cloudflare-dev`. It is read into the environment
of the one process that needs it, so it never appears in a command line, a transcript, a file or a
log:

```text
CLOUDFLARE_API_TOKEN="$(security find-generic-password -s fixora-cloudflare-dev -w)" \
  node scripts/cloudflare/apply.mjs verify
```

The script reads it from `CLOUDFLARE_API_TOKEN` only and sends it only in the `Authorization`
header; it is never printed, logged, written or put in an error message. No CI job calls Cloudflare.
Permissions: Zone Read, DNS Edit, Zone Settings Edit, Cache Rules Edit, and the reads `verify` needs
(WAF, Bot Management, Page Rules, Configuration Rules, Worker routes, SSL, the origin and redirect
phases). Zone WAF Edit is added only when WAF content is decided.

**Order of a run.** The baseline must validate (`validateEdgeBaseline` from the built package:
`pnpm --filter @fixora/platform-security build` first), then the configuration must pass its rules,
then the **zone guard**: `GET /zones/{id}` answers exactly `nawazcoded.me` and `active`, else exit 2.
For the bound hosts, the Railway link guard of FIX-DEP-001 runs and `railway domain status` is read
for each one. Then the zone is read.

**apply** writes, in order, only what differs: the four TLS settings (`ssl_automatic_mode` first),
the cache bypass rule (`PUT` of the `http_request_cache_settings` entrypoint, refused while that phase
holds a rule this script did not write), then one `POST /dns_records/batch`. It never changes or
deletes a record without the `fixora FIX-DEP-004` comment (a foreign record on a routing name stops
the whole run), deletes its own records on names no longer declared and stale duplicates of its own
records, and writes no WAF rule. A host whose Railway custom domain does not exist yet waits
(`INCOMPLETE`, exit 1): run `scripts/railway/apply.mjs apply` first, then this again. A bound host
whose Railway status cannot be read but whose records are already in the zone stops the whole run
(`CLOUDFLARE_DNS`, nothing written): its records are kept, never taken as stale. The Railway CLI runs
without `CLOUDFLARE_API_TOKEN` in its environment.

**Live order with Railway.** `scripts/railway/apply.mjs apply` creates the bound custom domains, then
`scripts/cloudflare/apply.mjs apply` writes the settings, the cache rule and the records, then both
`verify`. The evidence of D15 is recorded in section 2 of the implementation record after the live
apply; nothing here records it.

**Output.** Hostnames, record types, setting names and values, phases, rule references and finding
codes. Never the token, a TXT value or a record target, and never raw API or CLI output: a failed
call is reported by method, path label and status only.

## Moving to the product domain

The zone and hostnames change in `development.json` (with the new zone's ID and the owner's
`dedicatedNonProduction` answer), `customDomains` and `API_CORS_ALLOWED_ORIGINS` follow in
`deploy/railway/development.json` (the Railway rules refuse any drift between the two), then both
`apply` runs. The old zone's records carry the comment and can be found by it.

## Deliberately not here

- WAF content (OD-SEC-002-02, -03), rate limits, the edge body limit, the Turnstile widget, secure
  headers and `/health` exposure (OD-SEC-002-13 hand-offs).
- Origin lock-down (OD-SEC-002-07, an ADR candidate) and any trust of `cf-connecting-ip`.
- Cloudflare Access for Operations and Management (OD-SEC-002-06, an ADR candidate).
- Staging (FIX-DEP-002) and Production (FIX-DEP-003, the owner).
- An infrastructure-as-code tool (OD-DEP-004-08); the scripts follow the `scripts/railway` precedent.
