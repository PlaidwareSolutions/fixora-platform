# FIX-ID-008 - Customer & Identity: contact addresses for delivery

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 06 of 18 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`). Added by correction W7-C8 in founder round 19.
**Priority:** P1
**Owner:** customer-identity
**Participating domains:** Customer & Identity
**Client applications:** Homeowner (through FIX-HO-017, if the plan adds the entry screen there)
**Dependencies:** FIX-ID-002, FIX-ID-004, FIX-ID-005, FIX-ID-006
**Required reading:** Customer & Identity Domain Specification (`docs/04-domains/01-customer-identity.md`), sections 3, 6, 7, 8, 18 and amendments; migration `0006_identity-foundation.sql` (`identity.user_profiles`, "contact fields arrive additively with the first flow that uses them"); FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`); ADR-0011, ADR-0012, ADR-0014, ADR-0017; OD-HO-001-04 record (sign-in methods); FIX-ID-002 and FIX-ID-006 records; Architecture Constitution section 14; `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give Fixora a verified email address for each person who will receive email, owned by Customer & Identity, so Engagement can address a message through a port without reading the sign-in provider's data or another domain's tables (outline G-5).

## User / Actor

The signed-in person (their own address); system actors of Engagement reading it through a port at delivery time.

## Preconditions

- Every dependency is DONE.
- OD-W7-03 is decided (in-app plus email; round 19). No phone number is in scope.

## Primary Flow

1. Add a contact-address record for the user (email only), with its verification state and the instant it was verified; whether the verified sign-in email may seed it, and how, is set by the plan against ADR-0011 and the OD-HO-001-04 record, never by Engagement calling the identity provider.
2. Add the commands and queries to set, verify and read one's own contact address, and a port that returns a delivery address only when it is verified and the account is `ACTIVE`.
3. Include the address in the privacy export (FIX-ID-006) and remove it in account deletion through the ADR-0017 protocol.
4. Publish the change through Customer & Identity's events as the plan decides.

## Business Rules / Invariants

- Only Customer & Identity writes the address; Engagement reads it through the port at delivery time and stores no copy (Engagement invariant 1).
- An unverified, missing or unknown address answers "no address": nothing is sent (fails closed).
- No phone number, SMS or push token is stored (OD-W7-03).
- Audit records name the person by internal id only; the address never appears in logs or audit payloads.

## Policy Decisions

None.

## Authorization

Server-side; a person reads and sets only their own address. The port is callable only by registered Engagement system actors.

## API Contracts

Set by the plan: the route list, DTOs and error codes, added to `contracts/api/openapi.yaml`.

## Events Published

Set by the plan (an existing Customer & Identity event or a new one, registered with its classification).

## Events Consumed

None new.

## Background Jobs

None, unless the plan finds verification needs one.

## Data Changes

One migration adding the contact-address columns or table in `identity`, with its retention class at the deferred value (OD-W7-14).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-ID-002 and FIX-ID-006 records. Verification sending is itself an email: until FIX-ENG-006 is switched on, verification runs only in test environments with test addresses.

## Acceptance Criteria

- [ ] The port returns an address only when verified and the account is `ACTIVE` (tested for each other state).
- [ ] The address appears in the privacy export and is removed by account deletion (tested).
- [ ] No log, audit row or event payload contains the address (tested).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Sending email (FIX-ENG-006).
- Phone numbers and SMS (not in Wave 7).

## Open Decisions

OD-W7-12 (consent and opt-out), OD-W7-14 (retention).

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
