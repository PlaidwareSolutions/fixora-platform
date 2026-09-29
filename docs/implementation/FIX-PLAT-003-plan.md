# FIX-PLAT-003 - Implementation Record

**Requirement:** FIX-PLAT-003 - Stable error taxonomy and error middleware
**Wave / Sequence:** 0 - Platform Foundation / 07 of 41
**Branch:** `req/FIX-PLAT-003` (created from `main` commit `2c81727`)
**Plan approved:** 2026-09-29, with the decisions S-1 to S-13 as amended and the guardrails of section 1.3
**Status:** VERIFIED AND APPROVED; requirement record DONE, commit and merge pending. Implemented
and verified on the branch on 2026-09-29 with the requirement status IN_PROGRESS. The Phase 4
completion report was reviewed and approved on 2026-09-29; per S-13 the requirement record was then
transitioned to DONE, with all eleven acceptance-criteria and Definition-of-Done boxes ticked after
verifying each against the evidence, after that approval and before the ID-first implementation
commit. At the moment this record was prepared the implementation commit, the pull request and the
merge to `main` were still pending. The co-founder progress report is untouched on this branch and
marks the requirement DONE only after merge.

This record exists because the Repository & Workspace Specification section 11 places implementation
plans at `docs/implementation/<requirement-id>-plan.md`. It does not override architecture
authority. The Master Requirements Catalog is not modified.

## 1. Approved Plan

### 1.1 Understanding

Give every deployable one stable, machine-readable application error taxonomy and the standard API
error envelope of the API & Contract Specification section 6, as a foundation later requirements
extend without editing it. The package declares the mechanism (explicit, validated, frozen error
definitions; one error class; composition-time duplicate detection; a framework-neutral
translation of any thrown value into a status and envelope; a client-side envelope guard) and the
single built-in fallback every deployable needs. Every other application error code is declared by
its owning requirement. No HTTP framework is selected and nothing is wired: the Repository &
Workspace Specification section 3 assigns framework selection to the requirement that creates the
server, FIX-API-001, so "middleware" is delivered as the pure translator that requirement wraps.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (sections 3, 9, 13, 14, 20, 23, 29 to 34); Claude Build System
Reference (sections 3, 14, 17, 22); Claude Engineering Operating Manual (sections 3 to 7, 10, 12 to
24); Repository & Workspace Specification (sections 2 to 6, 9, 11, 13 to 15); Day-4 Target
Architecture (sections 8.6, 13.1, 14, 15, 37 to 40, 56, 58, 69); Initial Deployment Specification
(sections 4, 12, 14, 18, 19, 26 to 30, 34, 35, 40, 45 to 47, 49 to 51, 58, 61, 67 to 69, 73, 75);
API & Contract Specification (all sections, 4 to 9, 24, 28 to 34 in particular); Client & Experience
Architecture Standard (sections 7, 8, 26, 29, 32); Data Architecture (section 9); Canonical Event
Catalog (section 27); the thirteen domain specifications' failure and observability sections; the
Railway + Cloudflare Deployment Manifest; the Revised Roadmap; the requirement, its prompt (both
identical to the consolidated references), the Wave 0 execution sequence and manifest, the catalog
entry; the requirements that depend on this one (FIX-PLAT-002, FIX-PLAT-004, FIX-API-001) and
FIX-PLAT-005, FIX-PLAT-008, FIX-API-002 to FIX-API-004, FIX-OBS-001, FIX-OBS-002, FIX-EVT-001,
FIX-SEC-001; the FIX-REPO-001 to FIX-REPO-005 and FIX-PLAT-001 implementation records; the
co-founder progress report; the workspace validator and its tests; the architecture suite; the
`@fixora/platform-config`, `@fixora/shared-types` and `apps/api` sources. No ADR exists.
FIX-REPO-003 is merged and its package contract is frozen.

### 1.3 Approved decisions and guardrails (review of 2026-09-29)

| #    | Decision                                                                                                                                                                                                                                                                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-1  | Package `@fixora/platform-errors` at `platform/errors`, library preset (browser-safe), single entry point                                                                                                                                                                                                                                                                              |
| S-2  | Framework-neutral error translation only. No HTTP framework is selected and no middleware is wired; FIX-API-001 owns both                                                                                                                                                                                                                                                             |
| S-3  | **Changed at review.** `ErrorDefinition` carries an explicit, required `category` from the closed twelve `ERROR_CATEGORIES`. The code is a stable identifier whose syntax is validated conservatively (uppercase letters, digits, underscores); the category is never derived from or validated against the code text, so the authoritative examples with and without a category-like prefix stay representable. No `categoryOf(code)`. Finding R1 stays open |
| S-4  | Category, status, retryability, message and owner are explicitly declared on every definition; nothing is inferred from the code text; the status set is the closed API specification section 7 set; no category-level status defaults                                                                                                                                                  |
| S-5  | The public message is fixed by the definition; no per-occurrence message; occurrence data goes in `details`                                                                                                                                                                                                                                                                             |
| S-6  | `retryable` is fixed per definition                                                                                                                                                                                                                                                                                                                                                    |
| S-7  | `INTERNAL_UNEXPECTED` is the only built-in application error definition; no speculative route, parse, auth, policy, payment, provider, AI, queue, rate-limit or other concrete code                                                                                                                                                                                                       |
| S-8  | Runtime dependency on `@fixora/shared-types` for `JsonObject`; the JSON type is not duplicated; the Workspace Specification section 6 silence on `platform -> packages` stays recorded and unresolved                                                                                                                                                                                     |
| S-9  | No artifact under `contracts/`; FIX-API-002 transcribes the envelope into OpenAPI                                                                                                                                                                                                                                                                                                       |
| S-10 | `request_id` and `correlation_id` are caller supplied; the package generates no identifier. Metadata is validated before any envelope is built: a missing or blank identifier is refused with a `TypeError`; for valid metadata the thrown-value normalisation path does not throw. No claim that malformed metadata is accepted safely, and no unconditional "never throws" contract |
| S-11 | No global registry; explicit catalog composition with duplicate detection                                                                                                                                                                                                                                                                                                             |
| S-12 | Definition-time failures use `ErrorDefinitionError` and stable `TAXONOMY_*` codes; `TAXONOMY_CATEGORY_UNKNOWN` remains meaningful under the explicit-category model; no prefix matching is enforced                                                                                                                                                                                       |
| S-13 | Lifecycle: IN_PROGRESS through Phases 2 and 3; Phase 4 human review; explicit authorisation before DONE; DONE plus supported boxes in the same ID-first implementation commit; progress report untouched on this branch                                                                                                                                                                  |
| G1   | `details` is client-visible data. The JSON type fixes the shape only. Documented and tested where practical that it must not contain secrets or credentials, RESTRICTED data, stack traces, `Error` objects, raw provider responses or internal diagnostics. No generic sensitive-data classifier                                                                                          |
| G2   | Every unknown thrown value (an `Error`, a string, `null`, anything) normalises to the same public `INTERNAL_UNEXPECTED` representation; the original stays on `AppError.cause` and never enters the envelope or JSON serialisation                                                                                                                                                         |
| G3   | The envelope is exactly API & Contract Specification section 6                                                                                                                                                                                                                                                                                                                         |
| G4   | No architecture-test rule, constant, exception or allowlist change                                                                                                                                                                                                                                                                                                                     |
| G5   | FIX-PLAT-001 is not modified                                                                                                                                                                                                                                                                                                                                                           |
| G6   | R1, R2, the worker bootstrap gap, the catalog discrepancies, the `platform -> packages` ambiguity and the other existing findings are not resolved                                                                                                                                                                                                                                       |
| G7   | No HTTP framework, endpoint, OpenAPI artifact, logging implementation, error-tracking vendor, event or job implementation, environment variable, provider policy or commercial logic                                                                                                                                                                                                       |

### 1.4 Architecture gate

| Gate item               | Answer                                                                                                                                                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | one workspace package under `platform/errors`; four READMEs; validator snapshot; lockfile importer; this record                                                                                                                       |
| Owner/boundary          | `platform/errors`; no domain, aggregate or business entity; no ownership change; domains declare their own codes under `domain/errors/`                                                                                             |
| Data/migrations         | none; `platform.job_failures.last_error_code` (FIX-EVT-003) will record `AppError.code`                                                                                                                                              |
| HTTP/OpenAPI            | no endpoint; the section 6 envelope as a type plus a shape test; OpenAPI transcription is FIX-API-002                                                                                                                                |
| Events/jobs             | none; `retryable` is the failure classification of Initial Deployment Specification section 18                                                                                                                                       |
| Auth/authz/policy       | none; `AUTH_*` and `POLICY_*` codes are defined by FIX-PLAT-004 to FIX-PLAT-006                                                                                                                                                      |
| Idempotency/concurrency | pure functions; frozen definitions, catalogs, errors' details and response bodies; no singleton; no I/O                                                                                                                              |
| Audit/observability     | the translator returns the normalised `AppError` with `cause` for the FIX-PLAT-002 log; service, environment and version context come from the runtime configuration in that logger, not from the wire                                |
| Failure behaviour       | fail closed: unknown values become the fixed internal envelope; definition problems fail at module load with every finding; blank metadata is refused before an envelope exists                                                       |
| Tests                   | 47 unit, type-level and negative tests; seven live probes against the built output (section 2.6)                                                                                                                                     |
| Environment/deployment  | none; no environment variable, `turbo.json` change, start script or Railway configuration                                                                                                                                            |
| ADR/open decisions      | no ADR required (Constitution section 31 not triggered; the taxonomy implements a contract the API specification already defines); findings in section 2.8                                                                            |

## 2. Completion Record (2026-09-29)

Verification ran on macOS with system Node v26.4.0 and pnpm 12.6.0; `pnpm run` scripts executed
with the pinned Node v24.21.0.

### 2.1 Files created

| Path                                                                                                                        | Purpose                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/errors/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `README.md` | package `@fixora/platform-errors`: library preset (no Node.js types), entry point `.`, scripts `build`, `typecheck`, `lint`, `test`; runtime dependency `@fixora/shared-types` (S-8)                       |
| `src/taxonomy.ts`                                                                                                           | `ERROR_CATEGORIES` (twelve), `ERROR_STATUSES` (ten), `isErrorCategory`, `isErrorStatus`, `isErrorCode` (syntax only, S-3)                                                                                 |
| `src/definition.ts`                                                                                                         | `TAXONOMY_CODES` (seven), `TaxonomyFinding`, `formatTaxonomyFinding`, `ErrorDefinitionError`, `ErrorDefinitionInput`, `ErrorDefinition`, `definitionFindings` (internal), `defineError`                  |
| `src/catalog.ts`                                                                                                            | `ErrorCatalog`, `createErrorCatalog`: composition with re-validation and duplicate detection (S-11)                                                                                                       |
| `src/app-error.ts`                                                                                                          | `ErrorBody`, `AppErrorOptions`, `AppError` (fixed message, frozen shallow-copied `details`, `cause` on `Error.cause`, `toJSON` yields the public body only), `toErrorBody` (internal)                       |
| `src/normalize.ts`                                                                                                          | `INTERNAL_UNEXPECTED` (the one built-in definition, S-7), `isAppError` (non-throwing on hostile values), `toAppError`                                                                                     |
| `src/http.ts`                                                                                                               | `ErrorMeta`, `ErrorEnvelope`, `ErrorResponse`, `isErrorMeta`, `toErrorResponse` (S-2, S-10), `isErrorEnvelope`                                                                                            |
| `src/index.ts`                                                                                                              | the entry point; seventeen runtime exports and the types                                                                                                                                                  |
| `src/*.test.ts` (seven files)                                                                                               | 47 tests (section 2.6)                                                                                                                                                                                    |
| `docs/implementation/FIX-PLAT-003-plan.md`                                                                                  | this record                                                                                                                                                                                               |

### 2.2 Files modified

| Path                                           | Change                                                                                                                                                                                              |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/README.md`                           | `errors/` row becomes implemented by FIX-PLAT-003; one contract bullet: a capability declares its codes with `defineError` in its own package and throws `AppError`; wiring is FIX-API-001's           |
| `apps/api/README.md`                           | the "not here" entry states that the taxonomy and envelope exist and that the handler applying `toErrorResponse` arrives with FIX-API-001                                                            |
| `README.md`                                    | the `platform/` layout row names FIX-PLAT-003 (application errors); Prettier realigned the table                                                                                                       |
| `scripts/validate-workspace.packages.test.mjs` | canonical package snapshot grows from 34 to 35 (`platform/errors`); no rule changed                                                                                                                  |
| `pnpm-lock.yaml`                               | one importer with one workspace link (`@fixora/shared-types`); no external dependency added or changed                                                                                               |
| `docs/requirements/wave-0/FIX-PLAT-003.md`     | status IN_PROGRESS (the status line lost the template's trailing spaces, as FIX-PLAT-001 did, for `git diff --check`); implementation record section; boxes unticked pending the Phase 4 review       |

Not modified: `scripts/validate-workspace.mjs`, `tests/architecture/**` (rules, constants,
allowlist), `platform/config/**`, `packages/**`, `domains/**`, `apps/*` sources, manifests and
environment templates, `pnpm-workspace.yaml` (catalog unchanged), `turbo.json`, `.env.example`,
`contracts/`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, the Master Requirements Catalog,
every architecture and governance document. No ADR file.

### 2.3 Public API

Runtime exports of `@fixora/platform-errors`: `ERROR_CATEGORIES`, `ERROR_STATUSES`,
`isErrorCategory`, `isErrorStatus`, `isErrorCode`, `TAXONOMY_CODES`, `ErrorDefinitionError`,
`formatTaxonomyFinding`, `defineError`, `createErrorCatalog`, `AppError`, `INTERNAL_UNEXPECTED`,
`isAppError`, `toAppError`, `isErrorMeta`, `toErrorResponse`, `isErrorEnvelope`. Types:
`ErrorCategory`, `ErrorStatus`, `TaxonomyCode`, `TaxonomyFinding`, `ErrorDefinitionInput`,
`ErrorDefinition`, `ErrorCatalog`, `ErrorBody`, `AppErrorOptions`, `ErrorMeta`, `ErrorEnvelope`,
`ErrorResponse`. `index.test.ts` holds the exact runtime export list.

Taxonomy model: a definition is `{ code, category, status, retryable, message, owner, description }`.
`code` matches `^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$`; `category` is one of `AUTH`, `VALIDATION`,
`POLICY`, `CONFLICT`, `NOT_FOUND`, `PAYMENT`, `PROVIDER`, `AI`, `MEDIA`, `QUEUE`, `INTEGRATION`,
`INTERNAL`, declared explicitly and never inferred from the code; `status` is one of 400, 401, 403,
404, 409, 422, 429, 500, 502, 503; `retryable` and `message` are fixed per code; `owner` is the
requirement ID. Built-in definitions: exactly one, `INTERNAL_UNEXPECTED` (`INTERNAL`, 500, not
retryable, "An unexpected error occurred.", owner FIX-PLAT-003).

Envelope: `{ error: { code, message, retryable, details? }, meta: { request_id, correlation_id } }`,
`details` present only when the occurrence carries some; nothing else, in that key order.

Metadata contract: `toErrorResponse(value, meta)` requires `meta.request_id` and
`meta.correlation_id` to be non-blank strings and throws a `TypeError` otherwise, before any
envelope is built; only those two keys are copied from `meta`; for valid metadata it does not
throw for any `value`, including a Proxy whose prototype trap throws.

Workspace dependency graph: `platform/errors` depends at runtime on `@fixora/shared-types`
(`workspace:*`); `devDependencies` are `@fixora/eslint-config`, `@fixora/test-utils`,
`@fixora/tsconfig` (`workspace:*`) and `eslint`, `typescript`, `vitest` (`catalog:`). Nothing
depends on it yet. The architecture scan sees 35 packages (8 apps, 13 domains, 11 packages, 2
platform, 1 test suite), 200 source files, 376 import edges, 0 failures, 0 violations; the 47
edges that originate in `platform/errors` are 35 relative, 7 external (vitest and the tooling
config imports) and 5 workspace (`@fixora/shared-types` from `app-error.ts`, `definition.ts` and
`http.ts`; `@fixora/eslint-config` from `eslint.config.js`; `@fixora/test-utils/vitest` from
`vitest.config.ts`). This is the first runtime `platform -> packages` edge in the repository (S-8).

### 2.4 Commands executed and results

| Command                                                     | Result                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install`                                              | exit 0; 36 workspace projects; lockfile gains one importer                                                                                                                                                                                                                 |
| `pnpm install --frozen-lockfile`                            | exit 0; "Lockfile is up to date"                                                                                                                                                                                                                                           |
| `pnpm lint`                                                 | exit 0; validator OK (34 rules, 35 workspace packages); root ESLint clean; 37 tasks                                                                                                                                                                                        |
| `pnpm format:check`                                         | exit 0                                                                                                                                                                                                                                                                     |
| `pnpm typecheck`                                            | exit 0; 35 tasks                                                                                                                                                                                                                                                           |
| `pnpm test`                                                 | exit 0; 220 tooling tests; 186 package tests (tsconfig 8, test-utils 8, shared-types 7, eslint-config 5, architecture-tests 59, platform-config 52, platform-errors 47); 9 Turborepo tasks                                                                                   |
| `pnpm --filter @fixora/platform-errors test`                | exit 0; 47 tests in 7 files                                                                                                                                                                                                                                                |
| `pnpm test:architecture`                                    | exit 0; 9 suite tests pass; 0 violations                                                                                                                                                                                                                                   |
| `pnpm build`                                                | exit 0; 33 tasks                                                                                                                                                                                                                                                           |
| `pnpm exec turbo run build --filter=@fixora/platform-errors` | exit 0; 3 tasks (test-utils and shared-types builds, then the package)                                                                                                                                                                                                    |
| `pnpm test:integration`, `test:contract`, `test:e2e`        | exit 0; the two tasks each reports are the upstream `@fixora/test-utils` and `@fixora/shared-types` builds. 0 test tasks executed / not yet applicable                                                                                                                       |
| `pnpm db:validate`, `contracts:validate`, `events:validate` | `Command "<name>" not found` (exit 1); owned by FIX-DATA-002, FIX-API-002, FIX-EVT-001                                                                                                                                                                                     |
| `git diff --check`                                          | clean                                                                                                                                                                                                                                                                      |
| `node scripts/progress-metrics.mjs --check`                 | `PROGRESS_REPORT_STALE` (twice: `main` at `2c81727` against a report citing `4a93cea` by design), `PROGRESS_STATUS_MISMATCH` and `PROGRESS_NEXT_MISMATCH` (this branch's record reads IN_PROGRESS while the report is untouched). All expected under S-13; cleared by the post-merge reconciliation |

### 2.5 Acceptance criteria evidence

See the Implementation Record in `docs/requirements/wave-0/FIX-PLAT-003.md`. All eleven boxes
were verified against that evidence and ticked at the DONE transition, after the Phase 4 approval
(S-13).

### 2.6 Deliberate failure-path evidence

Permanent, in the 47 tests:

| Violation or failure                                                                                                                                     | Caught by                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| lowercase code, leading digit, leading, trailing or doubled underscore, separators, non-string                                                          | `isErrorCode` false; `TAXONOMY_CODE_INVALID` (`taxonomy.test.ts`, `definition.test.ts`)                                                |
| category outside the twelve (`RATE_LIMIT`)                                                                                                               | `TAXONOMY_CATEGORY_UNKNOWN` at runtime; `@ts-expect-error` at compile time                                                             |
| status 418, 200, 402, 501, `'500'`                                                                                                                       | `TAXONOMY_STATUS_UNSUPPORTED` at runtime; `@ts-expect-error` at compile time                                                           |
| `retryable: 'yes'`; blank or missing message; blank or missing owner                                                                                     | `TAXONOMY_RETRYABLE_INVALID`, `TAXONOMY_MESSAGE_EMPTY`, `TAXONOMY_OWNER_MISSING`; missing owner also `@ts-expect-error`                  |
| every field wrong at once; a non-object input                                                                                                            | one `ErrorDefinitionError` listing all six findings, in order, with the message format                                                 |
| two distinct definitions with one code in a catalog; a hand-built object that never passed `defineError`; several problems in one composition             | `TAXONOMY_DUPLICATE_CODE` naming both owners; the forged object's own findings; all reported together                                    |
| a per-occurrence message                                                                                                                                 | `@ts-expect-error`; the definition's message stands (S-5)                                                                              |
| `details` holding an `Error`, a function, a `Date` or `undefined`                                                                                        | `@ts-expect-error` (G1: shape only)                                                                                                     |
| mutation of the caller's `details` object after construction                                                                                             | the error's frozen shallow copy is unchanged                                                                                            |
| an `Error` whose message carries a credential-looking connection string, thrown as `cause`                                                                | `JSON.stringify` of the `AppError`, nested and in arrays, contains neither the message, `"cause"`, `"stack"`, the class name, the owner, the category nor the status |
| an `Error`, a `TypeError`, a string, `null`, `undefined`, a number, a boolean, an object shaped like an error body, an array, a hostile Proxy, normalised | all eleven yield one identical `INTERNAL_UNEXPECTED` body; the original stays on `cause` (G2)                                          |
| a hostile Proxy inspected by `isAppError`                                                                                                                | `false`, no throw                                                                                                                       |
| metadata undefined, null, a string, `{}`, one identifier only, empty or whitespace identifier, a number, `null` identifier                                | `TypeError` before any envelope; missing `correlation_id` also `@ts-expect-error` (S-10)                                                |
| extra keys on the metadata object (`actor_id`, a token)                                                                                                  | never copied into the body                                                                                                              |
| valid metadata with a hostile Proxy, `null`, `undefined`, a string, `0`, a symbol, a function                                                             | `toErrorResponse` does not throw (S-10)                                                                                                 |
| a success envelope, a body without `meta`, blank `request_id`, lowercase code, string `retryable`, missing message, array or string `details`             | `isErrorEnvelope` false                                                                                                                 |
| the envelope key sets                                                                                                                                    | exactly `error`, `meta`; `code`, `message`, `retryable`, `details?`; `request_id`, `correlation_id` (G3); the section 6 example reproduced literally |
| the entry point exporting more or less than the contract                                                                                                 | exact export-list assertion                                                                                                             |
| mutation of a definition, a catalog, a response or its body                                                                                              | `TypeError` (frozen)                                                                                                                    |

Supplementary live probes against the built `dist/` output (run from the session scratchpad, not
committed; the repository holds no probe file):

- A: `toErrorResponse(new Error('connection refused: postgres://...not-a-real-password@...'), meta)`
  returned status 500 and the `INTERNAL_UNEXPECTED` body; the serialised body did not contain
  `password`; `error.cause` was the original `Error`.
- B: a defined `SCOPE_VERSION_CONFLICT` with `details` produced the section 6 envelope at 409.
- C: a string, `null`, `undefined`, a number and a hostile Proxy produced one distinct body.
- D: a blank `request_id` was refused with `TypeError`.
- E: a definition with every field wrong was refused with `ErrorDefinitionError` listing six
  `TAXONOMY_*` findings.
- F: the built entry exports exactly the seventeen runtime names.
- G: `JSON.stringify(toAppError(new Error('secret-ish ...')))` yielded the public body only.

### 2.7 Deviations from the approved plan

- **S-3 as amended.** The category is an explicit property; `categoryOf` was not shipped; the
  code syntax is the segment form `^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$` (no leading, trailing or
  doubled underscore), slightly stricter than "uppercase letters, digits and underscores".
- **`TAXONOMY_RETRYABLE_INVALID` added** (seven codes, the plan named six), so a JavaScript caller
  gets a finding for every field the type system checks for a TypeScript caller.
- **`isErrorMeta` exported** for the request context that will supply the metadata; `toErrorBody`
  stays internal because `AppError.toJSON()` yields the same body.
- **Module layout.** `INTERNAL_UNEXPECTED`, `isAppError` and `toAppError` live in `normalize.ts`;
  categories, statuses and code syntax in `taxonomy.ts`; `catalog.ts` is separate.
- **Catalog semantics refined.** Two distinct definitions with one code are rejected; the same
  definition object listed twice is kept once; every entry is re-validated so a hand-built object
  cannot bypass `defineError`.
- **`details` is shallow-copied and frozen** on the error, so later mutation of the caller's object
  cannot change what is sent.
- **`isErrorEnvelope` checks the code syntax** as part of the shape, not only the key types.
- **Metadata refusal is a `TypeError`**, the plain-JavaScript signal for a caller contract
  violation; no second failure taxonomy was created for it (S-10).
- **Root README row edited** (the plan left it to the reviewer); one clause names FIX-PLAT-003.
- **Status line trailing whitespace** removed from the requirement file, as FIX-PLAT-001 did.

### 2.8 Unresolved findings and follow-ups

- **R1, code naming (specification governance).** The API & Contract Specification section 6, the
  Initial Deployment Specification section 50 and the Client Standard section 8 present the twelve
  categories as `AUTH_*` to `INTERNAL_*` prefixes, while the authoritative examples
  (`SCOPE_VERSION_CONFLICT` in the API specification section 6 and Day-4 section 15.4,
  `TECHNICIAN_NOT_ELIGIBLE` and `CONSENT_REQUIRED` in Day-4 section 15.4, `CLIENT_VERSION_UNSUPPORTED`
  in the Client Standard section 32) carry no such prefix. The explicit `category` property keeps
  both representable; which form new codes take is not decided here. Owner: specification governance.
- **R2, category coverage.** None of the twelve categories obviously covers rate limiting (429 in
  section 7) or client-version gating. Owner: specification governance, FIX-SEC-002.
- **R9, category on the wire (new).** The section 6 envelope carries the code but no category, so a
  browser client that needs category semantics needs the definitions; how they reach clients (for
  example through the generated `@fixora/api-client`) is not decided here. Owner: specification
  governance, FIX-API-002.
- **R3, "middleware" without a framework.** Delivered as the framework-neutral translator; wiring
  and framework selection are FIX-API-001 (S-2).
- **R4, identifiers.** `request_id` and `correlation_id` are generated by FIX-API-001 and
  FIX-PLAT-002, which follow this requirement; the translator takes them as validated input (S-10).
- **R5, catalog metadata.** The Master Requirements Catalog lists owner `platform` and no dependency;
  the requirement file states `platform/errors` and FIX-REPO-003. Catalog untouched (G6).
- **R6, `platform -> packages`.** Workspace Specification section 6 lists neither this edge nor a
  platform package naming convention; the edge is now exercised at runtime for the first time (S-8)
  and the ambiguity stays recorded and unresolved (G6).
- **Startup and wiring owners.** FIX-API-001 wires `toErrorResponse` into `fixora-api`; FIX-PLAT-002
  logs the returned `AppError`; FIX-EVT-003 records `code` and `retryable` for failed jobs; the
  worker and AI-worker bootstrap gap recorded by FIX-REPO-002 is unchanged and unowned.
- **`@fixora/validation`** remains unowned; this package validates error definitions only (G6).
- **Progress checker.** `--check` on `main` is stale after the reconciliation merge, the recorded
  condition; not a FIX-PLAT-003 matter.

### 2.9 Security, privacy and observability

No secret, token, credential or environment variable exists in the change set; test fixtures use
values that name themselves as not real. The envelope body can contain only a definition's fixed
message, its code and retryable flag, caller-supplied JSON `details` and the two identifiers; the
cause, the stack, an unknown error's message and class name never reach it, and the fallback body
is identical for every unknown value so a client cannot fingerprint server internals. `details` is
client-visible data: its JSON type fixes the shape and the README states what must never be placed
in it (G1); no classifier was built. The package performs no I/O, has no network access, exposes
no HTTP surface and emits no console output. For the log, the translator returns the normalised
`AppError` with `code`, `category`, `status`, `retryable`, `owner` and `cause`; service,
environment and version context is the logger's (FIX-PLAT-002) from the runtime configuration.

### 2.10 Git status

Implemented on branch `req/FIX-PLAT-003` from `main` `2c81727`; nothing committed or pushed, per
instruction. Lifecycle: implementation and verification happened on the branch on 2026-09-29 with
the status IN_PROGRESS; the Phase 4 completion report was reviewed and approved on 2026-09-29; the
requirement record was transitioned to DONE and its boxes ticked after that approval and before the
implementation commit (S-13), which was still pending when this record was prepared.
Modified: `README.md`, `apps/api/README.md`, `platform/README.md`, `pnpm-lock.yaml`,
`scripts/validate-workspace.packages.test.mjs`, `docs/requirements/wave-0/FIX-PLAT-003.md`.
Untracked: `platform/errors/` (20 files), this record.

Progress report: not updated on this branch (S-13); reconciled after merge.

### 2.11 Recommended next step

The record and the completion report were reviewed and approved on 2026-09-29 and the DONE
transition is applied. Remaining: commit as `FIX-PLAT-003 implement stable error taxonomy and error
translation`, open the pull request, merge, and run the post-merge reconciliation of Operating
Manual section 24 before FIX-PLAT-002 (sequence 08).
