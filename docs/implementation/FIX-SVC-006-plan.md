# FIX-SVC-006 - Implementation Record (Service Execution: price on the technician-confirmed scope version)

**Requirement:** `docs/requirements/wave-6/FIX-SVC-006.md` (READY; IN PROGRESS on this branch). Wave 6, sequence 04 of 14, P0, owner `service-execution`. Added by correction W6-C4 (founder round 18, OD-W6-04 option A). Review tier **HIGH**: it puts the first customer amount into Service Execution, changes what the homeowner approves, adds an expand migration with database guards and is the source Commerce charges from.
**Branch / worktree:** `req/FIX-SVC-006-scope-price`, `/Users/nawaz/projects/fixora-svc006`, from `origin/main` at `d54a475a` (FIX-SVC-001 to 005, FIX-COM-001 and FIX-COM-003 merged). Not pushed; no pull request.
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built at once, marked **lead-adopted**. The lead may overturn any decision in review.
**Binding (not reopened):** founder round 18: OD-W6-04 option A (the technician enters the price in the confirmed job scope; the homeowner approves that exact price; lifts OD-W5-04 only for technician-confirmed prices, never for the AI estimate, OD-W2-06 stands; any minimum ticket or bound is the founder's, FD-12; counsel confirms the approval wording, OD-W6-12), OD-W6-09 (test money only), OD-W6-05 shape (Fixora's fee is a percentage of the job, Commerce's; the percentage undecided), OD-W6-02 / FD-11 (the contractor company is the payee; Commerce's), OD-W6-18 option A (only the request's creator authorizes payment; Commerce's). ADR-0018 accepted 2026-11-24 (M-1 to M-18). FIX-SVC-002 D-7, D-9, D-13, D-18, D-23; FIX-SVC-004 payload rule; FIX-SVC-005 D-3, D-11 (independence); FIX-COM-001 D-9, D-27, D-30; FIX-COM-003 D-6 to D-8 and its hand-off to FIX-COM-002.

## 1. Check before building (facts read on the branch at `d54a475a`)

| Source | Finding |
| --- | --- |
| Scope versions | `service.scope_versions` (migration `0053`) is append only (`scope_versions_append_only`, `_no_truncate`); a version is appended and, in the same transaction, confirmed (`ConfirmScope`) or proposed by a change (`RequestScopeChange`). `scope_changes` names its base and proposed version; one pending change per work order. No column holds an amount (OD-W5-04), and three tests refuse one: `schema.integration.test.ts` (the forbidden-column regex), `public.contract.test.ts` (no `Price`/`Amount` in the public source), `dto.test.ts` (no price key in a DTO) |
| Commands | `confirmScopeCommand` and `requestScopeChangeCommand` (`technician-commands.ts`) parse `work_description` only, call `prepareScopeVersion` (FIX-SVC-003 D-8) and `appendScopeVersion`. The approval (`homeowner-commands.ts`) names the proposed version the homeowner saw and the change version (FIX-SVC-002 D-9); a stale one is `SERVICE_SCOPE_VERSION_STALE` or `VERSION_CONFLICT` and writes nothing |
| Who may | Enter scope: `technician.work-order.scope` (organization), the work order's own ACTIVE technician on a live assignment (D-13, D-23). Approve: `scope-change.decide` (property), narrowed to the request's creator, recent sign-in (OD-W5-05), and never a creator who is the work order's own technician (FIX-SVC-005 F-2) |
| Reads | `ScopeVersionDto` is returned by `GetCurrentScope`, `GetScopeHistory` and the two scope commands; `GetCustomerApprovalStatus` returns the pending change with the base and proposed work text. The staff pending list carries ids only |
| Commerce | FIX-COM-003 D-6 to D-8: the rules take `approvedPrice { scopeVersionId, amount }`, "the one Service Execution returns for the confirmed scope version", read by FIX-COM-002 through a Service Execution port; Commerce stores the scope version id by reference (`commerce.payment_authorizations.scope_version_id`, `platform_fees.scope_version_id`) |
| `@fixora/money` | Present (FIX-COM-001 D-22): `money`, `fromWire`, `toWire`, `moneyFromMinorText`, `add`, `sum`, `subtract`, `isPositive`, `MAX_AMOUNT_MINOR`, `MoneyError`. The OpenAPI document has no `Money` component yet (no route carried an amount) |
| Architecture rules | `ARCH_MONEY_COLUMN_TYPE` (a `*_minor` column is `bigint NOT NULL` with the M-6 bound, in a table with both M-5 currency checks), `ARCH_MONEY_NUMBER_FIELD`, `ARCH_MONEY_FLOAT_ARITHMETIC` (FIX-COM-001 D-27, D-30) |
| Contract rule | `platform/api-contract` `compareContracts`: a request property that becomes required is `OAS_BREAKING`; the remedy is a new versioned path, never an exemption. A new optional request property and a new response property are additive |
| Events | `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` are registered at version 1 with strict payloads (`additionalProperties: false`); the canonical catalog (`docs/05-platform/canonical-event-catalog.md`, `canonical-event-registry.yaml`) lists version 1 only; the FIX-SVC-004 amendment says payloads carry "never ... a price"; `contracts/events/README.md` says a first second-version entry needs a matching catalog registry entry and a change to `scripts/validate-workspace.mjs`. No code consumes either event today |
| Business plan section 8.10 | "Technician reviews case and confirms or changes diagnosis/materials/labor/price/safety." |
| Claude prompt | None for Wave 6 |

Nothing stops the work. **No ADR**: ADR-0018 already decides the representation and names this row (its Consequences, "The Service Execution price row"); no technology, deployable or boundary changes. **No permission migration**: the existing keys fit (D-10).

## 2. Specification section 24 decision list

| Item | For FIX-SVC-006 |
| --- | --- |
| aggregate | `WorkOrder` (its `ScopeVersion` children gain an immutable price) |
| command/query | `ConfirmScope`, `RequestScopeChange` gain an optional price; `GetCurrentScope`, `GetScopeHistory`, `GetCustomerApprovalStatus` return it; one lookup for Commerce (D-8). No new command, query name or route |
| state transition | None added |
| invariants | 2 to 4 (a price belongs to one immutable version; changing it is a new scope change the homeowner approves; a stale approval conflicts) |
| authorization | Unchanged keys and checks (D-10) |
| policy | None: no bound is decided (FD-12); none is declared |
| persistence owner | `service-execution`; migration `0065_service-scope-price.sql` |
| sync dependencies | None added |
| published events | `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` version 2 with the approved total; version 1 retired (D-9, review M1) |
| consumed events | None |
| idempotency | Unchanged: the scope commands' operation keys and the HTTP `Idempotency-Key` cover the price (a replay with another price is another body, refused 409) |
| audit | The confirm and request rows gain `priced` (boolean) and the price currency (D-11); no amount |
| failure behavior | Invalid price input is `SERVICE_REQUEST_INVALID` with field paths; a proposal without a price after a priced version is `SERVICE_PRECONDITION_NOT_MET` `PRICE_REQUIRED`; the database guards answer `SERVICE_WRITE_REJECTED` |
| tests | Section 4 |

## 3. Decisions

| ID | Topic | Adopted option (**lead-adopted**) | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | Where the price lives (OD-W6-04 A; ADR-0018 M-4, M-5) | Two new append-only tables in `service`: `scope_version_prices` (one row per priced scope version: `total_minor`, `currency`) and `scope_version_price_lines` (one row per line: `line_kind`, `amount_minor`, `currency`), the line held to its price's currency by the composite key `(scope_version_id, currency)` (M-5), the price to its version by `(scope_version_id, work_order_id)` | Columns on `scope_versions` (an amount column must be `bigint NOT NULL`, M-4 and `ARCH_MONEY_COLUMN_TYPE`, which the rows written before this deploy and the previous code during the deploy cannot satisfy: no default price exists); a price on `scope_changes` (a change's price is its proposed version's; a second copy could disagree) |
| D-2 | Line kinds (requirement step 2: "the plan names their kinds ... from the business plan's section 8.10 list") | `LABOR` and `MATERIALS`, the two priced words of section 8.10; at least one line, at most one line per kind (`UNIQUE (scope_version_id, line_kind)`), no line text | A service fee or minimum ticket line (FD-12, undecided); a tax line (ADR-0018 M-13, OD-W6-10); a fee line (Commerce's, OD-W6-05); a discount or adjustment line (no source); a free-text label per line (CONFIDENTIAL text no source asks for) |
| D-3 | Amount rules (ADR-0018 M-1, M-2, M-6, M-9, M-11, M-17) | Every line amount is a whole number of minor units `> 0` and within M-6; the total is the exact sum of the lines (`@fixora/money` `sum`, no rounding) and must also be within M-6; one currency per price, the line currencies equal; the currency must be in the `@fixora/money` table (ADR-0018 M-2: `USD`, the pilot's one row; the database mirror `_currency_supported`). The request carries the lines **and** the total the technician saw; a total that is not the exact sum is refused (`price.total`), so the server never charges a figure the technician did not confirm. The wire integer is re-validated by `fromWire` (M-8); text parsing is the client's (M-17). No minimum, maximum, default, tax, rounding or fee | Accepting the total alone (no lines, requirement step 2); computing the total silently from the lines (the technician confirms one figure); any bound (FD-12) |
| D-4 | Is the price required? | **Optional at the API, required once priced.** A request property that becomes required is `OAS_BREAKING` on the published `confirmScope` and `requestScopeChange` (section 1), so `price` is an optional property; a scope confirmed without one has no price and Commerce has nothing to authorize (fails closed for money, OD-W6-04 placeholder). Once any version of a work order carries a price, every later proposal must carry one (`SERVICE_PRECONDITION_NOT_MET`, `PRICE_REQUIRED`): a proposal without a price would silently drop the price the homeowner approved. Whether a scope may be confirmed without a price at all is registered (OD-SVC-006-02) | A server-required field the contract calls optional (a contract that does not tell the truth); a new versioned path (two confirm routes for one command, before any client exists) |
| D-5 | Immutability (invariants 2 to 4) | No command edits a price; a changed price is a new scope change. In the database: append-only and no-truncate triggers on both tables (the `0053` guard function); an insert guard refusing a price or a line for a scope version that is already confirmed or already proposed by a change (`scope_version_prices_version_open`), so a price can never be attached to, or grown on, a version after it was confirmed or put to the homeowner; a deferred constraint trigger (`scope_version_prices_sum_check`) refusing at commit any price whose lines do not sum exactly to its total or that has no line | Trusting the repository alone |
| D-6 | What the homeowner approves (OD-W6-04 A; OD-W5-03; OD-W6-18 A) | An approval names the proposed version (FIX-SVC-002 D-9) and the price is immutable with it, so approving the version approves exactly its price; no price is sent with the approval and nothing is compared by amount. A stale approval conflicts and writes nothing, as before (tested with priced versions). **The first confirmed scope:** specification section 7 and OD-W5-03 give the homeowner no approval of the first confirmed scope; the homeowner's agreement to the first price is the payment authorization only the request's creator may give (OD-W6-18 A, FIX-COM-002, FIX-HO-013), with counsel's wording (OD-W6-12) | A homeowner approval command for the first scope (no specification source; a new section 7 command) |
| D-7 | What is shown (requirement step 3) | `ScopeVersionDto.price`: `{ total, lines: [{ kind, amount }] }` with each amount the M-7 object, `null` for a version without a price. `GetCustomerApprovalStatus.pending` gains `base_price`, `proposed_price` and `price_change` (the proposed total minus the base total, a signed difference, M-6; `null` unless both versions are priced). The technician and the household (owner and member, `work-order.read`) see the same; the staff pending list stays ids only | A preformatted amount string (M-16: display is the client's); the delta computed by the client |
| D-8 | The query Commerce calls (requirement step 4; Initial Deployment Specification section 7 `getApprovedScopeVersion()`; **revised in review m2**) | The cross-domain facade of ADR-0011 S2: `createServiceExecutionFacade({ database }).getApprovedScopeVersion(workOrderId)`, exported from `contracts/public.ts` (`src/application/queries/facade.ts`), declared honestly as the manifest query `GetApprovedScopeVersion` by a `**Section 8, ...**` bullet of the dated amendment. It reads on its own transaction (T2; the composition passes the decision pool, P1) and calls no other domain (P2): the work order's current authorised scope version (the confirmed version or the latest approved proposal, FIX-SVC-003 D-8 `authorisedScopeVersion`) with its id, number and price as `Money` (never re-parsed), the work order's id, request and state, and whether a change is pending; `undefined` for an unknown work order; `current: null` before confirmation. The first round's `lookups.approvedScopeVersion` on the `./application` entry is removed | A lookup on the composition entry (the first round: not the facade S2 names); an HTTP route (Commerce is in-process); Commerce reading `service` tables (forbidden) |
| D-9 | Events (requirement step 4; acceptance criterion 3; **revised in review M1, lead ruling**) | **Built.** Founder round 18 approved W6-C4 in full ("the amount carried on `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` (new event versions)"); the FIX-SVC-004 "no price" note and the v1-only catalog are lower authorities and give way. Both events are published at **version 2 = version 1 plus `approved_total`**, the total of the named scope version's price as the M-7 object (positive: `PositiveMoney`'s shape), the total only, never the lines. **Version 2 always, with a nullable total**, rather than version 2 only for priced versions: the price is still optional (OD-SVC-006-02), and publishing two versions of one fact depending on the data would make every consumer read both; one version per fact, `null` meaning "no price" exactly as the read model says. **Version 1:** nothing consumes it (no consumer in the workspace), so no dual publishing is planned (Catalog section 26 rule 2) and version 1 is retired at once: no longer published, its registry entry and schema kept so events already delivered in Development and Staging still validate (README rule: an old version is never repurposed). Classification: `SCOPE_CONFIRMED` v2 **CONFIDENTIAL** (it now carries a price; v1 was INTERNAL), `SCOPE_CHANGE_APPROVED` v2 stays CONFIDENTIAL (it names the homeowner and now a price); retention `delivered-outbox-event`. The canonical registry YAML, `registry.json`, the dated catalog note and `scripts/validate-workspace.mjs` (a constant once per version, every version one owner) change with it; a dated Service Execution amendment supersedes the FIX-SVC-004 note for these two events only. The outbox sink reads the proposed version for an approval (`SCOPE_CHANGE_REJECTED` stays v1, no amount). OD-SVC-006-01 withdrawn | Registering instead (the first round, overruled); version 2 only for priced versions; dual publishing v1 and v2 (no consumer to migrate); the lines in the event (W6-C4 says the amount) |
| D-10 | Authorization and independence | Unchanged and sufficient: entering a price is part of `ConfirmScope` and `RequestScopeChange` (`technician.work-order.scope`, the own ACTIVE technician, live assignment); approving it is part of `ApproveScopeChange` (`scope-change.decide`, the creator, recent sign-in, never the work order's own technician, F-2); no staff route enters or changes a price, so the work order's own technician can never act on a price as staff (F-1 is not reachable). No key, role link or migration of permissions | A new `scope.price` key (the price is the scope's, entered in the same act) |
| D-11 | Audit | `work-order.scope.confirm` and `work-order.scope-change.request` keep their shape and gain `priced` (true or false) and `price_currency` (or `null`); no amount (the price row is the financial record; audit summaries hold ids, states and closed codes, FIX-SVC-005 D-7) | The amount in the audit row (a second copy of the financial record) |
| D-12 | The AI estimate never becomes a price (OD-W2-06; acceptance criterion 4) | Structural: the only writer of a price is `appendScopeVersion` called from the two technician commands with the request body's `price`; Service Execution declares no port to Diagnosis & AI and imports nothing of it (the boundary scan and the manifest ports); a sources test refuses a Diagnosis import or an `estimate` name in the price path; the route's closed body refuses any other key | A runtime check comparing against the estimate (it would read Diagnosis) |
| D-13 | Migration | `0065_service-scope-price.sql`, expand only (two tables, two functions, their triggers; nothing altered, dropped or deleted); compatible with the previous code, which writes versions without a price. Two deferred retention classes (`service-scope-version-price`, `service-scope-version-price-line`, CONFIDENTIAL, OD-W5-11 as every work-order record; OD-W6-14 may bear on them later) | |
| D-14 | Contract (ADR-0018 M-7; **review m3, m4**) | `components.schemas.Money` (minimum 0), `SignedMoney` and `PositiveMoney` (minimum 1) exactly as M-7 words them; `ScopePriceLine` and `ScopePriceRequest` take `PositiveMoney` for every line and the total; `ScopeDescriptionRequest.price` optional and not nullable (`price: null` is refused as `price`, m4); `ScopeVersionResponse.price` and `CurrentScopeResponse.current.price` required and nullable (inline objects whose amounts reference `PositiveMoney`, because the response checker implements no `oneOf`); the three approval-status fields (`price_change` a nullable `SignedMoney` shape). A contract test pins the three canonical objects exactly and proves every object with an `amount_minor` property in the API document (four) and in every event payload schema (the two v2 totals) equals one of them | Flat sibling fields (M-7 rejected them) |

None of D-1 to D-14 is a Constitution section 31 trigger (ADR-0018 already records the cross-cutting choice).

## 4. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| A confirmed scope and a scope change carry immutable price lines; no command edits a recorded price | `infrastructure/repositories/scope-price.integration.test.ts` (new): the database refuses UPDATE, DELETE and TRUNCATE on both tables, a price or a line added to a confirmed or proposed version, lines not summing to the total, a price with no line, a mixed currency, an unsupported or lowercase currency, zero, negative and out-of-bound amounts, a second line of one kind, a price naming another work order's version; a round trip of `9007199254740991` minor units. `application/commands/scope-price.integration.test.ts` (new): confirm and request with a price, read back unchanged through every query; a proposal without a price after a priced version is `PRICE_REQUIRED`; `price.test.ts` (new, unit): every input rule of D-3 |
| An approval of a stale version still conflicts and writes nothing | `application/commands/scope-price.integration.test.ts`: with a priced pending proposal, an approval naming the confirmed version or an unknown version is `SERVICE_SCOPE_VERSION_STALE`, a stale change version conflicts, the fingerprint and the approved price are unchanged; the approval of the right version moves the approved price to the proposal's |
| The two events carry the approved amount in their new version and are registered | **Met (review M1).** `service-events.contract.test.ts`: both registered at version 2 with version 1 retired (17 Service Execution entries), classifications per D-9, the builders publish v2 with the total exactly as stored, `null` for an unpriced version, the largest amount through JSON exactly, a non-canonical total refused by the schema, the lines never in any payload, no other payload carries an amount; `service-events.integration.test.ts`: through the real outbox, both v2 with the totals (the largest one exactly), the lifecycle's unpriced v2 with `null`; `scripts/validate-workspace.domains.test.mjs`: a second version accepted, a repeated version and a second owner refused |
| No AI estimate value reaches a price field or a homeowner screen as a price | `sources.test.ts` additions (D-12); `boundary.test.ts` (unchanged scan: no other domain imported); the route's closed body (`service-routes.integration`: an `estimate` key refused) |
| Money shape (ADR-0018 M-7) | `platform/api-contract` `api-contract.contract.test.ts`: every object with `amount_minor` in the API document and in every event payload schema equals `Money` or `SignedMoney` |
| HTTP | `apps/api/src/service-routes.integration.test.ts`: a priced confirm and change over the real pipeline, the response shapes checked against the contract, the approval status with the delta, invalid prices refused with field paths; `service-matrix.integration.test.ts` keeps its 32-route inventory (no route added) and its confirm and request cells now send a price; its leak scan admits the closed price keys on the seven scope answers only |
| Commerce read | `application/commands/scope-price.integration.test.ts`: the facade's `getApprovedScopeVersion` before confirmation, after confirmation, with a pending change (still the confirmed price), after approval (the proposal's price), unknown id |

## 5. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| OD-SVC-006-01 (**withdrawn in review M1**) | The event versions | Decided by W6-C4 (founder round 18); built (D-9). Withdrawn in the register |
| **OD-SVC-006-02 (new; owner; re-filed in review m1)** | Must every confirmed scope carry a price? Options (A) require it now through a new versioned operation, (B) keep it optional until FIX-TECH-013's price screen exists, then require it, (C) leave it optional; recommendation B; the reviewer's facts are in the register (no client calls the operations yet; round 18 answers 3 and 4 sit badly with an optional price; work can proceed with no price and no hold) | Optional as built; `PRICE_REQUIRED` once priced; `price: null` refused; an unpriced scope has nothing Commerce can authorize |
| **OD-SVC-006-03 (new; owner, privacy; review m1)** | May household members (not only owners) see the price (with FIX-SVC-002 H-7)? | Members read it as they read the scope text, Development and Staging only; the clients' price wording stays "not for release" |
| FD-12 / OD-W6-05 (open) | Minimum ticket, bounds | None applied, none declared |
| OD-W6-12 (open, counsel) | The approval wording with a price | No wording here; the clients' wording stays "not for release" |

Nothing is invented.

## 6. Hand-offs

Written into the requirement files as dated acceptance notes "Hand-off from FIX-SVC-006 (2026-11-25)" (review M2), after the precedent of FIX-COM-003 in `FIX-COM-002.md`:

- **FIX-COM-002** (`docs/requirements/wave-6/FIX-COM-002.md`): a port over the facade read `GetApprovedScopeVersion`; `approvedPrice = { scopeVersionId, amount: current.price.total }`; refuse on an unknown work order, no confirmed scope, a null price and `changePending`; never call the read inside a Commerce transaction; the payment authorization is the homeowner's approval of the first price, bound to that scope version id (round 18, OD-W6-18 A).
- **FIX-COM-004**: the v2 events' `approved_total`, or the facade read by the event's scope version id; an unknown version is never read as an older one.
- **FIX-TECH-013**: parse with `parseDecimal`; send both the lines and the total; always send a price, never `null`.
- **FIX-HO-011, FIX-HO-012, FIX-HO-013**: show `price`, `base_price`, `proposed_price` and `price_change` formatted by the client (M-16), wording marked not for release (OD-W6-12); member visibility is OD-SVC-006-03.

## 7. Completion record

*First round (before the review; the review record below supersedes what it changed: D-8, D-9, D-14, the open decisions and the hand-offs).* Built on `req/FIX-SVC-006-scope-price` from `d54a475a`, not pushed. Review tier HIGH is next; the reviewer reads D-4 (optional price), D-5 (database guards), D-8 (the lookup), D-9 (events not built) and section 5.

### What changed

- **Migration** `platform/database/migrations/0065_service-scope-price.sql` (number provisional; validated locally as `0066` behind an uncommitted stand-in `0065`): `service.scope_version_prices`, `service.scope_version_price_lines`, the functions `service.scope_version_prices_version_open()` and `service.scope_version_prices_sum_check()`, their insert guards, the deferred constraint triggers and the append-only and no-truncate triggers. **Every place the placeholder appears:** the file name, its first header line and this record (sections 2, 3 and 7); every other mention names `_service-scope-price.sql` without a number (the domain README, the retention registry comment and README, the schema suite, the worker bootstrap suite, `testing.ts`).
- **Domain** (`domains/service-execution`): `src/domain/value-objects/price.ts` (`ScopePrice`, `scopePrice`, `scopePriceFromWire`, `scopePriceToWire`, `priceChange`, `isScopePrice`), `PRICE_LINE_KINDS` in the vocabulary, `ScopeVersion.price` and `NewScopeVersion.price`, `prepareScopeVersion` takes the price and refuses `PRICE_REQUIRED`, the repository writes the price with the version (and runs the deferred sum check at once) and reads it in the same statement as the version, `priceInput` in the command context, the two scope commands, the audit fields of D-11, `ScopeVersionDto.price`, the approval-status prices and change, `lookups.approvedScopeVersion` and the `ApprovedScopeVersion`, `ScopePrice` and `ScopePriceLine` types on the `./application` entry; dependency `@fixora/money` (package and lockfile importer); the boundary allowlist admits `@fixora/money`.
- **API**: the two scope routes admit `price` in their closed bodies and pass it to the command unread. No route, permission or role link added.
- **Contract**: `Money`, `SignedMoney`, `ScopePriceLine`, `ScopePriceRequest`; the optional request `price`; the response prices; generated artefacts and `@fixora/api-client` types regenerated (221 operations, unchanged; baseline compared, nothing breaking).
- **Retention**: two deferred classes (`service-scope-version-price`, `service-scope-version-price-line`), the registry contract test, the worker bootstrap list, the README.
- **Docs**: this record; the dated amendment of the Service Execution specification (2026-11-25, FIX-SVC-006); OD-SVC-006-01 and OD-SVC-006-02 in the Wave 6 register (and its section 1 summary); the requirement status IN PROGRESS; the domain README and package description.
- **Not changed**: events (both stay version 1), the catalog, permissions, policies, routes, Commerce.

### Pins moved (old -> new, measured on this branch)

`service` tables 13 -> 15 (`retention.test.ts`, the schema suite's comment census, `migrations-gate.integration.test.ts`); service retention classes 13 -> 15, deferred work-order classes 12 -> 14 (`registry.ts`, `registry.contract.test.ts` twice, `apps/worker` `bootstrap.integration.test.ts`, the retention README); `BUNDLED_MIGRATION_TABLES` and `BUNDLED_MIGRATION_FUNCTIONS` + 2 each; `PRECONDITIONS` + `PRICE_REQUIRED`; the schema suite's exact-column table + 2 tables, the vocabulary-CHECK pairs + 1, the forbidden-column test admits exactly the two tables' amount and currency columns; the OpenAPI component schemas + 4. Unchanged: API routes and published operations (221), staff routes, the Service Execution HTTP matrix inventory (32 routes x 14 kinds) and the domain matrix inventory (18 commands, 11 queries; a lookup is not an inventory entry), repository methods (no method added), permission census and role links, declared policies, declared ports, events (180 catalogued, 103 registered), the architecture library's rules and tests.

### Validation (local PostgreSQL 16 `fixora_test_svc006`, Redis database 15)

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | up to date (the lockfile importer edited by hand; `--offline` cannot verify the supply-chain policy, the online check read registry metadata only) |
| `pnpm build` / `lint` / `format:check` / `typecheck` | 54/54; 90/90 (the one pre-existing `homeowner-web` warning); clean; 88/88 |
| `pnpm test:architecture` | 31 passed |
| `pnpm run contracts:validate` | OK, 221 operations, artefacts current, baseline compared |
| `pnpm run test:contract` | 47/47 tasks |
| `pnpm run events:validate` | OK, 180 catalogued, 103 registered (unchanged) |
| `pnpm run db:validate` | OK, 66 migrations (0001..0066, `0065` a local stand-in) |
| planning docs | OK (152 files) |
| `pnpm run workspace:test` | 1445 passed |
| whole unit step (`turbo run test --concurrency=1`) | 79/79 tasks; Service Execution 287, `apps/api` 1027, `apps/worker` 94, `@fixora/money` 50, `platform/database` 402, `platform/retention` 61, `platform/api-contract` 77, architecture library 219, `api-client` 35 |
| Service Execution integration / contract | 17 files, 220 tests (the two new files: repository 9, commands 9); contract 54 |
| `platform/database` integration | one run: 5 of 6 files; the one failure was the `migrations-gate` service-table pin (13), moved to 15 and the file re-run alone: 10 of 10 |
| `apps/api` integration | `service-matrix` 47, `service-routes` 8, `vs-004-book-match-dispatch` 22, `bootstrap` 3 |
| `apps/worker` integration | `bootstrap` 7 |
| Not run | repository-wide `test:integration` and `test:e2e`; PostgreSQL 18; browser specs (no client touched) |

### Break-by-hand record

Each rule was broken once by a scripted one-edit mutation, the named suite run and the file restored (the tree was clean afterwards). **20 of 20 caught.**

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| B1 | The total is not compared with the exact sum of the lines | `price.test`: "a total that is not the exact sum is refused" |
| B2 | A zero or negative line is accepted | `price.test`: "zero, negative, fractional and unsafe amounts" |
| B3 | A repeated kind is accepted | `price.test`: "an unknown kind, a repeated kind, a fee or a tax line" |
| B4 | The signed change computed base minus proposed | `price.test`: "the proposed total minus the base total" |
| B5 | `PRICE_REQUIRED` removed from the rule | `invariants.test`: "after a priced version ... PRICE_REQUIRED" |
| B6 | The same, through the commands | `scope-price.integration` (commands): "PRICE_REQUIRED and writes nothing" |
| B7 | The version-open insert guard dropped | `scope-price.integration` (repository): "no price or line can be added ... once confirmed or proposed" |
| B8 | The deferred sum check accepts any sum | `scope-price.integration` (repository): "lines that do not sum exactly ... are refused at commit" |
| B9 | The append-only guard dropped from the lines | `scope-price.integration` (repository): "UPDATE, DELETE and TRUNCATE are refused" |
| B10 | The lines' `_currency_supported` CHECK dropped | `scope-price.integration` (repository): "every amount and currency ADR-0018 does not allow" |
| B11 | The repository does not store the price | `scope-price.integration` (repository): three tests |
| B12 | The price is read before the actor check (lesson 1) | `scope-price.integration` (commands): "refused before the price is read" |
| B13 | The audit row carries the amount | `scope-price.integration` (commands): "never the amount (D-11)" |
| B14 | The lookup returns the pending proposal as the approved version | `scope-price.integration` (commands): two tests |
| B15 | The DTO drops the price | `scope-price.integration` (commands): two tests |
| B16 | An approval naming another version is not stale (invariant 4) | `scope-price.integration` (commands): "stale and writes nothing" |
| B17 | `SCOPE_CONFIRMED` version 1 carries the approved total | `service-events.contract.test`: three tests (the payload scan and the registered contract) |
| B18 | A rule reads an amount | `sources.test`: "no rule names an amount ..." and the ScopePrice test |
| B19 | Another DTO gains a price key | `dto.test`: two tests |
| B20 | A non-canonical money object in the API document | `api-contract.contract.test`: the M-7 shape test (and the generated-artefact check) |

DONE only by the reconciliation after merge to `main`. After merge: the migration applies on Development and Staging (two empty tables), the smoke ledger moves one migration on.

## Review record (tier HIGH, one independent reviewer, 2026-11-25)

No Blocker; two Majors (authority and the paper trail), six Minors; code, migration and money handling held. The lead merged `origin/main` into the branch and numbered the migration `0065_service-scope-price.sql` (references updated) before this round.

| Item | Finding | Outcome |
| --- | --- | --- |
| M1 | The event versions were registered as OD-SVC-006-01 although the founder approved W6-C4 in full; the FIX-SVC-004 note and the v1-only catalog are lower authorities (lead ruling) | **Built** (D-9). `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` v2 = v1 plus `approved_total` (the total only, positive M-7 object, `null` for an unpriced version); v2 always, so one version per fact while the price stays optional; v1 retired (registered, no longer published; nothing consumed it, Catalog section 26). Schemas and examples (`*.v2.*`, the largest amount and a `null` example among them), `registry.json` and the canonical registry YAML, a dated catalog note, `scripts/validate-workspace.mjs` (a constant once per version, one owner; tests), `@fixora/event-types` `ScopeConfirmedPayloadV2` and `ScopeChangeApprovedPayloadV2` (dependency `@fixora/money` for `MoneyWire`), the domain identities at version 2 and `RETIRED_SERVICE_EVENTS`, the builders, the outbox sink reading the proposed version for an approval, classifications (`SCOPE_CONFIRMED` v2 CONFIDENTIAL), a dated Service Execution amendment superseding the FIX-SVC-004 note for these two events only, the events README. The contract test's leak scan admits the total on these two v2 payloads only and refuses the lines and any amount elsewhere. OD-SVC-006-01 withdrawn in the register as decided by W6-C4 |
| M2 | The hand-offs lived only in this record | Dated acceptance notes "Hand-off from FIX-SVC-006 (2026-11-25)" in FIX-COM-002, FIX-COM-004, FIX-TECH-013, FIX-HO-011, FIX-HO-012 and FIX-HO-013 (section 6) |
| m1 | OD-SVC-006-02 should be an owner decision with the reviewer's facts; member visibility unregistered | Re-filed for the owner with the facts, options A to C and recommendation B; price kept optional as built. OD-SVC-006-03 registered (members seeing the price, with FIX-SVC-002 H-7) |
| m2 | The Commerce read was a `lookups` entry, not the facade ADR-0011 S2 names | `createServiceExecutionFacade(...).getApprovedScopeVersion` in `src/application/queries/facade.ts`, exported from `contracts/public.ts` (own transaction, T2; calls no other domain, P2); declared honestly as the manifest query `GetApprovedScopeVersion` with a `**Section 8, ...**` amendment bullet; the lookup removed; the FIX-COM-002 note names it |
| m3 | Prices are positive but the contract said minimum 0 | `PositiveMoney` (minimum 1) for every line and total of a price; the canonical-shape test pins Money, SignedMoney and PositiveMoney exactly (four money objects in the API document, two in the event schemas) |
| m4 | `price: null` was read as no price, though the field is not nullable | Refused as `price` (`SERVICE_REQUEST_INVALID`) |
| m5 | The ADR-0018 round trip was proved only at the repository and builder | 9007199254740991 minor units through the API (`service-routes.integration`: confirm, the response and the homeowner's read; one more unit refused) and through the real outbox into the v2 payload (`service-events.integration`) |
| m6 | The requirement's open-decision list was stale | OD-SVC-006-02 and 03 added; 01 recorded as withdrawn |

### Pins moved in the review round (old -> new)

Catalogued event types 180 -> 182 and registered contracts 103 -> 105 (`events:validate`); Service Execution registry entries 15 -> 17 (`service-events.contract.test`); published versions of `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` 1 -> 2 (`public.contract.test`, `service-events.contract.test`, `service-events.integration`); `./events` exports + `RETIRED_SERVICE_EVENTS`; `.` exports + `createServiceExecutionFacade`; Service Execution manifest queries 7 -> 8 (`GetApprovedScopeVersion`); OpenAPI component schemas + `PositiveMoney` (5 new in all); the API money objects pinned at 4, event money objects at 2; the workspace validator tests + 1. Unchanged: routes and published operations (221), the HTTP matrix inventory (32 x 14), the domain command and query inventory (18, 11; the facade is not an application query), repository methods, permissions, policies, declared ports, the system-actor and canonical registry format versions (both stay 1), migrations (65).

### Validation (review head; local PostgreSQL 16 `fixora_test_svc006`, Redis database 15)

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | up to date (two importers edited by hand: Service Execution and `@fixora/event-types`) |
| `pnpm build` / `lint` / `format:check` / `typecheck` | 54/54; 90/90 (the one pre-existing `homeowner-web` warning); clean; 88/88 |
| `pnpm test:architecture` | 31 passed |
| `pnpm run contracts:validate` | OK, 221 operations, artefacts current, baseline compared |
| `pnpm run test:contract` | 47/47 tasks |
| `pnpm run events:validate` | OK, 182 catalogued, 105 registered |
| `pnpm run db:validate` | OK, 65 migrations (0001..0065) |
| planning docs | OK (152 files) |
| `pnpm run workspace:test` | 1446 passed |
| whole unit step | 79 tasks: 78 at first, `apps/api` `http/server.test.ts` failed one timing case (a stalled body's 503 under load); that file alone 26/26 and the whole `apps/api` unit run 1027/1027. Service Execution 289, `apps/api` 1027, `apps/worker` 94, `@fixora/money` 50, `platform/database` 402, `platform/retention` 61, `platform/events` 54, `platform/api-contract` 77, architecture library 219, `api-client` 35 |
| Service Execution integration / contract | 17 files, 220 tests before the outbox case, now 221 (`service-events.integration` 5); contract 56 |
| `apps/worker` integration | 13 files, 74 tests (both consumers and the outbox) |
| `platform/database` integration | 6 files, 57 tests |
| `apps/api` integration | `service-matrix` 47, `service-routes` 9, `service-completion-policy` 1, `vs-004-book-match-dispatch` 22, `bootstrap` 3 |
| Not run | repository-wide `test:integration` and `test:e2e`; PostgreSQL 18; browser specs (no client touched) |

### Break-by-hand, review round: 13 of 13 caught

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| R1 | `SCOPE_CONFIRMED` still published at version 1 | `service-events.contract.test`: the registry test |
| R2 | The v2 total replaced by the whole price (the lines leak) | `service-events.contract.test`: the registered-contract test |
| R3 | An approval event built for a version the change does not propose | `service-events.contract.test`: the builder refusals |
| R4 | The sink hands the base version to the approval event | `service-events.integration`: the v2 outbox test |
| R5 | The validator keys the catalog by constant alone again | `validate-workspace.domains.test.mjs` (and the real repository) |
| R6 | The validator accepts a second owner for one constant | `validate-workspace.domains.test.mjs` |
| R7 | `SCOPE_CONFIRMED` v2 classified INTERNAL | `service-events.contract.test`: the registry test |
| R8 | The v2 schema admits a zero total | `service-events.contract.test`: the non-canonical total test |
| R9 | `PositiveMoney` loses its minimum of one | `api-contract.contract.test`: the M-7 pin (and the generated-artefact check) |
| R10 | `price: null` read as no price | `scope-price.integration` (commands): the invalid-price test |
| R11 | The facade returns the latest version, a pending proposal included | `scope-price.integration` (commands) |
| R12 | The facade never reports a pending change | `scope-price.integration` (commands) |
| R13 | A rejection carries the approved total too | `service-events.contract.test`: `SCOPE_CHANGE_REJECTED` contract |
