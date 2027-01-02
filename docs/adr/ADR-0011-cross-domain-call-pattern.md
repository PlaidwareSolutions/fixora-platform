# ADR-0011: Cross-domain call pattern

**Status:** Accepted (2026-11-02, by the founder; proposed and merged through PR #147, merge commit `fac8cf7`)

## Context

Wave 1 is the first time domain code calls another domain. The sources agree on the boundary but leave the call mechanism, the transaction boundary and the wiring open.

- **The boundary is settled.** Only the owning domain writes its persistence. Cross-domain interaction goes through "an approved public application interface, API, or canonical event" (`docs/00-governance/architecture-constitution.md:34,37`). State changes go through owning-domain operations (`:80`), critical state and its event go through the transactional outbox (`:94`), and consumers are idempotent (`:96`). Cross-domain reads use a domain interface, a query facade or a read projection, propagation prefers events, and "Circular dependencies are prohibited" (`docs/02-architecture/initial-deployment-specification.md:575-580`; Constitution `:501`; `docs/06-build/repository-workspace-specification.md:169,297`).
- **The transaction boundary is "normally" one domain.** "Transactions normally remain within one domain plus `platform.outbox_events` and approved audit/idempotency rows" (`docs/05-platform/data-architecture.md:183`), with a "public interface to Domain B when synchronous truth is required" (`:60`, `:176`). "Cross-domain distributed transactions SHOULD be avoided", and modules must be "extractable without redefining domain ownership" (`docs/02-architecture/day4-target-architecture.md:811,1147-1149,2860`). Every domain specification says "Keep aggregate transactions inside this domain" (for example `docs/04-domains/01-customer-identity.md:63`).
- **The domain specifications form a cycle.**
  - Customer & Identity depends synchronously on Trust & Risk "for policy-sensitive access decisions" (`01-customer-identity.md:178`).
  - Trust & Risk depends on "Identity for actor/permissions" and on the "Relevant owning domain for contextual facts" (`docs/04-domains/08-trust-risk.md:174-175`).
  - Home Intelligence depends on "Customer & Identity for property access" (`docs/04-domains/02-home-intelligence.md:181`).
  - The Customer & Identity / Trust & Risk cycle is recorded as open by FIX-REPO-004 and FIX-REPO-005 (`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md:277,550`; `domains/README.md:106-125`).
  - ADR-0010, in the same PR, needs Home Intelligence geography for Trust & Risk: the subject's geography path at evaluation and the scope's existence and path at authoring (ADR-0010 PE-2, PE-3, PE-15). It gives Trust & Risk no port to Home Intelligence; the caller or the route supplies the geography as input.
- **What is enforced today.** The validator rejects package dependencies between domains (`REPO_DOMAIN_DEPENDENCY`, `scripts/validate-workspace.mjs:784`). The architecture suite rejects imports of domain internals, cycles (`ARCH_DOMAIN_CYCLE`) and literal foreign-schema SQL. It still permits imports of another domain's public entry points and leaves the wiring open (`tests/architecture/README.md:120-125`).
- **The API pipeline.**
  - On an idempotent route, the pipeline opens the transaction, `runIdempotent` inserts the `in_progress` claim, and only then does the handler run. "The transaction outlives a deadline" (`apps/api/src/http/pipeline.ts:569-573`; `platform/idempotency/src/http.ts:228-236`). The doc comments require every effect of the handler to go through that transaction (`apps/api/src/http/router.ts:73-75,133-135`; `http.ts:147`).
  - A handler that throws releases the claim, so the client retries with the same key (`http.ts:158-159,236-240`). Keys are kept for 30 days (`docs/01-business/founder-decisions/FD-14-retention-consent.md:25`).
  - The pool is `new Pool({ connectionString })`, with no size and no acquire timeout (`platform/database/src/pg-driver.ts:48`; `config.ts:54-55`). The `pg` defaults are 10 connections and an unbounded wait.
  - A mutating handler is meant to call `authorize`, but "no rule enforces that yet" (finding Z-8, `router.ts:124-126`; progress report `:296,609`). Stream routes already declare `permission` and `resource`, and the pipeline authorizes them before anything else (`router.ts:54-63`; `pipeline.ts:472-485`).
- **Platform ports.** Customer & Identity implements `Authorizer` (`platform/auth/src/authorizer.ts:98-112`), and Trust & Risk implements `PolicySource` (`platform/policy/src/source.ts:12-26`). A policy decision record is "persisted by the owning command (Trust & Risk `EvaluatePolicy`)" (`platform/policy/src/evaluate.ts:42-46`). `consumeOnce` applies an event once per consumer, in the consumer's own transaction (`platform/idempotency/src/consume.ts:58-72`).

## Decision drivers

1. Obey the higher sources: Constitution sections 3, 5, 6, 23 and 30; Day-4 sections 10.1 and 15.2; Initial Deployment Specification section 7. This ADR may tighten them, never loosen them.
2. Extraction must not change behaviour, so no rule may hold only because two domains share one PostgreSQL transaction.
3. Authorization, consent, hard eligibility and policy fail closed (Constitution `:356-363`). They are decided from current authoritative data, never from a projection or cache.
4. No circular wait: no request may hold a pooled connection while it waits on the same pool.
5. Every rule can be checked by an architecture, contract or integration test, or is marked review-only.
6. Nothing depends on an identity vendor, and no founder, legal or commercial threshold is invented.

## Options considered

**A. Shared request transaction across domains.** A domain command calls another domain's command in-process and passes the caller's transaction.

- It is atomic and simple on Day 1.
- It ties the domains to one database. On extraction, atomic behaviour would become partial failure, and no code change would say so.
- "Normally" in Data Architecture `:183` would become an exception that swallows the rule. Rejected.

**B. Single-domain transactions, decision-time ports, events for propagation (recommended).**

- Each transaction writes one domain.
- A synchronous call happens only when a command needs the answer to decide. It goes through a port that the consumer owns, wired in the composition root, and it runs outside the caller's transaction.
- State propagates through outbox events, and the API layer composes responses that span domains.
- Day-1 costs: eventual consistency after property creation, and a second connection pool.

**C. Direct imports of another domain's public facade.**

- It needs the least wiring.
- The consumer is bound to the provider's types and build, so extracting the provider means editing the consumer domain. Rejected for this coupling.
- The Identity / Trust & Risk cycle does not separate B from C, because rule S5 below removes it under either.

**D. Events and read models only.**

- It gives maximal decoupling.
- Access, consent and eligibility would be decided from stale projections, against driver 3. A revoked grant would keep working until the projection caught up. Rejected.

## Decision

Adopt option B. "Domain code" means `domains/*/src`. The "composition root" is the bootstrap of `apps/api` or `apps/worker`.

**Transactions**

- **T1.** A transaction writes the tables of at most one domain schema, plus `platform` outbox, audit, idempotency and processed-event rows. There is no exception.
- **T2.** A cross-domain facade never accepts or joins the caller's `Transaction`. It reads or writes on its own connection, under P1.
- **T3.** A follow-on write in another domain is triggered by an outbox event. The consuming domain applies it in its own transaction through `consumeOnce`, with the consumer name `<domain>.<handler>`.

**Synchronous calls**

- **S1.** A domain calls another domain synchronously only when its command or query needs the answer to decide (`01-customer-identity.md:180`). Enrichment is asynchronous. This rule is checked in review only.
- **S2.** The consumer declares the call as a port in its own vocabulary, under `src/application/ports/`. A composition-root adapter implements the port by calling the provider's facade, which the provider exports from `contracts/public.ts`. Domain code never imports another `@fixora/domain-*` package, including its `.` and `./events` entry points.
- **S3.** Synchronous calls are queries. A synchronous command is allowed only when all of the following hold:
  - Its port is declared `kind: command`.
  - It commits in its own transaction before the caller writes any domain row. The caller's transaction may already be open, holding only its platform idempotency claim. This provider write is the one sanctioned effect outside the request transaction.
  - It is idempotent within one attempt only. The caller generates a fresh operation id each time its handler runs and reuses it only to retry the same call after a transport failure. The id is never derived from the HTTP idempotency key, so a retried request is evaluated again.
  - Its committed write stays true if the caller then rolls back. A record of an evaluation qualifies; half of a business effect does not.

  Wave 1 has exactly one such command: Trust & Risk `EvaluatePolicy`.
- **S4.** The declared port graph between domains is acyclic, because Initial Deployment Specification `:580` applies to ports as well as imports. In Wave 1, Trust & Risk declares no ports. If a domain needs a fact from a domain that already depends on it, directly or transitively, it declares no port. Instead, the API route reads the fact from the owner's facade and passes it to the command as input, typed by that facade's contract.
- **S5.** Authorization runs in the API pipeline.
  - Every `authenticated` route declares `access: { permission, resource }`, as stream routes already do. `resource` may be async and may read a query facade (R1).
  - The pipeline calls `authorize` after it reads the body and before it opens any transaction or runs the handler.
  - `defineRoute` rejects an authenticated route without `access`, which closes Z-8.
  - Domain code does not hold the `Authorizer`. A handler may authorize a further resource, and that call falls under P1.
  - This replaces two domain ports: Trust & Risk's "Identity for actor/permissions" and Home Intelligence's "Customer & Identity for property access".
  - Any actor facts a policy needs arrive in the caller's context snapshot.
- **S6.** A port failure, a timeout or an unknown answer fails closed for authorization, consent, hard eligibility, holds and policy. A command returns a stable error code and writes nothing. A consumer does not apply the event and is retried.

**Connections**

- **P1.** No code holds a pooled connection while it waits for another connection from the same pool. A cross-domain call made while the caller holds a transaction uses a separate decision pool. That covers port calls and any facade or `authorize` call from an idempotent handler. The wait to acquire a decision-pool connection is bounded. A timeout fails closed (S6) with a retryable stable error code, and the caller's transaction rolls back.
- **P2.** A facade reached through a port makes no cross-domain call of its own (depth 1). A decision-pool connection therefore never waits for another connection.
- **P3.** Pool sizes and the acquire timeout are technical settings, not business thresholds. The first requirement that adds a port sets them in `@fixora/platform-database` and records the rationale.

**Reads and events**

- **R1.** A response that combines domains is composed in the API layer: the route calls each domain's facade. Domains do not call one another to build a response.
- **R2.** Read models are projections in the consumer's own schema, built from events. They are non-authoritative (Constitution `:38`). They serve display, search and enrichment, never S6 decisions or command invariants.
- **E1.** A consumer reads an event's payload through the registered schema in `contracts/events/` (FIX-EVT-001), not through the publisher's package.

### Wave 1 port graph

| Caller | Provider | Operations |
| --- | --- | --- |
| Customer & Identity | Trust & Risk | the hold query; `EvaluatePolicy` once a Customer & Identity policy is declared (none in Wave 1) |
| Home Intelligence | Trust & Risk | the hold query; `EvaluatePolicy` once a Home Intelligence policy is declared (none in Wave 1) |
| Home Intelligence | Customer & Identity | `GetEffectiveConsent` |
| Trust & Risk | none | none |

A new edge that would close a cycle uses route composition instead (S4).

### Wave 3 port graph (FIX-SUP-002; recorded by engineering, no decision changes)

*Amendment, 2026-11-08.* Marketplace Supply declares ports under `src/application/ports/` (S2), implemented in `apps/api/src/composition/supply.ts` over the providers' facades on the decision pool (P1). Each failure fails closed (S6). The graph stays acyclic: Customer & Identity and Trust & Risk import nothing from Supply (S4), and the one read Customer & Identity needs of Supply, whether a contractor exists, is made by the route (ADR-0012 R9 amendment, mechanism (a)).

| Caller | Provider | Operations |
| --- | --- | --- |
| Marketplace Supply | Customer & Identity | `GetOrganizationMemberships` (a decider's scope; a failed read is an unknown scope, which refuses) |
| Marketplace Supply | Trust & Risk | `EvaluatePolicy` for the onboarding step gates (a throw, an undeclared policy or a `review` is undetermined and goes to a person); the eligibility block state, unknown until FIX-RISK-010; the hold query is reserved for the evidence deletion path, which does not exist yet |
| Marketplace Supply | Home Intelligence | `ServiceAreaPort` over `getGeographyPath` for the eligibility service-area input (a failed read is unknown); a zone write's service regions are not a port: the route confirms them (S4, FIX-HOME-006) |

### Wave 4 port (FIX-DIAG-010; recorded by engineering, no decision changes)

*Amendment, 2026-11-24.* Diagnosis & AI declares one more port under `src/application/ports/` (S2), implemented in `apps/api/src/composition/diagnosis.ts` over Marketplace Supply's facade on the decision pool (P1; the facade calls no other domain, P2). A failure, or an answer that is not a list of codes, fails closed (S6). The graph stays acyclic: Marketplace Supply's own ports reach only Customer & Identity, Trust & Risk and Home Intelligence (the Wave 3 table above), none of those three reads Diagnosis by a port or otherwise, and no domain reaches Diagnosis by a port (Marketplace Fulfillment reads Diagnosis by route composition, S4), so the new edge Diagnosis -> Supply closes no cycle. *Note:* Supply's ports are in its code and in the table above but not in `domains/marketplace-supply/manifest.yaml`, and `ARCH_DOMAIN_CYCLE` reads only manifests, so the automated cycle check cannot see them today (a hand-off to the lead, FIX-DIAG-010 plan H-6).

| Consumer | Provider | Port and what it decides |
| --- | --- | --- |
| Diagnosis & AI | Marketplace Supply | `TradeCatalog` over `listTradeCodes` (`ListTrades`): whether the bookable trade a reviewer names on a result is one Supply holds (Diagnosis amendment A-52); unknown is `DIAGNOSIS_TRADE_UNKNOWN`, a failed read `DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE` |
| Diagnosis & AI | Customer & Identity | `PropertyAccess` over `GetPropertyAccess` (added 2026-12-28, amendment A-57, no decision changes): the ids of the homes a reviewer may access, so that a reviewer is independent of the case; a failed or malformed answer is the retryable `AUTH_AUTHORIZER_UNAVAILABLE`, never a pass; only the safety close goes on without it, and its audit row says so. Customer & Identity declares no port to Diagnosis, so the edge closes no cycle |

### Wave 4 port, second (FIX-TECH-020; recorded by engineering, no decision changes)

*Amendment, 2026-11-24.* Marketplace Fulfillment declares `RegionTimeZonePort` under `src/application/ports/` (S2) and in its manifest's `ports:`, for display only: the IANA zone of a request's service region, which is its market's zone, owned by Home Intelligence. The composition root implements it in `apps/api/src/composition/fulfillment.ts` over Home Intelligence's own `ListMarkets` query, read after Fulfillment's read transaction closed, one read per page or single read. **Deviation from P1, recorded:** the Home Intelligence facade on the decision pool (`getGeographyPath`, `listServiceRegions`) exposes no market zone, so the adapter uses the composition-root application query (`ListMarkets`, its own read transaction on the request pool) rather than add a facade operation to another domain in this change; a facade operation returning a region's zone would restore P1 and is the natural follow-up. A failure is "unknown" (the client shows UTC with the label), never a default zone (S6). The graph stays acyclic: Home Intelligence imports nothing from Fulfillment. *Further amendment, 2026-11-24 (FIX-FUL-006):* the port is no longer display only: the booking rule reads the zone (the homeowner's blocks are judged in the region's wall clock; no zone, no booking; a failing source refuses `FULFILLMENT_PORT_UNAVAILABLE`), and the household's appointment read states it. Because `CreateServiceRequest` reads it inside its request transaction, the compositions now build the adapter over Home Intelligence's application composed on the **decision pool** (`homeOnDecisionPool`, bootstrap, E2E server, integration harness), so the request-pool deviation above no longer applies; a facade operation returning a region's zone remains the natural follow-up.

| Caller | Provider | Operations |
| --- | --- | --- |
| Marketplace Fulfillment | Home Intelligence | `ListMarkets`, through `RegionTimeZonePort` (the technician's display and the booking rule, FIX-FUL-006; on the decision pool; a failed read is an unknown zone, and a refused booking) |

### Wave 4 ports, the staff ending of a visit (G-FUL-002-1 step 1; recorded by engineering, no decision changes)

*Amendment, 2026-12-28.* Marketplace Fulfillment declares `JobPartiesPort` under `src/application/ports/` (S2): who has a tie to a job, and which technicians are active. `apps/api/src/composition/end-visit.ts` implements it over the facades on the decision pool (P1), each read at depth 1 (P2). It is composed by `fixora-api` only; the worker ends no visit for staff. An unreadable fact is never "no tie" (S6): the command refuses with the retryable `FULFILLMENT_PORT_UNAVAILABLE`, or, only for the next step `REPLACE` with the reason `SAFETY_CONCERN`, goes on and records what was not checked. `CLOSE` never goes on without a check. Whether the work has started is Service Execution's fact. Service Execution already reads Fulfillment, so Fulfillment declares no port to it: the API route reads `createServiceExecutionVisitWork` on the decision pool and hands the read over (S4); the command asks twice, at the start and as its last step. The graph stays acyclic: Customer & Identity declares no port to Fulfillment or Supply, and Supply none to Fulfillment.

| Consumer | Port | Provider | Operation | What it decides |
| --- | --- | --- | --- | --- |
| Marketplace Fulfillment | `JobPartyTechnicians` | Marketplace Supply | `GetTechnician` | the company and user of the technician, whether a user has a row there, which rows are `ACTIVE` |
| Marketplace Fulfillment | `JobPartyHomes` | Customer & Identity | `GetPropertyAccess` | the homes of the staff member |
| Marketplace Fulfillment | `JobPartyCompanies` | Customer & Identity | `GetOrganizationMemberships` | the companies of the staff member |

### Wave 4 port, the address of a job (OD-W4-09; recorded by engineering, no decision changes)

*Amendment, 2026-12-28.* Marketplace Fulfillment declares `ServiceAddressPort` under `src/application/ports/` (S2) and in its manifest. `apps/api/src/composition/customer-disclosure.ts` implements it over Home Intelligence's own query on the decision pool (P1), at depth 1 (P2), and only where the switch `TECHNICIAN_CUSTOMER_DISCLOSURE` is on; off, the port does not exist. A failed read fails closed (S6): no address, and the visit says that it is unavailable now. The edge Fulfillment -> Home Intelligence exists already, so it closes no cycle.

| Consumer | Port | Provider | Operation | What crosses |
| --- | --- | --- | --- | --- |
| Marketplace Fulfillment | `ServiceAddress` | Home Intelligence | `GetServiceAddressForTechnician` | the address of the home as one line, or none |

### Wave 4 port graph (FIX-FUL-002, FIX-FUL-009; recorded by engineering, no decision changes)

*Amendment, 2026-11-24.* Marketplace Fulfillment declares its ports under `src/application/ports/` (S2) and, for the first time, in its manifest (`domains/marketplace-fulfillment/manifest.yaml`, `ports`), so `ARCH_DOMAIN_CYCLE` sees every edge. The ports of FIX-FUL-002 (the policy port, the candidate pool, the technician identity) were built in Wave 4 but left undeclared; FIX-FUL-009 splits the candidate pool into its eligibility sources and declares all of them. They are implemented by ONE composition module that both deployables compose (`apps/api/src/composition/fulfillment.ts`, byte-identical to `apps/worker/src/fulfillment-composition.ts`, rule `ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY`), every provider built over the caller's decision pool (P1); each source is one read at depth 1 (P2), and every failure or unknown answer fails closed (S6).

| Caller | Port | Provider | Operation | Kind | What crosses |
| --- | --- | --- | --- | --- | --- |
| Marketplace Fulfillment | `TradeCandidates` | Marketplace Supply | `ListEligibleTechnicians` | query | the trade's id, its skill ids and the active technicians holding one (`techniciansForTrade`), a superset list |
| Marketplace Fulfillment | `TechnicianMatchingFacts` | Marketplace Supply | `GetTechnicianEligibility` | query | a technician's ids, skill ids, declared availability and Supply's own coverage answer for the request's area (`technicianMatchingFacts`) |
| Marketplace Fulfillment | `TechnicianEligibility` | Marketplace Supply | `GetTechnicianEligibility` | query | Supply's own eligibility rule over its own rows and the outside inputs Fulfillment read (`evaluateTechnicianEligibility`); the reasons in Supply's vocabulary |
| Marketplace Fulfillment | `ComplianceRequirements` | Trust & Risk | `GetComplianceRequirements` | query | the active technician-compliance requirement set, or none |
| Marketplace Fulfillment | `EligibilityBlockState` | Trust & Risk | `GetEligibilityBlockState` | query | `CLEAR`, `BLOCKED` or `UNKNOWN` for the technician and their contractor together |
| Marketplace Fulfillment | `ServiceRegion` | Home Intelligence | `GetGeographyPath` | query | whether a service region named by a zone exists |
| Marketplace Fulfillment | `FulfillmentPolicy` | Trust & Risk | `EvaluatePolicy` | command (S3 allowlist) | the decisions of `fulfillment.matching`, `fulfillment.scheduling`, `fulfillment.eligibility-freshness` |
| Marketplace Fulfillment | `FulfillmentPolicyPreview` | Trust & Risk | `PreviewPolicy` | query | the visit allowance's non-recording evaluation (FIX-FUL-007) |
| Marketplace Fulfillment | `DecidedPolicyValues` | Trust & Risk | `GetPolicyVersion` | query | the values of the exact version a decision named (`readDecidedPolicyValues`, allowlisted policies only) |
| Marketplace Fulfillment | `TechnicianIdentity` | Marketplace Supply | `GetMyTechnician` | query | the working technician rows of a user (`techniciansOfUser`) |
| Marketplace Fulfillment | `TechnicianAffiliation` | Marketplace Supply | `GetTechnician` | query | the user a technician row belongs to (`technicianAffiliation`) |
| Marketplace Fulfillment | `RegionTimeZone` | Home Intelligence | `ListMarkets` | query | the zone of a service region, display only (FIX-TECH-020, the note above; composed by `fixora-api` only, with that note's recorded P1 deviation) |

*Amendment, 2026-12-28 (recorded by engineering, no decision changes).* One more edge, in the same composition module, on the decision pool: `PropertyAccess` (Customer & Identity, `GetPropertyAccess`, query), the ids of the homes a technician's user may access, the read Service Execution already makes for the same rule. The user of the technician row comes with `TechnicianMatchingFacts`, so no read is added for it. An unreadable answer rejects in every mode (S6): it is never a pass and never "not eligible". The graph stays acyclic: Customer & Identity declares no port to Fulfillment or Supply.

**No cycle** (re-checked with FIX-DIAG-010's and FIX-TECH-020's edges merged: thirteen Fulfillment edges with `PropertyAccess` of 2026-12-28, Diagnosis -> Supply). Each provider was checked for a port back to Fulfillment: Trust & Risk declares no port at all (S4); Customer & Identity declares none to Fulfillment or Supply; Home Intelligence's only port is `WaitlistConsent` to Customer & Identity; Marketplace Supply's ports (the Wave 3 graph above: Customer & Identity, Trust & Risk, Home Intelligence) name no Fulfillment operation, and Supply imports nothing from Fulfillment. Service Execution reads Fulfillment through its own port and Fulfillment calls no Service Execution operation. Supply now provides to both Diagnosis (`TradeCatalog`) and Fulfillment and reads neither; Home Intelligence provides to Fulfillment (`ServiceRegion`, `RegionTimeZone`) and reads neither; no domain reaches Diagnosis or Fulfillment by a port that one of them also reaches. `ARCH_DOMAIN_CYCLE` passes over the declared graph.

**What Fulfillment mirrors of Supply, and what holds it equal.** Supply's coverage rule (which zones cover an area for a trade) and its eligibility rule stay in Supply and are answered through the facade (`coverageOfArea`, `evaluateEligibility`); Fulfillment reads the answers, never re-states the rules. Fulfillment holds exactly one table of Supply's vocabulary, the mapping of Supply's eligibility reason codes onto its blocks of invariant 4 (`ELIGIBILITY_REASON_BLOCKS`; there are seven, and no Supply reason maps to the one added on 2026-12-28, `OWN_HOUSEHOLD`): a test in `@fixora/api` (which depends on both domains, so it runs again when either changes) holds the table's keys equal to Supply's `ELIGIBILITY_REASONS`, and a reason not in the table is a `POLICY` refusal, never a pass. The coverage answer is a closed word (`POSTAL_CODE`, `SERVICE_REGION`, `NONE`); anything else is unknown. A `SERVICE_REGION` answer is confirmed with Home Intelligence by Fulfillment's assembly at depth 1, because Supply reads no other domain for it (P2).

### R2 reading: a consumer that gates an aggregate write on a projection (FIX-SVC-008; recorded by engineering, no decision changes)

*Amendment, 2026-11-28 (lead ruling, FIX-SVC-008 review).* A consumer under a domain's `src/infrastructure/projections/` may read that domain's own projection as a **data-integrity gate** and, when the gate passes, change one of its own aggregates **only through the aggregate owner's operations** and repository, appending that operation's canonical event through the transactional outbox. It holds no S6 decision and no command invariant: the operations decide every rule. The first instance is Home Intelligence's `home-intelligence.part-installed-equipment-facts` (FIX-SVC-008 D-6): the request link (`home.service_request_links`) names which `Property` aggregate is loaded; the equipment check (the part's equipment must be an item of that aggregate) makes that the same as loading by the equipment's own property, so the projection can only refuse a write, never cause one on another property; the facts are written through the FIX-HOME-003 operations (`recordFact`, `identifyEquipment`, `confirmFact`) and `PROPERTY_FACT_CONFIRMED` is published. `ARCH_PROJECTION_IMPORT` is unchanged: no command or domain module imports a projection. A command module that needs such a gate still may not read a projection.

### Wave 1 interactions

| Interaction | Requirements | How it is done |
| --- | --- | --- |
| Account registration | FIX-ID-002, FIX-HO-001, FIX-VS-001 | `RegisterUser` runs in one Customer & Identity transaction. It writes `User`, `AuthIdentityReference`, an audit row and `USER_REGISTERED`. If registration also creates the first household, that happens in the same Identity transaction, which also writes `HOUSEHOLD_CREATED` (`01-customer-identity.md:102,153`). Whether it does is decided in the plan of FIX-ID-002, which implements `RegisterUser` and `CreateHousehold`. The default is a separate `CreateHousehold` call, and FIX-HO-001's flow follows FIX-ID-002's result. The identity provider sits behind the platform authentication port. |
| Risk screening of a new account | none in Wave 1 | **Not in Wave 1** (OD-0011-1, decided by the founder on 2026-11-02; revisited before beta). `RegisterUser` evaluates no policy, Customer & Identity declares no `EvaluatePolicy` port, and Trust & Risk does not consume `USER_REGISTERED`. If screening is chosen when the decision is revisited, one of two shapes applies, in a requirement that runs after FIX-RISK-002: **gating**, an Identity port calls `EvaluatePolicy` (S3) before the Identity write, stores the decision id and refuses on `deny` or `review` with a stable code; or **post-hoc**, Trust & Risk consumes `USER_REGISTERED`, may record an `EligibilityBlock`, and enforces through `ENTITY_SUSPENDED`, which Identity consumes (`SuspendUser`). |
| Policy evaluation | FIX-RISK-002 | The caller's port calls `EvaluatePolicy` with the subject's geography path and a context snapshot (ADR-0010 PE-3). Home Intelligence reads the path from its own data. Customer & Identity gets it from the route, which reads Home's facade, because Home already depends on Identity (S4). Trust & Risk persists the decision, plus an audit row for `deny` and `review` (ADR-0010 PE-22). The Wave 1 sequence declares no business policy and no `EvaluatePolicy` port: the founder decided on 2026-11-02 against registration screening in Wave 1 (OD-0011-1) and against refusing out-of-area property creation (OD-HOME-006-01). FIX-RISK-002 delivers and tests the command; the first later requirement that declares a policy adds its caller's port. |
| Geography for policy authoring | FIX-RISK-005, FIX-RISK-002, FIX-RISK-003, FIX-HOME-006 | The FIX-RISK-005 authoring route reads the scope node's existence and full geography path from Home's geography query (FIX-HOME-006) at command time (P1). It passes the path to `CreatePolicyVersion` as command input, where it is stored (ADR-0010 PE-2), and confirms existence before validation (ADR-0010 PE-15). `ActivatePolicyVersion` and `RetirePolicyVersion` compare stored paths only (ADR-0010 PE-7). Trust & Risk declares no port to Home (S4). If geography moves later, ADR-0010 PE-4 and PE-5 fail closed at evaluation. |
| Property creation (used by FIX-VS-001) | FIX-HOME-002, FIX-HOME-004, FIX-ID-004, FIX-VS-001, FIX-HO-002 | See the sub-decision below. **Route:** `access` is `property.create` on `household:<id>`. **Home Intelligence transaction:** `CreateProperty` writes `Property`, `Address`, an audit row and `PROPERTY_CREATED`, whose payload carries the property id, the household id and the actor. **Customer & Identity transaction:** its `PROPERTY_CREATED` consumer (`01-customer-identity.md:169`) records the household grant (ADR-0012 R14) through `consumeOnce` and publishes `PROPERTY_ACCESS_GRANTED`. |
| Property reads and updates | FIX-HOME-002, FIX-HOME-005, FIX-HO-003 | `access` is the permission on `property:<id>` (S5). Access is never cached or projected. A denied or unknown property answers 404. |
| "My properties" | FIX-HO-003, FIX-VS-001 | API-layer composition (R1): Identity `GetPropertyAccess` returns the property ids, then Home Intelligence returns those properties. |
| Waitlist (FD-01 statement 7) | FIX-HOME-006, FIX-HOME-005, FIX-HO-002, FIX-VS-001 | Home Intelligence owns the waitlist entry and the zone check (founder decision of 2026-11-02, OD-0011-4); FIX-HOME-006 builds both. Keeping the details needs consent (FD-14 `:59`), so joining calls Identity `GetEffectiveConsent` through a Home port, which fails closed. The consent is a fifth FD-14 consent type for the waitlist (purpose: contact me when Fixora serves my area), decided by the founder on 2026-11-02 (OD-0011-3) and seeded by FIX-ID-001. Home's consumers of `CONSENT_WITHDRAWN` and the deletion event (FIX-HOME-005) delete the entry. A waitlisted homeowner may still create a property record (OD-HOME-006-01, decided 2026-11-02). |
| Geography records and the zone check | FIX-HOME-006 | Internal to Home Intelligence (OD-0011-4). Other domains reach geography only through Home's public query, read by a route (S4). |
| Access revocation | FIX-ID-002, FIX-ID-004 | Internal to Customer & Identity. It takes effect on the next request, because no domain caches access (R2). Member removal is not in Wave 1: the founder deferred it on 2026-11-02 to the wave that ships invitations (OD-ID-003-02). |
| Account closure | FIX-ID-002, FIX-ID-003, FIX-ID-004 | `CloseAccount` publishes `USER_CLOSED`. A closed account cannot perform protected mutations (`01-customer-identity.md:93`). Closure does not trigger deletion. When the closing user is a household's last owner and another member remains, the same Customer & Identity transaction promotes that member to owner and publishes the promotion for the member's notice (ADR-0012 R20; OD-0012-1, decided 2026-11-02). |
| Sole-approver check for policy approval | FIX-RISK-005, FIX-ID-005, FIX-RISK-003 | ADR-0010 PE-19 allows a Development self-approval only for a sole `platform_admin` (OD-0010-1, decided 2026-11-02). The FIX-RISK-005 approval route reads from Customer & Identity's facade (FIX-ID-005) whether the approver is the only `ACTIVE` user holding the approve permission and passes it, with the environment, to `ApprovePolicyVersion` as command input (S4). Trust & Risk declares no port to Customer & Identity. |
| Account deletion | FIX-ID-004, FIX-HOME-005, FIX-RISK-002 | `AccountDeletionWorkflow` (`01-customer-identity.md:246`) publishes a new Identity deletion event after the OD-0011-2 delay. FIX-ID-004, which implements the workflow, registers the event's name. Each domain that holds the user's data consumes the event: Identity in FIX-ID-004, Home Intelligence in FIX-HOME-005. For each subject it asks the Trust & Risk hold query through a port; a failed query means "do not delete" (S6). It then deletes or anonymises its own rows in its own transaction, as FD-14 statement 2 requires. A held subject is retried when the hold ends (hold mechanics: FD-14 F-6). |
| Retention expiry | FIX-DATA-007 | Each expiry job deletes from one schema only (T1). A job over domain data that may be held asks the hold query first. FIX-DATA-007 registers only `platform` technical records, none of which can be held, so it asks no hold query; the requirement that first registers a holdable class adds the check. FD-14 sets the durations; this ADR sets none. |
| Technician diagnostic brief | FIX-TECH-006 | A Fulfillment-owned route, composed in the API layer (R1, S4; no port, no cycle): the route proves the live assignment through Fulfillment's own query (`GetAssignment`, `requireOwnTechnician`), then `apps/api/src/composition/technician-brief.ts` calls Diagnosis (`GetTechnicianDiagnosticBrief`, `GetTechnicianBriefMedia`) and Home Intelligence (`GetPropertyContextForTechnician`) as closures over their facades, each on its own connection (P1, P2). Fulfillment imports neither domain. A read failure fails closed (S6). |

### Sub-decision: access to a new property

| Option | Consequences |
| --- | --- |
| **P-a. Asynchronous household grant (chosen)** | Identity stays the only source of access, so the `Authorizer` decides from its own data (ADR-0012 R14, R17). Cost: a window between creation and the grant, and FIX-VS-001 needs the consumer runner. |
| P-b. Synchronous `GrantPropertyAccess` for a pre-allocated id, before `CreateProperty` | No window. But it adds a second synchronous cross-domain command that is half of a business effect, against S3, and a failed creation leaves a dangling grant. |
| P-c. The route reads the property's household from Home and authorizes on `household:<id>` | No window and no consumer. But the `Authorizer` no longer decides property access from its own data, every property request needs a Home lookup first, and access gets two mechanisms. ADR-0012 R14 and R17 would have to change. |

Rules for P-a:

- The consumer never refuses a well-formed event. It grants access to the household named in the payload and does not re-check the actor, who was already authorized at the route.
  - A grant to a closed or deleted household is inert.
  - Account deletion leaves properties without a live household by design (FD-14 statement 2). A property in that state is therefore valid and needs no compensating action.
- The client shows the property from the `CreateProperty` response.
  - If a request for the new property answers 404, the client retries for a bounded time and then shows a pending state.
  - FIX-VS-001 sets the bound, an engineering value taken from measured dispatch latency.

## Consequences

- **A second pool.** The API and the worker each run a request pool and a decision pool. The circular wait that P1 forbids cannot occur, and a saturated pool fails closed instead of hanging.
- **Replays are re-authorized.** Authorization runs before `runIdempotent`, so a replay is refused once access has been revoked.
- **Orphan policy decisions.** A decision can exist for an action that rolled back. Decision queries present evaluations, not completed actions, and the caller stores the decision id.
- **Extraction.** Composition-root adapters become remote clients. Domain code, transaction scope and event flow do not change.
- **New dependency edges.** These are inputs to the owner-approved Wave 1 sequence, because catalog edges are owner-reserved.
  - FIX-ID-004 depends on FIX-HOME-004, which registers `PROPERTY_CREATED` v1 with the household id.
  - FIX-HOME-005, FIX-RISK-005 and FIX-HO-001 depend on FIX-ID-005, which delivers the `Authorizer` (ADR-0012); FIX-HO-002, FIX-HO-003 and FIX-VS-001 depend on it through FIX-HO-001. FIX-HOME-002 does not: that edge would close a cycle (FIX-ID-005 needs FIX-ID-004, which needs FIX-HOME-004, which needs FIX-HOME-002). FIX-HOME-002 is tested with the fake authorizer, and FIX-HOME-005 runs its matrix against the real one.
  - No Wave 1 requirement calls `EvaluatePolicy` (OD-0011-1 and OD-HOME-006-01, decided 2026-11-02); a later caller depends on FIX-RISK-002. Every caller of the hold query (FIX-ID-004, FIX-HOME-005) depends on FIX-RISK-002, which delivers it. FIX-DATA-007 has no hold dependency (see "Retention expiry").
  - The waitlist (FIX-HOME-006) depends on FIX-ID-002 for `GetEffectiveConsent`.
  - FIX-ID-004 builds the consumer runner, which the worker lacks (`apps/worker/README.md`, "What is deliberately not here"; readiness proof PR #145 delivered only a test-only queue harness). The FIX-VS-001 end-to-end test and the Home Intelligence deletion consumers (FIX-HOME-005) depend on it.
  - Owners of the Verification checks:
    - FIX-ID-002, the first authenticated domain route and the first facade: the S5 `access` declaration and its route test, `ARCH_DOMAIN_CROSS_IMPORT` (S2), the T1 transaction helper and the T2 facade check.
    - FIX-HOME-006, the first port (Home Intelligence's consent port): P1 to P3, the manifest `ports` key and its validator with the `kind: command` allowlist (S3), `ARCH_DOMAIN_CYCLE` extended over the declared port graph with the check that `trust-risk` declares no ports (S4), the port contract test pattern with a decision pool of one connection, and the P1 pool-saturation integration test.
    - The R2 projection test: the first requirement that adds a module under `src/infrastructure/projections/`. No Wave 1 requirement adds one.
- **Changes to Wave 1 requirements.**
  - FIX-ID-002, FIX-HOME-002, FIX-HOME-006 and FIX-RISK-002 publish facades. Ports are declared by the requirement that first calls through them: Home Intelligence's consent port in FIX-HOME-006 and its hold-query port in FIX-HOME-005; Customer & Identity's hold-query port in FIX-ID-004. No Wave 1 requirement declares an `EvaluatePolicy` port (OD-0011-1 and OD-HOME-006-01, decided 2026-11-02). Trust & Risk declares none (S4).
  - FIX-RISK-002 implements `EvaluatePolicy` under S3 and the hold query, and its lifecycle commands take the geography inputs described above. FIX-RISK-005 adds the authoring routes that read them from FIX-HOME-006's query.
  - FIX-ID-004 consumes `PROPERTY_CREATED` under P-a, and FIX-HOME-004 registers `PROPERTY_CREATED` v1.
  - FIX-ID-005, FIX-HOME-005 and FIX-RISK-005 add the remaining tests listed under Verification.
- **ADR-0010 is aligned with this ADR in the same PR.** Its PE-3 takes the subject path from the caller, or from the route under S4. Its PE-2 and PE-15 take the scope's path and existence as command input that the route reads, its PE-7 compares stored paths only, and it declares no Trust & Risk port. Its PE-22 commits `EvaluatePolicy` under S3. A later change to either ADR on these points revisits the other.
- **Documents that need amendment.** They are named here and not edited by this ADR.
  - `docs/04-domains/01-customer-identity.md`: §7 handler pipeline (`:118-130`) and §8 (`:143`), where S5 satisfies the authorization step; §10, which adds `ENTITY_SUSPENDED` only if post-hoc screening is chosen when OD-0011-1 is revisited before beta; §11 (`:178`).
  - `docs/04-domains/02-home-intelligence.md`: §7 (`:120-130`); §8 (`:146`); §10, which adds `CONSENT_WITHDRAWN` and the deletion event; §11 (`:181`), which adds the ports to Trust & Risk and Customer & Identity.
  - `docs/04-domains/08-trust-risk.md`: §7 (`:116-126`); §8 (`:140`); §10, which adds `USER_REGISTERED` only if post-hoc screening is chosen when OD-0011-1 is revisited before beta; §11 (`:174-175`), which states that Trust & Risk has no ports and receives facts in the snapshot or as route input.
  - `docs/06-build/repository-workspace-specification.md:169`, tightened to "consumer-owned port only".
  - The doc comments at `apps/api/src/http/router.ts:73-75,124-126,133-135` and `platform/idempotency/src/http.ts:147`, which must name S3's provider write as the sanctioned exception.
  - `platform/database/src/config.ts:54-55` (P3). If the settings become environment variables, Initial Deployment Specification section 30 too.
  - The `sync_dependencies` in the three domain manifests, `domains/README.md:106-125` and `tests/architecture/README.md:120-125`.
  - The progress report. The open cycle finding (`:277,550`) closes for Customer & Identity / Trust & Risk, and Z-8 (`:296,609`) closes with S5. The Service Execution pairs stay open for their waves.
  - `docs/05-platform/canonical-event-catalog.md` and the event registry, which gain the new deletion event.
- **Data Architecture.** T1 tightens `data-architecture.md:183` from "normally" to "always". A tightening is permitted.

## Open founder decisions

- **OD-0011-1: Is account registration gated by risk screening?** **Decided 2026-11-02 by the founder** (founder decision round of 2026-11-02, recorded in PR #146): no risk screening at sign-up in Wave 1; the founder revisits it before beta.
  - The question was a synchronous screen that blocks registration or a post-hoc screen that may later suspend the account.
  - In Wave 1 there is no screening policy and no `EvaluatePolicy` port for registration, `RegisterUser` invokes no policy, and Trust & Risk does not consume `USER_REGISTERED`.
  - The screening criteria and thresholds, if screening is chosen later, are founder and legal decisions under Constitution sections 13.6 and 33.
- **OD-0011-2: How long after a deletion request, or after closure, does deletion happen?**
  - FD-14 statement 2 sets what is deleted, not when. Retention durations are founder decisions (Constitution `:557`).
  - The decision also settles whether `CloseAccount` counts as a deletion request.
  - Until it is decided, the delay is a governed placeholder and the workflow deletes nothing.
- **OD-0011-3: Which consent covers keeping waitlist details?** **Decided 2026-11-02 by the founder** (founder decision round of 2026-11-02, recorded in PR #146): a new, fifth FD-14 consent type for the waitlist, whose purpose is "contact me when Fixora serves my area". It amends FD-14 statement 1, which listed four (a dated amendment note is added to the FD-14 record). The consent wording is for counsel (FD-14 F-1). Once FIX-ID-001 seeds the type, joining the waitlist works; it no longer fails closed for lack of a type, and still fails closed when the user has not granted the consent or the consent query fails.
- **OD-0011-4: Which domain owns the Wave 1 zone check?** **Decided 2026-11-02 by the founder** (Wave 1 sequence decisions, recorded in PR #146): Home Intelligence owns the Wave 1 geography, including the ZIP-list zones and the zone check, in FIX-HOME-006.
  - FD-01 `:43` places the ZIP-list `ServiceZone` in Marketplace & Supply, which is Wave 3. Home Intelligence's ZIP list is the service region's coverage for homeowner serviceability, and Marketplace & Supply keeps the name `ServiceZone` for its own zones.
  - No cross-domain call is needed, and no Marketplace & Supply work moves into Wave 1.

## Verification

- **`ARCH_DOMAIN_CROSS_IMPORT` (S2).** No file in `domains/*/src` imports another `@fixora/domain-*` package. `REPO_DOMAIN_DEPENDENCY` stays.
- **Declared ports (S3, S4).**
  - A new manifest key, `ports`, lists `{ port, provider, operation, kind }`.
  - The validator checks that the provider is in `APPROVED_DOMAINS` and that the operation is in the provider's `operations`.
  - `kind: command` may appear only on an allowlist that cites this ADR. The Wave 1 allowlist holds `trust-risk` `EvaluatePolicy`.
  - `trust-risk` declares no ports, and `ARCH_DOMAIN_CYCLE` covers the port graph.
- **No `Transaction` in facades (T2).** The suite fails if `src/contracts/public.ts`, or any module it re-exports, imports `Transaction` from `@fixora/platform-database`.
- **One domain per transaction (T1).** A helper in `@fixora/platform-database/testing` records the schemas that a transaction writes. Every command and consumer integration test asserts at most one domain schema plus `platform`.
- **Projections (R2).** An architecture test fails if a module under `src/infrastructure/projections/` is imported from `src/application/commands/` or `src/domain/`. Use of a projection by a query that a port calls is checked in review only.
- **Route access (S5).** `defineRoute` throws for an authenticated route without `access`. A route test shows that a denied request answers 403 or 404 and the handler never runs.
- **Pools (P1, P2).**
  - An integration test sends more concurrent mutating requests than the request pool holds, and each request makes a port call. Each request completes or fails with the retryable code, and none outlives the deadline plus the acquire bound.
  - Every port contract test runs with a decision pool of one connection, so a nested call times out.
- **Port contract tests.** One suite per port runs against both the consumer's fake and the real adapter with PostgreSQL.
- **Behaviour tests** (Constitution section 29):
  - A port failure writes nothing (S6).
  - A retried request is denied when its first attempt rolled back and an `EligibilityBlock` was created in between (S3), in the first requirement that declares a gating policy (none in Wave 1; OD-0011-1).
  - A duplicate `PROPERTY_CREATED` grants access once, and a grant to a closed household gives no access (P-a).
  - `USER_CLOSED` deletes nothing. A deletion event deletes nothing while a hold is active or while the hold query fails.
  - Joining the waitlist writes nothing when the consent query fails, and `CONSENT_WITHDRAWN` removes the entry.

## Amendment 2026-11-28: the record of a refusal (FIX-SVC-007)

*Amendment, 2026-11-28 (FIX-SVC-007).* **S3 exception: the record of a refusal.** Besides the provider write of S3, an owning domain may commit exactly one record of a refusal of its own command outside the request transaction, when all of the following hold:

- The record is append only and holds identifiers, closed codes and instants only: no personal detail, no free text, no object key.
- It is written by the owning domain, in its own schema only (T1), in a transaction of its own on the **decision pool** (P1), after the command refused and before the refusal is answered. It is never written in the request transaction, which rolls back.
- It is idempotent per attempt: its id is derived from the actor, the subject and the attempt key, which is the HTTP idempotency key when the route has one (a retry of the same request records once) or the command's operation id otherwise. The key is never stored. Unlike the provider command of S3, the attempt here is the client's request, because the record describes that request's refusal; it decides nothing.
- It never changes the answer: the refusal is rethrown unchanged, and a record that cannot be written (no database composed, a pool timeout, a failed statement) is logged at error level for a person and the same refusal is answered. A refusal still refuses.
- It holds no foreign key into the subject's table. It must commit whatever the request transaction holds and whatever happens to that transaction afterwards, and must never block or be blocked by the request.
- Its retention class is registered (deferred until a period is named), and its staff read is a declared, audited query.

The first and only use is Service Execution's `service.refused_completions` (FIX-SVC-007 plan D-4 to D-7): a `CompleteWork` refused with `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED`. Any further use needs its own dated note here.

## Amendment 2026-12-01: the manual-action execution (FIX-OPS-002 Part 2)

*Amendment, 2026-12-01 (FIX-OPS-002 Part 2; OD-W8-17 A, adopted by the lead in founder round 23; recorded by engineering).* **S3 exception: the manual-action execution.** Besides `EvaluatePolicy`, Operations may declare a `kind: command` port to an owning domain's existing staff command, one port per declared manual-action kind (Operations specification invariant 2: "Manual actions invoke owning-domain operations"), when all of the following hold:

- The port is declared in `domains/operations/manifest.yaml` and the pair (provider, operation) is on the validator's allowlist **for the consumer `operations` only** (`PORT_COMMAND_ALLOWLIST` in `scripts/validate-workspace.mjs`); no other domain may declare it. The first three: Marketplace Fulfillment `TakeOverServiceRequest`, Service Execution `ConfirmRejectionPath` and `CloseWorkOrderAfterAssignmentEnded`.
- The call is never made inside an Operations transaction. The execute command saves the action `AUTHORIZED -> EXECUTING` with a fresh `execution_operation_id` and commits; the call runs afterwards (the route's after-commit step), holding no connection (P1), and its answer is recorded in a transaction of its own. Two executions cannot both call: the second meets `EXECUTING` or a stale version.
- Unlike S3's provider command, the call IS half of a business effect (the owning domain's command), so it is not idempotent per attempt but **per action**: the owning command takes the stored `execution_operation_id` as its operation id and answers a repeat of the same id without a second effect. The id is never derived from the HTTP idempotency key; an HTTP replay answers the stored claim and calls nothing.
- The owning command runs in its own domain's transaction (T1), through its own application, with its own rules and audit; the executor is its actor. The route also authorises the owning route's permission for the executor, so Operations never lets a person run a command they could not run on its owning route.
- S6 is read strictly: only an exact answer of the owning domain moves the action out of `EXECUTING` (`APPLIED` to `SUCCEEDED`; a refusal with a stable client error, raised before anything committed, to `REJECTED`). A timeout, a rejection of unknown effect or a malformed answer leaves it `EXECUTING` and is logged for a person (Operations specification section 17: "Provider/network ambiguity never becomes assumed success"). Reconciliation of such an action is G-OPS-003-3. Added 2027-01-01 (G-COM-005-62): a third exact answer is `FAILED`, when the last of the adapter's tries with the same key ended because a lock was not free in time; the database rolled every one of them back, so nothing was committed.
- The port graph stays acyclic (S4): no domain declares a port to Operations, and neither Marketplace Fulfillment nor Service Execution reaches Operations by a port.

Any further kind needs its own manifest entry and allowlist line, in the pull request that declares it.

## Amendment 2026-12-02: the forwarded opt-out (FIX-ENG-007 Part B)

*Amendment, 2026-12-02 (FIX-ENG-007 Part B; plan decision D-11, hand-off H-4; recorded by engineering under the owner's standing delegation, for the owner's review with the pull request that declares it).* **S3 exception: the forwarded opt-out.** Besides `EvaluatePolicy` and the manual-action execution, Engagement may declare one `kind: command` port to Customer & Identity's `RecordMarketingOptOut`, when all of the following hold:

- The port is declared in `domains/engagement/manifest.yaml` (`MarketingOptOut`) and the pair (provider, operation) is on the validator's allowlist **for the consumer `engagement` only** (`PORT_COMMAND_ALLOWLIST` in `scripts/validate-workspace.mjs`); no other domain may declare it.
- The call is never made by a request and never inside an Engagement transaction. The unsubscribe link commits Engagement's own half first, in one transaction: the `MARKETING` suppressions, which alone stop every later promotional notice at once, and the opt-out request row. The job `engagement.marketing-opt-out-forward` makes the call afterwards, holding no connection (P1), and records the answer in a transaction of its own.
- The call is half of a business effect (the person's `marketing` preference, owned by Customer & Identity), so it is idempotent **per opt-out request**, not per attempt: its operation id is derived from the request row, and the owning command switches off only the preferences last changed at or before the instant the link was used. A repeat, and a call that arrives after the person switched marketing on again, change nothing.
- The owning command runs in Customer & Identity's own transaction (T1), through its own application, with its own audit row and its own `COMMUNICATION_PREFERENCE_CHANGED` events. It accepts only the registered system actor `engagement.marketing-opt-out-forward`; no route reaches it.
- S6 is read strictly: only a resolved answer marks the request forwarded. A rejection, a timeout or an unknown outcome leaves it unforwarded; the next run calls again under the same operation id, and a request still unforwarded after the engineering stale age is recorded once for a person (`engagement.marketing-opt-out.stale`). The opt-out is never assumed applied in Customer & Identity, and it is already in force in Engagement.
- The port graph stays acyclic (S4): Customer & Identity declares no port on Engagement.

**Why not an event.** Customer & Identity consuming `SUPPRESSION_CREATED` was rejected by the plan (the event names no person and must not). A new event naming the person would work and needs no S3 exception; the port was chosen because the plan was approved with it, the call needs an answer Engagement can record and surface when it stays unanswered, and the opt-out evidence then lives in one row. Replacing the port by an event later removes this exception without changing either domain's data.

Any further command needs its own manifest entry, allowlist line and amendment, in the pull request that declares it.
