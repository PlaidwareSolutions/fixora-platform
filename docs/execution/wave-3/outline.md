# FIXORA
# Wave 3 Outline: Supply / Technician Onboarding

**Status:** Approved by the owner on 2026-11-07 (founder round 6, item 4), as it stands on `main`, as the outline for planning; it is not a plan. **W3-C2 to W3-C5 were approved and applied on 2026-11-08 (founder round 8).** W3-C1 is applied as the catalog row `FIX-ID-007` (round 7, item 1). Requirement drafts exist in `docs/requirements/wave-3/`; no prompts or manifest exist yet for Wave 3.
**Source of the wave:** Master Requirements Catalog section 2 ("3 | Supply / Technician Onboarding"); revised roadmap section 11 (Phase E, "Vertical Slice 2: Technician Supply & Qualification"; exit gate: "Operations fallback"); Marketplace & Supply Domain Specification (`docs/04-domains/04-marketplace-supply.md`); Contractor and Technician App Specifications.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor. Open decisions are named in `docs/execution/wave-2/founder-decisions-needed.md` as `OD-W3-nn`.

## 1. What Wave 3 is for

A licensed, insured technician, invited by a contractor company, is onboarded, verified, checked against policy-driven eligibility and activated, with a manual fallback when automation cannot decide (revised roadmap section 11). The state machine is in specification section 5: `INVITED -> PROFILE_STARTED -> IDENTITY_PENDING -> DOCUMENTS_PENDING -> PAYMENT_PENDING -> TRAINING_PENDING -> SANDBOX_TEST -> REVIEW -> APPROVED -> ACTIVE`, with `REJECTED`, `SUSPENDED`, `INACTIVE`, and the credential states `SUBMITTED -> VERIFYING -> VERIFIED | REJECTED`, `VERIFIED -> EXPIRING -> EXPIRED`.

FD-01 statement 5 requires the two pilot communities to be named **before Wave 3 supply onboarding begins** (follow-ups F-1, F-4). That is the first hard gate of the wave.

## 2. The 25 original catalog rows (26 with FIX-ID-007)

Count check: SUP-001 to 005 (5), RISK-010, 012, 013 (3), VS-003 (1), TECH-001 to 004 (4), CON-001 to 012 (12) = 25, which matched the catalog and the progress report (`wave_totals: 3=25`) until 2026-11-07, when `FIX-ID-007` was added: 26 (`wave_totals: 3=26`).

"Catalog deps" is the catalog's column (`-` is shown as `-`). "Real dependencies" are derived from the specifications, ADR-0011's port graph and the Wave 1 requirement files; "W2" means a Wave 2 requirement.

| ID | Title | Catalog deps | Real dependencies | Remark |
|---|---|---|---|---|
| FIX-SUP-001 | Marketplace Supply: schema, aggregate and repository foundation | - | FIX-DATA-002, 003, 004, FIX-SEC-003, FIX-ID-001, ADR-0012 (partner roles) | Creates the `supply` schema; credential objects live under `contractors/*/credentials`, `technicians/*/credentials` |
| FIX-SUP-003 | State-machine and invariant enforcement | FIX-SUP-001 | FIX-SUP-001 | Onboarding and credential machines; invariant 4 (a contractor admin cannot approve their own eligibility) |
| FIX-SUP-002 | Command/query application layer | FIX-SUP-001 | FIX-SUP-001, 003, FIX-ID-002, FIX-ID-005, FIX-RISK-002, FIX-HOME-006, FIX-API-003, 004, ADR-0011, ADR-0012 and its R9 amendment | Ports: Identity (organization membership), Trust & Risk (`EvaluatePolicy`, hold query); geography by route (FIX-HOME-006) |
| FIX-SUP-004 | Canonical events and consumers | FIX-SUP-002, FIX-EVT-002 | FIX-SUP-002, FIX-ID-004, FIX-RISK-004, FIX-DATA-007, FIX-EVT-001, 002, 004 | Consumes `POLICY_VERSION_ACTIVATED`, `ELIGIBILITY_BLOCK_CREATED` and `_CLEARED`; `CLAIM_OPENED` has no producer before Wave 6 |
| FIX-SUP-005 | Authorization, policy, audit and failure tests | FIX-SUP-002 | FIX-SUP-002, 004, FIX-ID-005, FIX-RISK-010, FIX-RISK-013 | Organization scope in the `Authorizer` |
| FIX-RISK-010 | Trust & Risk: eligibility blocks | FIX-RISK-002, FIX-SUP-004 | FIX-RISK-002, 004, FIX-SUP-004 (`CREDENTIAL_EXPIRED`) | Hard eligibility before ranking (Constitution section 12) |
| FIX-RISK-013 | Trust & Risk: compliance decisions | FIX-RISK-002, FIX-SUP-004 | FIX-RISK-002, 010, FIX-SUP-004; values OD-W3-02, OD-W3-03 | Needs approved credential and insurance policy values |
| FIX-RISK-012 | Trust & Risk: manual overrides | FIX-RISK-002, FIX-RISK-010 | FIX-RISK-010, 013, ADR-0014 (15-minute recent sign-in for credential overrides) | Actor, authority, reason, before and after, audit (invariant 4) |
| FIX-VS-003 | Technician onboarding end-to-end | FIX-SUP-001 | All SUP rows, FIX-RISK-010, 012, 013, FIX-CON-001 to 007, FIX-TECH-001, FIX-ID-007 (the Identity organization work, section 3) | Exit proof of the wave |
| FIX-TECH-001 | Authentication and technician context | - | FIX-HO-001 (shell, generated client, session, E2E harness patterns), FIX-SUP-002, FIX-ID-005, ADR-0013, ADR-0014, FIX-ID-007 (the Identity organization work) | Technician session 12 hours (OD-HO-001-04) |
| FIX-TECH-002 | Job-offer inbox | - | **FIX-FUL-001 to 005 (Wave 4)**, FIX-SUP-005 | Offers do not exist before Fulfillment |
| FIX-TECH-003 | Job-offer accept/decline | - | **FIX-FUL-002, 004 (Wave 4)** | Atomic acceptance is Fulfillment's (technician specification journey 1) |
| FIX-TECH-004 | Schedule and appointment detail | - | **FIX-FUL (Wave 4)** | Appointments are Fulfillment's |
| FIX-CON-001 | Contractor authentication/org context | - | FIX-HO-001 patterns, FIX-SUP-002, FIX-ID-005, ADR-0013, FIX-ID-007 (the Identity organization work) | The app shell for `apps/contractor` |
| FIX-CON-002 | Company profile/onboarding | - | FIX-CON-001, FIX-SUP-002, OD-W3-01 (FD-05) | Agreement acceptance record |
| FIX-CON-003 | Technician roster | - | FIX-CON-001, FIX-SUP-002 | |
| FIX-CON-004 | Invite/remove technician | - | FIX-CON-003, FIX-SUP-002 (`InviteTechnician`), Identity invitations, OD-W3-08, OD-W3-14 | Member removal was deferred to "the wave that ships invitations" (Wave 1 sequence, 2026-11-02 OD-ID-003-02) |
| FIX-CON-005 | Credential/license management | - | FIX-CON-001, FIX-SUP-002, FIX-DATA-004, FIX-RISK-013, OD-W3-02, OD-W3-09, OD-W3-11 | Private upload; "uploaded does not mean approved" |
| FIX-CON-006 | Insurance management | - | As FIX-CON-005, OD-W3-03 | |
| FIX-CON-007 | Territories/service zones | - | FIX-CON-001, FIX-SUP-002 (`SetServiceZone`), FIX-HOME-006 coverage, OD-W3-06 | ZIP lists (FD-01 statement 6) |
| FIX-CON-008 | Availability overview | - | FIX-CON-001, FIX-SUP-002 | Needs availability to be set somewhere: the technician app has no Wave 3 row that sets it (gap G-3) |
| FIX-CON-009 | Job/performance reporting | - | **FIX-FUL (Wave 4), FIX-SVC (Wave 5)** | Reads assignments and completed work |
| FIX-CON-010 | Earnings/payout reporting | - | **FIX-COM-001 to 005 (Wave 6)**, OD-W3-05 | Commerce remains financial truth (contractor specification section 7, journey 5) |
| FIX-CON-011 | Contractor user/role management | - | FIX-CON-001, FIX-ID-005, FIX-ID-007 (the Identity organization work), OD-W3-07 | |
| FIX-CON-012 | Responsive/accessibility baseline | - | All CON screens built | Last in the contractor lane |

## 3. Gaps found while deriving dependencies

- **G-1, no Identity requirement in Wave 3 (closed 2026-11-07: `FIX-ID-007`, W3-C1 applied).** Organization membership, partner roles (`technician`, `contractor_admin`), organization-scoped authorization (ADR-0012 R9 says the `Authorizer` resolves platform scope only until "the first requirement that seeds such a role amends this ADR") and invitations to organizations are Customer & Identity work (`OrganizationMembership`, specification section 3), but the catalog has no Customer & Identity row after FIX-ID-006. Proposed correction: a new row for organization membership, partner roles and invitations, placed before FIX-SUP-002. Suggested lane C.
- **G-2, invitation delivery.** `InviteTechnician` and the household/organization invitation need a way to reach the invitee. Engagement (email) is Wave 7 (FIX-ENG-001 to 005). Options: the inviter copies a link (manual), the identity provider sends it, or Engagement is pulled forward. Decision OD-W3-14.
- **G-3, who sets availability.** `SetAvailability` is a Supply command; the contractor app shows an overview (FIX-CON-008) and the technician app's schedule row is a Wave 4 dependency. No Wave 3 screen sets availability. Proposed: FIX-CON-008 stays read-only and availability entry is added to the technician app with FIX-TECH-004 in Wave 4, or a contractor-side edit is added to FIX-CON-008 by amendment.
- **G-4, credential review has no tool until Wave 8.** The credential review workbench is FIX-OPSW-007 and the Operations domain is Wave 8, but the wave's exit is "Operations fallback". OD-W3-11, shares the answer of OD-W2-05.
- **G-5, rows that read later domains.** FIX-TECH-002 to 004 (Fulfillment, Wave 4), FIX-CON-009 (Fulfillment, Service Execution) and FIX-CON-010 (Commerce) cannot be finished in Wave 3. Proposed corrections: move FIX-TECH-002 to 004 to Wave 4, FIX-CON-009 to Wave 5 and FIX-CON-010 to Wave 6, or keep them with empty-state screens only (OD-W3-12). With them moved, Wave 3 has 20 rows.
- **G-6, payment readiness.** `PAYMENT_PENDING` needs Commerce provider onboarding status ("Commerce provider adapter for payout onboarding status where needed", specification section 11), but Commerce is Wave 6 and FD-11 (merchant of record) is open. OD-W3-05.
- **G-7, the `SANDBOX_TEST` and `TRAINING_PENDING` content** is defined by no source (OD-W3-10).
- **G-8, `CLAIM_OPENED`** is consumed by Supply (specification section 10) and has no producer before Wave 6; the consumer waits.
- **G-9, background-check provider** is a new vendor (OD-W3-04) and a new data processor.

## 4. Lanes (approved with this outline, 2026-11-07)

| Lane | Requirements, in order | Owner | Notes |
|---|---|---|---|
| A - Supply | FIX-SUP-001, 003, 002, 004, 005 | marketplace-supply | FIX-SUP-001 first and alone: it sets the `supply` layout |
| B - Trust & Risk | FIX-RISK-010, 013, 012 | trust-risk | After FIX-SUP-004 registers `CREDENTIAL_EXPIRED` |
| C - Identity | FIX-ID-007: organization membership, partner roles, invitations | customer-identity | Before FIX-SUP-002 and the app shells; includes the ADR-0012 R9 amendment (owner-approved ADR change) |
| D - Contractor app | FIX-CON-001, 003, 002, 004, 007, 005, 006, 011, 008, 012 | client/contractor | Starts on FIX-HO-001's shell patterns; one `apps/contractor` owner at a time |
| E - Technician app | FIX-TECH-001 (and 002 to 004 if kept) | client/technician | Shell only in Wave 3 if G-5 is accepted |
| F - Slice | FIX-VS-003, server-side part then browser and Staging part | marketplace-supply | Mirrors the two-part pattern of FIX-VS-001 |

Same concurrency convention as Waves 1 and 2 (proposed): one requirement alone first, then up to three in implementation, disjoint packages, file-ownership maps for `apps/api/src/bootstrap.ts`, the permission seed and `contracts/api/openapi.yaml`.

## 5. Entry gates

1. Wave 2 exit gate met.
2. Pilot communities named and ZIP lists recorded (OD-W3-06; FD-01 F-1 and F-4).
3. The Wave 3 plan, with its requirement files, approved by the owner.
4. Counsel has answered classification (OD-W3-01) before any real contractor is invited; not a gate for building.

## 6. Exit criteria (draft)

- A contractor company can be invited, can invite a technician, submit credentials and insurance as private objects, and see status, in Development and Staging.
- Eligibility is computed from current credentials, insurance, policy, skill, market and account status; an expired or revoked credential removes eligibility even when a projection is stale (specification section 6, invariants 1 and 3).
- A contractor administrator cannot approve their own eligibility (invariant 4).
- Credential decisions are audited; manual overrides record actor, authority, reason and before and after.
- The manual fallback works: ambiguity fails closed and reaches a person (specification section 17).
- `FIX-VS-003` passes in CI and on Staging.

## 7. Open decisions (all listed with options in `founder-decisions-needed.md`)

OD-W3-01 classification (FD-05, counsel); 02 credential rules (FD-06); 03 insurance (FD-07); 04 background checks (FD-08, vendor); 05 payment readiness and payout reporting (FD-10 to FD-12); 06 pilot communities and ZIPs (FD-01); 07 partner roles (OD-0012-2); 08 invitation validity and sent marker (OD-ID-002-01, OD-ID-003-01); 09 credential retention (FD-14 F-4); 10 training and sandbox content; 11 credential review before Operations exists; 12 rows that read later domains; 13 suspension thresholds (FD-09, later); and 14 invitation delivery (below).

### OD-W3-14 Invitation delivery before Engagement (founder; sequence)

- **Question.** How does an invited technician or contractor receive the invitation before the email service exists (Wave 7)?
- **Blocks.** FIX-CON-004, `InviteTechnician` in practice.
- **Options.** (A) The inviter copies a one-time link and sends it themselves: no vendor, works at pilot scale. (B) The identity provider sends it: ties invitations to the vendor. (C) Pull the Engagement email slice forward: a new provider and a catalog change.
- **Recommendation.** A for the pilot; it needs no vendor or spend. Founder and owner decide.

## 8. Catalog corrections (W3-C1 applied 2026-11-07; W3-C2 to W3-C5 applied 2026-11-08, round 8)

| # | Proposal | Reason |
|---|---|---|
| W3-C1 | Add the Identity organization work as a row (G-1) | **Applied 2026-11-07 (round 7, item 1): `FIX-ID-007`**. Supply, both apps and the slice depend on it |
| W3-C2 | Replace `-` and the short lists with the real dependencies of section 2 | Catalog column unreliable for the 16 client rows and most domain rows |
| W3-C3 | Move FIX-TECH-002 to 004 to Wave 4, FIX-CON-009 to Wave 5, FIX-CON-010 to Wave 6 (or keep as empty-state shells) | They read domains that do not exist in Wave 3 |
| W3-C4 | Record the interim credential-review path as the "Operations fallback" evidence, or pull FIX-OPSW-007 forward | Operations is Wave 8 |
| W3-C5 | State that `PAYMENT_PENDING` is satisfied by a manual confirmation until Commerce, or amend the state machine | Commerce is Wave 6 |

## 9. Specification amendments proposed (ADR-0012 R9 applied 2026-11-07; the others none applied)

- Marketplace & Supply specification section 10: mark `CLAIM_OPENED` as consumed from Wave 6.
- Marketplace & Supply specification section 11: Commerce readiness is a manual confirmation until Wave 6.
- ADR-0012 R9: the organization-scope amendment (**applied 2026-11-07**, with OD-SUP-001-02 option A).
- Contractor App Specification section 5: note the reports that wait for later domains.
- Technician App Specification section 5: availability entry (G-3).
