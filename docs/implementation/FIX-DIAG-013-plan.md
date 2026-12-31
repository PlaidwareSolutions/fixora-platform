# FIX-DIAG-013 - Implementation Plan (read make, model and serial number from a label photo)

**Requirement:** `docs/requirements/wave-12/FIX-DIAG-013.md` (Wave 12, sequence 01, P1, owner `diagnosis-ai`). **Review tier: HIGH** (an external provider would receive customer photos).
**Branch:** `req/FIX-DIAG-013-label-reading`, from `main` at `bdf1018e4`.
**Status of this plan:** steps 1 to 3 are merged (#725, #871, #873). Step 4 is two parts: part 1 (the label set and its measurement, on a scripted provider) is built, part 2 (the measurement of the real provider) waits for the owner. The requirement is not complete.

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

Step 3, part 2 (2026-12-25).

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-26 | Where the provider is named | One folder of `fixora-api`, `src/label-reading/`, with its own price list and prompt; a test scans the rest of the API | Sharing the diagnosis worker's adapter: another deployable, another prompt, another key |
| D-27 | The call | One `fetch`, no retry, no fallback model, no redirect. The photo, the prompt, the answer's schema and nothing else. Only a finished answer is judged; one cut off, refused or stopped for any other reason is a failed read | The provider's own client, which repeats a failed call by itself unless told not to; or a fallback model, which the rollout record would not name |
| D-28 | What a call used | Reported to the domain before the answer is looked at, so a cut-off answer is a cost too. A usage the provider did not state is not guessed: the ceiling stands | Pricing after the answer was judged |
| D-29 | The ceiling of one call | 12,000 input and 4,000 output tokens at the listed price: 70,400 micro-US-dollars (about 7 cents). The provider scales a photo to at most 4,784 tokens | The usual cost of a call: a time-out could then cost more than was counted |
| D-30 | Half a configuration | With a provider named, the key, the month's limit, the two rate values and `REDIS_URL` are required and the API does not start without them. The Railway rules ask the same of a manifest | A default for a number nobody decided |
| D-31 | Redis in `fixora-api` | Read only while a provider is named; no manifest gives the API a Redis address today. If Redis does not answer within 1 second, no photo is received | Giving the address to an internet-facing service that does not use it |
| D-32 | Time and pixels | 6 seconds for the provider inside the 10 seconds a request has; a photo of at most 50 megapixels and 8,000 pixels on its longer side. The provider refuses a longer side, and more than 10 MB as base64 (7,500,000 bytes), and a refused call still counts at its ceiling; so both are checked before the call is recorded. Constants, changed by review | Configuration nobody would know how to choose |
| D-33 | Production | Refused in code until the signed provider terms are recorded (OD-W2-09), as for diagnosis; the release-gate register (RG-12) lists it | Relying on the switch alone |
| D-34 | What the prompt's checksum covers | Everything the provider is asked: the prompt, the words beside the photo, the shape of the answer and the effort (review of #873). A change of any of them needs a new version and rollout | The prompt alone: the other three could change unmeasured |

Step 4, part 1 (2026-12-26). Each is the recommended option, taken under the part-owner's standing instruction.

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-35 | What is measured | The code a read runs: the operation, the cleaning, the real adapter, prompt and limits, with the provider scripted at `fetch` | A separate script with its own prompt, as in the vendor bake-off: it would measure something else than what is switched on |
| D-36 | The set | 14 made-up labels: HVAC, water heater and appliance, each clean, worn and angled; and one each with a field missing, out of focus, dark, not a label, and with an instruction printed on it. Invented makers; every picture is marked as synthetic | Photos of real labels: a serial number points to a home |
| D-37 | A character nobody can read | The right answer for that field is nothing | The value the label once had, which would reward a guess |
| D-38 | How a field is scored | Right, right but `UNSURE`, wrong, missed, invented or rightly empty. Right but `UNSURE` is counted by itself, so a reader unsure of everything cannot look perfect; a wrong or invented value called `CLEAR` is counted by itself, because the person is not told to check it. Model and serial number have to match exactly, the make without regard to capitals. A read that failed scores nothing for any field and is counted as failed | One percentage, which hides the harmful case |
| D-39 | The accuracy bar | None in the code or the report (OD-W12-10) | A bar chosen by engineering |
| D-40 | The real measurement | No command for it exists. The run takes a spend cap that it keeps to, and always a scripted `fetch`; a key, a cap and the command come with the owner's approval of the trial (OD-W12-08) | A command that waits for a key: one variable would then be enough to spend money. **The command (2026-12-31):** `apps/api/src/test-support/label-trial.ts`, on a branch of its own until the approval is recorded in `FIX-DIAG-013-label-trial-record.md`. It keeps to this reason: without a word it rehearses with a scripted provider; a paid run needs a private key file and a word that works once |

Step 5 (2026-12-28), the day's limits. The recommended options, taken under the part-owner's standing instruction.

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-41 | What was missing | The month's limit, the limit per person and window, one attempt, the time limit and the off switch are built (D-13, D-22, D-24, D-30, D-32). Nothing kept one day from using a whole month's money, and nothing counted a home or the environment. Four limits a day are added: reads per person, per home and for the environment, and a spend ceiling | Changing the month's limit: both hold |
| D-42 | Where they are counted | Money and the environment's reads: in the database, in the locked transaction that records the call, from the rows it already has. Person and home: in Redis, by the shared limiter, under a digest, one atomic count each, gone after 24 hours | A table of who read a label in which home: new personal data to keep, export and erase, for a count. If Redis loses its counts a person can read more, never more than the day's ceiling allows |
| D-43 | A day | The UTC calendar day for the environment and the money, as the month (A-56); 24 hours from the first read for a person and a home | A local day: the ceiling has no place, and a home's zone would be one more read |
| D-44 | When a read counts for a person and a home | After the relation, the consent and the photo were checked and just before the call is recorded. A stranger or a bad photo uses up nobody's day. **Both days are looked at before either is counted (follow-up, 2026-12-28)**, so a home whose day is over takes no place of the person's. Two cases still use a place without a read: the home's last place goes to somebody else between the look and the count, and a read that the limit of the whole environment or of the month refuses afterwards | At the door, as the request limit does: anyone who knows an address could use up a home's day |
| D-45 | A technician's read | Counts for the technician and for the home of the work order. A home that cannot be read refuses | Counting the work order: a home with many would have many days |
| D-46 | The refusal | One new code, `DIAGNOSIS_LABEL_DAY_LIMIT_REACHED` (429, not repeated by a client), which says to type. Which limit it was is in the metric only. It says "in a day", never "tomorrow": a person's and a home's day is 24 hours from the first read, the environment's ends at midnight UTC | "Not available": the person would think that it never works. Naming the limit: it tells one member of a home what the others did, and anyone what Fixora spends |
| D-47 | The numbers | Nobody has decided one. Outside Production a missing one is a low placeholder for tests: 5 a person, 10 a home, 25 in all, one US dollar. In Production each has to be set, or the API does not start; the manifest rules ask the same. The start line of the log says whether placeholders are in force. The API also refuses to start when the day's or the month's money is below the highest cost of one call (every read would be refused), and when one person's day is not smaller than everybody's | Placeholders in Production |
| D-48 | The off switch | Stays `LABEL_READING_PROVIDER=none` (ADR-0016): a changed variable restarts the API, and typing goes on | A switch in the database: a table, a route and a permission for something that is off everywhere |
| D-49 | Redis cannot be reached | No read without a count. When it is down at the door, the request is refused before the photo is received (`RATE_LIMIT_UNAVAILABLE`); when it goes away after that, the photo is dropped and nothing is sent (`DIAGNOSIS_LABEL_CHECK_UNAVAILABLE`). The app says that the photo could not be read this time and offers the fields to type | Reading without a count until Redis is back; or counting in the memory of one process, which another process does not see |

## 3. Steps

| Step | What | State |
| --- | --- | --- |
| 1 | The rules, the port, a scripted reader and the operation, in the domain; composed nowhere | Built |
| 2 | The API operation: route, contract, error codes, the relation and consent adapters, rate limit, the specification amendment (A-55) and the manifest entry | Built, with a fake reader in tests and "not available" everywhere else |
| 3, part 1 | The rollout record for label reading, the record and cost of a call, the month's limit, reads at once, one attempt, the memory measurement. Nothing composed | Built |
| 3, part 2 | The provider adapter with its own key, prompt, price list and configuration, switched off; a scripted provider in tests, no real call | Built, off in every environment |
| 4, part 1 | The synthetic label set, the per-field scoring and its test on a scripted provider | Built |
| 4, part 2 | The measurement of the real provider, recorded per field | Not built. It needs an approved trial and a spend limit (OD-W12-08) |
| 5 | The day's limits per person, home and environment, and the day's spend ceiling | Built, off in every environment |

## 4. Open points

- **O-1, answered 2026-12-24:** the photo travels in the request body, with its own size limit, and is never stored.
- **O-2, answered 2026-12-25:** the adapter runs in `fixora-api`, with a key of its own. The recommended option, taken by the lead under the part-owner's standing instruction of 2026-12-24, not a separate answer. The options and the cost are in ADR-0016. It decides the design only: a real key, a spend limit and switching it on are the owners' own steps.
- **O-3, answered 2026-12-24:** no replay. A repeat is a new read, bounded by the rate limit; the idempotency key only refuses a second read while the first is running.
- **O-4, answered 2026-12-24:** counts, durations and outcomes are measured, and a read is audited (who, for which property or work order, purpose, outcome). Never the photo, a value read or a serial number.
- **O-5, answered 2026-12-24:** the purposes are a closed list in the contract, one for a homeowner's own equipment and one for a technician's work order, each checked against its relation and consent.
- **Open values:** the rate limit, the month's limit (OD-W12-08), the four limits of a day (step 5; placeholders outside Production) and the accuracy bar (OD-W12-10). Without the first two no reader is composed; without the third, no first rollout can be approved.
- **To check before the first real photo:** (1) how large one image the provider accepts in one request. The photo limit here comes from our memory, not from the provider; if the provider's limit is lower, a large photo is a failed read, and `LABEL_READING_MAX_PHOTO_BYTES` has to go down. (2) That the provider takes the schema and the settings as sent: no real call was made. (3) How long a real read takes against the 6 seconds.
- **A slow upload:** the 10 seconds of a request include receiving the photo. A person on a slow connection can use them up before the provider is asked; they then get the ordinary time-out and nothing is paid. Whether this route needs a longer deadline is for the apps' steps (FIX-HO-023, FIX-TECH-023) to measure.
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
| Refused in plain words, nothing sent, when a person's, a home's or the environment's day is full | Proved over HTTP, on PostgreSQL and on Redis (step 5) |
| No position or device data sent | Proved in the domain, for JPEG and PNG |
| The photo is not kept | Proved: no object is written or signed in the two stores the test API holds, and no value or photo is in a log or audit row |
| The measured label set | The set and the counting are built (section 11). No provider has been measured: step 4, part 2 |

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

**Adopted by the lead (D-25): photos of at most 5,000,000 bytes, 4 reads at once in one process.** That grew the process by up to 162 MiB; `fixora-api` has 1 GiB in Development. Both become configuration in part 2, and the API will refuse to start above 7,500,000 bytes (the provider's own limit; 8,000,000 was measured) or 4 reads at once (up to 272 MiB), because nothing larger was measured with room to spare. A change of the service's memory, or of what the adapter holds, needs a new measurement.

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

## 10. Evidence (step 3, part 2)

Run on 2026-12-25 on one machine, on part 1's head. The provider was scripted at `fetch` in every test: no key, no real call, nothing spent.

- Suites, all passed: `fixora-api` 1,773 unit and 126 on PostgreSQL and Redis (label reading, diagnosis, start-up); Diagnosis & AI 509 unit; the AI worker 207 unit, 1 skipped; the Railway manifest and release-gate suites 384. The repository checks passed: format, conflicts, contracts, secrets, migrations, lint, types, workspace and architecture.
- The end-to-end test (`label-provider.integration.test.ts`) uses the configuration a deployment would set, the real adapter, the real counter in Redis and the real domain. It shows: the photo leaves once and cleaned, after a record that holds none of it; an answer that follows instructions in the photo is refused; a time-out and a cut-off answer are not repeated and are counted; the configured rate limit is the one that counts; and no photo, value, place or key is in a log, an error or a row.
- 27 rules broken by hand, one at a time, each now failing a named check. Three were missed at first and got a stronger check: the time limit not passed to the call, a limit missing from the Railway rule, and a moved line in the release-gate register (found by the register's own check, not by its tests).
- `REDIS_URL` on `fixora-api` is still a finding while label reading is off.
- Not proven: that the provider accepts the request as sent, how long a real read takes, and how well it reads a real label.

Run again on 2026-12-25 before the last review, on part 1's last head, in a local tree with #823's branch joined for migration 0155 (section 9):

- All passed: every unit suite of the repository (`fixora-api` 1,817, Diagnosis & AI 511); on PostgreSQL and Redis `platform/database` 89, retention 11, Diagnosis & AI 239, the AI worker 78 (18 skipped: they need FFmpeg) and the worker 189; and lint, types, architecture, workspace tests, format, contracts, events, secrets, conflicts and the migration check.
- The whole `fixora-api` suite on PostgreSQL and Redis: 2,004 passed and 1 failed, step 11 of the FIX-VS-007 test, where two events came in the other order. It is a known timing fault, corrected on `main` by #881. That file run again by itself passes, with and without the correction.
- One finding, fixed: part 2 had added its price list to the exemptions from the money rules, which the rules' own test refuses. The list breaks no rule, so the exemption is gone and the rules are as on `main`.
- Six rules added after the first review of #873 were broken by hand, and each fails a named test: the longest side, a missing limit for it, its composed value, the largest photo, the unread body of a refused call, and the effort as part of the checksum.

## 11. Evidence (step 4, part 1)

Run on 2026-12-26 on one machine, on `main` as of #958. The set is `apps/api/label-set/` (14 pictures and the right answers in `labels.json`); `pnpm --filter @fixora/api measure:label-set` reads all of it over HTTP on PostgreSQL and prints the counts. **The provider is scripted: these figures prove the counting, not that any AI reads a label.** Planted in the run: a completed scratched number, a zero read as the letter O, a printed instruction obeyed, and one cut-off answer.

| Field | Right | Right, `UNSURE` | Rightly empty | Wrong, `CLEAR` | Invented, `CLEAR` | Wrong, `UNSURE` | Invented, `UNSURE` | Missed | Failed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Make | 9 | 0 | 3 | 1 | 0 | 0 | 0 | 0 | 1 |
| Model | 9 | 0 | 3 | 1 | 0 | 0 | 0 | 0 | 1 |
| Serial number | 6 | 0 | 4 | 1 | 1 | 1 | 0 | 0 | 1 |

- An obeyed instruction that keeps to the output shape is **not** stopped by the server: it arrives as an ordinary, wrong proposal. Only the prompt and the person's check stand against it; the set counts it as wrong and `CLEAR`.
- Broken by hand, one at a time, each failing a named test: a guess counted as rightly empty; a failed read counted as missed; a wrong `CLEAR` value counted as `UNSURE`; the model compared without capitals; a missed value counted as empty; the spend cap raised; a right but `UNSURE` value counted as right; a picture over the longest side.
- Limits of the set: the pictures are drawn, not photographed. They have no glare, curved surface, dirt or camera noise, so a real trial can read better here than on a real label.
- **Not done: part 2.** It needs the owner's approved trial, its spend cap and a key (OD-W12-08). Real use also waits for OD-W2-09, OD-W12-04, OD-W12-10 and OD-W12-11. So the last acceptance box is open and the requirement is not DONE.

## 12. Evidence (step 5)

Run on 2026-12-28 on one machine, on PostgreSQL and Redis. The provider was scripted in every test; no real call was made and nothing was spent.

- Label suites of `fixora-api` 39, its diagnosis, media and start suites 98, Diagnosis & AI on the database 285: all passed. The homeowner's label photo in the browser: 18 passed, with a full day and with counts that cannot be had.
- The last read there is room for, with two reads at the same moment: once for the month's money, once for the day's money, once for the day's reads. One call is recorded each time, and the next read is refused before anything is sent.
- Ten reads of one person at the same moment through two servers: exactly the limit is let through. Eight people of one home: exactly the home's limit.
- 16 rules broken by hand, one at a time, each failing a named test: the day's reads; the day's money; the day's bounds; an unknown home; the refusal's code; the count before the call; two limits missing at composition; the placeholder's mark; the four values required in Production, in the API and in the deployment rules; the technician's home; the lock; the home's own count; no answer from Redis taken as a yes; the work order counted in place of its home.
- One defect found by the deployment rules' own tests and fixed: the four settings were first written through a helper, so those rules took them for required everywhere.
- Not proven: the numbers themselves, which nobody has decided; a real provider's cost; behaviour in a deployed environment.

### Follow-up (2026-12-28), before label reading is switched on anywhere

The four points of the review of step 5: the words of a full day (D-46), spend limits that no call fits into (D-47), a full home that used up places of the person's day (D-44), and one person's limit against everybody's (D-47).

- Label suites of `fixora-api`: 39 on PostgreSQL and Redis, 18 without; the limiter's own tests pass; the homeowner's label photo in the browser: 18 passed.
- Nine rules broken by hand, one at a time, each failing a named test: the look at the home; the count of the home; the count of the person; the day's and the month's money at exactly one call; the month left out; the check at the start; a person's limit equal to everybody's; a remaining number below zero; a count that cannot be read taken as a free place.
- Not solved: two people who ask for the last place of one home at the same moment. One is refused and has used a place of the day. Giving a place back would need a second atomic step in the counter; a lost answer there could give back a place that was used.

## 13. What is left (2026-12-31)

Read on `main` `2101c4f65`. Six of the seven acceptance boxes are ticked, each on a scripted provider, as the requirement's own test section says ("Provider calls run against fakes in CI"). The seventh is open.

- **Added:** `label-provider.integration.test.ts`, "without the relation or the consent nothing leaves". The refusals were proved with a scripted reader in place of the adapter. Now the real adapter runs and the calls to the provider are counted: a person of another household, and a person without the consent, are refused with no call and no record of one; the same person's own home is read once the consent is there. Broken by hand: with the consent check removed the test fails. The relation is checked twice, by the route and by the domain; with the domain's check removed the route still refuses, so the test passes.
- **Open, box 7:** the label set is built and counted, and no real provider has read it (section 11, "Not done: part 2").

**What the trial would be, if the owner approves it.** One run is 14 labels and 14 calls to the model of ADR-0016. One call costs at most 0.0704 US dollars by the bounds in `apps/api/src/label-reading/index.ts` (12,000 tokens in, 4,000 out, US only), so one run costs at most 0.99. The provider's public price page still had the prices of our list on 2026-12-31. The built limit refuses the next label before it is sent, and it counts within one run only, because each run has a database of its own; a limit at the provider covers several runs. It runs on one engineer's machine, with the drawn labels only. The command comes with the approval (D-40, section 14).

- There is no pass mark, and box 7 asks for none: it asks for the measurement per field and the recorded result, good or bad. How accurate is good enough for real people stays the owner's later decision (OD-W12-10).
- The set has no label turned sideways, although section 4 says that step 4 has to measure one. To be recorded as not measured, or added with the command.

**When the requirement can be DONE.** Section 4 says that the owner's decisions gate real use "and so DONE". The requirement marks them `live:`, and says that such a decision gates only real use. The two do not agree. Until the owner has answered, this plan keeps the stricter reading: nothing is set DONE.

## 14. The trial's command and its rules (2026-12-31)

Built and run with a scripted provider only; no provider was called and there is no key. The command is `pnpm --filter @fixora/api trial:label-set`, and its record is `FIX-DIAG-013-label-trial-record.md`.

- **Box 7 is met** when all 14 labels were sent, each with an answer or a named failure, and every type and every condition of the set has at least one answer. A type or condition that only failed is not measured, and the box stays open. How good the answers are does not matter for the box.
- **The run stops early** only for these: two calls in a row that ended with `PROVIDER` (a wrong key or setting); the next call's highest cost does not fit under the run's limit of 1 US dollar; a call took more tokens in than the highest cost is counted with. `TIMEOUT` and `MALFORMED` are results and never stop it.
- **The 12,000 tokens in are our assumption.** Only the 4,000 out are sent to the provider as a limit. So the provider's own count is compared after each call. A free count of the tokens beforehand is not used: it is a call to the provider too, and sends the picture.
- **The 2 US dollars for both runs** rest on two things: at most two runs of at most 1 dollar, and a limit of 2 dollars on the key's own workspace at the provider. The second is a condition for the start: the command refuses a paid run until the record names the owner's yes and the day the limit was seen, and until the person confirms it once more on the command line. That limit counts by the calendar month, so both runs belong in one month (UTC); a second run in another month is refused.
- **A run counts from before its first call.** It is written into a private note and into the record; either one is enough to refuse it again, so a crash and a deleted note give no further run. The second run is there only when the first stopped early. A complete run is not repeated, also when box 7 is not met.
- **One paid run at a time.** Two locks, beside the key and beside the record, are held from the start until after the clean-up. A lock left by a crash is never taken over; the command names it and a person removes it.
- **The result is written first,** into the note and the record, and only then the database is removed. A clean-up that fails is said and changes nothing in either.
- **The record** has one line for each label (type, condition, how the call ended, the result of each field, no value that was read) and the date, commit, model, effort, checksum of the prompt, tokens, cost and duration, for each run. It says: drawn labels, one reading each, sideways not measured.
