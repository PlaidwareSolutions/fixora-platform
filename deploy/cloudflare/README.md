# deploy/cloudflare/

The Cloudflare edge of Fixora's non-production environments, as source-controlled data (FIX-DEP-004,
decisions D1 to D16 in `docs/implementation/FIX-DEP-004-plan.md`). It binds the public roles of the
Deployment Manifest to hostnames and sets what the edge does in front of them; the controls
themselves come from the FIX-SEC-002 edge baseline, `platform/security/edge/baseline.json`, which is
read and never forked. `development.json` and `staging.json` exist, both on the one temporary zone
(`staging.json` written by FIX-DEP-002, D7 and D8 of `docs/implementation/FIX-DEP-002-plan.md`, as
OD-DEP-004-07 handed over); `production.json` (FIX-DEP-003 Part 1) binds nothing (section "production.json").
The private R2 object storage of each environment is in `r2/` (FIX-DEP-005; see "Private R2"
below).

## development.json

| Field                         | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `environment`                 | `development` (or `staging`, or `production`, which binds nothing until the baseline covers it; anything else is `CLOUDFLARE_ENVIRONMENT`).                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `baseline`                    | Always `platform/security/edge/baseline.json` (D3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `zone.name`, `zone.id`        | `nawazcoded.me`, `07734747d69fc7e33b6fdf915539436b`: the owner's **temporary** zone (OD-DEP-004-01, 2026-11-01), moved the same day from the owner's personal Cloudflare account to the account owned by `solutions@plaidware.com`, where all Fixora hosting and storage lives; Free plan, full setup, until the product domain is chosen. The ID is not secret. No account ID, token or secret is ever written here.                                                                                                                                                   |
| `zone.dedicatedNonProduction` | `true`: the zone holds non-production only, so the zone-wide settings below may be written. The owner accepted that they could break his placeholder application, and removed it and its apex record; his `www` record is DNS only, so the proxy settings do not reach it.                                                                                                                                                                                                                                                                                              |
| `hosts`                       | One entry per public role (`null` while unbound). `homeowner-web` at the apex `nawazcoded.me`; `technician-web`, `contractor-web` and `fixora-api` at `fixora-technician.`, `fixora-contractor.` and `fixora-api.nawazcoded.me` (OD-DEP-004-02). `operations-web` and `management-web` at `fixora-operations.` and `fixora-management.nawazcoded.me` since FIX-SEC-005 Part 3b (OD-W8-13, owner decision 2026-12-02): their access mechanism is decided in the baseline (Cloudflare Access, OD-SEC-002-06), and a role whose mechanism is open still gets no host (D9). |
| `foreignRecords`              | Records in the zone that are not Fixora's and are declared so `verify` does not report them: the owner's `www` CNAME. They are never changed or deleted.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `tls`                         | The D7 settings, exactly: `ssl_automatic_mode: custom` (Cloudflare may not move the zone to Full (strict), which fails against a Railway origin), `ssl: full`, `always_use_https: on`, `min_tls_version: 1.2` (an engineering choice the owner may change, OD-DEP-004-06).                                                                                                                                                                                                                                                                                              |
| `cache`                       | The cache rule(s) the baseline asks for on the bound roles: `bypass` on `fixora-api`. Web hosts get none: Cloudflare's default caches static files only, which is the baseline's `static-only` (D10).                                                                                                                                                                                                                                                                                                                                                                   |
| `interimAcceptance`           | The owner's acceptance for **this environment** (Development: OD-DEP-004-05, "recommended on all", 2026-11-01) of each control that would otherwise run on a provider default, by name (`originLock`, `originTlsUnauthenticated`, `managedWaf`, `rateLimit`, `bodyLimit`, `healthExposure`, `secureHeaders`, `browserIntegrityCheck`), and every baseline surface the bindings expose. It can never name `accessMechanism`, and names its own environment's decision only (Staging's is OD-DEP-002-01); production has none.                                            |

There is **no WAF content** here and none is written: the WAF sensitivity and action (OD-SEC-002-02)
and the Cloudflare plan the managed rulesets depend on (OD-SEC-002-03) are open (D11). Rate limits,
the edge body limit, the Turnstile widget, secure headers and `/health` exposure are hand-offs that
depend on OD-SEC-002-13 (D2).

## staging.json

Fixora Staging's edge (FIX-DEP-002 D7): the same zone, `dedicatedNonProduction`, `foreignRecords`
and `tls` as `development.json` (the zone-wide settings must agree, D8), `requirement`
`FIX-DEP-004` (the field names the requirement that owns the tooling, which is also why every
record carries the `fixora FIX-DEP-004` comment; the description names FIX-DEP-002 as the file's
author), and **every host `null`, `cache` `[]` and no `interimAcceptance`** until the binding.
Nothing is published, Staging's CORS stays `none` in Railway and in R2, and `apply --environment
staging` writes nothing.

**The binding** (owner's answer OD-DEP-002-01 option A, 2026-11-01): `homeowner-web`
`fixora-staging-homeowner.nawazcoded.me`, `technician-web` `fixora-staging-technician.`,
`contractor-web` `fixora-staging-contractor.` and `fixora-api` `fixora-staging-api.nawazcoded.me`;
`operations-web` `fixora-staging-operations.` and `management-web` `fixora-staging-management.` since FIX-SEC-005 Part 3b. It is written with
`cache` `[{ "role": "fixora-api", "mode": "bypass" }]` and an `interimAcceptance` with
`decision: "OD-DEP-002-01"`, `environment: "staging"`, the eight controls and the bound surfaces,
the description stating its condition: **Staging holds synthetic data only**, and the acceptance
ends if production-derived or real personal data enters Staging (a restore of a non-synthetic
backup included), and for each control when its OD-SEC-002 decision lands; it never extends to
Production. Then, in order: `scripts/railway/apply.mjs apply --environment staging` (custom domains
with `--port`, the API's three Staging origins), `scripts/cloudflare/apply.mjs apply --environment
staging`, `verify` for both configurations, and the Staging R2 CORS rule
(`node scripts/cloudflare/r2.mjs plan`, `apply` and `verify --environment staging` with the
`fixora-ops` token, then `r2.mjs prove --environment staging`). Binding is the last live step before
PR #130 merges, because of the hold below.

## production.json (FIX-DEP-003 Part 1, D-7)

Configuration only. The zone is `null` until the owner records the product domain (OD-W11-04), every
host is `null`, `cache` is empty and there is no `interimAcceptance`: no role is ever bound on a
provider default in Production. `zone.dedicatedNonProduction` is `false`, and a Production zone marked
`true` is `CLOUDFLARE_ZONE`; a Production zone shared with the non-production zone is
`CLOUDFLARE_ZONE_SHARED` (the two disagree on `dedicatedNonProduction`). The edge baseline
(`platform/security/edge/baseline.json`) covers Development and Staging only (FIX-SEC-002 D1), so binding
any Production host is `CLOUDFLARE_ENVIRONMENT` until the baseline names Production (hand-off H-2).
`apply.mjs` refuses Production, exit 2 and no call, while no zone is configured; once one is, zone-wide
writes still need `dedicatedNonProduction: true` (D5), so the Production TLS settings wait for a rule
change under the owner's zone decision (hand-off H-3).

## One zone, two configurations (FIX-DEP-002 D8)

`nawazcoded.me` holds both configurations. Every `deploy/cloudflare/*.json` on the same `zone.id`
is a **sibling** of the run, and zone-wide state is the union of them all:

- **DNS.** A sibling's routing and support names (each bound host, `_railway-verify.<label>`,
  `_acme-challenge.<host>`) and its foreign records are kept by `apply` and skipped completely by
  `verify`; that configuration's own `verify` judges them. Records of this configuration on a name
  no longer declared are still deleted, as before.
- **Cache.** The `http_request_cache_settings` phase is built from every configuration's bypass
  rules, files sorted by name and each file's roles in configuration order, so both environments
  build the identical list and neither reports drift. Refs of an environment other than
  `development` carry it (`fixora-cache-bypass-staging-fixora-api`); Development's refs and the
  record comment stay as they are, so the live Development zone needs no migration.
- **Refusals** (`CLOUDFLARE_ZONE_SHARED`, exit 2, before any Cloudflare or Railway call): a sibling
  that breaks its own rules (its rules now shape this run), one declaring the same environment, a
  different `tls` or `dedicatedNonProduction`, or one host bound in both. `scripts/railway/apply.mjs`
  applies the same refusals to its environment's configuration (exit 1, before any CLI call), so a
  host of another environment never reaches a Railway custom domain or the API's CORS origins.
  A `--config` file of any name stands in the place of its environment's own file, never as its
  sibling.

**The hold.** The union protects Staging's records only in a checkout that holds this tooling and
the bound `staging.json`. From the first Staging binding until PR #130 merges, **no Development
Cloudflare `apply` runs from `main` or any checkout without them**: it would delete Staging's CNAME
and TXT records and `PUT` the cache phase without Staging's bypass (a test shows exactly that).
Cloudflare `verify` runs for both configurations after the merge, which ends the hold.

**What is not in the file.** The DNS record values. Each bound host's records are read at run time
from Railway's own answer (`railway domain status <host> --json`): the route CNAME to Railway's
per-domain target, **proxied** (at the apex too, flattened by Cloudflare); Railway's ownership TXT
at its `verification.dnsHost`, and any `_acme-challenge.<host>` record, **DNS only** (D6). They are
never invented, never committed and never printed (the TXT carries Railway's verification token).

## The rules

`scripts/cloudflare/rules.mjs` holds them; `scripts/cloudflare/cloudflare.test.mjs` proves each with
a deliberate violation (`pnpm test` runs it). The configuration is refused (`apply.mjs` exits 1 and
calls nothing; `scripts/railway/apply.mjs` refuses too) when:

| Code                           | Refused                                                                                                                                                                                       |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_IDS`               | a zone ID that is not 32 lower-case hex, a name that is not a domain, one set without the other, `plaidware.com` or a Railway domain as the zone, an unknown field                            |
| `CLOUDFLARE_ZONE`              | `dedicatedNonProduction` not a boolean; at run time a zone that does not answer its name or is not active (exit 2), a zone-wide write without `dedicatedNonProduction: true`                  |
| `CLOUDFLARE_ENVIRONMENT`       | an environment other than `development`, `staging` and `production`, or one the baseline does not list (for `production`, only once a host is bound, FIX-DEP-003 H-2)                         |
| `CLOUDFLARE_BASELINE`          | another baseline path; at run time a baseline `validateEdgeBaseline` refuses, or an unbuilt `@fixora/platform-security` (exit 2)                                                              |
| `CLOUDFLARE_HOST`              | a role missing from `hosts`; a hostname on a private service; a name that is not the apex or one label below the zone; under a refused zone; bound twice                                      |
| `CLOUDFLARE_ACCESS_UNRESOLVED` | a hostname on `operations-web` or `management-web` while OD-SEC-002-06 is open (D9)                                                                                                           |
| `CLOUDFLARE_UNRESOLVED`        | a bound role whose controls would run on a provider default with neither a decision nor an interim acceptance (D13)                                                                           |
| `CLOUDFLARE_INTERIM`           | an acceptance in production, naming another environment's decision or another environment, missing an open control or an exposed surface, or naming `accessMechanism`                         |
| `CLOUDFLARE_TLS`               | `tls` other than the four D7 values                                                                                                                                                           |
| `CLOUDFLARE_CACHE`             | `cache` other than the bypass rule(s) the baseline gives the bound roles                                                                                                                      |
| `CLOUDFLARE_DNS`               | a foreign record declared on a routing or support name                                                                                                                                        |
| `CLOUDFLARE_ZONE_SHARED`       | at run time (exit 2), a sibling configuration on the zone that breaks its own rules, declares the same environment, differs in `tls` or `dedicatedNonProduction`, or binds a host of this one |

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
CLOUDFLARE_API_TOKEN=... node scripts/cloudflare/apply.mjs verify --environment staging
```

`--environment` is `development` (the default) or `staging` and reads
`deploy/cloudflare/<environment>.json`; `--config <path>` names a file instead (not both). Exit
codes: 0 ok, 1 findings or an incomplete apply, 2 usage error or guard refusal.

**The token** (D16) is **`fixora-ops`** (FIX-DEP-005 section 2.1), the account-owned operations
token the owner created on the account owned by `solutions@plaidware.com`: twelve zone permissions on
`nawazcoded.me` only, plus Workers R2 Storage Edit and Account Settings Read on the account; it
cannot add zones or create tokens. It replaced the zone-only user token `fixora-cloudflare-dev` of
the zone's first account. It stays in the owner's macOS keychain and is read into the environment of
the one process that needs it, so it never appears in a command line, a transcript, a file or a log.
**The name of its keychain item is not recorded in the repository yet** (the owner records it here);
until then set `FIXORA_OPS_ITEM` to that name in the shell first. With it unset, the shell names the
missing variable and the script refuses the empty token (exit 2, D16):

```text
CLOUDFLARE_API_TOKEN="$(security find-generic-password -s "${FIXORA_OPS_ITEM:?set FIXORA_OPS_ITEM to the fixora-ops keychain item name}" -w)" \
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
Then the sibling configurations on the zone (D8 above). For the bound hosts, the Railway link guard
of FIX-DEP-001 runs in the environment's link directory (the repository root for Development,
`.railway-link/<environment>/` otherwise, never re-linking the root; `deploy/railway/README.md`) and
`railway domain status` is read for each one. Then the zone is read.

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

The zone and hostnames change in `development.json` and `staging.json` together (with the new
zone's ID and the owner's `dedicatedNonProduction` answer; configurations sharing a zone must agree,
D8), `customDomains` and `API_CORS_ALLOWED_ORIGINS` follow in `deploy/railway/<environment>.json`
(the Railway rules refuse any drift between the two), then the `apply` runs of each environment. The old zone's records carry the comment and can be found by it.

## Private R2 (`r2/`)

One private R2 bucket per environment, as source-controlled data (FIX-DEP-005, decisions D1 to D13
in `docs/implementation/FIX-DEP-005-plan.md`). It provisions the bucket `@fixora/platform-storage`
(FIX-DATA-004) signs links for. `r2/development.json` and `r2/staging.json` exist: the owner
approved the Staging bucket now so that the isolation between the two is proven here
(OD-DEP-005-06 option A); FIX-DEP-002 adopts it. `r2/production.json` (FIX-DEP-003 Part 1, D-8) names
Production's own bucket `fixora-production-private` with its account and `locationHint` `null`: `r2.mjs`
refuses it, exit 2 and no call, while either is unset, and a Production account equal to a test
environment's is `R2_ISOLATION`. Only Production's bucket may carry `prod`.

| Field                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `environment`         | `development`, `staging` or `production` (FIX-DEP-003), and the file's own name (`R2_ENVIRONMENT`).                                                                                                                                                                                                                                                                                                                                    |
| `account.id`          | `db356ac44b40bc2b194b6838d03eb84b`: the Cloudflare account owned by `solutions@plaidware.com`, where the owner placed all hosting and storage of Fixora (OD-DEP-005-01, as corrected by the owner on 2026-11-01). `null` is accepted while no account is named, and every live mode then refuses. Unlike the zone file, **the account ID is written here** (D3): every signed link carries it in its host name, so it is not a secret. |
| `bucket.name`         | Exactly `fixora-<environment>-private` (`fixora-development-private`, `fixora-staging-private`), never one name in two files (D2). The whole name is pinned so `apply` can never adopt another project's bucket in the shared account.                                                                                                                                                                                                 |
| `bucket.locationHint` | `enam`, a best-effort hint honoured only at creation; the live `location` is reported, never refused (D8).                                                                                                                                                                                                                                                                                                                             |
| `bucket.jurisdiction` | `default`. A `us` or `eu` jurisdiction is a permanent data-residency guarantee and the owner's choice (D8).                                                                                                                                                                                                                                                                                                                            |
| `bucket.storageClass` | `Standard` (the free tier excludes Infrequent Access; OD-DEP-005-02).                                                                                                                                                                                                                                                                                                                                                                  |
| `cors`                | `methods` `PUT` and `GET`, `headers` `content-type` and `if-none-match` (the headers FIX-DATA-004 signs; the browser sets `content-length`), `maxAgeSeconds` 3600. **No origins**: they are derived from the bound web roles of `deploy/cloudflare/<environment>.json`, the same set as `API_CORS_ALLOWED_ORIGINS`; no zone file or no bound web role means no CORS rule (Staging until its binding, FIX-DEP-002 D7) (D6).             |
| `lifecycle.expiry`    | Exactly `[]`. Any entry is `R2_LIFECYCLE`, whatever it cites: no owner decision on an object-age rule exists, and FD-14's one-year rule for diagnosis media is application deletion from job close, which an R2 age rule cannot express (D7).                                                                                                                                                                                          |

No token, key or secret is ever written in these files: a field named like one, any 64-hex value
and any 32-hex run outside `account.id` (the shape of an R2 access key id) are `R2_IDS`.

### The two credentials

| Credential                                                                                         | Created by                                                                                                                          | Reaches                                                                            | Kept                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Administrative token** (`CLOUDFLARE_R2_API_TOKEN`)                                               | the owner: an account-owned API token with Workers R2 Storage Read and Edit, 90-day expiry (OD-DEP-005-03)                          | **every bucket of the account**, both environments: a cross-environment credential | the macOS keychain, `fixora-cloudflare-r2-admin`; never Railway, never CI                                                                                                                  |
| **Runtime keys** of one environment (`R2_<ENVIRONMENT>_ACCESS_KEY`, `R2_<ENVIRONMENT>_SECRET_KEY`) | the owner, after `apply` created the bucket: an R2 token, Object Read & Write, that one bucket only, with an expiry (OD-DEP-005-04) | that environment's bucket only                                                     | the keychain, `fixora-r2-<environment>-access-key` and `-secret-key`, stored with `security add-generic-password -a fixora -s <name> -w` (the command prompts; no value on a command line) |

The administrative token's variable is distinct from the zone token's (`CLOUDFLARE_API_TOKEN`), so
neither script can pick up the other's credential. Nothing goes to Railway in FIX-DEP-005: no
service composes the storage section yet, and the Railway rules refuse every `R2_*` variable. The
first composer receives the runtime keys as sealed variables the owner enters (OD-DEP-005-05).

### scripts/cloudflare/r2.mjs

```text
CLOUDFLARE_R2_API_TOKEN="$(security find-generic-password -s fixora-cloudflare-r2-admin -w)" \
  node scripts/cloudflare/r2.mjs plan|apply|verify [--environment development|staging]

R2_DEVELOPMENT_ACCESS_KEY="$(security find-generic-password -s fixora-r2-development-access-key -w)" \
R2_DEVELOPMENT_SECRET_KEY="$(security find-generic-password -s fixora-r2-development-secret-key -w)" \
  node scripts/cloudflare/r2.mjs prove [--environment development|staging]

R2_DEVELOPMENT_ACCESS_KEY="$(security find-generic-password -s fixora-r2-development-access-key -w)" \
R2_DEVELOPMENT_SECRET_KEY="$(security find-generic-password -s fixora-r2-development-secret-key -w)" \
R2_STAGING_ACCESS_KEY="$(security find-generic-password -s fixora-r2-staging-access-key -w)" \
R2_STAGING_SECRET_KEY="$(security find-generic-password -s fixora-r2-staging-secret-key -w)" \
  node scripts/cloudflare/r2.mjs prove --isolation
```

Each credential is set for that one process only; never `export` it into the shell, where every
later command would inherit both environments' keys.

Exit codes: 0 ok, 1 findings or a failed proof, 2 usage error or guard refusal.

**Order of a run.** The rules first, across every file of `r2/`, each file under its own name (exit
1, nothing called; a configuration that breaks a rule (an expiry entry, or a key) in a file not targeted stops the run
too); a `null`
account refuses (exit 2). Then the **account guard**, which reads only the configured bucket and
never the bucket list: `GET /accounts/{id}/r2/buckets/{name}` is present (200), absent (404 with the
bucket-not-found code), `R2_NOT_ENABLED` (R2 not purchased on the account, OD-DEP-005-02), `R2_SCOPE`
(an authentication or permission code), or anything else; every case but present and absent exits 2.

**apply** creates the bucket only when absent (`POST` with `locationHint` and `storageClass`, the
default jurisdiction), refuses an existing bucket whose jurisdiction or storage class differs
(`R2_LOCATION`, exit 2, nothing written), turns the r2.dev managed domain off if it is on (first,
so a CORS write that fails never leaves it open), then writes the one CORS rule (only over an empty
set or over one rule of the same methods, headers and preflight cache, as when the zone moves). It
**never** writes lifecycle (Cloudflare's default abort of
incomplete multipart uploads after seven days is kept, present or absent), never deletes a bucket,
an object, a CORS or lifecycle rule or a custom domain (a custom domain stops the run), and never
reads or touches another bucket. `plan` prints the same calls and writes nothing.

**verify** is read-only: jurisdiction and class strictly, location as a note; CORS equal to the
derived rule as case-normalised sets (a server-assigned `id` ignored; the no-CORS 404 is an empty
set); lifecycle empty or the multipart-abort default only; r2.dev off and no custom domain
(`R2_PUBLIC`); a 401 or 403 with an authentication code on any read is `R2_SCOPE`, never a pass.
**What verify does not prove:** R2 has no bucket policy or ACL, so private means no public path.
`verify` cannot see other credentials in the account (an account-wide R2 token, an "all buckets"
token, a Worker binding), which can read the bucket; the owner confirms which buckets and R2
tokens the account already holds (OD-DEP-005-01). The administrative token itself reaches every bucket.

**prove** (D13) runs `@fixora/platform-storage`'s own signer, imported from the built
`platform/storage/dist` and `platform/config/dist` by file path (`pnpm build` first; an unbuilt
package, or a built file whose own import is unbuilt, refuses, exit 2), against the real bucket with the runtime keys and a 300-second link
lifetime used by the proof only: a signed `PUT` of a proof object under `proof/fix-dep-005/`,
`verifyUpload` `verified`, a signed `GET` of the same bytes, a second `PUT` refused with 412
(`if-none-match`). Negatives, each a refusal (a 4xx other than 404 and 412): an unsigned `GET`
(else `R2_PUBLIC`), a tampered signature, another `content-type`, one byte more than signed, and a
1-second link sent only once R2's own `Date` is 15 seconds past its expiry (else inconclusive, a
failure). It records what the runtime keys get on `ListBuckets` and `GetBucketCors` (an observation,
never a gate; other buckets are counted, never named) and sends a browser-shaped preflight from each
bound origin (retried for 30 s) and from an unbound one (which passes only on a real answer
without `Access-Control-Allow-Origin`; no answer or a 5xx is inconclusive, a failure).
`prove --isolation` writes one proof object
in each bucket with its own keys, then sends each environment's `GET`, `HEAD` and `PUT` to the other
bucket: a 2xx, 404 or 412 is `R2_ISOLATION` (AC-01). **Proof objects** live under the test-only
prefix `proof/fix-dep-005/`, are listed in section 2 of the implementation record, and are kept
until their bucket is retired: nothing here deletes.

**Audit.** Each run prints its mode, environment and UTC time; the operator records every live
`apply` (with its `plan` output and the commit hash), `verify` and `prove` in section 2 of the
implementation record. Cloudflare's account audit log is the provider-side trail of every
administrative write.

**Output.** Environments, this configuration's bucket, paths with the account replaced by
`{account}`, statuses, finding codes and proof object keys. Never a token, a key, a signed link,
another bucket's name or raw API output.

| Code                         | Refused                                                                                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `R2_ENVIRONMENT`             | an environment other than `development`, `staging` and `production`; a file not named for its environment; one environment in two files                               |
| `R2_IDS`                     | an account ID neither `null` nor 32 lower-case hex; a field named like a key, secret or token; a 64-hex value; a 32-hex run outside `account.id`; an unknown field    |
| `R2_BUCKET`                  | a name other than `fixora-<environment>-private`, outside the grammar, with another environment's name or `prod`; one name in two files; at run time an absent bucket |
| `R2_NOT_ENABLED`             | at run time, R2 not enabled on the account (exit 2)                                                                                                                   |
| `R2_SCOPE`                   | at run time, an authentication or permission answer on the guard (exit 2), on a read (never a pass) or on a write                                                     |
| `R2_PUBLIC`                  | the r2.dev managed domain on; a custom domain; an unsigned `GET` answered                                                                                             |
| `R2_CORS`                    | written origins; a method other than `PUT`/`GET`; a header outside the two; a `*`, non-https or unbound origin; live CORS other than the derived rule                 |
| `R2_LIFECYCLE`               | any `expiry` entry; a live rule other than the multipart-abort default                                                                                                |
| `R2_LOCATION`                | a jurisdiction other than `default`, a class other than `Standard`, an unknown hint; at run time a live jurisdiction or class that differs                            |
| `R2_ISOLATION`               | a foreign credential's `GET`, `HEAD` or `PUT` on the other environment's bucket answered 2xx, 404 or 412                                                              |
| `R2_ISOLATION` (FIX-DEP-003) | a Production account that is a test environment's account                                                                                                             |
| `R2_PROOF`                   | a step of `prove` that failed or was inconclusive; an unbuilt or unloadable storage package (exit 2)                                                                  |

`scripts/cloudflare/r2.test.mjs` proves each code with a deliberate violation against an in-memory
Cloudflare account and R2 endpoint behind an injected `fetch`; no test calls either.

**Spend.** R2 is usage-billed with no documented hard cap. Development and Staging are expected to
stay inside the free tier (10 GB-month of Standard storage, 1 million Class A and 10 million Class B
operations a month, shared across the account): a few proof objects. The owner reads R2 usage from
the billing page (the administrative token has no billing permission) and keeps a Cloudflare billing
notification at an amount the owner chooses (OD-DEP-005-02).

## Deliberately not here

- WAF content (OD-SEC-002-02, -03), rate limits, the edge body limit, the Turnstile widget, secure
  headers and `/health` exposure (OD-SEC-002-13 hand-offs).
- Origin lock-down (OD-SEC-002-07, an ADR candidate) and any trust of `cf-connecting-ip`.
- Cloudflare Access for Operations and Management (OD-SEC-002-06, an ADR candidate).
- Production (FIX-DEP-003, the owner). The Staging Railway project is `deploy/railway/staging.json`
  (FIX-DEP-002, which adopts the Staging bucket and `r2/staging.json` above).
- An infrastructure-as-code tool (OD-DEP-004-08); the scripts follow the `scripts/railway` precedent.
- Any R2 lifecycle or retention rule (FIX-DEP-005 D7: FD-14 statement 5 is application deletion;
  F-4 and F-6 are open), the R2 backup and accidental-deletion strategy and the "R2 upload failure"
  runbook (handed to FIX-DATA-006, OD-DEP-005-07 accepted by the owner on 2026-11-01 and recorded in
  that requirement; now `docs/runbooks/r2-deletion-and-recovery.md` and
  `docs/runbooks/r2-upload-failure.md`: a deleted Development or Staging object is accepted as lost,
  OD-DATA-006-04), and R2 keys on Railway (the first service that composes the storage section,
  OD-DEP-005-05).
