# FIX-DIAG-013 - Implementation Plan (read make, model and serial number from a label photo)

**Requirement:** `docs/requirements/wave-12/FIX-DIAG-013.md` (Wave 12, sequence 01, P1, owner `diagnosis-ai`). **Review tier: HIGH** (an external provider would receive customer photos).
**Branch:** `req/FIX-DIAG-013-label-reading`, from `main` at `bdf1018e4`.
**Status of this plan:** steps 1 and 2 are merged. Step 3 is two pull requests: part 1 (rollout, cost and limits) is built, part 2 (the adapter) is not. Step 4 is not built, and the requirement is not complete.

## 1. Facts read on `main`

- Nothing reads text from an image. `ExtractEquipmentIdentity` is only a name in the Day-4 target architecture section 18.
- The one AI adapter lives in `apps/ai-worker` and analyses a stored diagnostic case. It sends derived images by signed read link, never bytes, and is switched off.
- A part's maker, model and serial number take 1 to 200 characters each (`contracts/api/openapi.yaml`). A home fact takes 256 (`MAX_FACT_STRING_LENGTH`).
- The API reads a whole request body in memory up to `API_BODY_LIMIT_BYTES`.

## 2. Decisions

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | The port's answer | `unknown`, judged by the domain, so no adapter vouches for its own output | A typed answer the adapter validates |
| D-2 | A bad field | One field that breaks a rule fails the whole reading | Dropping that field: a malformed answer would look like a label that lacks it |
| D-3 | Confidence | Two words per field, `CLEAR` and `UNSURE`. How a provider's answer maps to them waits for the measured trial (OD-W12-10) | A number with a threshold, which would invent a value |
| D-4 | Order of checks | Relation, consent, provider composed, photo, then the provider call. A check that cannot be answered refuses | Consent first, which would tell a stranger something |
| D-5 | Keeping the photo | The operation is given no store, repository, transaction or event sink, so it cannot keep anything (OD-W12-03 A) | Storing it and deleting it afterwards |
| D-6 | Photo formats | JPEG and PNG, recognised from the first bytes | HEIC in step 1: whether the phones' browsers convert it is checked with the screens |
| D-7 | Time limit | The operation enforces it on each check and on the provider call, whether or not they obey it. A missing size or time limit is an error, never "no limit" | Trusting the adapter |
| D-8 | The phone's metadata | Taken out before the port, by an allow list of the parts a decoder needs: GPS position, device, time, comments, colour profiles, a second image and anything after the end are dropped. The port only accepts a cleaned photo. The size the file declares is bounded before anything decodes it | Re-encoding, which needs an image tool in the calling service; or leaving it to the adapter. The same risk is why FIX-DIAG-007 sends no original photo |

Step 2 (2026-12-24). The lead adopted O-1 and O-3 to O-5 on 2026-12-24 under the owner's standing rule; section 4 has the answers.

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-9 | How the photo travels (O-1) | Base64 in a JSON body, with a limit derived from the composed photo limit. Measured for a 12 MB photo (review of #725): about 3.3 times its size is held in memory during the provider call and 6 times at the peak, and nothing limits how many reads run at once. Both are conditions of step 3 (section 4) | A multipart or raw binary body: the pipeline has neither for a signed-in route |
| D-10 | One route or two | Two routes over one operation: a route authorises one permission, and a homeowner and a technician hold different ones. The path fixes the purpose and the body has to name the same one | One route that picks the permission from the body |
| D-11 | When the checks run | Before the body is read, and again before the photo is used, because an upload can outlast a withdrawn consent | Once, after the body: a stranger could make the server receive a large file |
| D-12 | The key (O-3) | A new route mode, `exclusive`: the key is held for the time one request runs, with no fingerprint and no answer. No connection is held during the provider call (ADR-0011 P1). No table is added | The replaying mode, which stores the values read and holds a transaction |
| D-13 | The rate limit | Bound wherever a reader is composed; an API that has a reader and no limiter or no number does not start. Today neither exists in `fixora-api` (no Redis, OD-SEC-002-01), and no body is received | A limit number, which nobody has decided |
| D-14 | A technician's read (OD-W12-04) | Refused, unless the composition says every photo is synthetic; that switch cannot be composed outside `development` or for a release, and no deployable names it | An environment variable |
| D-15 | Whose consent | The caller's own for a homeowner; for a technician, the homeowner who made the request, until counsel answers | The technician's own |
| D-16 | The record (O-4) | One audit row with the purpose and the outcome, committed before the answer; if it cannot be written no value is returned. Two metrics, by purpose and outcome | An event: nothing reads one |
| D-17 | A failure after the reader was called (review of #725) | One answer the client does not repeat, 502, whatever failed; the route says when the paid call starts (`answerFailuresWith`) and the pipeline keeps to it. The reader's time limit has to end inside the request deadline, or the API does not start | Relying on `retryable: false`: the client also repeats every 503 and every timeout |

Step 3, part 1 (2026-12-25). O-2 is answered in ADR-0016, amendment of 2026-12-25.

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-18 | The version set a read runs as | The rollout record of FIX-DIAG-011 with a `purpose`; every rule of it applies within one purpose. The domain compares provider, model and prompt checksum with what the reader runs, before the photo is received | A second table with the same rules; or the diagnosis rollout, which names another prompt |
| D-19 | A record before the photo is sent | One row with an id, the versions, the instant and the most the call can cost, committed first. No photo is sent if it cannot be written | The audit row first: it says what came of the read, and is per person |
| D-20 | A call whose cost is never heard | It counts at its ceiling until its answer's row, with the same id, exists. A caller who leaves between the row and the send leaves a call counted that was not made: too much, never too little | Counting it as zero, or as "no price" |
| D-21 | Two tables or one | The row before the send is its own append-only table; the answer stays in `ai_provider_calls` with a `purpose`. Nothing is ever updated | One row that is completed later, which breaks append-only |
| D-22 | The month's limit | Enforced inside the transaction that records the call, one read after another (an advisory lock), so two reads cannot both take the last money. A read counts in the month its row was written, also when the answer comes after midnight. The value is the owner's (OD-W12-08); without it no reader can be composed. It counts label reading only; if the owner chooses one shared ceiling (option A), the sum it compares changes | Monitoring only, as for diagnosis: this service faces the internet |
| D-23 | Reads at once | One bound for both routes in one process, taken before the body is read and given back when the work has settled, not when the deadline answered. A condition on every adapter: it stops at the abort and lets go of the photo, because one that ignores it still holds its photo after its place was given back | A queue: people wait on this screen, and each waiting request would hold a connection |
| D-24 | One attempt | A mark in the contract that the shared client keeps to, whatever the app asks. A refusal before the photo is sent is not repeated by itself either | A rule in each app, which the next app forgets |
| D-25 | Photo limit and reads at once | 5,000,000 bytes and 4, from the measurement in section 8; adopted by the lead, configuration within a safe maximum in part 2 | A number without a measurement |

## 3. Steps

| Step | What | State |
| --- | --- | --- |
| 1 | The rules, the port, a scripted reader and the operation, in the domain; composed nowhere | Built |
| 2 | The API operation: route, contract, error codes, the relation and consent adapters, rate limit, the specification amendment (A-55) and the manifest entry | Built, with a fake reader in tests and "not available" everywhere else |
| 3, part 1 | The rollout record for label reading, the record and cost of a call, the month's limit, reads at once, one attempt, the memory measurement. Nothing composed | Built |
| 3, part 2 | The provider adapter with its own key, prompt, price list and configuration, switched off; a scripted provider in tests, no real call | Not built |
| 4 | The synthetic label set and the per-field measurement | Not built. A real measurement needs an approved trial and a spend limit (OD-W12-08) |

## 4. Open points

- **O-1, answered 2026-12-24:** the photo travels in the request body, with its own size limit, and is never stored.
- **O-2, answered 2026-12-25:** the adapter runs in `fixora-api`, with a key of its own. The recommended option, taken by the lead under the part-owner's standing instruction of 2026-12-24, not a separate answer. The options and the cost are in ADR-0016. It decides the design only: a real key, a spend limit and switching it on are the owners' own steps.
- **O-3, answered 2026-12-24:** no replay. A repeat is a new read, bounded by the rate limit; the idempotency key only refuses a second read while the first is running.
- **O-4, answered 2026-12-24:** counts, durations and outcomes are measured, and a read is audited (who, for which property or work order, purpose, outcome). Never the photo, a value read or a serial number.
- **O-5, answered 2026-12-24:** the purposes are a closed list in the contract, one for a homeowner's own equipment and one for a technician's work order, each checked against its relation and consent.
- **For part 2 to settle:** the pixel and time limits (the reader's time limit has to end inside the request deadline, which the API enforces, with room for the checks before it), and a rate limiter in `fixora-api`. The rate limit, the month's limit (OD-W12-08) and the accuracy bar (OD-W12-10) stay open, and without the first two no reader is composed.
- **Known and accepted:** a process that stops during a read leaves the call's row and no audit row, so the money is counted and the person is not named.
- **Hard conditions of step 3 (review of #725), before any reader is composed; both met by part 1 (D-23, D-24), the photo limit by the measurement in section 8:** (1) the apps send this operation with `attempts: 1`, because a dropped connection or the client's own timeout would otherwise pay for up to three reads; the same condition stands in FIX-HO-023 and FIX-TECH-023. (2) A limit on how many reads run at once in one process, and a photo limit chosen with it (D-9).
- **Technician photos (OD-W12-04):** until counsel answers, a technician's read is for synthetic data only, and is refused everywhere else (D-14).
- **What cleaning does not do (D-8):** the picture itself is still sent, so a face or an address in view is too. The rotation note is dropped with the rest, so a sideways photo arrives sideways; step 4 has to measure that. Both belong to O-1 and O-2 as well: whichever way the photo travels, it is cleaned before a provider sees it.
- **Owner:** OD-W12-04 (with counsel), OD-W12-08, OD-W12-10 and the provider terms of OD-W2-09. All gate real use, and so DONE; none gates step 2.

## 5. Acceptance criteria after step 2

| Criterion | State |
| --- | --- |
| Three fields returned; a missing one returned as missing | Proved with a scripted reader |
| An unreadable photo answers "could not read" and stores nothing | Proved with a scripted reader, over the database; a real blurred photo needs step 3 |
| No home fact, part or diagnosis record after a read | Proved over the database: for each purpose and each answer (read, could not read, failed), the only rows added to any table are one audit row and the two cost rows of step 3, which name nobody and no home |
| Refused before any provider call without the relation or the consent | Proved over HTTP with the real authoriser, for both purposes; also before the body is received |
| "Not available" with no provider, no active rollout, another model or prompt, or no money left | Proved over HTTP (step 3, part 1) |
| No position or device data sent | Proved in the domain, for JPEG and PNG |
| The photo is not kept | Proved: no object is written or signed in the two stores the test API holds, and no value or photo is in a log or audit row |
| The measured label set | Step 4 |

## 6. Evidence (step 1)

- `label-read.test.ts`, `label-photo.test.ts` and `label-reading.test.ts`: 68 tests. The domain's unit suite: 468 passed. Typecheck, lint and Prettier clean.
- Broken by hand, one at a time, each failing a named test: the consent check, the relation check, malformed shown as "could not read", the refused characters; and after the first independent review the cleaned photo at the port, both allow lists, the limits, the time limit on a check, invisible characters and values without a letter or digit.
- One real JPEG and one real PNG were cleaned and opened again at the same size. No photo from a phone has been tried.
- First independent review: changes needed (two major, five minor, one nit). Second review: approved with minor points (memory use, no limit on the declared picture size, stricter headers), fixed since, each new rule broken by hand. Idempotency, observability and the purpose of the read are O-3 to O-5, to be settled before step 2.
- No integration or browser suite ran: nothing is composed and no route exists.

## 7. Evidence (step 2)

- New tests: the domain operation (`read-equipment-label.test.ts`, `label-reading.test.ts`), the key (`exclusive.integration.test.ts`, on PostgreSQL), the composition (`composition/label-reading.test.ts`), the route options (`router.test.ts`) and the whole read over HTTP (`label-read.integration.test.ts`, on PostgreSQL and Redis with the real authoriser and a fake reader). The media consent is the consumer fake there; the real consent adapter has its own tests.
- One defect found by the HTTP suite and fixed: the first wiring read the work order through an instance without its technicians port, which refused every technician. The deployed wiring is now pinned by a test.
- 22 rules broken by hand, one at a time, each failing a named test: the check before the body (removed, and moved after the body), the second check, the body limit, the assignment rule, whose consent is read, the rate limit, the synthetic-only rule (three places), "not available", the purpose in the body, the cleaned photo, a value in the audit row, an extra row, a missing audit row, an ignored audit failure, the running key (taken twice, not given back, given back for another request), a reader named in the bootstrap, and a check before the body on a replaying route.
- Changes after the first review of step 2 (#725): D-17, with the shared client's own `runCommand` and its three attempts against the real API, counting reader calls. One call each when the audit row cannot be written, when the deadline passes after the reader answered, when it passes while the reader runs, and when the reader fails; a refusal before the reader is still repeated and calls none. Not covered by code, and so a condition: a dropped connection. The scripted reader left the shipped code; it is test support only. Ten new rules broken by hand, each failing a named test: a failure after the call keeping its own error; any error, or a 503 or 429, declared for it; the start check removed, and a limit equal to the deadline allowed; the route naming no limit, or never saying that the call starts; the reader called without telling the route, and the route told although the read was refused; the limit allowed on any route.
- Not proven: any real photo, label or provider; the memory use of many large photos at once; behaviour in a deployed environment. No browser suite ran locally: there is no screen.
- What remains before DONE: steps 3 and 4, O-2, the owner and counsel decisions of section 4, and an independent review of step 2.

## 8. Memory of a label read (step 3, part 1)

`pnpm --filter @fixora/api measure:label-read` with `LABEL_PHOTO_BYTES` and `LABEL_READS` sends that many photos at once to the real route, over HTTP, and reports the memory of the API's process. The reader holds each photo the way a provider adapter does, as base64 in one JSON text, until every read has arrived. CI runs the same test with one tiny photo, only to show that it still works. Two runs on 2026-12-25, on a busy development machine, each pair in its own process:

| Photo | At once | Held while the provider answers | Highest growth of the process |
| --- | --- | --- | --- |
| 5,000,000 bytes | 1 | 32 to 37 MiB | up to 43 MiB |
| 8,000,000 bytes | 1 | 45 to 60 MiB | 49 to 72 MiB |
| 12,000,000 bytes | 1 | 78 to 79 MiB | 76 to 99 MiB |
| 5,000,000 bytes | 4 | 127 to 141 MiB | 151 to 162 MiB |
| 8,000,000 bytes | 4 | 187 to 212 MiB | 238 to 272 MiB |
| 5,000,000 bytes | 8 | 223 to 248 MiB | 190 to 200 MiB |

A read holds 6 to 8 times its photo, and the process grew by up to 9.4 times. The earlier 3.3 times (D-9) was without an adapter's own copies. The growth is counted from the highest point before the reads, so it can read low: once it read 0.

**Adopted by the lead (D-25): photos of at most 5,000,000 bytes, 4 reads at once in one process.** That grew the process by up to 162 MiB; `fixora-api` has 1 GiB in Development. Both become configuration in part 2, and the API will refuse to start above 8,000,000 bytes or 4 reads at once (up to 272 MiB), because nothing larger was measured with room to spare. A change of the service's memory, or of what the adapter holds, needs a new measurement.

Not measured: the deployed service, a real photo decoded by anyone (the API never decodes one), and other traffic at the same time.

## 9. Evidence (step 3, part 1)

Run on 2026-12-25 on one machine, with `main` as of #859 joined:

- Suites, all passed: Diagnosis & AI 509 unit and 239 on PostgreSQL; `fixora-api` 1,758 unit and 116 on PostgreSQL and Redis (label reading and diagnosis); the shared client 53 and the contract 77; the management app 493 unit and 20 in the browser; `platform/database` 431 unit and 89 on PostgreSQL; retention 118; the worker 172 unit and 20 on PostgreSQL (privacy and retention). The repository checks passed: format, conflicts, contracts, secrets, migrations, lint, types, workspace and architecture.
- 21 rules broken by hand, one at a time, each failing a named test. One was missed at first (a second charge for the same read not counted); a test was added, and it is now caught.
- The first full run found three problems, fixed or explained: a test expected a constraint name without digits; the memory test compared two readings that differ by chance with one tiny photo, and now only shows that the measurement still works; and `least-privilege.integration.test.ts` needs a PostgreSQL that accepts local logins without a password, as CI's does. It failed the same way on another branch, and passes with that setting.
- Not proven: a real provider, key, label or photo; memory in the deployed service; a first rollout, which nothing can approve yet (OD-DIAG-011-01).

Run again on 2026-12-25 before the last review, with `main` as of #870 joined:

- **Migration 0156, provisional.** 0155 belongs to #823, which merges first. Until then the migration check refuses this branch by itself (`MIGRATION_VERSION_GAP`), so the suites ran in a local tree with that branch joined, which was never pushed.
- In that tree, all passed: every unit suite of the repository; on PostgreSQL and Redis `platform/database` 89, retention 11, Diagnosis & AI 239, the AI worker 78 (18 skipped: they need FFmpeg) and the whole `fixora-api` suite 2,001; and lint, types, architecture, workspace tests, format, contracts, events, secrets, conflicts and the migration check.
- The worker's suite, 189, found one miss: its start-up test lists every deferred retention class and did not name `diagnosis-label-read-call`. Fixed; that file was then run again by itself, and passes.
- The month's lock removed by hand: the test of two reads and money for one fails, with two calls recorded.
- The deadline test has 7.5 seconds of room for the other checks instead of 1.8, passes with 4.5 seconds added to one of them, and now also shows that the deadline ended the request, not the reader's own limit. It fails when that limit ends first, and when the deadline keeps its own error, which the client would repeat.
