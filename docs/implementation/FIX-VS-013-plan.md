# FIX-VS-013 - Implementation Plan (label reading and voice input end-to-end), the label half in CI

**Requirement:** `docs/requirements/wave-12/FIX-VS-013.md` (Wave 12, sequence 09 of 09, P1; owner diagnosis-ai/platform). **Review tier of this part: STANDARD**: tests only. The requirement as a whole was proposed HIGH; the plan of its later parts decides that again.
**Branch:** `req/FIX-VS-013-label-half`, from `main` at `06491c17a`.
**Scope:** the label half of Part 1. "The label half may be proven and switched on before the voice half exists; the record says which half each run proves." **This run proves the label half, in CI, and nothing of the voice half.** No acceptance box is ticked. The status becomes `IN PROGRESS`, which the repository's check asks for once a part is committed.

## 1. Facts read on `main`

- Each screen is proven alone: `ho-023-label-photo.spec.ts` and `tech-023-label-photo.spec.ts` press the buttons, over the real API, with the read itself answered in the browser. `label-read.integration.test.ts` proves the read over HTTP, with the home and the job made for it. No test walked from both photos to one home.
- A read is a proposal. Saving is a command of its own: the homeowner's form adds the item and then each number; the technician's form records the part.
- A part fitted to an item teaches the home the item's numbers, through `PART_INSTALLED` and the worker (FIX-SVC-008). A part fitted to nothing teaches it no number.
- The API's test harness answered Diagnosis's consent question from a fake. The bootstrap uses `createMediaConsentAdapter`.

## 2. Decisions

| ID | Topic | Decision | Not chosen |
| --- | --- | --- | --- |
| D-1 | Where | `apps/api/src/vs-013-label-reading.integration.test.ts`, as FIX-VS-004 to FIX-VS-012 prove their CI half: the real API, PostgreSQL, Redis and a real `fixora-worker` process | A browser spec: #959 changes the technician's screens, and each screen has its own |
| D-2 | What is scripted | The label reader only. It answers by the picture it receives, so an answer also shows which photo arrived. The real adapter with a scripted provider has its own suite (`label-provider.integration.test.ts`) | One fixed answer |
| D-3 | Consent | The real ledger, given and withdrawn by the homeowner through the account routes. One option of the test harness composes the bootstrap's own adapter | The harness's fake |
| D-4 | "Both as saved" | Two items of one home: a furnace the homeowner adds, and an air conditioner the technician fits a part to. Each person corrects one number first, so that a value as read cannot pass for the saved one | One item for both: the technician's numbers then take the place of the homeowner's, by design |
| D-5 | "No photo stays" | Every row of every table is searched as text for the two pictures and for the phone's own note, plain, as hex and as base64 at any offset; then the object stores, the queue and the logs. A probe with the photo's bytes shows that the search finds them | Counting rows only |
| D-6 | Relation, consent, switch | The refusals of the requirement's Authorization section. "Switched off" is the missing approved rollout, as in any real environment today | A second API without a reader, which `label-read.integration.test.ts` has |

No application code changes. A fault of the product would be repaired in its own commit; none was found.

## 3. Criteria to tests

| Criterion, label half | Test |
| --- | --- |
| The journey passes in CI | 1 (homeowner), 2 (technician), 5 (the home shows both) |
| Traced by correlation id | 6: each read leads to its audit row and person; the technician's save leads to its event, the worker and the facts of the home |
| With the provider off every form is completed by typing | 4, for the two forms of the label half |
| No label photo remains | 7 |
| No value reached a record without a person saving it | 1 and 2 (a read adds the audit row, the call and its cost, and no other row), 5 and 7 (a value that was read and corrected is nowhere) |
| Authorization | 3: another household, the technician on the homeowner's route, the homeowner and a colleague on the job's route, and nobody signed in |

## 4. What this does not prove

- The voice half, and with it the finding by voice in the primary flow. It waits for FIX-PLAT-012, FIX-DIAG-014, FIX-TECH-024 and FIX-HO-024.
- Staging, a real provider, and real photos (Part 2; OD-W12-05, OD-W12-08, OD-W12-10).
- The screens: their own specs do, with a scripted read. The history of the home names the part and its source; its numbers stand on the item.
- How often a person may ask, and the limits of cost: `label-read.integration.test.ts` and `label-provider.integration.test.ts`.

## 5. Broken by hand (2027-01-01, once each, then restored)

| Broken rule | Test that failed for it |
| --- | --- |
| The read keeps the photo in its audit row | 3, 7 |
| The read keeps a value it read in its audit row | 7 |
| The read itself writes the serial number to the home | 1 |
| The consent is not checked | 1, 4 |
| The relation is not checked | 3 |
| The switch (the approved rollout) is ignored | 4 |
| The phone's note travels with the photo | 1, 2 |
| The part's serial number does not reach the home | 5 |
| The worker gets another correlation id | 6 |
