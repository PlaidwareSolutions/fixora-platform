# FIXORA
# Founder Decisions Needed for Wave 3

**Status:** DRAFT. Nothing here is approved. The owner is asked only through the Wave 2 lead, in one batch.
**Register:** OD-W3-01 to OD-W3-14 are defined, with options, in `docs/execution/wave-2/founder-decisions-needed.md` section 4 and the outline. This file does not repeat them: it records what the early-start build found and adds the new items.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor.

## 1. What the build found about the existing register

| ID | Register says | Found |
| --- | --- | --- |
| OD-W3-07 | Blocks FIX-SUP-001 | It does not. Roles are Customer & Identity assignments (ADR-0012 R8), and Supply stores no role. Only the sole-proprietor question touches the schema (see OD-SUP-001-02 and the note below). It still blocks the Identity row, FIX-SUP-002's organization checks, FIX-CON-001 and FIX-CON-011 |
| OD-W3-02 | Blocks FIX-SUP-003 states | It does not block the states. Required credentials are an input to the eligibility check; with none supplied the answer is "not eligible" |
| OD-W3-05 | Blocks `PAYMENT_PENDING` for real activation | Confirmed. The gate exists and refuses until FIX-SUP-002 can supply a satisfied decision |
| OD-W3-09 | Keep everything until decided | Adopted as the placeholder class `SUPPLY_RETENTION_UNDECIDED`, with no duration |

Sole proprietors: `technicians.contractor_id` is required. That fits the proposed default of OD-W3-07 (a one-person organization). A different answer needs one small expand migration.

## 2. New decisions

### OD-SUP-001-01 Shape of `MinimumTicket` (founder; FD-12)

- **Question.** Is a minimum ticket set by Fixora, the contractor or the technician, per what, and in what currency?
- **Why.** It is an owned entity (specification section 3), and FD-12 lists it as open.
- **Blocks.** The amount column only. The table exists and stores no figure.
- **Recommendation.** Decide with OD-W3-05. No build work waits on it before FIX-CON-007.

### OD-SUP-001-02 The organization scope id (founder, with the ADR-0012 R9 amendment)

- **Question.** ADR-0012 R8 needs an `organization` scope id. Which record is the organization?
- **Options.** (A) `supply.contractors.id`: no new entity. (B) A separate organization record in Customer & Identity, which a contractor then references.
- **Blocks.** Nothing in FIX-SUP-001 or 003. It blocks the proposed Identity row (W3-C1) and FIX-SUP-002.
- **Recommendation.** A. `IDS` lists membership under Identity but names no organization entity, and the contractor is the only organization Wave 3 has. A later partner kind would amend the ADR.

### OD-SUP-003-01 Revoked credentials (founder)

- **Question.** Invariant 3 says "expired/revoked credentials must remove eligibility", and the credential machine has no revoked state. How is a licence revoked mid-term recorded?
- **Options.** (A) Add a `REVOKED` state from `VERIFIED` and `EXPIRING`, with a new operation: an amendment and an expand migration. (B) Treat revocation as a Trust & Risk eligibility block (FIX-RISK-010), so the credential row stays as it was. (C) Reuse `REJECTED` from `VERIFIED`: simplest, but it blurs "never valid" and "stopped being valid".
- **Blocks.** Recording a revocation. Until then a revoked credential stays `VERIFIED` until it expires, unless a block is placed once FIX-RISK-010 exists.
- **Recommendation.** A: the audit trail stays on the credential. Needed before any real technician is activated.

### OD-SUP-003-02 Leaving `SUSPENDED`, `INACTIVE` and `REJECTED` (founder)

- **Question.** Can a suspended technician return, can an inactive one come back, can a rejected one re-apply, and who decides?
- **Why.** The specification lists them as exceptions and defines no way out. The build has no such row: `SUSPENDED` can only go to `INACTIVE`; `INACTIVE` and `REJECTED` are terminal. So today a suspension can end only in termination, a wrongly suspended technician has no remedy, and a technician still in onboarding cannot be held at all, only deactivated. These are operating rules the build had to pick to stay closed; the founder may want others.
- **Blocks.** Reinstatement only, which also touches FIX-RISK-012 (manual overrides).
- **Recommendation.** Suspended returns to `ACTIVE` through a person with a recorded reason, after the same eligibility check; inactive and rejected start a new onboarding. Needed before the paid pilot.

### OD-SUP-003-03 Credentials with no expiry (founder with counsel)

- **Question.** Does any required credential have no expiry date?
- **Why.** The machine ends in `EXPIRED`, and a credential counts as current only with an expiry time in the future. The build refuses to verify a credential with no expiry.
- **Blocks.** Verifying such a credential. Answer with OD-W3-02.
- **Recommendation.** Keep the refusal unless the OD-W3-02 list names one; if it does, add a per-credential review date instead of "never".

### Added to OD-W3-11: credential review needs a document (founder; goes with OD-W3-11)

- **Question.** May a person verify a credential with no uploaded document, for example by checking a state licence lookup?
- **Why.** The build refuses to verify a credential without a confirmed upload. That fails closed, but it is an operating rule, and it closes off a manual-only review path.
- **Recommendation.** Keep the refusal; if lookups are wanted, record the lookup as evidence.

### Added to OD-W3-02: a trade with no required credential (founder with counsel)

- **Why.** An empty requirement set counts as "no requirements", so nobody is eligible. A trade that truly needs no credential could not be activated.
- **Recommendation.** Keep it; every supported trade names at least one credential or the rule is changed then.

## 3. Catalog corrections and amendments

W3-C1 to W3-C5 (outline section 8) stay proposals; the catalog is unchanged. The specification amendments the early-start branches carry are recorded as dated amendments on those branches for the lead to accept or drop:

- FIX-SUP-001: `License` and `InsurancePolicy` are detail records of a `Credential`, which holds their state; `InsurancePolicy` is held by contractors only.
- FIX-SUP-003: the entry states of `REJECTED`, `SUSPENDED` and `INACTIVE`; invariant 4 extended to everyone of the contractor and to credential decisions; `EXPIRING` counts as current until its time.
