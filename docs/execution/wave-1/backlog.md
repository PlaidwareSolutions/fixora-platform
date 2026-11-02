# Wave 1 consolidated development backlog

**Derived view, not authority.** The requirement files in `docs/requirements/wave-1/` (status, owner, dependencies) and `execution-sequence.md` (order, entry gates) remain authoritative. This table joins them with planning, implementation and evidence state so a session can see what is actionable without opening 21 files. When they disagree, the sources win and this file is corrected.

**As of `main`:** `66e1773093d149eba851140dab5473cef8ffd17c`, 2026-11-02, with this backlog proposed on PR #146 (not yet merged). Progress: 0 / 21 DONE, 0 IN PROGRESS. Wave 1 has not started.
**Maintained by:** the reconciliation step after each merge (Operating Manual section 24), alongside the progress report.

Readiness vocabulary: `done` (status DONE on `main` with a reachable implementation commit), `ELIGIBLE` (every dependency DONE and every `ADR-NNNN` dependency Accepted on `main`), `blocked by <IDs>` (at least one dependency not met). The wave's entry gates (execution sequence, "Entry Gates") apply to every row on top of its dependencies and are checked by hand. Regenerate the per-row readiness with:

```bash
node -e '
const fs=require("fs");const st={};
for(const w of ["wave-0","wave-1"]){const dir="docs/requirements/"+w+"/";if(!fs.existsSync(dir))continue;
 for(const f of fs.readdirSync(dir)){const m=fs.readFileSync(dir+f,"utf8").match(/\*\*Status:\*\*\s*(\w+)/);st[f.slice(0,-3)]=m?m[1]:"?";}}
for(const f of fs.readdirSync("docs/adr")){const m=/^(ADR-\d{4})/.exec(f);if(m)st[m[1]]=/^\*\*Status:\*\*\s*Accepted/im.test(fs.readFileSync("docs/adr/"+f,"utf8"))?"DONE":"PROPOSED";}
for(const l of fs.readFileSync("docs/execution/wave-1/execution-sequence.md","utf8").split("\n")){
 const c=l.split("|").map(s=>s.trim().replace(/`/g,""));if(!/^\d+$/.test(c[1]))continue;
 const d=c[4]==="-"?[]:c[4].split(",").map(s=>s.trim());const u=d.filter(x=>st[x]!=="DONE");
 console.log(c[1],c[2],st[c[2]]??"?",st[c[2]]==="DONE"?"done":u.length?"blocked by "+u.join(","):"ELIGIBLE");}'
```

## Eligible now (dependencies all DONE)

| Seq | ID | Title | Recommended order | Blocking decision |
| --- | --- | --- | --- | --- |
| - | none | No Wave 1 requirement is eligible until the entry gates hold: PR #145 (readiness proof) merged, which it is (`5070b33`), PR #147 (ADR-0010 to ADR-0012) accepted, and PR #146 (this sequence) approved and merged. FIX-ID-001 is first once they do, alone | - | the founder's approval of PR #146 and acceptance of PR #147 |

## Full backlog

| Seq | ID | Title | Owner | Status | Dependencies | Readiness | Plan | Implementation | Tests / CI evidence | Blocking decision | Next action |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | FIX-ID-001 | Customer & Identity: schema, aggregate and repository foundation | customer-identity | READY | FIX-PLAT-004, FIX-PLAT-005, FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-API-001, ADR-0012 | blocked by entry gates, ADR-0012 | none | none | none | ADR-0012 (PR #147); OD-0012-1 (household roles) blocks the household-role seed only; OD-0011-3 (waitlist consent type) and OD-0011-2 (deletion timing) block nothing here; terms and privacy notice text is legal and not invented; OD-DATA-006-05 (deleted data in backups) before beta, not blocking | plan once the entry gates hold; runs alone |
| 02 | FIX-DATA-007 | Retention registry and scheduled expiry job | data | READY | FIX-DATA-002, FIX-DATA-003, FIX-API-003, FIX-EVT-003, FIX-ID-001, ADR-0012 | blocked by FIX-ID-001, ADR-0012 | none | none | none | none; FD-14 statement 8 sets the values. Consumer markers expire only once FIX-ID-004 bounds the redelivery horizon; webhook markers wait for a provider (FD-14 consequences table) | wait for FIX-ID-001 |
| 03 | FIX-RISK-001 | Trust & Risk: schema, aggregate and repository foundation | trust-risk | READY | FIX-PLAT-006, FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-ID-001, ADR-0010 | blocked by FIX-ID-001, ADR-0010 | none | none | none | ADR-0010 (PR #147); when a legal or claim hold applies is legal (FD-14 F-6 mechanics only); OD-0010-2 decision-record retention, not blocking | wait for FIX-ID-001 |
| 04 | FIX-HOME-001 | Home Intelligence: schema, aggregate and repository foundation | home-intelligence | READY | FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-ID-001 | blocked by FIX-ID-001 | none | none | none | FD-14 F-4 retention of property documents, with this requirement; FD-13 warranty language, not blocking | wait for FIX-ID-001 |
| 05 | FIX-ID-003 | Customer & Identity: state-machine and invariant enforcement | customer-identity | READY | FIX-ID-001 | blocked by FIX-ID-001 | none | none | none | OD-0012-1 (household roles, last owner's closure) for the household invariants | wait for FIX-ID-001 |
| 06 | FIX-RISK-003 | Trust & Risk: state-machine and invariant enforcement | trust-risk | READY | FIX-RISK-001, ADR-0010 | blocked by FIX-RISK-001, ADR-0010 | none | none | none | ADR-0010 (PR #147) | wait for FIX-RISK-001 |
| 07 | FIX-HOME-003 | Home Intelligence: state-machine and invariant enforcement | home-intelligence | READY | FIX-HOME-001 | blocked by FIX-HOME-001 | none | none | none | none | wait for FIX-HOME-001 |
| 08 | FIX-ID-002 | Customer & Identity: command/query application layer | customer-identity | READY | FIX-ID-001, FIX-ID-003, FIX-API-003, FIX-API-004, ADR-0011, ADR-0012 | blocked by FIX-ID-001, FIX-ID-003, ADR-0011, ADR-0012 | none | none | none | ADR-0011, ADR-0012 (PR #147); OD-0012-1 (household roles); OD-ID-002-01, OD-ID-002-02, OD-ID-003-01 (invitations, pending accounts); OD-0011-1 (screening), default none | wait for FIX-ID-003 |
| 09 | FIX-RISK-002 | Trust & Risk: command/query application layer | trust-risk | READY | FIX-RISK-001, FIX-RISK-003, FIX-API-003, FIX-API-004, ADR-0010, ADR-0011 | blocked by FIX-RISK-001, FIX-RISK-003, ADR-0010, ADR-0011 | none | none | none | ADR-0010, ADR-0011 (PR #147); OD-0010-1 (separation-of-duties exception); FD-14 F-6 hold criteria | wait for FIX-RISK-003 |
| 10 | FIX-HOME-002 | Home Intelligence: command/query application layer | home-intelligence | READY | FIX-HOME-001, FIX-HOME-003, FIX-ID-002, FIX-API-003, FIX-API-004, ADR-0011 | blocked by FIX-HOME-001, FIX-HOME-003, FIX-ID-002, ADR-0011 | none | none | none | ADR-0011 (PR #147); OD-0012-1 for which household role holds each permission | wait for FIX-HOME-003 and FIX-ID-002 |
| 11 | FIX-HOME-006 | Home Intelligence: geography, market model and out-of-area waitlist | home-intelligence | READY | FIX-HOME-001, FIX-HOME-002, FIX-ID-002, ADR-0011 | blocked by FIX-HOME-001, FIX-HOME-002, FIX-ID-002, ADR-0011 | none | none | none | OD-0011-3 (waitlist consent type): joining fails closed until decided; OD-HOME-006-01 (out-of-area property creation), default refuses nothing; FD-01 F-1 and F-4 (pilot community names and ZIP codes) open until Wave 3: placeholders only, not blocking; geocoder vendor not chosen, ZIP-first zone check needs none | wait for FIX-HOME-002 |
| 12 | FIX-HOME-004 | Home Intelligence: canonical events and consumers | home-intelligence | READY | FIX-HOME-002, FIX-HOME-006, FIX-EVT-001, FIX-EVT-002 | blocked by FIX-HOME-002, FIX-HOME-006 | none | none | none | none | wait for FIX-HOME-006 |
| 13 | FIX-ID-004 | Customer & Identity: canonical events and consumers | customer-identity | READY | FIX-ID-002, FIX-HOME-004, FIX-RISK-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-004 | blocked by FIX-ID-002, FIX-HOME-004, FIX-RISK-002 | none | none | none | OD-0011-2 (deletion timing): the deletion path is built but deletes nothing until decided; owns the worker's consumer runner (PR #145 delivered only a test-only harness) | wait for FIX-HOME-004 |
| 14 | FIX-RISK-004 | Trust & Risk: canonical events and consumers | trust-risk | READY | FIX-RISK-002, FIX-DATA-007, FIX-EVT-001, FIX-EVT-002, ADR-0012 | blocked by FIX-RISK-002, FIX-DATA-007, ADR-0012 | none | none | none | none | wait for FIX-RISK-002 and FIX-DATA-007 |
| 15 | FIX-ID-005 | Customer & Identity: authorization, policy, audit and failure tests | customer-identity | READY | FIX-ID-002, FIX-ID-004, FIX-RISK-002, ADR-0010, ADR-0011, ADR-0012 | blocked by FIX-ID-002, FIX-ID-004, FIX-RISK-002, ADR-0010, ADR-0011, ADR-0012 | none | none | none | ADR-0010, ADR-0011, ADR-0012 (PR #147); OD-0012-1 and OD-ID-005-01 (matrix cells that are business choices deny until decided) | wait for FIX-ID-004 |
| 16 | FIX-HOME-005 | Home Intelligence: authorization, policy, audit and failure tests | home-intelligence | READY | FIX-HOME-002, FIX-HOME-004, FIX-HOME-006, FIX-ID-004, FIX-ID-005, FIX-RISK-002, ADR-0010, ADR-0011, ADR-0012 | blocked by FIX-HOME-002, FIX-HOME-004, FIX-HOME-006, FIX-ID-004, FIX-ID-005, FIX-RISK-002, ADR-0010, ADR-0011, ADR-0012 | none | none | none | ADR-0010, ADR-0011, ADR-0012 (PR #147); OD-0011-3 (waitlist consent type, tested with a test-only type); OD-HOME-006-01 only if decided as a policy | wait for FIX-ID-005 |
| 17 | FIX-RISK-005 | Trust & Risk: authorization, policy, audit and failure tests | trust-risk | READY | FIX-RISK-002, FIX-RISK-003, FIX-RISK-004, FIX-HOME-006, FIX-ID-005, ADR-0010, ADR-0011, ADR-0012 | blocked by FIX-RISK-002, FIX-RISK-003, FIX-RISK-004, FIX-HOME-006, FIX-ID-005, ADR-0010, ADR-0011, ADR-0012 | none | none | none | ADR-0010, ADR-0011, ADR-0012 (PR #147); OD-0010-1; FD-14 F-6 (who may place or release a hold), `platform_admin` only meanwhile | wait for FIX-ID-005 and FIX-RISK-004 |
| 18 | FIX-HO-001 | Authentication and household entry | client/homeowner | READY | FIX-ID-002, FIX-ID-005, FIX-API-002, FIX-SEC-001, FIX-SEC-002 | blocked by FIX-ID-002, FIX-ID-005; identity provider founder round | none | none | none | identity provider vendor (Architecture Constitution section 33), chosen in a founder round before this starts; OD-0012-1 (household roles) for household entry; OD-HO-001-01 and -02 (provider adapter, session transport); OD-SEC-002-11 and -12 (Turnstile); OD-SEC-002-15 (secure headers); client analytics vendor not chosen (adapters only) | wait for FIX-ID-005 and the founder round |
| 19 | FIX-HO-002 | Property onboarding | client/homeowner | READY | FIX-HO-001, FIX-HOME-002, FIX-HOME-005, FIX-HOME-006 | blocked by FIX-HO-001, FIX-HOME-002, FIX-HOME-005, FIX-HOME-006 | none | none | none | OD-0011-3 (waitlist consent type); FD-01 F-1 and F-4 placeholders only | wait for FIX-HO-001 |
| 20 | FIX-HO-003 | Property dashboard / Digital Twin | client/homeowner | READY | FIX-HO-001, FIX-HOME-002, FIX-HOME-005 | blocked by FIX-HO-001, FIX-HOME-002, FIX-HOME-005 | none | none | none | FD-13 warranty language and FD-14 F-4 document retention, not blocking | wait for FIX-HO-001 |
| 21 | FIX-VS-001 | Account + Property end-to-end | customer-identity/home-intelligence | READY | FIX-ID-001, FIX-HOME-001, FIX-ID-004, FIX-HOME-004, FIX-HOME-006, FIX-HO-002, FIX-HO-003, ADR-0011 | blocked by FIX-ID-001, FIX-HOME-001, FIX-ID-004, FIX-HOME-004, FIX-HOME-006, FIX-HO-002, FIX-HO-003, ADR-0011 | none | none | none | the Staging run needs the chosen identity provider and OD-VS-001-01, -02 and -03 (test identities, synthetic Staging records, synthetic coverage); OD-0011-3 for the waitlist join outside CI | wait for FIX-HO-002 and FIX-HO-003 |

## Work outside the numbered sequence

| Item | State on 2026-11-02 | Next action |
| --- | --- | --- |
| Wave 1 readiness proof, PR #145 (`tooling/`, CI only) | merged at `5070b33`; reconciled by PR #148 | entry gate 2 met; the proof must stay green on `main` (stop rule) |
| ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern, ADR-0012 Role vocabulary, PR #147 | Proposed | entry gate 3: the founder accepts |
| Wave 1 sequence, manifest, backlog, catalog changes, requirement files and prompts, PR #146 | draft, `needs-owner` when ready | entry gate 4: the founder approves and merges |
| Identity provider founder round | not held | entry gate 5: before FIX-HO-001 |
| FIX-HO-004 to FIX-HO-007 and the Staging signed-upload smoke check (OD-DEP-007-04) | moved to Wave 2 by the founder on 2026-11-02 | written with the Wave 2 requirements |
