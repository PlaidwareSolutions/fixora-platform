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
| persistence owner | `service-execution`; migration `00XX_service-scope-price.sql` |
| sync dependencies | None added |
| published events | Unchanged (D-9, OD-SVC-006-01) |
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
| D-8 | The query Commerce calls (requirement step 4; Initial Deployment Specification section 7 `getApprovedScopeVersion()`) | `lookups.approvedScopeVersion(workOrderId)` on the `./application` entry (importable from `apps/` only, ADR-0011 S2): in its own transaction, the work order's current authorised scope version (the confirmed version or the latest approved proposal, FIX-SVC-003 D-8 `authorisedScopeVersion`) with its id, number and price as `Money` (never re-parsed), the work order's id, request and state, and whether a change is pending; `undefined` for an unknown work order; `current: null` before confirmation. It is the specification's `GetCurrentScope` read for another domain's composition (no new manifest name): FIX-COM-002 declares its port on `service-execution GetCurrentScope` and composes it in `apps/api` | An HTTP route (Commerce is in-process); Commerce reading `service` tables (forbidden) |
| D-9 | Events (requirement step 4; acceptance criterion 3) | **Not built; registered as OD-SVC-006-01.** The lead's instruction for this row: no price in a Service Execution event without a catalog basis. The canonical catalog lists `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` at version 1 only, the FIX-SVC-004 amendment forbids a price in every payload, and a second version needs a catalog registry entry and a validator change (`contracts/events/README.md`). Both events already name the scope version, and Commerce reads the price by that id through D-8, so nothing waits on the event. Both stay version 1, unchanged | Publishing version 2 on the W6-C4 wording alone (the catalog does not have it); adding a "priced" flag to version 1 (its schema is strict: a breaking change) |
| D-10 | Authorization and independence | Unchanged and sufficient: entering a price is part of `ConfirmScope` and `RequestScopeChange` (`technician.work-order.scope`, the own ACTIVE technician, live assignment); approving it is part of `ApproveScopeChange` (`scope-change.decide`, the creator, recent sign-in, never the work order's own technician, F-2); no staff route enters or changes a price, so the work order's own technician can never act on a price as staff (F-1 is not reachable). No key, role link or migration of permissions | A new `scope.price` key (the price is the scope's, entered in the same act) |
| D-11 | Audit | `work-order.scope.confirm` and `work-order.scope-change.request` keep their shape and gain `priced` (true or false) and `price_currency` (or `null`); no amount (the price row is the financial record; audit summaries hold ids, states and closed codes, FIX-SVC-005 D-7) | The amount in the audit row (a second copy of the financial record) |
| D-12 | The AI estimate never becomes a price (OD-W2-06; acceptance criterion 4) | Structural: the only writer of a price is `appendScopeVersion` called from the two technician commands with the request body's `price`; Service Execution declares no port to Diagnosis & AI and imports nothing of it (the boundary scan and the manifest ports); a sources test refuses a Diagnosis import or an `estimate` name in the price path; the route's closed body refuses any other key | A runtime check comparing against the estimate (it would read Diagnosis) |
| D-13 | Migration | `00XX_service-scope-price.sql`, expand only (two tables, two functions, their triggers; nothing altered, dropped or deleted); compatible with the previous code, which writes versions without a price. Two deferred retention classes (`service-scope-version-price`, `service-scope-version-price-line`, CONFIDENTIAL, OD-W5-11 as every work-order record; OD-W6-14 may bear on them later) | |
| D-14 | Contract (ADR-0018 M-7) | `components.schemas.Money` and `SignedMoney` exactly as M-7 words them; `ScopePriceLine` and `ScopePriceRequest`; `ScopeDescriptionRequest.price` optional; `ScopeVersionResponse.price` and `CurrentScopeResponse.current.price` required and nullable (inline objects whose amounts reference `Money`, because the response checker implements no `oneOf`); the three approval-status fields. A contract test proves every object in the document with an `amount_minor` property equals `Money` or `SignedMoney` | Flat sibling fields (M-7 rejected them) |

None of D-1 to D-14 is a Constitution section 31 trigger (ADR-0018 already records the cross-cutting choice).

## 4. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| A confirmed scope and a scope change carry immutable price lines; no command edits a recorded price | `infrastructure/repositories/scope-price.integration.test.ts` (new): the database refuses UPDATE, DELETE and TRUNCATE on both tables, a price or a line added to a confirmed or proposed version, lines not summing to the total, a price with no line, a mixed currency, an unsupported or lowercase currency, zero, negative and out-of-bound amounts, a second line of one kind, a price naming another work order's version; a round trip of `9007199254740991` minor units. `application/commands/scope-price.integration.test.ts` (new): confirm and request with a price, read back unchanged through every query; a proposal without a price after a priced version is `PRICE_REQUIRED`; `price.test.ts` (new, unit): every input rule of D-3 |
| An approval of a stale version still conflicts and writes nothing | `application/commands/scope-price.integration.test.ts`: with a priced pending proposal, an approval naming the confirmed version or an unknown version is `SERVICE_SCOPE_VERSION_STALE`, a stale change version conflicts, the fingerprint and the approved price are unchanged; the approval of the right version moves the approved price to the proposal's |
| The two events carry the approved amount in their new version and are registered | **Not met: OD-SVC-006-01** (D-9). `service-events.contract.test.ts` keeps both at version 1; its confirmed-version fixture is now priced and no payload carries the amount, a currency or `amount_minor` |
| No AI estimate value reaches a price field or a homeowner screen as a price | `sources.test.ts` additions (D-12); `boundary.test.ts` (unchanged scan: no other domain imported); the route's closed body (`service-routes.integration`: an `estimate` key refused) |
| Money shape (ADR-0018 M-7) | `platform/api-contract` `api-contract.contract.test.ts`: every object with `amount_minor` in the API document and in every event payload schema equals `Money` or `SignedMoney` |
| HTTP | `apps/api/src/service-routes.integration.test.ts`: a priced confirm and change over the real pipeline, the response shapes checked against the contract, the approval status with the delta, invalid prices refused with field paths; `service-matrix.integration.test.ts` keeps its 32-route inventory (no route added) and its confirm and request cells now send a price; its leak scan admits the closed price keys on the seven scope answers only |
| Commerce read | `application/commands/scope-price.integration.test.ts`: `lookups.approvedScopeVersion` before confirmation, after confirmation, with a pending change (still the confirmed price), after approval (the proposal's price), unknown id |

## 5. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| **OD-SVC-006-01 (new; lead, catalog change)** | May `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` gain a version 2 carrying the approved total (W6-C4's wording), and if so: the catalog registry entry, the payload's classification, whether version 1 is published alongside (Catalog section 26 rule 2: dual publishing only when planned) and who consumes it (FIX-COM-004)? | Both stay version 1 with no price; Commerce reads the price of the scope version the event names through the lookup (D-8). Registered in `docs/execution/wave-6/founder-decisions-needed.md` |
| **OD-SVC-006-02 (new; founder, product mechanic)** | May a technician confirm a scope without a price (the API keeps `price` optional because making it required breaks the published contract)? | A scope without a price is recorded; it has no price, so Commerce has nothing to authorize or capture; once priced, every later proposal must be priced (D-4). Registered |
| FD-12 / OD-W6-05 (open) | Minimum ticket, bounds | None applied, none declared |
| OD-W6-12 (open, counsel) | The approval wording with a price | No wording here; the clients' wording stays "not for release" |

Nothing is invented.

## 6. Hand-offs

- **FIX-COM-002:** declare the port `ApprovedScope` on `service-execution GetCurrentScope` (kind `query`) in the Commerce manifest and compose it in `apps/api` over `lookups.approvedScopeVersion`; pass `current.price.total` with `current.scopeVersionId` as `approvedPrice`; an unpriced current version (`price: null`) and a pending change are facts Commerce refuses on, not zero. The read opens its own transaction: never call it inside a Commerce transaction (lesson 8).
- **FIX-COM-004:** OD-SVC-006-01 decides whether a version 2 of the two events exists; until then a Commerce consumer of `SCOPE_CONFIRMED` or `SCOPE_CHANGE_APPROVED` reads the price through the lookup.
- **FIX-TECH-013 / the technician scope screens:** parse the typed price with `@fixora/money` `parseDecimal` (M-17), send `price.lines` and `price.total`, show what was understood; always send a price (OD-SVC-006-02).
- **FIX-HO-011, FIX-HO-012, FIX-HO-013:** show `price`, `base_price`, `proposed_price` and `price_change` formatted by the client (M-16), with OD-W6-12's wording "not for release"; household members read the price as they read the scope text (FIX-SVC-002 H-7 asks the owner about members).

## 7. Completion record

Built on `req/FIX-SVC-006-scope-price` from `d54a475a`, not pushed. Review tier HIGH is next; the reviewer reads D-4 (optional price), D-5 (database guards), D-8 (the lookup), D-9 (events not built) and section 5.

### What changed

- **Migration** `platform/database/migrations/00XX_service-scope-price.sql` (number provisional; validated locally as `0066` behind an uncommitted stand-in `0065`): `service.scope_version_prices`, `service.scope_version_price_lines`, the functions `service.scope_version_prices_version_open()` and `service.scope_version_prices_sum_check()`, their insert guards, the deferred constraint triggers and the append-only and no-truncate triggers. **Every place the placeholder appears:** the file name, its first header line and this record (sections 2, 3 and 7); every other mention names `_service-scope-price.sql` without a number (the domain README, the retention registry comment and README, the schema suite, the worker bootstrap suite, `testing.ts`).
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
