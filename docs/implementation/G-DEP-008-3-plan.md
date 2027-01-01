# G-DEP-008-3 - Plan and Implementation Record (Production follows no branch)

**Gap:** `docs/execution/wave-11/founder-decisions-needed.md`, raised by the FIX-DEP-008 plan (Wave 11).
**Review tier: HIGH**: it decides what may reach Production.
**Decided:** option A, a lead item; the engineering recommendation taken. FIX-DEP-008 D-1 already says
that Production never deploys on its own. No migration, no login, no spend, no call to Railway.

## 1. What existed

`production.json` connected all eight code services to `main` with `checkSuites`, as Development and
Staging do, and `RAILWAY_SOURCE` demanded it. Applied, every green commit would have been released
without the owner's approval. `main` of `apply.mjs` refuses Production today for other reasons (IDs,
region, budget, OD-W11-05), so nothing was ever exposed.

## 2. Decisions

| ID | Topic | Built | Why |
| --- | --- | --- | --- |
| S-1 | The file | In `production.json`, `source` holds `repo` only | Nothing to follow |
| S-2 | The rule | In Production `RAILWAY_SOURCE` allows in `source` only `repo`, `rootDirectory`, a `branch` that is absent or `null`, and a `checkSuites` that is absent, `null` or `false`. Any other key is refused by name (a database may have `image`). Development and Staging are judged as before | A trigger under a name we do not know must not pass |
| S-3 | The live project | Every live service is read: the eight, the databases, unexpected ones, and one that only the configuration names. A configuration, service settings or source that cannot be read is a finding. `apply` stops before its first write, and looks again on its last read, without claiming that nothing was changed; `plan` exits 1; `verify`, and so the smoke, fails | An unknown answer is not "nothing found". `apply` never unsets a setting; a person disconnects the source |
| S-4 | Connecting the source | Never done by `apply` in Production. It writes the rest, then ends `INCOMPLETE` and names the services | The CLI's own help says that connecting a GitHub source creates deployment triggers; leaving out `--branch` is not known to prevent it |
| S-5 | Undeclared public access | Still refused before anyone is told to connect a source (D3) | The check used to run only when `apply` connected |
| S-6 | Before a release | `promote.mjs` prints the step `apply.mjs verify --environment production`, which must pass, before the release step | A trigger may appear between two releases |

## 3. Not proven

Nothing was tried on Railway. FIX-DEP-003 Part 2 (its H-8) has to show: a repository connected without a
trigger; whether Railway then reports no branch; that a green commit on `main` starts nothing; and a
release by name, the first included. If Railway reports a branch, or any key not listed in S-2, even without a trigger, `verify` and
`apply` refuse, and the rule is decided again with that fact. These checks judge
`source` only. A trigger that Railway shows elsewhere (for example `triggers` or `deploymentTriggers` in a
service's settings, `deploy.autoDeploy`, or `triggers` beside `services`) is ignored, and one that the
configuration does not show at all cannot be seen. Nobody knows yet whether Railway uses such keys; H-8
records it. A project without any service may leave `services` out; with one in the list that is a finding.

## 4. Proof

`scripts/railway/manifest.test.mjs`, the tests named G-DEP-008-3: the file, each refused value on each of
the eight services, and `plan`, `apply` and `verify` on a made-up Production project with a fake
Railway. `main` cannot reach those modes for Production before OD-W11-05, so the tests call them directly.

**Broken by hand, each failed a test and was restored:** the branch rule; the `checkSuites` rule; an empty
branch allowed; `apply` connecting in Production; `apply` not stopping on a service that deploys by
itself; unconnected sources not reported; the exposure check skipped; `null` counted as drift; a branch
put back in the file.

**After the review (2027-01-01), also broken by hand, each failed a test and was restored:** an unreadable
source, unreadable settings or an unreadable configuration accepted; unknown keys accepted; `image`
accepted on a code service; only the code services checked; a service that only the configuration names
ignored; no check before the first write; no check on the last read; `null` and "absent" taken as equal
outside Production.
