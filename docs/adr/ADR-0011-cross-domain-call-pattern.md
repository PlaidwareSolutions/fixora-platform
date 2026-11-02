# ADR-0011: Cross-domain call pattern

**Status:** Proposed (2026-11-02; awaiting the founder's acceptance on PR #147)

## Context

Wave 1 is the first time domain code calls another domain. The sources agree on the boundary but leave the call mechanism, the transaction boundary and the wiring open.

- **The boundary is settled.** Only the owning domain writes its persistence. Cross-domain interaction goes through "an approved public application interface, API, or canonical event" (`docs/00-governance/architecture-constitution.md:34,37`). State changes go through owning-domain operations (`:80`), critical state and its event go through the transactional outbox (`:94`), and consumers are idempotent (`:96`). Cross-domain reads use a domain interface, a query facade or a read projection, propagation prefers events, and "Circular dependencies are prohibited" (`docs/02-architecture/initial-deployment-specification.md:575-580`; Constitution `:501`; `docs/06-build/repository-workspace-specification.md:169,297`).
- **The transaction boundary is "normally" one domain.** "Transactions normally remain within one domain plus `platform.outbox_events` and approved audit/idempotency rows" (`docs/05-platform/data-architecture.md:183`), with a "public interface to Domain B when synchronous truth is required" (`:60`, `:176`). "Cross-domain distributed transactions SHOULD be avoided", and modules must be "extractable without redefining domain ownership" (`docs/02-architecture/day4-target-architecture.md:811,1147-1149,2860`). Every domain specification says "Keep aggregate transactions inside this domain" (for example `docs/04-domains/01-customer-identity.md:63`).
- **The domain specifications form a cycle.**
  - Customer & Identity depends synchronously on Trust & Risk "for policy-sensitive access decisions" (`01-customer-identity.md:178`).
  - Trust & Risk depends on "Identity for actor/permissions" and on the "Relevant owning domain for contextual facts" (`docs/04-domains/08-trust-risk.md:174-175`).
  - Home Intelligence depends on "Customer & Identity for property access" (`docs/04-domains/02-home-intelligence.md:181`).
  - The Customer & Identity / Trust & Risk cycle is recorded as open by FIX-REPO-004 and FIX-REPO-005 (`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md:277,550`; `domains/README.md:106-125`).
  - ADR-0010, in the same PR, adds reads of Home Intelligence geography by Trust & Risk (ADR-0010 R-7, R-15).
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
| Customer & Identity | Trust & Risk | `EvaluatePolicy`, the hold query |
| Home Intelligence | Trust & Risk | `EvaluatePolicy`, the hold query |
| Home Intelligence | Customer & Identity | `GetEffectiveConsent` |
| Trust & Risk | none | none |

A new edge that would close a cycle uses route composition instead (S4).

### Wave 1 interactions

| Interaction | Requirements | How it is done |
| --- | --- | --- |
| Account registration | FIX-ID-002, FIX-HO-001, FIX-VS-001 | `RegisterUser` runs in one Customer & Identity transaction. It writes `User`, `AuthIdentityReference`, an audit row and `USER_REGISTERED`. If FIX-HO-001 creates a household at registration, that happens in the same Identity transaction, which also writes `HOUSEHOLD_CREATED` (`01-customer-identity.md:102,153`). Whether it does is FIX-HO-001's flow decision. The identity provider sits behind the platform authentication port. |
| Risk screening of a new account | FIX-ID-002, FIX-RISK-002, FIX-RISK-004 | **Gating screening:** the Identity port calls `EvaluatePolicy` (S3) before the Identity write and stores the decision id. A `deny` or `review` outcome blocks registration with a stable code. **Post-hoc screening:** Trust & Risk consumes `USER_REGISTERED` and may record an `EligibilityBlock`. Enforcement returns through `ENTITY_SUSPENDED`, which Identity consumes (`SuspendUser`). Which of the two applies is OD-0011-1. |
| Policy evaluation | FIX-ID-005, FIX-HOME-005, FIX-RISK-002 | The caller's port calls `EvaluatePolicy` with a context snapshot that includes the subject's geography path (ADR-0010 R-3). Home Intelligence reads the path from its own data. Customer & Identity gets it from the route, which reads Home's facade, because Home already depends on Identity (S4). Trust & Risk persists the decision, plus an audit row for `deny` and `review` (ADR-0010 R-22). |
| Geography for policy authoring | FIX-RISK-002, FIX-RISK-003, FIX-HOME-002 | `ValidatePolicyVersion`, `ActivatePolicyVersion` and `RetirePolicyVersion` need the scope nodes' existence and ancestry (ADR-0010 R-7, R-15). The operator route reads them from Home's geography facade at command time (P1) and passes them as command input. Trust & Risk declares no port to Home (S4). ADR-0010 R-5 still fails closed at evaluation. |
| Property creation (used by FIX-VS-001) | FIX-HOME-002, FIX-HOME-004, FIX-ID-004, FIX-VS-001, FIX-HO-002 | See the sub-decision below. **Route:** `access` is `property.create` on `household:<id>`. **Home Intelligence transaction:** `CreateProperty` writes `Property`, `Address`, an audit row and `PROPERTY_CREATED`, whose payload carries the property id, the household id and the actor. **Customer & Identity transaction:** its `PROPERTY_CREATED` consumer (`01-customer-identity.md:169`) records the household grant (ADR-0012 R14) through `consumeOnce` and publishes `PROPERTY_ACCESS_GRANTED`. |
| Property reads and updates | FIX-HOME-002, FIX-HOME-005, FIX-HO-003 | `access` is the permission on `property:<id>` (S5). Access is never cached or projected. A denied or unknown property answers 404. |
| "My properties" | FIX-HO-003, FIX-VS-001 | API-layer composition (R1): Identity `GetPropertyAccess` returns the property ids, then Home Intelligence returns those properties. |
| Waitlist (FD-01 statement 7) | FIX-HOME-002, FIX-HO-002, FIX-VS-001 | This row assumes Home Intelligence owns the waitlist entry (brief item A4); the Wave 1 sequence decides ownership. Keeping the details needs consent (FD-14 `:59`), so joining calls Identity `GetEffectiveConsent` through a port, which fails closed. Home consumes `CONSENT_WITHDRAWN` and the deletion event, and deletes the entry. The consent type is OD-0011-3; the owner of the zone check is OD-0011-4. |
| Geography records | FIX-HOME-001 to FIX-HOME-006 | Internal to Home Intelligence. |
| Access revocation and member removal | FIX-ID-002, FIX-ID-004 | Internal to Customer & Identity. It takes effect on the next request, because no domain caches access (R2). |
| Account closure | FIX-ID-002, FIX-ID-003 | `CloseAccount` publishes `USER_CLOSED`. A closed account cannot perform protected mutations (`01-customer-identity.md:93`). Closure does not trigger deletion. |
| Account deletion | FIX-ID-002, FIX-ID-004, FIX-HOME-004, FIX-RISK | `AccountDeletionWorkflow` (`01-customer-identity.md:246`) publishes a new Identity deletion event after the OD-0011-2 delay. The requirement that implements the workflow registers the event's name. Each domain that holds the user's data (Identity and Home Intelligence) consumes the event. For each subject it asks the Trust & Risk hold query through a port; a failed query means "do not delete" (S6). It then deletes or anonymises its own rows in its own transaction, as FD-14 statement 2 requires. A held subject is retried when the hold ends (hold mechanics: FD-14 F-6). |
| Retention expiry | FIX-DATA-007 | Each expiry job deletes from one schema only (T1). A job over domain data that may be held asks the hold query first. FD-14 sets the durations; this ADR sets none. |

### Sub-decision: access to a new property

| Option | Consequences |
| --- | --- |
| **P-a. Asynchronous household grant (chosen)** | Identity stays the only source of access, so the `Authorizer` decides from its own data (ADR-0012 R14, R17). Cost: a window between creation and the grant, and FIX-VS-001 needs the consume runner. |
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
  - FIX-HOME-002, FIX-HOME-005, FIX-VS-001, FIX-HO-002 and FIX-HO-003 depend on FIX-ID-005, which delivers the `Authorizer` (ADR-0012).
  - Every caller of `EvaluatePolicy` depends on FIX-RISK-002. Every caller of the hold query, and FIX-DATA-007, depends on the FIX-RISK requirement that delivers holds.
  - The waitlist depends on FIX-ID-002 for `GetEffectiveConsent`.
  - FIX-ID-004, the FIX-VS-001 end-to-end test and the deletion consumers depend on the consume runner (brief section 1, hop 4b; item A10).
  - The first authenticated domain route, expected in FIX-ID-002, builds the S5 `access` declaration. The first port, in FIX-RISK-002 or FIX-HOME-002, builds P1 to P3 and the port checks.
- **Changes to Wave 1 requirements.**
  - FIX-ID-002, FIX-HOME-002 and FIX-RISK-002 publish facades and declare their ports.
  - FIX-RISK-002 implements `EvaluatePolicy` under S3 and takes the geography inputs described above.
  - FIX-ID-004 consumes `PROPERTY_CREATED` under P-a, and FIX-HOME-004 registers `PROPERTY_CREATED` v1.
  - FIX-ID-005, FIX-HOME-005 and FIX-RISK-005 add the tests listed under Verification.
- **ADR-0010 must be aligned in this PR before either ADR is accepted.**
  - R-3 (`:83`) and its Consequences (`:196`): the path comes from the caller, or from the route under S4.
  - R-7 (`:101`) and R-15 (`:134-136`): ancestry and existence arrive as command input that the route reads.
  - R-22 (`:173`): replace "before the caller opens its own transaction, as with `authorize`" with the S3 wording.
- **Documents that need amendment.** They are named here and not edited by this ADR.
  - `docs/04-domains/01-customer-identity.md`: §7 handler pipeline (`:118-130`) and §8 (`:143`), where S5 satisfies the authorization step; §10, which adds `ENTITY_SUSPENDED` if post-hoc screening is chosen; §11 (`:178`).
  - `docs/04-domains/02-home-intelligence.md`: §7 (`:120-130`); §8 (`:146`); §10, which adds `CONSENT_WITHDRAWN` and the deletion event; §11 (`:181`), which adds the ports to Trust & Risk and Customer & Identity.
  - `docs/04-domains/08-trust-risk.md`: §7 (`:116-126`); §8 (`:140`); §10, which adds `USER_REGISTERED` if post-hoc screening is chosen; §11 (`:174-175`), which states that Trust & Risk has no ports and receives facts in the snapshot or as route input.
  - `docs/06-build/repository-workspace-specification.md:169`, tightened to "consumer-owned port only".
  - The doc comments at `apps/api/src/http/router.ts:73-75,124-126,133-135` and `platform/idempotency/src/http.ts:147`, which must name S3's provider write as the sanctioned exception.
  - `platform/database/src/config.ts:54-55` (P3). If the settings become environment variables, Initial Deployment Specification section 30 too.
  - The `sync_dependencies` in the three domain manifests, `domains/README.md:106-125` and `tests/architecture/README.md:120-125`.
  - The progress report. The open cycle finding (`:277,550`) closes for Customer & Identity / Trust & Risk, and Z-8 (`:296,609`) closes with S5. The Service Execution pairs stay open for their waves.
  - `docs/05-platform/canonical-event-catalog.md` and the event registry, which gain the new deletion event.
- **Data Architecture.** T1 tightens `data-architecture.md:183` from "normally" to "always". A tightening is permitted.

## Open founder decisions

- **OD-0011-1: Is account registration gated by risk screening?**
  - The choice is between a synchronous screen that blocks registration and a post-hoc screen that may later suspend the account.
  - The screening criteria and thresholds are founder and legal decisions under Constitution sections 13.6 and 33.
  - Until the founder decides, `RegisterUser` invokes no screening policy, and Trust & Risk does not consume `USER_REGISTERED`.
- **OD-0011-2: How long after a deletion request, or after closure, does deletion happen?**
  - FD-14 statement 2 sets what is deleted, not when. Retention durations are founder decisions (Constitution `:557`).
  - The decision also settles whether `CloseAccount` counts as a deletion request.
  - Until it is decided, the delay is a governed placeholder and the workflow deletes nothing.
- **OD-0011-3: Which consent covers keeping waitlist details?** FD-14 `:59` requires a consent, but statement 1 lists only four consent types. Until this is decided, joining the waitlist fails closed.
- **OD-0011-4: Which domain owns the Wave 1 zone check?** This is a sequence decision for the owner.
  - FD-01 `:43` places the ZIP-list `ServiceZone` in Marketplace & Supply, which is Wave 3. Home Intelligence owns `ServiceRegion`.
  - If Home Intelligence owns the check in Wave 1, no cross-domain call is needed.
  - If Marketplace & Supply owns it, the check is a query port from Home to Marketplace & Supply, and that Marketplace & Supply work moves into Wave 1.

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
  - A retried request is denied when its first attempt rolled back and an `EligibilityBlock` was created in between (S3).
  - A duplicate `PROPERTY_CREATED` grants access once, and a grant to a closed household gives no access (P-a).
  - `USER_CLOSED` deletes nothing. A deletion event deletes nothing while a hold is active or while the hold query fails.
  - Joining the waitlist writes nothing when the consent query fails, and `CONSENT_WITHDRAWN` removes the entry.
