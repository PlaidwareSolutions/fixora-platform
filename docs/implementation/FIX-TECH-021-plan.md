# FIX-TECH-021 - Phase 1 Plan and Implementation Record (technician: price entry on the confirmed scope and on a scope change)

**Requirement:** `docs/requirements/wave-6/FIX-TECH-021.md` (Wave 6, sequence 12 of 15, P0; owner platform (client) with service-execution for the server part; app `apps/technician`). Review tier: **HIGH** (a contract change: two new versioned operations, two retired in place, two additive read fields; a Service Execution rule change: every scope version now carries a price; money amounts entered by a person).
**Branch / worktree:** `req/FIX-TECH-021-price-entry`, `/Users/nawaz/projects/fixora-wt-tech021`, from `origin/main` at `d3b5f84a` (FIX-TECH-012 merged).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option, marked lead-adopted. No founder, legal or commercial value is set: no amount bound, minimum ticket, tax, fee, rounding or currency list is invented; the currency is the one row of the ADR-0018 M-2 table; the price wording is marked not for release (OD-W6-12).
**Binding (not reopened):** founder round 18 (OD-W6-04 option A: the technician enters the price in the confirmed job scope and the homeowner approves that exact price; OD-W2-06 stands for the AI estimate); founder round 21 (OD-SVC-006-02 option B: the price is required once the technician's price screen exists, through a new versioned operation with the old one retired in place; OD-SVC-006-03 option C: only the request's creator in the household sees the price; G-TECH-008-1 assigned to this requirement); ADR-0018 M-1 to M-18; FIX-SVC-006 D-1 to D-14; FIX-TECH-008 D-3, D-6, D-10, H-1; FIX-TECH-009 D-3, D-10, H-1; FIX-TECH-012 D-4, D-5 and its review fix round (MAJOR-1: every mocked body of a read whose schema changes is updated; MINOR-2: no control after a failed background re-read; MINOR-4: a never-sent attempt is dropped when a re-read changes what it names).

## 1. Understanding

The assigned technician enters a labor amount and a materials amount (at least one) while confirming the scope on `/jobs/:id/scope` and while requesting a change on `/jobs/:id/scope-change`. The screen shows what it understood (each line and the total), the technician confirms in place, and the request carries both lines and the total. From this requirement on, the server refuses any confirmation or change request without a price, and the two priced operations are new versioned operations; the Wave 5 operations stay in the contract, deprecated and refusing an unpriced request.

### 1.1 Facts from the code (base `d3b5f84a`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `confirmScope` (`POST /api/v1/technician/work-orders/{id}/scope/confirm`) and `requestScopeChange` (`POST .../scope-changes`) take `ScopeDescriptionRequest`: `expected_version`, `work_description`, optional non-nullable `price` (`ScopePriceRequest`: `lines` of `{kind, amount}` and `total`, each `PositiveMoney`). The routes read the closed body and pass `price` to the command unread | `contracts/api/openapi.yaml`; `apps/api/src/routes/service-execution.ts` | Making `price` required on these operations is `OAS_BREAKING` (`platform/api-contract` `compareContracts`); the remedy is a new versioned operation (API and Contract Specification section 31) |
| F2 | The commands parse the price after the actor check (`priceInput`: absent is `null`, `null` itself is `SERVICE_REQUEST_INVALID` `price`, a malformed price names its field paths), then `prepareScopeVersion` refuses a price-less version once any version of the work order is priced (`SERVICE_PRECONDITION_NOT_MET`, `PRICE_REQUIRED`) | `application/commands/context.ts`, `technician-commands.ts`, `domain/state-machines/child-writes.ts` | The rule "every version carries a price" is one line of the same step |
| F3 | Price rules (FIX-SVC-006 D-3): one to two lines, kinds `LABOR` and `MATERIALS` at most once each, every line positive and within M-6, one currency in the `@fixora/money` table, the total the exact sum (refused as `price.total` otherwise). No bound, tax, fee or rounding | `domain/value-objects/price.ts` | The client checks exactly these before a request, with the same package; the server stays the gate |
| F4 | `GetCurrentScope` states `can_confirm_scope`, `can_start_work` (FIX-TECH-008 D-3), `can_request_scope_change`, `can_record_rejection_path` (FIX-TECH-009 D-3), computed by `scopeCommandOptions` and `scopeChangeOptions` running the commands' own pure steps **with no price** | `child-writes.ts`; `queries.ts` | Once every version must carry a price those two flags are always false; a priced statement needs the same steps with a would-be price |
| F5 | Who may set the price: only the work order's own ACTIVE technician on a live assignment (`technician.work-order.scope`, `asAssignedTechnician`); no staff or household route writes a price (FIX-SVC-006 D-10) | `technician-commands.ts`, routes | Already enforced (the brief's supporting work is not needed) |
| F6 | Who sees the price: every holder of `work-order.read` in the household reads `price`, `base_price`, `proposed_price`, `price_change` (OD-SVC-006-03 placeholder); the technician reads the prices of the work order's versions through the technician scope reads | `queries.ts` | OD-SVC-006-03 C (creator only) limits the household; this requirement adds no household read or screen (section 6, out of scope as the requirement states) |
| F7 | The technician app depends on no money package; its source scans forbid any money word in the scope files (FIX-TECH-008 D-10, FIX-TECH-009 D-10, FIX-TECH-004's money ban) | `apps/technician/package.json`, `lib/source-scan.test.ts` | The scans are narrowed deliberately to one price module (D-8) |
| F8 | Both screens keep an unresolved send (key and exact body) in device storage (`scope-intents.ts`, `scope-change-intents.ts`; FIX-TECH-008 D-6). ADR-0018 M-17: "Offline technician drafts hold the parsed Money's wire object, so a replayed mutation carries the same integer" | `lib/job-intents.ts` | The stored body gains the price wire object; the store's kinds and rules are unchanged |
| F9 | The browser specs that confirm a scope or request a change through the real API or the screen: `tech-008`, `tech-009`, `tech-010`, `tech-011`, `tech-012`, `ho-011`, `ho-012`; mocked bodies of `getCurrentScopeAsTechnician`: `tech-008-scope-states`, `tech-009-scope-change-states` (and any other found by search) | `tests/e2e/src/specs` | Every one moves to the priced operations or carries the new required read fields (the FIX-TECH-012 MAJOR-1 lesson) |
| F10 | `deprecated` is metadata the contract rules accept on an operation; no operation is retired in the contract yet | `platform/api-contract/src/rules.ts` | D-3 is the first retirement in place |

## 2. Decisions

| ID | Topic | Adopted option (lead-adopted) | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | **Server rule: every version carries a price (OD-SVC-006-02 B)** | `prepareScopeVersion` refuses a version without a price with `SERVICE_PRECONDITION_NOT_MET` `PRICE_REQUIRED`, whatever the history (the FIX-SVC-006 "once priced" rule becomes "always"). One step of both commands, after the actor check and before any write, so a refused request writes nothing (no version, outbox row or audit row) | Requiring it only on the new operations (the domain would still accept an unpriced version from any other caller, and "a confirmation without a price is refused" would hold only at one door) |
| D-2 | **New versioned operations** | `confirmScopeV2`, `POST /api/v1/technician/work-orders/{workOrderId}/scope/confirm/v2`, and `requestScopeChangeV2`, `POST /api/v1/technician/work-orders/{workOrderId}/scope-changes/v2`; body `PricedScopeDescriptionRequest` (`expected_version`, `work_description`, **required** `price`, closed); same permission (`technician.work-order.scope`), audience, idempotency, error codes and responses as the Wave 5 operations; the same commands. An absent price on a v2 operation is `SERVICE_REQUEST_INVALID` naming `price` (the route hands the command `null`, which `priceInput` refuses, F2), so the answer matches the contract's required field | An `/api/v2` prefix (the pipeline, CORS and client base path are all `/api/v1`: a platform change for two operations); new nouns (`priced-confirmation`), which hide that they are the same operations at their next version |
| D-3 | **The Wave 5 operations retired in place** | `confirmScope` and `requestScopeChange` keep their path, id, request and response schemas (nothing is removed, so the contract stays non-breaking), are marked `deprecated: true` and their descriptions say they are retired by FIX-TECH-021 and name their successors. Behaviour: the same command, so a request without a price is `PRICE_REQUIRED` (D-1) and a priced one is accepted exactly as on v2. No shipped client calls them (source scan, D-8) | Refusing every call to the old operations (no error code, status or precondition reason exists for a retired operation; inventing one adds a platform vocabulary for an operation nothing calls); removing them (breaking) |
| D-4 | **Server statement: a priced confirmation or change would be accepted now** | `CurrentScopeResponse` gains two required booleans: `can_confirm_scope_with_price` and `can_request_scope_change_with_price`. Computed by `scopeCommandOptions` and `scopeChangeOptions` running the commands' own pure steps, as today, with a **would-be price** (one line of one minor unit in the table's currency, never written or returned; the steps check only that a valid price is present). The existing `can_confirm_scope` and `can_request_scope_change` keep their meaning (an unpriced request would be accepted) and are therefore now always false; they stay in the read (removing a required response field is breaking) and their descriptions say so. False for a household or staff viewer, as the existing fields | Redefining the existing flags (the same field would silently change meaning under clients built on it); a client rule ("a priced history needs a price") |
| D-5 | **Where the currency comes from** | ADR-0018 M-2: the table has one row and "for the pilot that is always USD". The client takes the one row of `@fixora/money` `CURRENCIES`; if the table ever holds more or fewer than one row the screen offers no price entry and says so (fail closed; G-TECH-021-1). No currency is named in client code | A server-stated currency field (no server source holds a per-market currency either); a hard-coded `USD` in the app |
| D-6 | **Typed amounts (ADR-0018 M-17)** | Two text fields, "Labor" and "Materials" (`inputmode="decimal"`), each optional, at least one filled. Each filled field is parsed only by `parseDecimal(text, currency)` after trimming surrounding spaces; the text is not otherwise changed (no grouping separator is removed, so no digit can be dropped). Refusals, per field, before anything is stored or sent: not a plain amount (`MONEY_INVALID_TEXT`), more decimals than the currency has (`MONEY_TOO_PRECISE`, never rounded), too large (`MONEY_OUT_OF_RANGE`), zero (the contract's `PositiveMoney`, minimum 1); no line at all; the total outside M-6 (`sum` refuses). The total is `sum` of the lines (exact). "What Fixora will receive" lists each understood line and the total, formatted with the platform locale tools at the table's exponent (M-16), next to the exact decimal text | Accepting `1,250.00` by stripping commas (a locale rule the screen does not need for the pilot; refused with a clear message instead); a computed total the technician does not see |
| D-7 | **The in-place confirmation (lane rule 3; FIX-TECH-012 D-4)** | Confirming a priced scope or requesting a priced change is consequential and cannot be undone by the technician (the version and its price are immutable; a later change needs the homeowner's approval). The form's button ("Review the scope and price") checks the words and the amounts locally, then opens an in-place confirm state (a labelled section whose heading takes focus) that shows exactly what will be sent: the words, each line and the total, and the version it is based on. **Nothing is sent until "Yes, confirm this scope and price"** (or "Yes, request this change and price"); "Not now" closes it and returns focus to the form. The confirm state **closes by itself** (with a notice, nothing sent) when a read names another work-order version or no longer states the priced flag true, or when the person edits the words or an amount. Not offered after a failed background re-read (FIX-TECH-012 MINOR-2) | Sending on the first tap; a modal dialog |
| D-8 | **What is sent and kept** | The stored intent body is exactly `{expected_version, work_description, price: {lines, total}}` with the lines in the fixed order `LABOR`, `MATERIALS` (only those filled) and every amount the M-7 wire object from `toWire`; `price` is always present and never `null` (the store refuses to read back a body without a valid price, and the send copies exactly the stored price). The intent store keeps its rules (owner-bound, written at the confirm tap while online, resent unchanged only by the person, cleared at sign-out and on a definitive answer); the storage keys stay `...v1` with a body that now also carries a price (an old entry without a price is unreadable and deleted by the store's existing rule, never sent). The app's operation allowlist swaps `confirmScope` and `requestScopeChange` for `confirmScopeV2` and `requestScopeChangeV2`; a source scan pins that no app file names the retired operations and that money is parsed and formatted only in `lib/price-entry.ts` | Keeping the price in memory only (a reload during an unknown outcome would lose the exact body the key was used with, so the same key could not be replayed: the store exists for exactly that case) |
| D-9 | **What is shown of prices** | The technician reads the prices of the work order's own versions (F6): each version shows its price ("Labor ..., Materials ..., Total ...") or "No price recorded" for a Wave 5 version. Read through the allowlist: a version whose `price` is neither `null` nor a valid price (`fromWire` on every amount, the lines summing exactly to the total, known kinds) makes the read unreadable as a whole. The scope-change form names the current version's total beside the new amounts. Each price block ends with the small marker "(Placeholder)" (amended 2026-12-27, see the end; earlier text: "All price wording carries the marker 'Placeholder price wording, not for release (OD-W6-12).'"). | Showing the household's `price_change` (not a technician read) |
| D-10 | **Refusals** | Both outcome tables gain the price field: a 400 naming `price` or any `price.*` path is "Fixora did not accept this price" with the named part in words ("the total" for `price.total`, "an amount" for a line, "the price" otherwise); the person's words and amounts are kept, nothing was saved. `PRICE_REQUIRED` cannot follow a v2 request (the price is always sent); if it ever answers, it is read as "Fixora did not accept this price. Nothing was saved." Every other row is unchanged | A new row per field path (the server's paths are not a closed list) |
| D-11 | Accessibility | Labelled inputs with their own error text (`aria-invalid`, `aria-describedby`); "What Fixora will receive" in a polite live region of its own; the confirm state's heading takes focus; axe on every state of both mocked specs | |

None of D-1 to D-11 is a Constitution section 31 trigger: D-2 and D-3 are the contract specification's own remedy for a breaking change (section 31), inside one domain, under existing permissions, with contract tests and pins; D-1 changes one domain rule as the owner decided; no event, migration, permission, policy or port is added.

## 3. Acceptance criteria mapped to tests

| Criterion | Tests |
| --- | --- |
| AC-1 A confirmation with labor and materials; the stored price equals what the screen showed | Browser, unmocked `tests/e2e/src/specs/tech-008-scope.spec.ts` (the FIX-TECH-008 journey extended; decided during implementation instead of a new spec file, so the journey is proved once): amounts typed on the scope screen, "What Fixora will receive" shows the understood total, the confirm state shows it, nothing is sent before "Yes", a double tap on "Yes" sends one `POST .../scope/confirm/v2`, the real technician scope read then holds the same lines and total (exact minor units) and the screen shows the version's price. Domain integration `scope-price.integration.test.ts` and API integration `service-routes.integration.test.ts` (the largest amount round-trips exactly through v2) |
| AC-2 A priced scope change on a priced work order | Unmocked `tech-009-scope-change.spec.ts`: after the priced confirmation and the start of work on the screens, the change is offered (`can_request_scope_change_with_price`), nothing is sent before "Yes", one `POST .../scope-changes/v2`, the real history holds the proposed price exactly; "rule 4": on a work order priced through the API the form is offered and the retired operation without a price answers `PRICE_REQUIRED`. API integration: v2 on a priced work order in progress is 201; the retired operation without a price is `PRICE_REQUIRED` |
| AC-3 Typed amounts only through `parseDecimal`; too many decimals refused, nothing sent | Unit `lib/price-entry.test.ts` (each refusal of D-6; `10.505` refused, never rounded; `125`, `125.5`, `125.50` understood exactly; zero refused; the largest amount exact); source scan (only `price-entry.ts` imports `@fixora/money` or parses, no binary-number arithmetic in a price file); unmocked `tech-008-scope.spec.ts` (`10.505` refused on the page, no request) and mocked `tech-008-scope-states.spec.ts` (`3.999` and an empty price refused, no request) |
| AC-4 Lines and total both sent; a total that is not the sum is refused and reported | Unit (the body carries both); API integration (v2 with a wrong total: 400 naming `price.total`); mocked `tech-008-scope-states.spec.ts` (a 400 naming `price.total`, and a `PRICE_REQUIRED`, say Fixora did not accept the price and keep the words and amounts) and `tech-009-scope-change-states.spec.ts` (the same for a change) |
| AC-5 A price is always sent; `price: null` never | Unit (the send carries the stored price; a stored body without a valid price is unreadable, so never sent); source scan (no `price: null` in the app); API integration (v2 with `price: null` and without `price`: 400 `price`, nothing written) |
| AC-6 Offered only when the server says it would be accepted | Domain unit `child-writes.test.ts` (the priced flags equal the commands' own steps over every state and history; the unpriced flags are false everywhere); API integration (the fields before and after confirmation, in progress, pending, rejected and resumed; the household read false); unit (only the exact boolean true of the priced field offers; the unpriced field never does); component tests (no form or confirm state when the flag is false, while busy, or after a failed background re-read on the change screen); mocked `tech-008-scope-states.spec.ts` (the confirm state sends nothing, "Not now" closes it, a re-read naming another version closes it with a notice; the unpriced statement alone offers no form) |
| AC-7 Without a price refused; no shipped screen sends one | Domain unit (`invariants.test.ts`, `child-writes.test.ts`: `PRICE_REQUIRED` on an empty history); domain integration (`scope-price.integration.test.ts`: a confirmation without a price refused, nothing written or handed over); API integration (both retired operations without a price: 409 `PRICE_REQUIRED`); source scan (no app file calls a retired operation) |
| AC-8 Price wording marked "(Placeholder)" on the screen and kept closed for release underneath (OD-W6-12; amended 2026-12-27, earlier text: "Price wording marked not for release") | Component tests (the marker in the entry, the confirm state and every shown price); unit (`PRICE_NOT_FOR_RELEASE`); unmocked spec (the marker beside the confirmed version's price); release gate test (`scripts/release-gates/check.test.mjs`: RG-23 still blocks) |

Every key rule is broken by hand once (section 7 of the record).

## 4. Open decisions and gaps

No founder decision is opened; nothing is invented.

- **G-TECH-021-1 (lead, engineering):** the currency of an entered price is the one row of the `@fixora/money` table (ADR-0018 M-2: "for the pilot that is always USD"). If a second currency is ever added, nothing states which one a work order's price is in; the screen then offers no price entry (fail closed). Remedy with the market that adds it.
- **OD-SVC-006-03 (decided C): built in the review fix round** (section 9): only the request's creator reads the price on the household reads.
- **FD-12, OD-W6-05:** no minimum, maximum or bound on an entered amount exists; none is applied (only the representable range of M-6 and the positive minimum of the contract).
- **OD-W6-12 (counsel):** every price sentence is marked not for release.

## 5. Out of scope

Showing the price to the homeowner and the creator-only limit (FIX-HO-012, FIX-HO-013, OD-SVC-006-03); the card hold (FIX-COM-002, FIX-COM-003); fees, tax, payouts (FIX-TECH-013); a price list or suggested prices; queuing a priced confirmation offline (OD-W5-12 A: live validation).

## 6. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | Every scope version is priced from this change on, so `GetApprovedScopeVersion` returns a price for every work order confirmed after it; Wave 5 work orders confirmed before it keep `price: null` | FIX-COM-002 |
| H-2 | ~~The creator-only household price read (OD-SVC-006-03 C) before any household screen shows a price~~ **Closed in the review fix round (section 9): built in this change** | (closed) |
| H-4 | `apps/api/src/commerce-routes.integration.test.ts` confirms its priced scope through the retired `confirmScope` (accepted, priced); move it to `confirmScopeV2` (operation id and path) | the Commerce lane |
| H-5 | A homeowner can approve a priced scope change without seeing the price (the FIX-HO-012 screen shows none): no priced approval may count as consent to a charge until the price is shown to the request's creator at the decision (OD-W6-04 option A) | FIX-HO-013, FIX-COM-003, FIX-COM-004 |
| H-3 | The retired `confirmScope` and `requestScopeChange` can be removed by a later contract version once the API adopts a removal policy (section 31: adoption window, telemetry for old clients) | the lead |

## 7. Implementation record

**Status:** built on the branch; IN PROGRESS until the reconciliation after merge to `main`. Review tier: **HIGH** (a Service Execution rule change, a contract change with two new operations and two retired in place, two additive read fields, typed money amounts).

**Server.**
- **Rule (D-1):** `prepareScopeVersion` (`domains/service-execution/src/domain/state-machines/child-writes.ts`) refuses a version without a price, whatever the history (`PRICE_REQUIRED`).
- **Statements (D-4):** `scopeCommandOptions` and `scopeChangeOptions` run the commands' own steps twice, with no price and with `wouldBeScopePrice()` (`domain/value-objects/price.ts`: one `LABOR` line of one minor unit in the table's first currency; never written, returned or shown); `GetCurrentScope` states `can_confirm_scope_with_price` and `can_request_scope_change_with_price` (`application/queries/queries.ts`, `domain/aggregates/dto.ts`); false for every non-technician viewer.
- **Routes (D-2, D-3):** `confirmScopeV2` and `requestScopeChangeV2` in `apps/api/src/routes/service-execution.ts` (one handler; an absent price is handed over as `null`, refused as `price`); the v1 routes unchanged in code.
- **Contract:** `contracts/api/openapi.yaml` (two operations, `PricedScopeDescriptionRequest`, the two read fields, `deprecated: true` and retirement descriptions on the v1 operations); generated `contracts/generated/api/*.json`, `packages/api-client/src/generated/*` regenerated. 228 operations; baseline compared, nothing breaking.
- **No migration, event, permission, policy, port or manifest key.** Reserved migration 0077 unused.

**Client (`apps/technician`).** New `lib/price-entry.ts` (the only money module: `parseDecimal`, `sum`, `fromWire`/`toWire`, locale formatting from the exact decimal text) and `components/price-fields.tsx`; `lib/scope.ts`, `lib/scope-change.ts` (the v2 operations, the priced flags, version prices through `readPrice`, the price field names); `lib/scope-intents.ts`, `lib/scope-change-intents.ts` (the body carries the price; a stored body without a valid price is never read); `components/scope.tsx`, `components/scope-change.tsx` (price entry, the in-place confirm state, version prices, "Not now" focus, no change offered after a failed background re-read); dependency `@fixora/money` (package and lockfile importer, by hand). Tests: `lib/price-entry.test.ts` (new), `scope.test.ts`, `scope-change.test.ts`, `scope-intents.test.ts`, `scope-change-intents.test.ts`, `components/scope.test.tsx`, `components/scope-change.test.tsx`, `lib/source-scan.test.ts` (the money scans narrowed to the price files; the operation scan reads ids with a digit).

**Other tests moved to the priced operations (FIX-TECH-012 MAJOR-1 lesson).** Domain integration (every confirmation and change sends `TEST_PRICE`, `application.test-support.ts`); `apps/api` `service-routes`, `service-matrix` (two rows, 36 routes), `service-completion-policy`, `service-evidence-no-store` integration suites, `routes/service-execution.test.ts`, `api.contract.test.ts` (225 published); `apps/worker` `service-delivery`; browser `tech-008`, `tech-009`, `tech-010`, `tech-011`, `tech-012`, `ho-011-scope-live`, `ho-012-scope-change-live`; mocked bodies of the scope read in `tech-008-scope-states`, `tech-009-scope-change-states`, `ho-011-scope-states`, `ho-012-scope-change-states` and the homeowner unit fixture carry the two new required fields.

**Docs.** Amendments of 2026-11-27 in the Service Execution, API and Contract and Technician App specifications; the Wave 6 register (OD-SVC-006-02 applied, a fact on OD-SVC-006-03, G-TECH-008-1 built, new G-TECH-021-1); the requirement's status IN PROGRESS and planning note.

**Lane environment.** PostgreSQL 16: `fixora_test_tech021` (integration), `fixora_test_tech021_e2e` (browser); Redis database 11; ports 5620 to 5626. Integration runs took `/tmp/fixora-integration.lock`.

### 7.1 Break-by-hand (committed tree first; each restored with `git checkout -- <file>`; the tree clean after each)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| S1 | The FIX-SVC-006 "once priced" rule restored (an unpriced first version accepted) | `invariants.test` "an unpriced history refuses a version without a price too"; `child-writes.test` both "(no price) is false in every state" tests |
| S2 | `canConfirmWithPrice` computed without a price | `child-writes.test` "canConfirmWithPrice is exactly the states ..." and "a priced history is offered a priced confirmation ..." |
| S3 | `canRequestChangeWithPrice` always true | `child-writes.test` "canRequestChangeWithPrice is exactly ..." and "OD-W5-06: one pending change ..." |
| C1 | Too many decimals truncated instead of refused | `price-entry.test` "AC-3: more decimals than the currency has is refused, never rounded" |
| C2 | The screen gated on `can_confirm_scope` | `scope.test` "only the exact boolean true ..." |
| C3 | The send drops the price | `scope.test` "calls confirmScopeV2 with the stored words, price ..."; source scan "money is parsed ... only in lib/price-entry.ts ..." |
| C4 | The review sends at once | source scan "the confirm states send only what they named ..." |
| C5 | A price read without the exact-sum check | `price-entry.test` "anything but an exact, whole price is undefined"; `scope.test` "a version whose price is missing or not a whole, exact price ..." |
| C6 | The change screen's confirm state not closed on a version change | source scan "the confirm states send only what they named, and close when a read changes it" |
| C7 | A stored confirmation without a valid price read back | `scope-intents.test` "a stored confirmation without a valid price is never read ..." |
| C8 | The change screen gated on `can_request_scope_change` | `scope-change.test` "only the exact boolean true ..." |
| C9 | The change form offered after a failed background re-read | `scope-change.test.tsx` "FIX-TECH-012 MINOR-2: after a failed background re-read ..." |
| S4 | The v2 route hands an absent price over as absent (not `null`) | `service-routes.integration` "the technician path through the routes ..." (absent price answered `PRICE_REQUIRED`, not 400 `price`) |
| B1 | The review sends at once (browser build) | unmocked `tech-008-scope.spec` journey and five mocked `tech-008-scope-states` cases, the D-7 confirm-state case among them |

### 7.2 Checks (lane head)

| Check | Result |
| --- | --- |
| `pnpm build` (55), `pnpm typecheck` (90), `pnpm lint` (92; the one pre-existing homeowner warning), `pnpm format:check` | all exit 0 |
| `pnpm test:architecture` | 33 passed |
| `pnpm contracts:validate` | OK, 228 operations, artefacts current, baseline compared |
| `pnpm test:contract` | 48/48 tasks |
| `pnpm events:validate` | OK, 182 catalogued, 112 registered (unchanged) |
| `pnpm db:validate` | OK, 69 migrations (unchanged; 0077 unused) |
| planning docs | OK (167 files) |
| `pnpm test` | workspace 1449 passed; turbo 80 of 81 tasks; the 81st, `domain-marketplace-fulfillment` `visit-allowance.test.ts`, timed out at 5 s twice under a load average near 97 (a file this lane does not touch) and passed alone (5/5). Technician 1040 passed (1 todo), Service Execution 325, homeowner 725 |
| `pnpm test:integration --concurrency=1 --continue` (`fixora_test_tech021`, Redis 11) | 55 of 56 tasks; `@fixora/api` 759 passed, 2 failed: two pins this change moves (`bootstrap` route count 226 -> 228; the matrix leak scan did not yet admit the two priced statement keys). Both fixed and the three files rerun under the mutex: `bootstrap`, `service-matrix`, `service-routes` 67/67. Service Execution 238, worker 75, database 57 |
| Browser, technician project (`--no-deps`, `fixora_test_tech021_e2e`, ports 5620 to 5626) | 243 passed |
| Browser, chromium `ho-011-scope-states`, `ho-012-scope-change-states` | 20 passed |

Not run: the rest of the chromium and the pwa projects, PostgreSQL 18, anything deployed. **Incident (network use, lead correction 2026-11-27).** After the lockfile importer edit, one `pnpm exec tsc -p tsconfig.json --noEmit` in `apps/technician` made pnpm re-verify the lockfile against its supply-chain policy, which requested package metadata from `registry.npmjs.org`. That is network use, which the lane rules forbid. Nothing was downloaded or installed, and no file changed; the following `pnpm install --frozen-lockfile --offline` reported the lockfile verified and up to date. The lane should have stopped and reported instead; from then on it called the local binaries directly.

### 7.3 Merge of `origin/main` (7a098a2b) and lead rulings

Lead rulings of 2026-11-27: "retired in place" stays as built; the creator-only price read (OD-SVC-006-03) stays out of this requirement (its own lane); the lead adds the Commerce hand-off note. Conflicts in `api.contract.test.ts`, `bootstrap.integration.test.ts` and the two specification files resolved keeping both sides (amendments in order, this one last). Pins after the merge, read from the merged code: published operations 236 (`api.contract.test.ts`), started routes 239 (`bootstrap.integration`), contract operations 239 (`contracts:validate`), Service Execution routes 36 and matrix rows 36 (unchanged: main added none). Checks at the merge: `pnpm contracts:generate`; build 55/55; contracts OK 239; db OK 72 migrations; events OK 182/112; typecheck 91/91; lint 93/93 (the existing homeowner warning); format clean; architecture 33; contract 49/49; unit: `apps/api` 1120, Service Execution 325, technician 1040 (1 todo), homeowner 786. Under the mutex: `apps/api` `bootstrap`, `service-matrix`, `service-routes`, `service-completion-policy`, `commerce-routes` 74/74 (Commerce reads the approved scope price through the facade with every scope priced); Service Execution integration 243/243; Commerce integration 106/106. Browser, technician project, `tech-008`, `tech-009`, `tech-012`: 46 passed (FIX-TECH-012's mocked specs do not mock the scope read; its unmocked journey confirms through `confirmScopeV2`).

## 9. Review fix round (independent review of PR #459)

The lead reversed its earlier ruling: founder round 21 says the creator-only change is needed "before any screen shows a price", and this change adds the first such screen and prices every version, so OD-SVC-006-03 option C is built here.

| Item | Finding | Outcome |
| --- | --- | --- |
| MAJOR-1 | The household reads served the price to every holder of `work-order.read` | **D-12 (new):** `householdSeesPrice` (`application/queries/queries.ts`): a household viewer sees the price only when the Fulfillment port names them the request's creator (the fact `requireRequestCreator` uses), asked after the read's transaction closed; an unknown request or a failed read withholds it. `withPriceVisibility` completes `GetCurrentScope` and `GetScopeHistory` (`withoutPricesCurrent`, `withoutPricesHistory` set every version's `price` to null); `withDecisionRights` sets `base_price`, `proposed_price` and `price_change` to null for any other household reader. Unchanged: the work order's technician, the scope command answers, Commerce's facade; no staff route reads a scope (round 21 and the register say nothing of staff). Contract descriptions of the four price fields say so (no schema change). Specification amendment, register (applied; the "owed" fact removed) |
| MINOR-1 | A priced approval without a visible price | Hand-off H-5 here and in the register (OD-SVC-006-03 entry) to FIX-HO-013, FIX-COM-003, FIX-COM-004 |
| MINOR-2 | The confirm state's rules were proved only by source scans | `lib/confirm-state.ts` (`stillNamed`, `confirmedBody`) used by both screens for the render guard, the re-read close and the send; unit `confirm-state.test.ts` (another version, a lost offer, another work order close it; the body is the reviewed version); component tests (a read naming version 7 offers no "Yes"); unit `price-visibility.test.ts` `viewerScopeOptions` (M5: a household or staff viewer is offered no priced command). C5 (no exact-sum check) fails `price-entry.test` and `scope.test`. C4 (the review sends) fails the mocked browser behaviour spec and the source scan; a component behaviour test of a handler needs a DOM test library, which the app does not have (adding one is a new dependency and network) |
| MINOR-3 | Stale "optional price" sentences on the retired operations | Removed; regenerated |
| MINOR-4 | A price refusal had the generic title | "Fixora did not accept this price", with the OD-W6-12 marker beside it (component test) |
| NOTE | Amounts after a refusal | Restored from the sent price when the form holds none (a reload); `draftFromPrice` unit-tested |
| NOTE | `commerce-routes.integration.test.ts:154` | Not a one-line change in a file this lane touches: hand-off H-4 |
| NOTE | The successor convention | API and Contract Specification amendment: the `/v2` + `V2` convention, and why section 31's window, telemetry and minimum-client policy were not needed (how verified) |

**Who can read a price after this round.** The work order's own ACTIVE technician on a live assignment (technician reads and the scope commands' answers); the request's creator in the household (the three household reads); Commerce through the in-process facade `GetApprovedScopeVersion`. Nobody else: household owners and members who did not create the request read null prices; staff have no scope read; a household reader whose creator fact cannot be read gets null prices (the approval status answers the retryable port error, as before).

### 9.1 Break-by-hand of the fix round

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| P1 | Any household reader of a known request sees the price | `price-visibility.test` "the creator sees the price; another household reader does not ..." and "the withheld reads ..." |
| P2 | A failed creator read shows the price | `price-visibility.test` "an unknown request or a failed read withholds the price" |
| M5 / V1 | A household viewer offered a priced command | `price-visibility.test` "only the technician viewer is offered a command ..." |
| C5 | A price read without the exact-sum check | `price-entry.test`, `scope.test` |
| K1 | The confirm state survives another version | `confirm-state.test`, `scope.test.tsx`, `scope-change.test.tsx` |
| K2 | The send carries another version | `confirm-state.test` "is exactly the reviewed version ..." |
| T1 | The price refusal gets the generic title | `scope.test.tsx` "a refused price names its part ..." |
| MAJOR-1 (database) | Any household reader of a known request sees the price | domain integration `scope-price.integration` "only the request creator, the technician and the facade read the price ..."; API integration `service-routes.integration` "homeowner routes: owner, co-owner and member read ..." |

### 9.2 Checks of the fix round (logs in the lane's own scratchpad folder)

| Check | Result |
| --- | --- |
| `pnpm build` | 55/55 |
| Unit: Service Execution / `apps/api` / technician / homeowner | 329 / 1120 / 1043 (1 todo) / 786 passed |
| Under the mutex: Service Execution integration | 19 files, 244 passed |
| Under the mutex: `apps/api` `service-routes`, `service-matrix`, `bootstrap`, `authorization-matrix`, `commerce-routes` | 5 files, 80 passed |
| Under the mutex: Commerce integration | 9 files, 106 passed |
| Browser, technician project: `tech-008`, `tech-009`, `ho-011-scope-live`, `ho-012-scope-change-live` | 35 passed (two mocked cases first failed on the new price title and were updated) |
| Browser, chromium: `ho-011-scope-states`, `ho-012-scope-change-states` | 20 passed |
| `pnpm contracts:generate`; `pnpm contracts:validate` | generated; against `origin/main` FAIL `OAS_BREAKING` (the contact-address paths of FIX-ID-008, merged to `origin/main` after this branch's merge base, are absent from the branch); against the merge base `7a098a2b` (`node platform/api-contract/dist/cli.js validate --baseline 7a098a2b`): OK, 239 operations, artefacts current. `pnpm test:contract`: 48 of 49, the one failure the same baseline comparison. A merge of the newer `main` clears both |
| `pnpm test:architecture`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check` | 33 passed; 91/91; 93/93 (the existing homeowner warning); clean after `openapi.yaml` was reformatted (the edited descriptions had been left unwrapped) and regenerated |

No member case was added to the homeowner browser specs: no existing spec drives a non-creator household member, and the homeowner screens show no price.

### 9.3 Re-review round (APPROVE with two minors) and the final merge

| Item | Finding | Outcome |
| --- | --- | --- |
| MINOR-A | `withDecisionRights` asked Fulfillment for the creator twice; the answers could disagree | One read of the request's creator now serves both the decision rights and the price visibility, so the answer can never offer a decision with the prices withheld. It is asked only when the answer holds a pending change (prices) or a decision is possible; with neither no port is asked (FIX-HO-012 S6 holds). One failure behaviour: the retryable `SERVICE_PORT_UNAVAILABLE`. Unit `price-visibility.test.ts` `withDecisionRights`: a non-creator reads no price and may not decide; the creator reads the prices; a failed read is the port error. Broken by hand (V4: `price_change` left for a non-creator): fails |
| MINOR-B | Wording | The four price field descriptions say null "for every household reader but the request's creator, or when the creator cannot be read"; regenerated. The register entry and the Service Execution amendment say no Service Execution staff route reads a scope or a price (staff read a payment's amount through Commerce's `getPaymentAsStaff`) and how a failed creator read behaves on each read |
| Option | The review as a pure step | `reviewDraft` in `lib/confirm-state.ts` returns a confirm state or the problems, never a request body; both screens use it; unit tests (it opens a confirm state naming the read version and holds no body field; empty, too long and not-understood input return problems) |

**Final merge of `origin/main` (b60292d2: FIX-HOME-008 Part 1, FIX-TECH-016 Part 1, FIX-RISK-008).** Conflicts in `api.contract.test.ts`, `bootstrap.integration.test.ts`, the Wave 6 register (both sides' entries kept) and the Technician App specification (FIX-TECH-016's amendment, then this one). The offline lane's technician changes merged without conflict; no test of this lane builds an `AppServices` by hand. Pins, read by running the tests: published operations 246, started routes 249, contract operations 249, Service Execution routes 36.

| Check (merged head) | Result |
| --- | --- |
| `pnpm contracts:generate`, `pnpm contracts:validate` | generated; OK, 249 operations, artefacts current, baseline compared |
| `pnpm build`, `db:validate`, `typecheck`, `lint`, `format:check` | 55/55; 76 migrations; 91/91; 93/93 (the existing homeowner warning); clean |
| `test:architecture`, `test:contract` | 34 passed; 49/49 |
| Unit: Service Execution / `apps/api` / technician / homeowner | 331 / 1158 / 1105 (1 todo) / 786 passed |
| Browser, technician project: `tech-008`, `tech-009`, `tech-016` | 38 passed |
| Under the mutex: Service Execution integration | first run 243 of 244: FIX-HO-012's S6 case ("with nothing to decide no port is asked") failed because MINOR-A's single creator read was asked on every household status. The read is now asked only when a pending change (prices) or a decision is at stake; rerun 19 files, 244 passed |
| Under the mutex: `apps/api` `bootstrap`, `service-routes`, `service-matrix` | 3 files, 67 passed (before and after the S6 fix) |

Not run in this round: the whole-repository integration suite, the homeowner chromium specs, the pwa project, PostgreSQL 18. The unit and browser rows above were run before the S6 fix; the fix touches only `withDecisionRights`, whose unit file (6 passed) and the Service Execution unit suite (331 passed) were rerun after it.

### 9.4 Merge of `origin/main` 7f1d5554 (FIX-RISK-009 claims with the OD-SVC-003-02 staff close)

Conflicts kept both sides: `api.contract.test.ts` (published 256 = 254 + 2), `bootstrap.integration.test.ts` (started routes 259 = 257 + 2), `routes/service-execution.test.ts` (Service Execution routes 38, technician 20, `/manage` 10), `service-matrix.integration.test.ts` (38 rows), the Service Execution specification (the staff-close amendment, then this one) and `application.test-support.ts` (both `TEST_PRICE` and the staff close's `WORKING_STATUSES`, `UNCLAIMED_CONTRACTOR`, `CLOSE_REASONS`). The staff close's own tests needed no change for D-1: its domain integration and unit tests reach a confirmed scope through `proving.test-support.ts`'s `stage()`, which already sends `TEST_PRICE`, and its HTTP journey in `service-matrix` uses the matrix seed, which already confirms and requests through the v2 operations with `MATRIX_PRICE`; every suite below passed unchanged.

| Check | Result |
| --- | --- |
| `pnpm contracts:generate`, `contracts:validate` | OK, 259 operations |
| `pnpm build`, `db:validate`, `typecheck`, `lint`, `format:check` | 55/55; 79 migrations; 91/91; 93/93; clean |
| `test:architecture`, `test:contract` | 34 passed; 49/49 |
| Unit: Service Execution / `apps/api` / technician | 372 / 1199 / 1105 (1 todo) passed |
| Under the mutex: the whole Service Execution integration suite | 20 files, 255 passed |
| Under the mutex: `apps/api` `bootstrap`, `service-routes`, `service-matrix`, `authorization-matrix`, `commerce-routes`, `risk-claim-routes`, `risk-complaint-routes` | 7 files, 103 passed |

## Amendment 2026-12-27: the marker of the price wording (D-9, AC-8)

The marking follows the part-owner's wording choice of 2026-12-26: a person sees finished sentences, and wording that still waits for its final text ends with a small "(Placeholder)" and nothing else, so no decision number and no "not for release" stands on the page. Only the words of the marker changed. The wording is no nearer to release: OD-W6-12 stays open with counsel, the element carries `data-status="not-for-release"`, and release gate RG-23 still finds the marker and its uses in all four files and blocks release; a test fails if it does not.
