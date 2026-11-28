# FIXORA
# Wave 10 Outline: Ecosystem

**Status:** Drafted 2026-11-27. **Approved by the owner in founder round 24 (2026-11-27)** (OD-W10-01 A, OD-W10-02 A, OD-W10-03 A, OD-W10-04 A with OD-W10-05 A; the rest adopted by the lead; `docs/01-business/founder-decisions/founder-round-24.md`). Corrections W10-C1 to W10-C9 are approved; W10-C5 does not apply (OD-W10-05 A), so FIX-HOME-010 is not added. This file is not a plan.
**Source of the wave:** Master Requirements Catalog (`docs/06-build/master-requirements-catalog.yaml`, 6 rows with `wave: 10`, lines 1210 to 1254 and 1354 to 1362); revised roadmap section 17 ("Phase K - Ecosystem & Property Intelligence Expansion", `docs/02-architecture/revised-roadmap.md:1088`); Day-4 target architecture sections 4.4 (Partners), 7.12 (Ecosystem Platform), 15.3 (Partner APIs), 33 (Ecosystem Architecture) and 52 (Evolution Stage 4); Ecosystem Platform Domain Specification (`docs/04-domains/13-ecosystem.md`); Management Console Specification (`docs/03-apps/management-app-specification.md`) sections 1, 5, 7 (journey 5), 8, 13, 17; Initial Deployment Specification sections 5.5, 26 and the `ecosystem` table list; API and Contract Specification sections 18, 22, 23 and 32; Canonical Event Catalog section 23; Data Architecture sections 8 and 9; Architecture Constitution sections 14, 23 and 33; ADR-0011, ADR-0012, ADR-0015, ADR-0017, ADR-0019; FD-14.
**Rule:** nothing here invents a founder, legal or commercial value, chooses a vendor or partner, or approves a sequence. Open decisions are `OD-W10-nn` in `founder-decisions-needed.md`. Where a source is silent this file says "the plan decides". Wave 8 is planned in PR #447 (branch `docs/wave-8-opening`), approved by the owner in founder round 23 (2026-11-27) and not yet merged to `main`: Wave 8 = 34 rows, including the new FIX-SEC-005 (the staff backend-for-frontend that lifts rule R-1), with FIX-MGMT-010 and 011 moved to Wave 9. Where this outline needs a Wave 8 fact it cites that package; Wave 9 is not planned (no `docs/execution/wave-9/` exists), so a Wave 9 fact cites the catalog row and says "not yet planned".

## 1. What Wave 10 is for

The catalog names the wave "Ecosystem" and the progress report describes it as "Partner integrations, external identifiers, catalogues" (`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md:257`). The Build System Reference calls it "Ecosystem + advanced capabilities" (`docs/00-governance/claude-build-system-reference.md:384`). In the domain specification's words, Ecosystem owns "partners, integrations, credentials references, external identifiers, webhook endpoints/deliveries, entitlements and normalized catalog references" (`13-ecosystem.md` section 1).

Concretely, Wave 10 makes Fixora able to connect to an outside system safely, before any real partner exists:

1. **The Ecosystem domain** (FIX-ECO-001 to 005): the `ecosystem` tables, the `Integration` and `WebhookDelivery` state machines (section 5), the six invariants (section 6), the ten commands and six queries (sections 7 and 8), the eight events (section 9) and the five jobs (section 16).
2. **The connection mechanics** (FIX-ECO-006, W10-C3, approved in founder round 24 (2026-11-27)): the integration port, a scripted fake partner every test runs against, the inbound `/webhooks/integrations/<partner>` route and the signed outbound delivery transport. The adapter convention requires the port to live in a platform capability, "never in a business domain" (`platform/adapters/README.md:20-24`).
3. **The administration screen** (FIX-MGMT-009, moved here from Wave 9 by W10-C4, approved in founder round 24 (2026-11-27)) and **the slice** (FIX-VS-012): a staff member configures, tests, activates, watches and disables an integration in the Management Console, and a forced partner outage leaves the core homeowner journey untouched.

The roadmap's exit gate for Phase K is a single sentence: "Partner integration failure cannot normally prevent core Fixora service fulfillment" (`revised-roadmap.md`, section 17, "Exit gate"). The rest of Phase K's capability list (builder templates, manufacturer catalogs, parts compatibility, supply-house, HOA and property-manager integrations, warranty integrations) has no Wave 10 row; section 3 (G-11) and correction W10-C6 explain why it is not Wave 10 evidence.

**Why the wave is mostly foundation.** The business plan places partnerships after the local operation is proven: "Day 201-300 - earn the right to scale ... pursue HOA/builder/supply-house partnerships" (`docs/01-business/master-business-plan.md`, section 14.5, lines 1046 to 1051), and the B2B ecosystem is "future ... supported by proven local operations" (`master-business-plan.md:137-139`). The manufacturer ecosystem is "subject to licensing and data-use agreements" (`docs/01-business/holistic-business-capabilities.md`, capability 30, lines 552 to 560). No partner, agreement or data licence exists in any record on `main`. Whether Wave 10 connects to a real partner at all was OD-W10-03; the owner answered A in founder round 24 (2026-11-27): a scripted test partner only, no agreement, no spend, no counsel.

Domains built: Ecosystem Platform. Platform capability built (FIX-ECO-006): an integrations port package beside `platform/payments`. Client built: Management Console, partner screens only. Domains used through ports and public interfaces, already built: Customer & Identity (staff authorization, ADR-0012), Trust & Risk policy (ADR-0010), the platform packages (outbox, dedupe, webhooks, retention, audit). Domains this wave does not change: every other domain. Home Intelligence receives no partner facts: OD-W10-05 was answered A in founder round 24 (2026-11-27), so the conditional row FIX-HOME-010 (W10-C5) is not added.

## 2. The 6 catalog rows

Count check: the catalog holds 242 rows (`grep -c "^- id:"` on the YAML), 6 with `wave: 10`: FIX-ECO-001 to 005 (5) and FIX-VS-012 (1). The progress report's Wave 10 total (6) agrees (`COFOUNDER_DEVELOPMENT_PROGRESS.md:182`).

"Catalog deps" is the catalog's column. "Real dependencies" come from the specifications and the code on `main`. Every named predecessor is DONE on `main` unless marked "Wave 8, PR #447" (planned and approved in round 23, not yet merged), "Wave 9, not yet planned", or "proposed" (a new row of section 8). Full corrections are in section 8.

### 2.1 What exists on `main` today (the starting point)

- **Ecosystem domain:** a skeleton only. `domains/ecosystem/README.md` ("Skeleton created by FIX-REPO-004 ... both contract entry points are intentionally empty"); `src/contracts/public.ts` and `src/contracts/events.ts` export nothing; `src/domain/`, `src/application/`, `src/infrastructure/` hold only `.gitkeep`. `domains/ecosystem/manifest.yaml` transcribes the specification, with `consumes: []` and the verbatim `consumes_statement: Selected canonical events exposed to entitled partners.`
- **Schema:** `ecosystem` is created by `platform/database/migrations/0001_approved-schema-baseline.sql:23` and holds no table: no migration up to `0067_payment-provider-calls.sql` names an `ecosystem.` table (search of `platform/database/migrations/`).
- **Events:** all eight Ecosystem events are registered with `"status": "pending"` in `contracts/events/registry.json` (lines 1846 to 1905).
- **Webhooks:** `platform/webhooks/src/verifier.ts:11-16` already lists the `integrations` namespace beside `payments`, `identity` and `messaging`. The only composed webhook route is the payments ingress, which with no provider composed refuses every delivery before any statement (`apps/api/src/routes/payments-webhook.ts:37-52`). FIX-API-005's plan keeps only a technical receipt marker in the platform and "leaves every business record of a provider event to its owning domain"; it names `RecordInboundWebhook` as Ecosystem's (`docs/implementation/FIX-API-005-plan.md:22`).
- **Adapters:** `@fixora/platform-adapters` holds the convention and a deterministic stand-in only; "the port lives in the platform capability that owns the integration (payments, notifications, storage, AI, maps), never in a business domain" (`platform/adapters/README.md:20-24`). `platform/payments` (FIX-COM-006, in progress) is the precedent of such a capability package.
- **Outbound HTTP:** the one outbound call on `main` is the AI worker's provider adapter, which fetches a fixed address (`https://api.anthropic.com/v1/messages`, `apps/ai-worker/src/analysis/real-provider/anthropic.ts:41`, sent at line 166) behind an injected `fetch` seam that is required under a test runner (line 163). There is no outbound call to an address a caller or partner supplies, and nothing sends a request to a partner today. The AI worker's seam is the precedent for FIX-ECO-006's fetch seam and no-network test guard.
- **Secrets:** secrets are runtime configuration values wrapped in `SecretValue`, reached only through `reveal()` (`platform/config/src/secret.ts:1-30`). No store exists for a credential created at run time.
- **Edge:** the edge baseline already declares an `api-partner` surface for the prefix `/api/v1/ecosystem`, `authenticated`, with its WAF values `unresolved: OD-SEC-002-02` (`platform/security/edge/baseline.json:134-146`); FIX-SEC-002 deferred "per-partner entitlement limits" to "the Ecosystem partner API requirement" (`docs/implementation/FIX-SEC-002-plan.md:212`).
- **Retention:** the `webhook-receipt-marker` class is deferred, `blockedBy: 'the requirement that binds the first webhook provider (FD-11 open)'` (`platform/retention/src/registry.ts:239-247`).
- **Home record provenance:** `PARTNER_DATA` and `MANUFACTURER_DATA` are already source types, listed among `NON_CONFIRMING_SOURCES` that can never assert a confirmed status (`domains/home-intelligence/src/domain/value-objects/provenance.ts:68-80`), enforced in storage since migrations `0008` and `0014`.
- **Management Console:** `apps/management` holds a layout, a home page and a health route only (`apps/management/src/app/`). FIX-MGMT-001 (privileged shell) is Wave 8, planned in PR #447 (approved in founder round 23); its live use needs FIX-SEC-005 (Wave 8, approved round 23). Round 23 answered the role question (OD-W8-03, with OD-0012-3): an operations-agent role beside admin, and no separate read-only management role yet. ADR-0015 puts the host behind Cloudflare Access with origin lock (decisions 1 and 2, `docs/adr/ADR-0015-staff-edge-access.md:17-18`); FIX-SEC-004 is DONE (progress report `done` list, line 23).

### 2.2 Ecosystem domain (lane A)

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-ECO-001 | Ecosystem Platform: schema, aggregate and repository foundation | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-001, FIX-SEC-003, ADR-0011, ADR-0017 | The `ecosystem` tables of section 3 in one migration; repositories inside the domain; retention classes registered (OD-W10-07 placeholder: deferred); no secret value in any column (invariant 5, OD-W10-06) |
| FIX-ECO-003 | Ecosystem Platform: state-machine and invariant enforcement | FIX-ECO-001 | FIX-ECO-001 | `Integration` and `WebhookDelivery` machines of section 5, with the ambiguities A-1 and A-2 closed by amendment; invariants 1 to 6 as pure rules |
| FIX-ECO-002 | Ecosystem Platform: command/query application layer | FIX-ECO-001 | FIX-ECO-001, FIX-ECO-003, FIX-ECO-006, FIX-PLAT-005, FIX-PLAT-006, FIX-ID-005, FIX-API-003, FIX-API-004, ADR-0010, ADR-0011, ADR-0012, ADR-0014; OD-W10-06, OD-W10-12 | Commands and queries of sections 7 and 8; staff routes under `/api/v1/manage/integrations` (API spec section 18); `TestIntegration` calls the partner through the port; list queries added by amendment (A-5) |
| FIX-ECO-004 | Ecosystem Platform: canonical events and consumers | FIX-ECO-002, FIX-EVT-002 | FIX-ECO-002, FIX-ECO-006, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004; OD-W10-04, OD-W10-14 | The eight events through the outbox; the consumer that turns an entitled event into a `WebhookDelivery` (A-3; placeholder: only a test event type); the five jobs of section 16 |
| FIX-ECO-005 | Ecosystem Platform: authorization, policy, audit and failure tests | FIX-ECO-002 | FIX-ECO-002, FIX-ECO-004, FIX-ECO-006, FIX-ID-005, FIX-RISK-002; OD-W10-14 | Authorization matrix, entitlement deny-by-default, secret non-disclosure, duplicate inbound and outbound delivery, provider ambiguity, partner outage battery; the interim fallback |

### 2.3 Management Console (lane B)

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-MGMT-009 (catalog Wave 9; W10-C4) | Partner/integration administration | - | FIX-ECO-002, FIX-ECO-005, FIX-MGMT-001 (Wave 8, PR #447), FIX-SEC-004, ADR-0014, ADR-0015; live: FIX-SEC-005 (Wave 8, approved round 23); OD-W10-13 | `/manage/partners`: partner, credential reference, test, activate, health, rotate and disable (Management journey 5); secrets never shown after creation |

### 2.4 Slice (lane C)

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-VS-012 | Partner integration/webhook flow | FIX-ECO-001 | Part 1: FIX-ECO-001 to FIX-ECO-006; Part 2: FIX-MGMT-009, a homeowner journey already proven on Staging (FIX-VS-004); live: FIX-SEC-005 (Wave 8, approved round 23), with the OD-W8-13 owner actions (hostnames, Cloudflare Access, allow-lists) done before the Part 2 Staging run; OD-W10-03, OD-W10-14 | Exit proof of Phase K: an integration configured and activated against the scripted partner, an inbound webhook recorded once, an outbound delivery signed and acknowledged once, and with the partner forced down a homeowner journey on Staging completes unaffected |

### 2.5 New rows (section 8; decided in founder round 24 (2026-11-27))

FIX-ECO-006 was approved (W10-C3); its requirement moved from `docs/execution/wave-10/proposed-rows/` to `docs/requirements/wave-10/FIX-ECO-006.md` with the catalog change. FIX-HOME-010 is not added (OD-W10-05 A); its line below is kept as the proposal that was declined.

| ID | Title | Real dependencies | Why |
|---|---|---|---|
| FIX-ECO-006 (W10-C3, approved) | Integrations: partner port, scripted fake partner, inbound webhook ingress and signed outbound transport | FIX-PLAT-001, FIX-PLAT-003, FIX-PLAT-008, FIX-API-005, FIX-EVT-004, FIX-DATA-007, FIX-SEC-001; OD-W10-09, OD-W10-10 (Part 2 dropped, OD-W10-03 A) | The port must live in a platform capability (G-3); no outbound HTTP exists (G-13); the Wave 6 precedent FIX-COM-006 split the provider port, fake and ingress into their own row |
| FIX-HOME-010 (W10-C5, not added: OD-W10-05 A) | Home Intelligence: partner and manufacturer facts from Ecosystem | FIX-HOME-002 to FIX-HOME-005, FIX-EVT-004, FIX-ECO-004; OD-W10-05 | Only if OD-W10-05 lets partner data enter the home record; Ecosystem may not write `home` tables |

## 3. Gaps, ambiguities and hand-offs inherited from earlier waves

**Hand-offs that name Wave 10 or Ecosystem (each stays open in its own register; Wave 10 closes or re-hands each):**

- **H-1, documents, manuals and document extraction.** FIX-HO-016 lists them out of scope as "FD-14 F-4; Ecosystem, Wave 10" (`docs/requirements/wave-7/FIX-HO-016.md:87`). But `AttachPropertyDocument` and `PROPERTY_DOCUMENT_ATTACHED` are Home Intelligence's (`docs/04-domains/02-home-intelligence.md` section 7, line 110), and Ecosystem owns no document entity (`13-ecosystem.md` section 3). No Wave 10 row builds documents. Re-handed by W10-C7 (OD-W10-15).
- **H-2, manufacturer or partner warranty data.** FIX-HOME-009 lists it out of scope as "Ecosystem, Wave 10" (`docs/requirements/wave-7/FIX-HOME-009.md:90`). FD-13 (decided at the rule level in round 19) records only what the homeowner types in (`founder-round-19.md`, OD-W7-04). Partner warranty data would therefore need FD-13 re-opened as well as OD-W10-05. Not built in Wave 10 under the recommendation.
- **H-3, the maintenance source (OD-W7-05, OPEN).** "Manufacturer data is Ecosystem (Wave 10)" (`docs/execution/wave-7/founder-decisions-needed.md:95`; outline A-8, `docs/execution/wave-7/outline.md:114`). Wave 10 builds `ExternalCatalogReference` and `SyncExternalCatalog` mechanics only; no manufacturer catalogue is licensed (G-4), so OD-W7-05 stays open and its placeholder stands.
- **H-4, the Wave 7 boundary.** "With Wave 10 (Ecosystem). Manufacturer, builder and warranty-partner data feeds; document extraction" (`docs/execution/wave-7/outline.md:150`); "partner and manufacturer data (Wave 10)" (`docs/execution/wave-7/execution-sequence.md:65`). Answered by H-1 to H-3: Wave 10 builds the feed mechanics; every feed of real data waits for OD-W10-03 and OD-W10-05.
- **H-5, `RecordInboundWebhook` and the business record of a provider event** (`FIX-API-005-plan.md:22`). FIX-ECO-002 and FIX-ECO-006 own it for the `integrations` namespace.
- **H-6, the partner edge surface and per-partner limits** (`FIX-SEC-002-plan.md:25` D4 `api-partner`, and `:212`; `platform/security/edge/baseline.json:134-146`; OD-SEC-002-01 and 02). Under the OD-W10-08 recommendation Wave 10 binds no `/api/v1/ecosystem` route, so these values stay unresolved and the surface has no route behind it.
- **H-7, the webhook receipt-marker retention** (`platform/retention/src/registry.ts:239-247`): deferred until "the requirement that binds the first webhook provider". FIX-ECO-006 is a candidate if it merges before FIX-COM-006 Part 2; its plan states which. The blocker text still reads "FD-11 open" though FD-11 was decided at option level in round 18 (`founder-round-18.md`, OD-W6-02); W10-C9 proposes the wording change.
- **H-8, partner organizations and their people.** ADR-0012 classifies the property manager as "partner organization, not a household role; an organization grantee is added by amendment in its wave" (`docs/adr/ADR-0012-role-vocabulary.md:99`), and R8 already defines a `partner` role kind (line 62). No catalog row in any wave gives partner people a sign-in or a screen (G-15).
- **H-9, the management role (OD-0012-3)** (`ADR-0012-role-vocabulary.md:144`): resolved for planning by founder round 23 (2026-11-27, PR #447, OD-W8-03): an operations-agent role beside admin, and no separate read-only management role yet. FIX-MGMT-001 records it; FIX-MGMT-009 follows it, so partner administration is held by the admin role (`platform_admin`), and through the audited script until the screen exists (OD-W10-13). The round-23 record is in the Wave 8 package, not yet on `main`.
- **H-10, the Operations fallback.** "Automation failure that requires human resolution creates or links an `OpsCase`" (`13-ecosystem.md` section 20); Operations is Wave 8 (PR #447, approved round 23, not yet merged). Same shape as OD-W7-19, which the lead adopted as an audited-script fallback (`founder-round-19.md`, "Lead-adopted"). OD-W10-14.
- **H-11, FD-14 follow-up F-4 and retention.** Retention durations are explicitly unresolved (Constitution section 33, line 543 onward). Ecosystem records join the deferred classes, as Engagement and Service Execution did (`platform/retention/src/registry.ts`, the OD-W5-11 and OD-W7-14 placeholders). OD-W10-07.

**Gaps found while deriving dependencies:**

- **G-1, the catalog's dependency column is unreliable for this wave.** FIX-ECO-001 shows `-`; FIX-ECO-002 to 005 name only their own domain and FIX-EVT-002; FIX-VS-012 names only FIX-ECO-001, though it cannot prove a flow without the commands, events, adapter and a screen. Corrections W10-C1 and W10-C2.
- **G-2, the administration screen is in an earlier wave than its backend.** FIX-MGMT-009 "Partner/integration administration" is `wave: 9` (catalog line 2056) while every command it calls is built by FIX-ECO-002 in Wave 10; the Management specification maps "Partners" to "Ecosystem | commands" (`management-app-specification.md` section 8). FIX-VS-012's client is "Management", so the slice needs FIX-MGMT-009 and the shell FIX-MGMT-001 (Wave 8). Correction W10-C4.
- **G-3, no row builds the integration port, fake, ingress or egress.** The convention puts the port in a platform capability (`platform/adapters/README.md:20-24`); the inbound route is composed per provider with its own verifier (`FIX-API-005-plan.md` D2, line 29). Proposed FIX-ECO-006 (W10-C3), as FIX-COM-006 did for payments.
- **G-4, no partner exists.** No record on `main` names a partner, an agreement, a data licence or an integration spend. Partnerships are a Day 201-300 business step (section 1). OD-W10-03.
- **G-5, partner authentication is undefined.** The Initial Deployment Specification section 27 and ADR-0012 define people and roles; no source defines how a partner's system authenticates to a Fixora partner API ("separately versioned, authenticated, rate-limited, and entitled", Day-4 section 15.3; API spec section 32). OD-W10-08.
- **G-6, no secret store for run-time credentials.** Invariant 5 says "Secrets are referenced from secret management". Today a secret is a runtime variable read at start (`platform/config/src/secret.ts`; FIX-SEC-001). An integration credential is created when a partner is configured, after deployment. OD-W10-06.
- **G-7, no consent covers sharing with a partner.** FD-14 statement 1 lists separate consents (media capture, audio, AI training, marketing, waitlist after its amendment) (`docs/01-business/founder-decisions/FD-14-retention-consent.md`, consequences table line 44, amendment line 92). None covers passing a homeowner's personal or property data to a third party. OD-W10-04 and OD-W10-07.
- **G-8, critical failures reach "Ops", which is Wave 8.** H-10.
- **G-9, no column contract.** The specification says "The Data Architecture Specification defines exact columns" (`13-ecosystem.md` section 3), but `docs/05-platform/data-architecture.md` has no Ecosystem section (its sections 1 to 33 and the money amendment). The FIX-ECO-001 plan defines them, recorded by amendment (section 9).
- **G-10, table names disagree.** The Initial Deployment Specification lists `integration_credentials` and `external_catalog_refs` and no checkpoint table (`docs/02-architecture/initial-deployment-specification.md:862-874`); the specification's entities are `IntegrationCredentialReference`, `ExternalCatalogReference` and `SyncCheckpoint` (`13-ecosystem.md` section 3; `manifest.yaml`). A table named `integration_credentials` invites storing the credential itself. Amendment in section 9.
- **G-11, the exit gate's capability list is wider than the rows.** Phase K lists builder templates, manufacturer catalogs, equipment intelligence, parts compatibility, supply-house integration, HOA programs, property-manager integrations, partner APIs/webhooks and warranty-related integrations (`revised-roadmap.md` section 17). Each needs a partner, a licence or a domain change no row holds. Correction W10-C6.
- **G-12, erasure reaches external identifiers.** An `ExternalIdentifier` maps a Fixora id (possibly a user's or a property's) to a partner's id. ADR-0017 deletion must reach the mapping, and a partner's own copy is outside Fixora's reach and must be disclosed or prevented. OD-W10-04, OD-W10-07.
- **G-13, outbound requests to partner-supplied addresses.** Delivering a webhook means the worker calls a URL Fixora did not write. Without a guard this is a server-side request forgery path to internal Railway addresses. No egress control exists today (section 2.1). FIX-ECO-006 and OD-W10-09.
- **G-14, the Wave 7 pointers to Ecosystem name the wrong owner.** H-1 to H-3: Ecosystem moves external data; the home record's documents, warranties and maintenance are Home Intelligence's. W10-C7.
- **G-15, partner people have no client.** The Management Console is for "Authorized Fixora platform administrators ... designated product/AI/partner administrators", that is, Fixora staff (`management-app-specification.md` section 1). `PartnerOrganization` exists as an entity, but no catalog row gives a partner's own staff a sign-in or a screen. Not proposed for Wave 10.

**Ambiguities in the sources:**

- **A-1, the `Integration` machine.** `DRAFT -> CONFIGURED -> TESTING -> ACTIVE`, a `FAILED` branch whose source (CONFIGURED or TESTING) the diagram leaves unclear, no edge out of `FAILED`, `ACTIVE -> DEGRADED -> ACTIVE` and `ACTIVE -> DISABLED` (`13-ecosystem.md` section 5). Section 7 has no command for degrade or recovery, none for retesting a `FAILED` integration, and none for credential rotation, which Management journey 5 requires ("rotate/disable"). Whether `DEGRADED -> DISABLED` and `DISABLED -> CONFIGURED` exist is unstated. The FIX-ECO-003 plan proposes the edges; amendment in section 9.
- **A-2, the `WebhookDelivery` machine.** `PENDING -> SENT -> ACKNOWLEDGED` and `SENT -> RETRYING -> FAILED_FINAL` (`13-ecosystem.md` section 5). There is no `RETRYING -> SENT` edge for the retry itself, and no source says what "acknowledged" means (a 2xx answer, a signed receipt) or how a timeout is held. Constitution section 23 rules that ambiguity is never success.
- **A-3, consumed events.** "Selected canonical events exposed to entitled partners" (`13-ecosystem.md` section 10); the manifest has `consumes: []`. Which events are exposed is a product and privacy decision (OD-W10-04).
- **A-4, the partner contract.** "Outbound payloads use versioned partner contracts, not internal database rows" (API spec section 23). No source says where those contracts live, how they are versioned against the internal event envelope or who approves a new version. The FIX-ECO-004 plan proposes it.
- **A-5, list queries and routes.** Section 8 has single-record queries only; the API spec lists `GET /api/v1/manage/integrations`, `POST .../{id}/test` and `POST .../{id}/activate` only (lines 362 to 364): no create, configure, disable, rotate or endpoint routes. The FIX-ECO-002 plan adds them by amendment.
- **A-6, `Partner` and `PartnerOrganization`.** Both are entities (section 3); no source says how they differ. The plan proposes the reading (a partner company, and its organization record for an organization-scoped grant as in ADR-0012 R8), or folds them.
- **A-7, two namespaces for partners.** The Initial Deployment Specification gives `/api/v1/ecosystem/*` (section 26); the API spec gives staff routes under `/api/v1/manage/integrations` (section 18). This outline reads `/manage` as staff administration and `/api/v1/ecosystem` as the future partner-facing API (OD-W10-08).
- **A-8, the inbound effect.** The specification does not say what an inbound partner webhook may change. This outline reads it as: an inbound event changes only `ecosystem` state (identifier mapping, a catalog reference, a checkpoint), and other domains learn of it only through Ecosystem's events (Constitution section 3; ADR-0011 T1). OD-W10-10.

## 4. Lanes (approved, founder round 24)

| Lane | Requirements, in order | Owner | Notes |
|---|---|---|---|
| A - Ecosystem | FIX-ECO-001, 003, 002, 004, 005 | ecosystem | FIX-ECO-001 first and alone: it sets the `ecosystem` layout. The order of Waves 1 to 7 repeated |
| A' - Integrations capability | FIX-ECO-006 (one part: Part 2 dropped, OD-W10-03 A) | platform | May run beside FIX-ECO-003 (disjoint packages: a new platform package, the API webhook composition, the worker). Must merge before FIX-ECO-002 is planned for build |
| B - Management | FIX-MGMT-009 (W10-C4) | platform (the catalog's owner for the row, kept with W10-C4 in founder round 24 (2026-11-27)) | Waits for FIX-MGMT-001 (Wave 8, PR #447); live use waits for FIX-SEC-005 (Wave 8) |
| C - Slice | FIX-VS-012 in two parts | ecosystem | Part 1 server-side in CI; Part 2 browser and Staging with a forced partner outage, as FIX-VS-001 to 005 |

Same concurrency convention as earlier waves: one requirement alone first, then up to the limit the owner sets across all running waves, disjoint packages, file-ownership maps for `apps/api/src/bootstrap.ts`, `apps/worker/src/bootstrap.ts`, the identity permission seed migrations (the `00NN_identity-*-permissions.sql` pattern, for example `0063_identity-engagement-permissions.sql`) and `contracts/api/openapi.yaml`, and migration numbers reserved per lane.

## 5. What can start early, and how early the wave can begin

The progress report's "after Wave 9" (`COFOUNDER_DEVELOPMENT_PROGRESS.md:182`) is the default wave order, not a dependency. A later wave may start early "only when dependencies are satisfied and architecture remains stable" (`claude-build-system-reference.md:388`); the start is the owner's (OD-W10-02).

1. **No dependency on Waves 5 to 9; may start now (OD-W10-01 A, OD-W10-02 A, founder round 24):** FIX-ECO-001, FIX-ECO-003, FIX-ECO-006, FIX-ECO-002, FIX-ECO-004, FIX-ECO-005, FIX-VS-012 Part 1. Every real dependency is a row of Waves 0 to 2, all DONE on `main`, or an accepted ADR.
2. **Gated by Wave 8:** FIX-MGMT-009 needs FIX-MGMT-001 (Wave 8, PR #447) and, for live use, FIX-SEC-005; FIX-VS-012 Part 2 needs FIX-MGMT-009, FIX-SEC-005 and the OD-W8-13 owner actions. Linking an `OpsCase` instead of the interim fallback needs the Operations domain (Wave 8).
3. **Gated by founder and counsel answers:** FIX-ECO-006 Part 2 and any real data (OD-W10-03, 04, 05, 07); the conditional FIX-HOME-010 (OD-W10-05).

So the earliest Wave 10 can begin is the founder round that approves this package, with lane A and A' alongside the running waves; the earliest it can end is after FIX-MGMT-001 and FIX-SEC-005 (Wave 8) merge and the OD-W8-13 owner actions are done.

## 6. Boundaries

**With Home Intelligence.** Ecosystem never writes `home` tables. A partner fact reaches the home record only through a Home Intelligence consumer (conditional FIX-HOME-010), as `PARTNER_DATA` or `MANUFACTURER_DATA`, which can never be confirmed (`provenance.ts:68-80`). Documents, warranties and maintenance stay Home Intelligence's (H-1 to H-3).

**With Customer & Identity.** Staff permission keys are seeded in the identity schema by an identity migration, as Engagement's were (`0063_identity-engagement-permissions.sql`). Partner people, partner sign-in and partner roles are not built (G-15). Consent for partner sharing would be a new Customer & Identity consent (G-7), not an Ecosystem record.

**With Engagement and Growth.** Outbound partner webhooks are not notifications to people: Engagement owns "transactional communications, templates, conversations, delivery attempts, suppressions" and "Growth decides who/why/when; Engagement decides how" (`docs/04-domains/09-engagement.md` section 1, line 16). Ecosystem sends to systems only.

**With Commerce.** No payment, payout or price crosses an integration in Wave 10. Payment provider webhooks stay under `/webhooks/payments` (FIX-COM-006); integrations use `/webhooks/integrations`.

**With Wave 8 (Operations, Management shell).** `OpsCase` and FIX-MGMT-001 are Wave 8. Until then the fallback is the audited script (OD-W10-13, OD-W10-14).

**With Wave 11 (Production).** No integration is switched on in Production by Wave 10; whether one is live in the controlled paid pilot is the founder's (OD-W10-03).

**Not in this wave (explicit).** Any real partner, agreement or licensed data unless OD-W10-03 says otherwise; a partner-facing pull API (OD-W10-08); partner people's sign-in or screens; builder templates, manufacturer catalogues, parts compatibility, supply-house, HOA and property-manager programmes; warranty data from partners; documents and document extraction; any personal data to a partner; a new Railway service.

## 7. Exit criteria (draft)

- An integration is created, configured, tested, activated, degraded and disabled only through Ecosystem commands, each audited with actor and reason; no secret is ever returned, logged or stored in a column (invariant 5).
- An inbound partner webhook is verified, deduplicated and recorded once; a replay changes nothing; it changes only `ecosystem` state (invariant 3; A-8).
- An outbound delivery to an entitled endpoint is signed, carries a stable delivery id, is recorded `ACKNOWLEDGED` only on the partner's confirmed answer, and a timeout is never success (invariant 3; Constitution section 23); a terminal failure reaches a person.
- An external identifier keeps its external source, external id, source version and last-synced time (invariant 2).
- Entitlements deny by default: an unentitled event is never delivered (invariant 6).
- With the scripted partner forced down, a homeowner journey on Staging completes and no core record is changed or rolled back (Phase K exit gate; invariant 4).
- No personal data leaves Fixora unless the founder and counsel have answered OD-W10-04 and OD-W10-07.
- `FIX-VS-012` passes in CI and on Staging, including the forced-outage run that ends in the interim fallback.

## 8. Catalog corrections (W10-C1 to W10-C9, approved in founder round 24 (2026-11-27); W10-C1 to W10-C4 applied to the catalog in the same change; W10-C5 does not apply)

| # | Proposal | Reason |
|---|---|---|
| W10-C1 | Replace the dependencies of FIX-ECO-001 (`-`) and FIX-ECO-002 to 005 with the real ones of section 2.2 | G-1 |
| W10-C2 | FIX-VS-012: replace `FIX-ECO-001` with the real dependencies of section 2.4; record it in two parts (Part 1 CI, Part 2 Management browser and Staging) | G-1 |
| W10-C3 | New row FIX-ECO-006, Wave 10, owner platform: the integration port, scripted fake partner, `/webhooks/integrations/<partner>` ingress and signed outbound transport with an egress guard; Part 2 (a real partner's adapter) only if OD-W10-03 names one. Under OD-W10-03 A Part 2 is dropped from the row (a real partner's adapter becomes a later new row), so FIX-ECO-006 is DONE after Part 1 and its dependants depend on Part 1 only. **Approved; OD-W10-03 answered A, so Part 2 is dropped** | G-3, G-13; precedent FIX-COM-006 (W6-C3) |
| W10-C4 | Move FIX-MGMT-009 from Wave 9 to Wave 10, after FIX-ECO-005, with dependencies FIX-ECO-002, FIX-ECO-005, FIX-MGMT-001, FIX-SEC-004 | G-2: the screen cannot precede its backend |
| W10-C5 | Conditional new row FIX-HOME-010, Wave 10, owner home-intelligence: a consumer that records partner or manufacturer facts as non-confirmable provenance; only if OD-W10-05 chooses B. **Does not apply: OD-W10-05 answered A** | A-8; Ecosystem may not write `home` |
| W10-C6 | Record that the Phase K exit gate is evidenced by FIX-VS-012's forced-outage run; builder templates, manufacturer catalogues, equipment intelligence, parts compatibility, supply-house, HOA, property-manager and warranty integrations are not Wave 10 evidence unless the founder adds rows | G-11; mirrors W7-C9 |
| W10-C7 | Record that documents, manuals and document extraction (FIX-HO-016 out-of-scope pointer) and partner warranty data (FIX-HOME-009 pointer) belong to Home Intelligence and have no row; they are unscheduled, not Wave 10, unless the founder adds a row | G-14, H-1, H-2 |
| W10-C8 | Specification amendments (section 9), recorded as dated notes at planning | A-1 to A-8, G-9, G-10 |
| W10-C9 | When the requirement that binds the first webhook provider changes the `webhook-receipt-marker` retention class, its blocker text drops "FD-11 open" (FD-11 decided at option level, round 18) | H-7; a code text, changed only by that requirement |

Relative to `main` (catalog 242, Wave 9 = 15): with W10-C3 and W10-C4 Wave 10 holds 8 rows (6 + FIX-ECO-006 + FIX-MGMT-009), Wave 9 holds 14 and the catalog 243.

Combined with the Wave 8 package (PR #447, approved round 23: six new rows, catalog 242 to 248; FIX-MGMT-010 and 011 moved to Wave 9, Wave 9 15 to 17): with W10-C3 and W10-C4, Wave 10 = 8, Wave 9 = 16 and the catalog 249. Whichever package merges second states the combined figures.

**Cross-package fix owed.** The Wave 8 outline still lists FIX-MGMT-009 under "With Wave 9" (`docs/execution/wave-8/outline.md:185` on its branch). W10-C4 is approved (round 24); the line is corrected on PR #447's branch (FIX-MGMT-009 moves to Wave 10). No id is reused or renumbered; FIX-ECO-006 is the next free number (catalog search), confirmed by the round; FIX-HOME-010 is not used.

## 9. Specification amendments (approved with W10-C8 in founder round 24 (2026-11-27); wording closed at planning)

- **Ecosystem section 3 and the Data Architecture Specification:** the column contract of each table (G-9), set by the FIX-ECO-001 plan; the reading of `Partner` versus `PartnerOrganization` (A-6).
- **Initial Deployment Specification, the `ecosystem` table list:** `integration_credentials` renamed to a reference table (for example `integration_credential_refs`), and the checkpoint table added (G-10).
- **Ecosystem section 5:** the full `Integration` edges (A-1) and `WebhookDelivery` edges (A-2), each with its command; the meaning of `ACKNOWLEDGED`; a `PENDING -> FAILED_FINAL` edge for a pre-send refusal (the destination guard or a non-deliverable endpoint), and the rule that a delivery refused because the integration is disabled leaves no receipt marker (FIX-ECO-006 draft).
- **Ecosystem section 17:** "Provider outage degrades integration and retries" read strictly: an outage is recorded and deliveries retry, but the integration moves to `DEGRADED` automatically only under a named, versioned policy value; until one is named, only a staff command degrades, recovers or disables (OD-W10-11).
- **Ecosystem sections 7 and 8:** commands for degrade, recover, retest and credential rotation (A-1); list queries (A-5).
- **Ecosystem section 10 and the manifest:** the enumerated consumed events: under OD-W10-04 A (founder round 24 (2026-11-27)) none from other domains; only Ecosystem's own health events and a test event are exposable (A-3).
- **API and Contract Specification sections 18 and 23:** the `/manage` integration routes the plans add (A-5); where partner contracts live and how they are versioned (A-4).
- **Ecosystem section 20:** the interim fallback before Operations (OD-W10-14).

## 10. Risks (engineering facts and questions)

- **Server-side request forgery.** An outbound delivery to a partner-supplied URL can be pointed at an internal address. The transport must refuse non-HTTPS and non-443 destinations, every private, loopback, link-local, unique-local, carrier-grade NAT, unspecified, multicast, broadcast and reserved range (IPv4-mapped IPv6 included), `*.railway.internal` and internal host names; connect only to the address it checked (no DNS rebinding), validate at registration and at send, refuse redirects, verify TLS, cap the response body and ignore proxy variables; endpoint registration is staff-only (OD-W10-09; the full list is in the FIX-ECO-006 draft).
- **Delivery is ambiguous by nature.** A timeout, a lost answer or a duplicate callback must never become "acknowledged" (Constitution section 23). ADR-0019's rule for payment calls (written down before sent, never repeated blind; `docs/adr/ADR-0019-provider-call-idempotency.md`) is the nearest precedent, and outbound webhooks depart from it on purpose: a redelivery with the same stable delivery id is safe under retry (Constitution section 10, rule 4), because the receiver deduplicates by that id, whereas ADR-0019's never-repeat-blind rule covers payment-provider calls. The FIX-ECO-006 plan records the departure.
- **Secrets created after deployment.** A per-partner credential cannot be a start-time variable without an owner action per partner (OD-W10-06). Any option that holds ciphertext in the database changes invariant 5's wording and needs an ADR.
- **Data leaving Fixora.** Any outbound payload is a disclosure. FD-14 has no partner-sharing consent (G-7); a partner's copy is beyond ADR-0017's reach (G-12). The placeholder exposes no event carrying personal data.
- **Data entering Fixora.** Licensed catalogue data has use terms (`holistic-business-capabilities.md`, capability 30). Storing it without terms is a legal risk, and writing it into the home record would show homeowners third-party claims (OD-W10-05).
- **A partner outage spreading.** Invariant 4: an external outage must not corrupt or roll back core workflows. The integration jobs share `fixora-worker` with core jobs; a slow partner must not starve the queues (timeouts, concurrency limits per integration, set by the plan).
- **Building ahead of a partner.** A foundation built without a real partner may not fit the first real one. Mitigation: build the specification's mechanics against a scripted partner, keep the port small, and leave partner-specific mapping to Part 2.
- **Staff surface exposure.** The Management host must stay behind ADR-0015 (Access plus origin lock) and under the staff factor and recent sign-in rules (ADR-0014) before any partner screen is usable.

## 11. Decisions (all with options in `founder-decisions-needed.md`; answered or adopted in founder round 24 (2026-11-27))

OD-W10-01 approval, catalog corrections and specification amendments; 02 start timing; 03 which partner, if any; 04 what data may leave for a partner; 05 what partner data may enter Fixora's records; 06 where integration secrets are kept; 07 counsel annex on partner data, licensing and retention; 08 partner-facing API and partner authentication; 09 outbound delivery mechanics; 10 inbound webhook mechanics; 11 integration health and automatic degrade; 12 entitlements; 13 administration before the Management screen; 14 failure fallback before Operations; 15 documents and manuals hand-off; 16 where integration jobs run.

The question round (four questions asked, the rest adopted by the lead and reported) is section 1.1 of `founder-decisions-needed.md`. Answers: OD-W10-01 A, 02 A, 03 A, 04 A with 05 A; adopted: 06 A, 07 B, 08 to 16 A. Still open: the OD-W10-11 policy value, the Ecosystem retention periods (counsel, with a real partner), and any real partner.
