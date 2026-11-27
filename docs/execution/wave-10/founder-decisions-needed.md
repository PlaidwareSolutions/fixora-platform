# FIXORA
# Founder Decisions Needed for Wave 10

**Status:** PROPOSED, all OPEN. Drafted 2026-11-27 with the Wave 10 outline (`docs/execution/wave-10/outline.md`) and the proposed sequence (`execution-sequence.md`). Nothing here is decided; every placeholder below stands until the founder, or counsel where named, answers.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor or partner. Every number, period, list and wording is the founder's or counsel's; each decision has options with trade-offs, an engineering recommendation where engineering can responsibly give one (labelled as such), and a fail-closed placeholder that stands until it is decided. The standing delegation (lead adopts the recommended option of sequencing, evidence, process and product-mechanics questions and reports; spend, vendors, legal, money thresholds and privacy are always asked) decides which questions below are asked and which are adopted.

## 1. What the founder must decide (needs-owner summary)

**Blocks the first requirement (FIX-ECO-001):**

1. **OD-W10-01**, approve the sequence, the outline and the catalog corrections W10-C1 to W10-C9 (owner; governance: execution sequences and catalog changes need the founder).
2. **OD-W10-02**, start timing: may Wave 10's foundation begin before Waves 5 to 9 finish (owner; sequence).

Nothing else blocks FIX-ECO-001. OD-W10-06 (secrets) and OD-W10-07 (retention) shape what it stores, and each has a placeholder that lets it start.

**Blocks a later step, not the start:**

3. **OD-W10-09** and **OD-W10-10** (delivery mechanics both ways) before FIX-ECO-006 is planned for build.
4. **OD-W10-06** (secrets) and **OD-W10-12** (entitlements) before FIX-ECO-002.
5. **OD-W10-04** (what may leave) before FIX-ECO-004 exposes any event beyond the test event.
6. **OD-W10-14** (fallback) before FIX-ECO-005; **OD-W10-13** before FIX-MGMT-009.
7. **OD-W10-03** (a real partner) before FIX-ECO-006 Part 2; **OD-W10-05** before the conditional FIX-HOME-010; **OD-W10-07** (counsel) before any real data crosses an integration.

**Everything else (OD-W10-08, 11, 15, 16) blocks no build.** Each has a fail-closed placeholder.

### 1.1 The proposed question round: twelve plain-language questions, in order

Asked as one short round (the founder-decision interview format), each with its options and the recommendation below. **Ask** marks a question the standing delegation reserves to the founder (spend, vendor, legal, money, privacy, governance or sequence approval). **Adopt** marks a sequencing, evidence, process or product-mechanics question: the lead adopts the recommended option and reports it, and the founder may overrule.

| # | Question (plain language) | Decision | Kind | Ask or adopt |
|---:|---|---|---|---|
| 1 | Approve the Wave 10 plan, including adding the connection-mechanics row and moving the partner admin screen from Wave 9 into Wave 10? | OD-W10-01 | Governance (catalog and sequence) | **Ask** |
| 2 | May the partner foundation start now, in a free lane, with every earlier wave keeping priority, or wait until Wave 9 is finished? | OD-W10-02 | Sequence (reserved to the owner) | **Ask** |
| 3 | Do we connect to a real partner in Wave 10, or build and prove everything against a pretend partner only? | OD-W10-03 | Commercial, vendor, legal | **Ask** |
| 4 | May any homeowner or home information ever be sent to a partner, and if so what and with whose permission? | OD-W10-04 | Privacy | **Ask** |
| 5 | May information from a partner (for example a manufacturer's equipment data) be added to a homeowner's home record? | OD-W10-05 | Legal (data licences), privacy | **Ask** |
| 6 | Where do partner passwords and keys live: one hidden Railway setting per partner that you enter, or a paid secrets service? | OD-W10-06 | Vendor, spend | **Ask** |
| 7 | Shall engineering draft a short counsel note on sharing data with partners, data-use licences and how long partner records are kept? | OD-W10-07 | Legal, privacy | **Ask** |
| 8 | Do partners get their own way to pull data from Fixora in Wave 10, or only the signed messages in both directions? | OD-W10-08 | Product mechanics | Adopt (recommended A: messages only) |
| 9 | How do we send and receive partner messages safely: signed, recorded once, never assumed delivered, only to addresses staff entered? | OD-W10-09, OD-W10-10 | Product mechanics, security | Adopt (recommended A for both) |
| 10 | When does a partner connection count as "degraded", and who decides what a partner may receive? | OD-W10-11, OD-W10-12 | Product mechanics | Adopt (recommended A for both: no automatic degrade until a number is named; deny by default) |
| 11 | Until the admin screen exists, may a named engineer manage partner connections through the audited script? | OD-W10-13 | Process | Adopt (recommended A) |
| 12 | When a partner connection fails and needs a person, and before Operations exists, who is told and how; and do partner jobs run in the existing worker? | OD-W10-14, OD-W10-16 | Process, deployment | Adopt (recommended A for both; a new Railway service would be spend and is asked separately) |

OD-W10-15 (documents and manuals hand-off) rides on question 1 as correction W10-C7 and is otherwise adopted (option A).

Carried from earlier registers and relevant here (references only, section 3): OD-W7-05 (maintenance source), FD-13 (warranty language, decided at the rule level), FD-14 statement 1 and follow-up F-4, OD-SEC-002-01 and OD-SEC-002-02 (edge values of the `api-partner` surface), OD-0012-3 (management role), OD-W6-08 (audited staff script precedent), OD-W7-19 (fallback precedent), ADR-0019 PC criteria (call idempotency precedent).

## 2. Register

### (a) Founder and commercial decisions

### OD-W10-01 Approve the package, catalog corrections W10-C1 to W10-C9 and the specification amendments (owner (catalog and sequence change; precedent OD-W7-01, OD-W6-01))

- **Question.** May the six Wave 10 rows carry the real dependencies of outline section 2; may FIX-ECO-006 be added (W10-C3); may FIX-MGMT-009 move from Wave 9 into Wave 10 (W10-C4); may FIX-HOME-010 be added if OD-W10-05 chooses B (W10-C5); may the Phase K exit gate be read as W10-C6 proposes; may the Wave 7 pointers to "Ecosystem, Wave 10" be re-handed (W10-C7); and may the specifications be amended at planning (W10-C8)?
- **Why.** The catalog lists `-` for FIX-ECO-001 and only FIX-ECO-001 for the slice (outline G-1); the partner admin screen sits a wave before its backend (G-2); no row builds the port, fake, ingress or egress (G-3).
- **Blocks.** Opening the wave; FIX-ECO-001.
- **Options.** (A) Approve W10-C1 to W10-C9 as proposed; amendments as dated notes with wording closed at planning. (B) Approve the dependency corrections, W10-C3, W10-C6 and W10-C7; leave FIX-MGMT-009 in Wave 9 and record that it cannot start before FIX-ECO-005 (the sequence then crosses waves). (C) Keep the catalog and treat the outline as advisory: FIX-ECO-002 would have to build the port inside the domain, which the adapter convention forbids (`platform/adapters/README.md:20-24`).
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** The catalog is not edited; no Wave 10 row may start; FIX-ECO-006 and FIX-HOME-010 are unmet tokens; no specification is amended.

### OD-W10-02 Start timing: may Wave 10 begin before Waves 5 to 9 finish (owner (sequence; precedent OD-W7-02, round 18 early start))

- **Question.** Sequence 01 to 06 and FIX-VS-012 Part 1 depend only on Wave 0 and Wave 1 rows and accepted ADRs (outline section 5, group 1). May they start once this round approves the package, in a free lane, or does Wave 10 wait for the Wave 9 exit?
- **Why.** "A later wave may begin early only when dependencies are satisfied and architecture remains stable" (`docs/00-governance/claude-build-system-reference.md:388`). The Ecosystem foundation has no input from Waves 5 to 9; it touches only `domains/ecosystem`, a new platform package and the shared composition files.
- **Blocks.** When FIX-ECO-001 may start.
- **Options.** (A) Start group 1 when a lane is free, every earlier wave taking priority when both are ready. (B) Start only FIX-ECO-001 and 003 now (no routes, no adapter), the rest after Wave 8. (C) Wait for the Wave 9 exit.
- **Engineering recommendation.** A. The risk of building ahead of a real partner (outline section 10) argues for keeping Part 2 and any real data gated, not for delaying the mechanics.
- **Placeholder until decided (fails closed).** C: Wave 10 waits for the Wave 9 exit.

### OD-W10-03 Which partner, if any, Wave 10 connects to (founder (commercial; vendor; legal; possible spend))

- **Question.** Does Wave 10 connect to a real outside organisation (a builder, HOA, property manager, manufacturer, supply house, warranty organisation or data provider, Day-4 section 4.4), or prove everything against a scripted partner Fixora controls? If a real one, which, under what agreement, and is it live in the controlled paid pilot (Wave 11)?
- **Why.** No partner, agreement or data licence exists in any record on `main` (outline G-4). The business plan places partnerships at Day 201-300, after the local operation is proven (`docs/01-business/master-business-plan.md`, section 14.5). A real partner brings an agreement, counsel review, a data-use licence (`holistic-business-capabilities.md`, capability 30) and possibly spend.
- **Blocks.** FIX-ECO-006 Part 2; the partner named in FIX-VS-012; any real data.
- **Options.** (A) Scripted partner only: every environment uses the fake and a Fixora-controlled test receiver; no agreement, no spend; Part 2 waits for a real partner in a later round. (B) One real partner the founder names, test data only in Development and Staging; agreement and counsel first. (C) Defer the whole wave until a real partner exists.
- **Engineering recommendation.** A. It proves the Phase K exit gate (the core survives a partner outage) without inventing a partner and without spend. C leaves the gate unproven and the domain unbuilt at Wave 11.
- **Placeholder until decided (fails closed).** No real partner, endpoint, credential or data in any environment; only the scripted partner is composed, and only outside Production.

### OD-W10-04 What Fixora data may leave for a partner (founder with counsel (privacy; FD-14))

- **Question.** May any event or record about a homeowner, a household, a property, its equipment or a job be sent to a partner? If so which, without personal data or with it, and with what permission from the homeowner?
- **Why.** The specification exposes "Selected canonical events ... to entitled partners" without naming them (A-3). FD-14 statement 1 lists separate consents (media, audio, AI training, marketing, waitlist), none covering sharing with a third party (outline G-7). A partner's copy is beyond the reach of ADR-0017 erasure (G-12).
- **Blocks.** FIX-ECO-004 exposing any event beyond the test event; any real outbound payload.
- **Options.** (A) Nothing about people, homes or jobs leaves in Wave 10: the only exposable events are Ecosystem's own integration-health events and a test event, with partner ids only. (B) Property and equipment facts without personal data, only after a new, separate homeowner consent (an FD-14 amendment) and counsel. (C) Personal data under a written data processing agreement, with a new consent and counsel.
- **Engineering recommendation.** A for Wave 10. B and C each need an FD-14 amendment, counsel's answer to OD-W10-07 and a partner (OD-W10-03); engineering proposes no consent wording.
- **Placeholder until decided (fails closed).** The entitlement list is empty except the test event; no consumer delivers any other event; no payload carries a user, household, property or work-order identifier.

### OD-W10-05 What partner data may enter Fixora's records (founder with counsel (legal: data-use licences; privacy))

- **Question.** May data received from a partner (equipment catalogues, model and serial look-ups, builder templates, warranty or parts data) be stored, and may it be added to a homeowner's home record?
- **Why.** Manufacturer data is "subject to licensing and data-use agreements" (`holistic-business-capabilities.md`, capability 30). The home record already accepts `PARTNER_DATA` and `MANUFACTURER_DATA` as sources that can never be confirmed (`domains/home-intelligence/src/domain/value-objects/provenance.ts:68-80`), but no consumer writes them. FD-13 limits warranty records to what the homeowner types in (round 19), so partner warranty data would re-open FD-13.
- **Blocks.** The conditional FIX-HOME-010; any real `SyncExternalCatalog`.
- **Options.** (A) Ecosystem stores external identifiers and catalogue references only (source, id, version, last-synced, invariant 2); nothing is written to the home record in Wave 10. (B) A Home Intelligence consumer (FIX-HOME-010) records partner or manufacturer facts as inferred, never confirmed, labelled with their source, after a licence permits it. (C) Defer all inbound partner data past Wave 10.
- **Engineering recommendation.** A. With OD-W10-03 A there is no real data to store; the mechanics are proven with the scripted partner's synthetic catalogue.
- **Placeholder until decided (fails closed).** No partner fact reaches Home Intelligence; no FIX-HOME-010; only synthetic catalogue entries from the scripted partner exist, outside Production.

### OD-W10-06 Where integration secrets are kept (owner (vendor; spend; precedent: the owner seals Railway variables at the lead's cue))

- **Question.** A partner connection needs a key or shared secret created when the partner is configured, after deployment. Where is it held?
- **Why.** Invariant 5: "Secrets are referenced from secret management and not exposed in ordinary reads" (`13-ecosystem.md` section 6). Today secrets are runtime variables read at start (`platform/config/src/secret.ts`; FIX-SEC-001). No store exists for a credential created at run time (outline G-6).
- **Blocks.** FIX-ECO-002 (`ConfigureIntegration`), FIX-ECO-006's outbound signing key.
- **Options.** (A) One Railway variable per integration, set by the owner at the lead's cue; the database stores only the variable's name as the `IntegrationCredentialReference`; a new or rotated secret needs a deploy. No spend. (B) A secrets-manager service with an API (a new vendor and spend; an adapter and an ADR). (C) Envelope encryption in the database under one master key held as a Railway variable (no vendor; changes invariant 5's wording; needs an ADR).
- **Engineering recommendation.** A for the pilot's scale (no real partner under OD-W10-03 A; the scripted partner's test secret is a Development and Staging variable). Revisit with B or C when partner count makes a deploy per secret impractical. Engineering proposes no vendor.
- **Placeholder until decided (fails closed).** No credential exists; an integration cannot leave `CONFIGURED` without a resolvable reference; no secret value is stored in any column, returned, logged or audited.

### (b) Counsel

### OD-W10-07 Counsel annex: partner data sharing, data-use licences and retention of partner records (founder sends; counsel answers)

- **Question.** Send counsel a short annex covering: (i) what consent and disclosure sharing data with a partner needs (OD-W10-04 B or C); (ii) what a data-use licence for catalogue or manufacturer data must say before Fixora stores or shows it (OD-W10-05 B); (iii) how long webhook deliveries, inbound payloads, external identifiers and sync checkpoints are kept, and how erasure reaches them (FD-14 F-4; ADR-0017); (iv) what the privacy notice must say about partners.
- **Why.** Retention durations are explicitly unresolved (Constitution section 33). Engagement and Service Execution records sit in deferred retention classes with the same shape (`platform/retention/src/registry.ts`, OD-W5-11 and OD-W7-14 placeholders). Counsel round 14 approved approaches and defaults, not partner sharing.
- **Blocks.** Any real data across an integration; activating any Ecosystem retention class.
- **Options.** (A) Engineering drafts the annex now and the founder sends it (precedent: `counsel-annex-messaging-2026-11.md`, `counsel-annex-licensing-2026-11.md`). (B) Wait until a real partner exists (OD-W10-03 B). (C) Fold it into the next general counsel package.
- **Engineering recommendation.** A if OD-W10-03 or 04 or 05 chooses anything but A; otherwise B, because under the recommended answers no real data crosses and the placeholders hold.
- **Placeholder until decided (fails closed).** Every Ecosystem table is a deferred retention class, never purged by a job, deleted only through the ADR-0017 erasure path; nothing real crosses an integration.

### (c) Product mechanics, process and deployment (the lead may adopt the recommendation)

### OD-W10-08 Partner-facing API and partner authentication (lead (product mechanics); a vendor option would be asked)

- **Question.** Does Wave 10 give partners a pull API under `/api/v1/ecosystem` (Initial Deployment Specification section 26), and how does a partner's system authenticate?
- **Why.** Partner APIs "MUST be separately versioned, authenticated, rate-limited, and entitled" (Day-4 section 15.3); no source defines partner authentication (outline G-5). The edge baseline holds the `api-partner` surface with unresolved values (`platform/security/edge/baseline.json:134-146`; OD-SEC-002-01, 02).
- **Blocks.** Nothing under the recommendation.
- **Options.** (A) No partner pull API in Wave 10: partners interact only through signed webhooks in both directions; a later pull API needs its own authentication ADR. (B) Fixora-issued, hashed, revocable API keys per partner, with per-partner rate limits (values the owner names). (C) The identity provider's machine-client feature (extends a vendor's scope; asked). (D) Mutual TLS.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** No route under `/api/v1/ecosystem`; the `api-partner` surface has nothing behind it.

### OD-W10-09 Outbound delivery mechanics (lead (product mechanics; security))

- **Question.** How is a webhook to a partner signed, retried and judged delivered, and who may register a destination?
- **Why.** Outbound deliveries must be signed, carry an idempotent delivery id (API spec section 23) and never treat ambiguity as success (Constitution section 23); a partner-supplied address is a forgery path to internal services (outline G-13).
- **Blocks.** FIX-ECO-006 Part 1.
- **Options.** (A) A signature over the body and a timestamp with a per-endpoint secret (OD-W10-06); a stable delivery id the receiver can deduplicate; `ACKNOWLEDGED` only on a 2xx answer within the timeout; a timeout or lost answer is `RETRYING`, never acknowledged; retry count, backoff and timeout are named engineering settings set by the FIX-ECO-006 plan and recorded under their own name, not a governed policy (precedent: the FIX-ENG-004 in-app delivery settings, `docs/requirements/wave-7/FIX-ENG-006.md`, acceptance note of 2026-11-25), because a system-to-system delivery is not a contact with a person; HTTPS only; destinations registered by staff only; the transport refuses private, loopback and link-local addresses after DNS resolution and follows no redirect. (B) As A, with partners registering their own endpoints (needs OD-W10-08 B or later). (C) Unsigned deliveries to an allow-listed host (not recommended).
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** One attempt per delivery; any failure leaves it for a person (OD-W10-14); no automatic retry; no endpoint registered outside the audited script.

### OD-W10-10 Inbound webhook mechanics (lead (product mechanics))

- **Question.** What does a verified inbound partner webhook do?
- **Why.** FIX-API-005 verifies and deduplicates and leaves the business record to the owning domain (`FIX-API-005-plan.md:22`); the specification does not say what an inbound event may change (outline A-8).
- **Blocks.** FIX-ECO-006 Part 1; `RecordInboundWebhook` in FIX-ECO-002.
- **Options.** (A) Verified by the partner adapter's verifier, deduplicated by the partner's event id, recorded by `RecordInboundWebhook` with its normalized content, and applied only to `ecosystem` state; other domains learn only through Ecosystem's events; an unverifiable or unknown delivery is refused before any statement. (B) As A, with direct effects in other domains through their public commands (not recommended: hidden cross-domain write paths, specification section 10).
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** No integrations route is composed: every delivery under `/webhooks/integrations/` is refused as not found, as the payments ingress does without a provider (`apps/api/src/routes/payments-webhook.ts:43-46`).

### OD-W10-11 Integration health and automatic degrade (lead (product mechanics); the values are the owner's)

- **Question.** When does an `ACTIVE` integration become `DEGRADED`, and does it recover by itself?
- **Why.** The machine has `ACTIVE -> DEGRADED -> ACTIVE` (section 5) and a `PartnerHealthCheck` job (section 16), but no threshold; thresholds must not be ungoverned constants (section 14).
- **Blocks.** Nothing; FIX-ECO-004's job runs with the placeholder.
- **Options.** (A) The health check records results; automatic degrade and recovery use a versioned policy value; until a value is named, only a staff command degrades, recovers or disables. (B) A fixed engineering default (not recommended: an invented threshold).
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** No automatic transition; results are recorded; a staff member acts.

### OD-W10-12 Entitlements (lead (product mechanics))

- **Question.** What does a `PartnerEntitlement` grant, and what is the default?
- **Why.** Invariant 6: "Partner entitlements constrain API/data access." No source lists entitlement kinds.
- **Blocks.** FIX-ECO-002.
- **Options.** (A) A closed list of entitlement keys (per event type, and later per API scope), granted per partner with a version, a granting staff member and a reason, audited; deny by default; a revoked entitlement stops the next delivery. (B) Free-form scopes (not recommended).
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** No entitlement exists except the scripted partner's test event in Development and Staging.

### OD-W10-13 Administration before the Management screen (lead (process); precedent OD-W6-08, OD-W5-02)

- **Question.** FIX-MGMT-009 needs FIX-MGMT-001 (Wave 8). Until then, who configures and disables integrations, and how?
- **Why.** Every Ecosystem command is privileged (Management specification section 17); the `/manage` routes exist only once FIX-ECO-002 and 005 merge.
- **Blocks.** Running the scripted partner on Staging before FIX-MGMT-009.
- **Options.** (A) A named engineer uses an audited staff script calling the `/manage` routes, with a two-factor sign-in within the recent-sign-in window, a reason and an audit record for every action (the OD-W6-08 shape, `founder-round-18.md` item 5). (B) Wait for FIX-MGMT-009.
- **Engineering recommendation.** A, test data only.
- **Placeholder until decided (fails closed).** B: no integration is configured on Staging before FIX-MGMT-009.

### OD-W10-14 Failure fallback before Operations (lead (process); precedent OD-W7-19)

- **Question.** When an integration fails in a way that needs a person (a delivery reaches `FAILED_FINAL`, an inbound delivery cannot be normalized, a reconciliation finds a difference), and the Operations domain (Wave 8) does not yet exist, who learns of it and how?
- **Why.** Section 20 requires an `OpsCase`; Operations is Wave 8, not yet planned (outline H-10). The lead adopted an audited-script fallback for Engagement (`founder-round-19.md`, OD-W7-19).
- **Blocks.** FIX-ECO-005; FIX-VS-012 Part 2.
- **Options.** (A) A staff list query of items needing a person, read through the audited script, with each resolution recorded through a governed command and audited; linked to an `OpsCase` once Operations exists. (B) Wait for Operations.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** Failed items stay in their state, are never retried or resolved automatically, and are listed by a staff query.

### OD-W10-15 Documents, manuals and partner warranty data (lead (product mechanics); re-hand, correction W10-C7)

- **Question.** Two Wave 7 requirements point documents, manuals, document extraction and partner warranty data at "Ecosystem, Wave 10" (`docs/requirements/wave-7/FIX-HO-016.md:87`; `docs/requirements/wave-7/FIX-HOME-009.md:90`). Does Wave 10 build them?
- **Why.** Documents are Home Intelligence's (`AttachPropertyDocument`, `docs/04-domains/02-home-intelligence.md` section 7); Ecosystem owns no document entity; FD-13 limits warranty records to what the homeowner types in.
- **Blocks.** Nothing.
- **Options.** (A) Not in Wave 10: recorded as unscheduled Home Intelligence work with no row (W10-C7). (B) A new Home Intelligence row for homeowner-uploaded documents (private storage, a retention class under FD-14 F-4, counsel); a new row is a catalog change.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** No document entity, upload or extraction exists.

### OD-W10-16 Where integration jobs run (lead (deployment); a new service would be spend and is asked)

- **Question.** Do `IntegrationSync`, `WebhookDeliveryRetry`, `CatalogSync`, `PartnerHealthCheck` and `ExternalIdentifierReconciliation` run in the existing `fixora-worker`, or in a new service?
- **Why.** CLAUDE.md fixes three backend deployables; Day-4 lists `integration-workers` only in its target landscape (`docs/02-architecture/day4-target-architecture.md` section 47, line 2265); a new Railway service is new spend.
- **Blocks.** Nothing.
- **Options.** (A) In `fixora-worker`, in their own queues with per-integration concurrency and timeouts so a slow partner cannot starve core jobs. (B) A new `fixora-integrations-worker` service (spend; an ADR).
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** A: no new service is created.

## 3. Carried from earlier registers (references only)

- **OD-W7-05** maintenance source (OPEN; `docs/execution/wave-7/founder-decisions-needed.md`): manufacturer intervals are not supplied by Wave 10 under OD-W10-03 A and OD-W10-05 A; the placeholder stands.
- **FD-13** warranty and insurance language (decided at the rule level, round 19): partner warranty data would re-open it (OD-W10-05, OD-W10-15).
- **FD-14 statement 1 and follow-up F-4**: no partner-sharing consent (OD-W10-04); retention of Ecosystem records (OD-W10-07).
- **OD-SEC-002-01 and OD-SEC-002-02**: edge values of the `api-partner` surface; unused while OD-W10-08 is A.
- **OD-0012-3** management role (`docs/adr/ADR-0012-role-vocabulary.md:144`): settled with FIX-MGMT-001; FIX-MGMT-009 follows it.
- **OD-W6-08** and **OD-W7-19**: precedents for OD-W10-13 and OD-W10-14.
- **ADR-0019** (accepted 2026-11-25): the rule that a provider call is written down before it is sent and never repeated blind, for payments; the FIX-ECO-006 plan states whether outbound deliveries follow it as is or need their own record.
- **The `webhook-receipt-marker` retention class** (`platform/retention/src/registry.ts:239-247`): activated by the requirement that binds the first webhook provider (W10-C9).
