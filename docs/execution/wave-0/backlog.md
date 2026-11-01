# Wave 0 consolidated development backlog

**Derived view, not authority.** The requirement files in `docs/requirements/wave-0/` (status, owner, dependencies) and `execution-sequence.md` (order) remain authoritative. This table joins them with planning, implementation and evidence state so a session can see what is actionable without opening 41 files. When they disagree, the sources win and this file is corrected.

**As of `main`:** `38fa1a1fe7783f99e2214d0782c0e3088799e286`, 2026-11-01. Progress: 39 / 41 DONE, 0 IN PROGRESS.
**Maintained by:** the reconciliation step after each merge (Operating Manual section 24), alongside the progress report.

Readiness vocabulary: `done` (status DONE on `main` with a reachable implementation commit), `ELIGIBLE` (every dependency DONE), `blocked by <IDs>` (at least one dependency not DONE). Regenerate the readiness column with:

```bash
node -e '
const fs=require("fs");const dir="docs/requirements/wave-0/";const st={};
for(const f of fs.readdirSync(dir)){const m=fs.readFileSync(dir+f,"utf8").match(/\*\*Status:\*\*\s*(\w+)/);st[f.slice(0,-3)]=m?m[1]:"?";}
for(const l of fs.readFileSync("docs/execution/wave-0/execution-sequence.md","utf8").split("\n")){
 const c=l.split("|").map(s=>s.trim().replace(/`/g,""));if(!/^\d+$/.test(c[1]))continue;
 const d=c[4]==="-"?[]:c[4].split(",").map(s=>s.trim());const u=d.filter(x=>st[x]!=="DONE");
 console.log(c[1],c[2],st[c[2]],st[c[2]]==="DONE"?"done":u.length?"blocked by "+u.join(","):"ELIGIBLE");}'
```

## Eligible now (dependencies all DONE)

| Seq | ID | Title | Recommended order | Blocking decision |
| --- | --- | --- | --- | --- |
| 40 | FIX-DEP-007 | CD staging promotion and smoke checks | next (sequence) | none recorded |
| 41 | FIX-DATA-006 | Backup/restore runbook and restore drill framework | after FIX-DEP-007 (sequence); Phase 1 plan in review on PR #133 | none recorded |

Decision numbers refer to section 9 of `docs/execution/handover/2026-10-31-claude-code-handover-assessment.md`.

## Full backlog

| Seq | ID | Title | Owner | Status | Dependencies | Readiness | Plan | Implementation | Tests / CI evidence | Blocking decision | Next action |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | FIX-REPO-001 | Initialize pnpm/Turborepo monorepo | repository | DONE | - | done | on `main` | merged | PR #1, 2026-09-27 | none | none |
| 02 | FIX-REPO-003 | Create shared packages and TypeScript configuration | repository | DONE | FIX-REPO-001 | done | on `main` | merged | PR #2, 2026-09-27 | none | none |
| 03 | FIX-REPO-002 | Create eight deployable app workspaces | repository | DONE | FIX-REPO-001, FIX-REPO-003 | done | on `main` | merged | PR #5, 2026-09-28 | none | none |
| 04 | FIX-REPO-004 | Implement domain package skeletons and manifests | repository | DONE | FIX-REPO-001, FIX-REPO-003 | done | on `main` | merged | PR #8 (status closed via PR #9), 2026-09-28 | none | none |
| 05 | FIX-REPO-005 | Implement architecture dependency tests | repository | DONE | FIX-REPO-004 | done | on `main` | merged | PR #11, 2026-09-28 | none | none |
| 06 | FIX-PLAT-001 | Typed configuration and environment validation | platform/config | DONE | FIX-REPO-003 | done | on `main` | merged | PR #13, 2026-09-29 | none | none |
| 07 | FIX-PLAT-003 | Stable error taxonomy and error middleware | platform/errors | DONE | FIX-REPO-003 | done | on `main` | merged | PR #15, 2026-09-29 | none | none |
| 08 | FIX-PLAT-002 | Structured logging and correlation context | platform/observability | DONE | FIX-PLAT-001, FIX-PLAT-003 | done | on `main` | merged | PR #17, 2026-09-29 | none | none |
| 09 | FIX-DATA-001 | Provision PostgreSQL and logical schemas | data | DONE | FIX-PLAT-001 | done | on `main` | merged | PR #19, 2026-09-29 | none | none |
| 10 | FIX-DATA-002 | Migration framework and validation | data | DONE | FIX-DATA-001 | done | on `main` | merged | PR #21, 2026-09-30 | none | none |
| 11 | FIX-DATA-003 | Repository transaction foundation | data | DONE | FIX-DATA-002, FIX-REPO-004 | done | on `main` | merged | PR #23, 2026-09-30 | none | none |
| 12 | FIX-SEC-001 | Secret management and browser-bundle guardrails | security | DONE | FIX-PLAT-001 | done | on `main` | merged | PR #25, 2026-10-01 | none | none |
| 13 | FIX-PLAT-004 | Authentication provider abstraction and auth context | platform/auth | DONE | FIX-PLAT-001, FIX-PLAT-003 | done | on `main` | merged | PR #27, 2026-10-02 | none | none |
| 14 | FIX-PLAT-005 | Authorization/permission framework | platform/authz | DONE | FIX-PLAT-004 | done | on `main` | merged | PR #29, 2026-10-03 | none | none |
| 15 | FIX-SEC-003 | Audit event foundation | audit | DONE | FIX-DATA-003, FIX-PLAT-004 | done | on `main` | merged | PR #31, 2026-10-03 | none | none |
| 16 | FIX-PLAT-006 | Policy engine foundation | platform/policy | DONE | FIX-DATA-003, FIX-SEC-003 | done | on `main` | merged | PR #33, 2026-10-04 | none | none |
| 17 | FIX-PLAT-007 | Feature flag foundation | platform/flags | DONE | FIX-PLAT-001 | done | on `main` | merged | PR #35, 2026-10-08 | none | none |
| 18 | FIX-PLAT-008 | Provider adapter conventions | platform/adapters | DONE | FIX-REPO-003 | done | Revision 5 and completion record on `main` | merged | PR #61, 2026-10-31 (implementation commit `8e09d3a`); 27 package tests, independent review recorded | none | none |
| 19 | FIX-EVT-001 | Canonical event registry and schema validation | events | DONE | FIX-REPO-003 | done | plan and completion record on `main` | merged | PR #68, 2026-10-31 (implementation commit `63ddb0b`); 39 package tests, 3 mirror tests, independent review recorded; CI gate green | none | none |
| 20 | FIX-EVT-002 | Transactional outbox | events | DONE | FIX-DATA-003, FIX-EVT-001 | done | plan and completion record on `main` | merged | PR #72, 2026-10-31 (implementation commit `2df58b5`); 20 package tests, 7 integration tests, independent review recorded; CI gate green | none | none |
| 21 | FIX-EVT-004 | Consumer idempotency/dedupe foundation | events | DONE | FIX-DATA-003, FIX-EVT-001 | done | plan and completion record on `main` | merged | PR #75, 2026-10-31 (implementation commit `c4d09a1`); 13 package tests, 8 integration tests, independent review recorded; CI gate green | none | none |
| 22 | FIX-DATA-005 | Redis namespace/cache/lock foundation | redis | DONE | FIX-PLAT-001 | done | plan and completion record on `main` | merged | PR #77, 2026-10-31 (implementation commit `f8baeab`); 17 package tests, 5 integration tests against Redis, independent review recorded; CI gate green | none | none |
| 23 | FIX-EVT-003 | Outbox dispatcher and retry visibility | events | DONE | FIX-EVT-002, FIX-EVT-004, FIX-DATA-005 | done | plan and completion record on `main` | merged | PR #79, 2026-10-31 (implementation commit `7ce1e2c`); 22 new package tests, 6 integration tests, independent review recorded; CI gate green | none | none |
| 24 | FIX-API-001 | API server and /api/v1 routing foundation | api | DONE | FIX-PLAT-001, FIX-PLAT-002, FIX-PLAT-003, FIX-PLAT-004 | done | plan and completion record on `main` | merged | PR #83, 2026-10-31 (implementation commits `f144983`, `7042568`); 52 package tests, 11 rule fixture tests, 1 smoke test against the database, three reviews recorded; CI gate green | D2, the API framework, recorded open for the owner (recommendation: none; node:http foundation) | none |
| 25 | FIX-API-002 | OpenAPI contract pipeline | api | DONE | FIX-API-001 | done | plan and completion record on `main` | merged | PR #85, 2026-10-31 (implementation commits `8abc8cd`, `d63cab3`); 39 package tests plus the API's contract test, the review stack recorded; CI gate green | D2, the `yaml` tooling library, recorded for the owner | none |
| 26 | FIX-API-003 | Idempotency middleware/store | api | DONE | FIX-API-001, FIX-DATA-003 | done | plan and completion record on `main` | merged | PR #87, 2026-10-31 (implementation commits `415159b`, `e9ee1a3`, `3809dd4`); 27 package tests, 13 package and 2 API integration tests against PostgreSQL, the review stack recorded; CI gate green | D6 retention decided by the owner: unlimited for now | none |
| 27 | FIX-API-004 | Optimistic concurrency/version conflict standard | api | DONE | FIX-API-001, FIX-DATA-003 | done | plan and completion record on `main` | merged | PR #92, 2026-10-31 (implementation commits `afa77ce`, `b503252`, `71a03c1`); 10 package unit and 3 package integration tests, 3 API unit and 1 API integration test against PostgreSQL, 2 contract tests, the review stack recorded; CI gate green | none | none |
| 28 | FIX-API-005 | Inbound webhook verification/dedupe framework | api | DONE | FIX-API-001, FIX-PLAT-008, FIX-DATA-003 | done | plan and completion record on `main` | merged | PR #95, 2026-10-31 (implementation commits `bf800d7`, `4c3f427`); 28 package unit tests, 4 package and 2 API integration tests against PostgreSQL, 10 API unit tests, 1 contract test, the review stack recorded; CI gate green | receipt-marker retention raised with the owner (not blocking); PR #62 parked, `needs-owner` | none |
| 29 | FIX-API-006 | SSE foundation for selected status streams | api/realtime | DONE | FIX-API-001, FIX-PLAT-005 | done | plan and completion record on `main` | merged | PR #99, 2026-10-31 (implementation commits `e507d4c`, `713ca59`); 7 package unit tests, 13 API unit tests, 2 contract tests, the review stack recorded; CI gate green | none | none |
| 30 | FIX-DATA-004 | R2 private object metadata and signed access | storage | DONE | FIX-PLAT-001, FIX-PLAT-008 | done | plan and completion record on `main` | merged | PR #103, 2026-10-31 (implementation commits `73f5afa`, `c023651`); 19 package unit tests, botocore reference signatures, the review stack recorded; CI gate green | three founder questions raised, none blocking; PR #62 parked | none |
| 31 | FIX-OBS-001 | Health/live/readiness endpoints | observability | DONE | FIX-API-001, FIX-DATA-001, FIX-DATA-005 | done | plan and completion record on `main` | merged | PR #106, 2026-10-31 (implementation commits `d65383c`, `ac71f73`); 14 unit tests across observability, API and worker, readiness against the real database, the review stack recorded; CI gate green | two founder questions raised, none blocking | none |
| 32 | FIX-OBS-002 | Metrics/error tracking/tracing abstraction | observability | DONE | FIX-PLAT-002 | done | plan and completion record on `main` | merged | PR #110, 2026-11-01 (implementation commits `39db6a5`, `305dc02`); 11 unit tests across observability, API and worker, the review stack recorded; CI gate green | four founder questions raised, none blocking | none |
| 33 | FIX-OBS-003 | Business workflow health metrics foundation | observability | DONE | FIX-OBS-002, FIX-EVT-003 | done | plan and completion record on `main` | merged | PR #113, 2026-11-01 (implementation commits `50e433b`, `0111e3e`); 9 unit and 1 integration tests across observability, queues and worker, the outbox and smoke suites extended, the review stack recorded; CI gate green | three founder questions raised, none blocking | none |
| 34 | FIX-SEC-002 | WAF/rate-limit/Turnstile baseline | security/edge | DONE | FIX-API-001 | done | plan and completion record on `main` | merged | PR #116, 2026-11-01 (implementation commits `9009120`, `ba092d4`); 89 unit, 6 integration and 6 tooling tests across security, queues and API, the review stack recorded; CI gate green | fifteen founder questions raised (OD-SEC-002-01 to 15), none blocking | none |
| 35 | FIX-DEP-006 | CI pipeline and protected main branch | ci | DONE | FIX-REPO-001, FIX-REPO-005 | done | plan and completion record on `main` | merged | PR #65, 2026-10-31 (pipeline; run 41180225291 green end to end, including 48 integration tests); closed to DONE via PR #135, 2026-11-01 (closure commit `7e12ade`): branch protection on `main` per D3 after the owner's GitHub Pro upgrade, deliberately failing PR #134 refused (CI run 41354756296) and closed unmerged | none | none |
| 36 | FIX-DEP-001 | Create Railway Development project and ten resources | deployment | DONE | FIX-REPO-002, FIX-PLAT-001, FIX-DATA-001, FIX-DATA-005 | done | plan and completion record on `main` | merged | PR #118, 2026-11-01 (implementation commits `51ff938`, `8216547`, `522ce36`, `3e5027d`, `f671a31`); Fixora Development live on Railway (ten services, US East, verify pass); 178 tooling, 7 unit and 2 integration tests, the review stack recorded; CI gate green | OD-DEP-001-02 to -07 raised, none blocking | none |
| 37 | FIX-DEP-004 | Configure Cloudflare DNS/TLS/WAF routing | deployment/edge | DONE | FIX-DEP-001, FIX-SEC-002 | done | plan and completion record on `main` | merged | PR #120, 2026-11-01 (implementation commits `d929294`, `a794c3d`, `bf536a0`); four addresses live over HTTPS through Cloudflare on the temporary domain, verify pass on both sides; 114 Cloudflare and Railway rule tests added, the review stack recorded; CI gate green | WAF content and origin lock-down deferred by the founder (OD-SEC-002-02, -03, -07) | none |
| 38 | FIX-DEP-005 | Configure environment-isolated private R2 | deployment/storage | DONE | FIX-DEP-001, FIX-DATA-004 | done | plan and completion record on `main` | merged | PR #125, 2026-11-01 (implementation commits `0149c08`, `d8b76d1`, `a74eb9e`); two private buckets live, prove 13, 10 and 6 isolation checks; 103 tooling tests and one storage fix, the review stack recorded; CI gate green | OD-DEP-005-05 (runtime keys to Railway when first needed) open, not blocking | none |
| 39 | FIX-DEP-002 | Create Railway Staging project and ten resources | deployment | DONE | FIX-DEP-001, FIX-DEP-005 | done | plan and completion record on `main` | merged | PR #130, 2026-11-01 (implementation commits `5dfbaeb`, `32ba931`, `63370e4`), merged by the founder; Staging live and verified (4 addresses, own data stores, storage proof 13 of 13); Staging deploys from main (PR #131); CI gate green | Staging accepted for synthetic data only (OD-DEP-002-01, -02) | none |
| 40 | FIX-DEP-007 | CD staging promotion and smoke checks | cd | READY | FIX-DEP-002, FIX-DEP-004, FIX-DEP-006, FIX-OBS-001 | ELIGIBLE | none | not started | none | none | next |
| 41 | FIX-DATA-006 | Backup/restore runbook and restore drill framework | recovery | READY | FIX-DEP-002, FIX-DATA-002 | ELIGIBLE | in review on branch (PR #133), not on `main` | not started | none | none | after FIX-DEP-007 |

## Work outside the numbered sequence

| Item | State on 2026-10-31 | Next action |
| --- | --- | --- |
| Main hygiene (cycle 0) | merged as PR #64 on 2026-10-31; `main` green | none |
| Proposed ADR-0001, PR #62 | draft, Proposed, parked by owner decision (comment of 2026-10-31) | revisit at FIX-DATA-004 or FIX-API-001 |
| OpenAI Phase 1 review workflow | present, manual dispatch | optional audit for ADRs and material changes (decision 5) |
| Local review worker | stopped and disabled 2026-10-31; scripts retired by PR #67 | none |
| Progress website | derived from the report on `main`; rebuilt by Cloudflare Workers Builds on merge | republish by merging each reconciliation PR (operating model section 7) |
