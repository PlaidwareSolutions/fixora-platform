# FIX-DIAG-013 - Implementation Plan (read make, model and serial number from a label photo)

**Requirement:** `docs/requirements/wave-12/FIX-DIAG-013.md` (Wave 12, sequence 01, P1, owner `diagnosis-ai`). **Review tier: HIGH** (an external provider would receive customer photos).
**Branch:** `req/FIX-DIAG-013-label-reading`, from `main` at `bdf1018e4`.
**Status of this plan:** step 1 is built. Steps 2 to 4 are proposed and not built, and the requirement is not complete.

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
| D-7 | Time limit | The operation enforces it, whether or not the adapter obeys the abort | Trusting the adapter |

## 3. Steps

| Step | What | State |
| --- | --- | --- |
| 1 | The rules, the port, a scripted reader and the operation, in the domain; composed nowhere | Built |
| 2 | The API operation: route, contract, error codes, the relation and consent adapters, rate limit, the specification amendment and the manifest entry | Not built. To settle first: how the photo travels (O-1) |
| 3 | The provider adapter, its prompt and rollout record (FIX-DIAG-011) and cost record (FIX-DIAG-012), switched off | Not built. To settle first: where it runs (O-2) |
| 4 | The synthetic label set and the per-field measurement | Not built. A real measurement needs an approved trial and a spend limit (OD-W12-08) |

## 4. Open points

- **O-1 (lead):** the photo goes in the request body, which needs a size limit of its own, or through the existing upload path, which stores it and so works against D-5. Recommended: the request body.
- **O-2 (lead):** the adapter runs in `fixora-api`, which today holds no AI provider key, or behind `fixora-ai-worker`, which only takes queued work. This changes which service holds a secret and may need an ADR.
- **Owner:** OD-W12-04 (with counsel), OD-W12-08, OD-W12-10 and the provider terms of OD-W2-09. All gate real use, and so DONE; none gates step 2.

## 5. Acceptance criteria against step 1

| Criterion | Step 1 |
| --- | --- |
| Three fields returned; a missing one returned as missing | Proved with a scripted reader |
| An unreadable photo answers "could not read" and stores nothing | Proved for the answer; a real blurred photo needs step 3 |
| No home fact, part or diagnosis record after a read | By construction (D-5); to be proved over the database in step 2 |
| Refused before any provider call without the relation or the consent | Proved in the domain; over HTTP in step 2 |
| "Not available" with no provider | Proved in the domain |
| The photo is not kept | By construction; the leftover-object test is step 2 |
| The measured label set | Step 4 |

## 6. Evidence (step 1)

- `label-read.test.ts` and `label-reading.test.ts`: 35 tests. The domain's unit suite: 435 passed. Typecheck, lint and Prettier clean.
- Broken by hand, one at a time, each failing its named test: the consent check, the relation check, malformed shown as "could not read", and the refused characters.
- No integration or browser suite ran: nothing is composed and no route exists.
