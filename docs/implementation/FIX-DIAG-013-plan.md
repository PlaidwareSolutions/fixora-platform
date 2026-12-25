# FIX-DIAG-013 - Implementation Plan (read make, model and serial number from a label photo)

**Requirement:** `docs/requirements/wave-12/FIX-DIAG-013.md` (Wave 12, sequence 01, P1, owner `diagnosis-ai`). **Review tier: HIGH** (an external provider would receive customer photos).
**Branch:** `req/FIX-DIAG-013-label-reading`, from `main` at `bdf1018e4`.
**Status of this plan:** steps 1 and 2 are built. Steps 3 and 4 are not, and the requirement is not complete.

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

## 3. Steps

| Step | What | State |
| --- | --- | --- |
| 1 | The rules, the port, a scripted reader and the operation, in the domain; composed nowhere | Built |
| 2 | The API operation: route, contract, error codes, the relation and consent adapters, rate limit, the specification amendment (A-55) and the manifest entry | Built, with a fake reader in tests and "not available" everywhere else |
| 3 | (After the hard conditions of section 4.) The provider adapter, its prompt and rollout record (FIX-DIAG-011) and cost record (FIX-DIAG-012), switched off | Not built. To settle first: where it runs (O-2) |
| 4 | The synthetic label set and the per-field measurement | Not built. A real measurement needs an approved trial and a spend limit (OD-W12-08) |

## 4. Open points

- **O-1, answered 2026-12-24:** the photo travels in the request body, with its own size limit, and is never stored.
- **O-2, to be decided with step 3:** the adapter runs in `fixora-api`, which today holds no AI provider key and no Redis for the rate limit, or behind `fixora-ai-worker`, which only takes queued work. This changes which service holds a secret and may need an ADR.
- **O-3, answered 2026-12-24:** no replay. A repeat is a new read, bounded by the rate limit; the idempotency key only refuses a second read while the first is running.
- **O-4, answered 2026-12-24:** counts, durations and outcomes are measured, and a read is audited (who, for which property or work order, purpose, outcome). Never the photo, a value read or a serial number.
- **O-5, answered 2026-12-24:** the purposes are a closed list in the contract, one for a homeowner's own equipment and one for a technician's work order, each checked against its relation and consent.
- **For step 3 to settle:** the photo, pixel, time and rate limits (no number is chosen; the reader's time limit has to end inside the request deadline, which the API now enforces, with room for the checks before it); the active rollout record (FIX-DIAG-011) and the cost record (FIX-DIAG-012); and whether a read needs a record written before the photo is sent, because a process that stops during a read leaves no audit row.
- **Hard conditions of step 3 (review of #725), before any reader is composed:** (1) the apps send this operation with `attempts: 1`, because a dropped connection or the client's own timeout would otherwise pay for up to three reads; the same condition stands in FIX-HO-023 and FIX-TECH-023. (2) A limit on how many reads run at once in one process, and a photo limit chosen with it (D-9).
- **Technician photos (OD-W12-04):** until counsel answers, a technician's read is for synthetic data only, and is refused everywhere else (D-14).
- **What cleaning does not do (D-8):** the picture itself is still sent, so a face or an address in view is too. The rotation note is dropped with the rest, so a sideways photo arrives sideways; step 4 has to measure that. Both belong to O-1 and O-2 as well: whichever way the photo travels, it is cleaned before a provider sees it.
- **Owner:** OD-W12-04 (with counsel), OD-W12-08, OD-W12-10 and the provider terms of OD-W2-09. All gate real use, and so DONE; none gates step 2.

## 5. Acceptance criteria after step 2

| Criterion | State |
| --- | --- |
| Three fields returned; a missing one returned as missing | Proved with a scripted reader |
| An unreadable photo answers "could not read" and stores nothing | Proved with a scripted reader, over the database; a real blurred photo needs step 3 |
| No home fact, part or diagnosis record after a read | Proved over the database: for each purpose and each answer (read, could not read, failed), the only row added to any table is one audit row |
| Refused before any provider call without the relation or the consent | Proved over HTTP with the real authoriser, for both purposes; also before the body is received |
| "Not available" with no provider | Proved over HTTP. "No active rollout" is step 3, with the adapter |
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
