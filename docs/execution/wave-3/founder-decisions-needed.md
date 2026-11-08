# FIXORA
# Founder Decisions Needed for Wave 3

**Status:** Updated 2026-11-07 after founder rounds 6 and 7. The Wave 3 sequence and outline are approved as they stand; the entries below say which decisions the founder answered, which the lead adopted under the owner's standing auto-adopt rule (recorded as such, not as founder answers), and which stay open. The owner is asked only through the Wave 2 lead, in one batch.
**Register:** OD-W3-01 to OD-W3-14 are defined, with options, in `docs/execution/wave-2/founder-decisions-needed.md` section 4 and the outline. This file does not repeat them: it records what the early-start build found and adds the new items.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor.

## 1. What the build found about the existing register

| ID | Register says | Found |
| --- | --- | --- |
| OD-W3-07 (decided 2026-11-07, round 6 item 4: the proposed default, a sole proprietor is a one-person organization) | Blocks FIX-SUP-001 | It does not. Roles are Customer & Identity assignments (ADR-0012 R8), and Supply stores no role. Only the sole-proprietor question touches the schema (see OD-SUP-001-02 and the note below). It blocked the Identity row (now `FIX-ID-007`), FIX-SUP-002's organization checks, FIX-CON-001 and FIX-CON-011 |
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

**Decided 2026-11-07 (founder, round 6 item 4): option A, `supply.contractors.id`.** The ADR-0012 R9 amendment is recorded the same day. It no longer blocks FIX-SUP-002 beyond `FIX-ID-007` (sequence 03). The options and recommendation below stay as the record.

- **Question.** ADR-0012 R8 needs an `organization` scope id. Which record is the organization?
- **Options.** (A) `supply.contractors.id`: no new entity. (B) A separate organization record in Customer & Identity, which a contractor then references.
- **Blocks.** Nothing in FIX-SUP-001 or 003. It blocks the proposed Identity row (W3-C1) and FIX-SUP-002.
- **Recommendation.** A. `IDS` lists membership under Identity but names no organization entity, and the contractor is the only organization Wave 3 has. A later partner kind would amend the ADR.

### OD-SUP-003-01 Revoked credentials (founder)

**Adopted by the lead 2026-11-07 under the owner's standing auto-adopt rule (option A, recommended): not a founder answer.** A `REVOKED` state is added later, as an amendment and an expand migration, and before any real technician is activated. The founder may overrule it.

- **Question.** Invariant 3 says "expired/revoked credentials must remove eligibility", and the credential machine has no revoked state. How is a licence revoked mid-term recorded?
- **Options.** (A) Add a `REVOKED` state from `VERIFIED` and `EXPIRING`, with a new operation: an amendment and an expand migration. (B) Treat revocation as a Trust & Risk eligibility block (FIX-RISK-010), so the credential row stays as it was. (C) Reuse `REJECTED` from `VERIFIED`: simplest, but it blurs "never valid" and "stopped being valid".
- **Blocks.** Recording a revocation. Until then a revoked credential stays `VERIFIED` until it expires, unless a block is placed once FIX-RISK-010 exists.
- **Recommendation.** A: the audit trail stays on the credential. Needed before any real technician is activated.

### OD-SUP-003-02 Leaving `SUSPENDED`, `INACTIVE` and `REJECTED` (founder)

**Adopted by the lead 2026-11-07 under the owner's standing auto-adopt rule (the recommendation): not a founder answer.** A suspended technician returns to `ACTIVE` through a person with a recorded reason, after the same eligibility check; an inactive or rejected one starts a new onboarding. Built before the paid pilot. The founder may overrule it.

- **Question.** Can a suspended technician return, can an inactive one come back, can a rejected one re-apply, and who decides?
- **Why.** The specification lists them as exceptions and defines no way out. The build has no such row: `SUSPENDED` can only go to `INACTIVE`; `INACTIVE` and `REJECTED` are terminal. So today a suspension can end only in termination, a wrongly suspended technician has no remedy, and a technician still in onboarding cannot be held at all, only deactivated. These are operating rules the build had to pick to stay closed; the founder may want others.
- **Blocks.** Reinstatement only, which also touches FIX-RISK-012 (manual overrides).
- **Recommendation.** Suspended returns to `ACTIVE` through a person with a recorded reason, after the same eligibility check; inactive and rejected start a new onboarding. Needed before the paid pilot.

### OD-SUP-003-03 Credentials with no expiry (founder with counsel)

**Adopted by the lead 2026-11-07 under the owner's standing auto-adopt rule (keep the refusal): not a founder answer.** Whether any required credential has no expiry stays with OD-W3-02, which is open.

- **Question.** Does any required credential have no expiry date?
- **Why.** The machine ends in `EXPIRED`, and a credential counts as current only with an expiry time in the future. The build refuses to verify a credential with no expiry.
- **Blocks.** Verifying such a credential. Answer with OD-W3-02.
- **Recommendation.** Keep the refusal unless the OD-W3-02 list names one; if it does, add a per-credential review date instead of "never".

### Added to OD-W3-11: credential review needs a document (founder; goes with OD-W3-11)

**Adopted by the lead 2026-11-07 under the owner's standing auto-adopt rule (keep the refusal; a lookup would be recorded as evidence): not a founder answer.** OD-W3-11 itself stays open.

- **Question.** May a person verify a credential with no uploaded document, for example by checking a state licence lookup?
- **Why.** The build refuses to verify a credential without a confirmed upload. That fails closed, but it is an operating rule, and it closes off a manual-only review path.
- **Recommendation.** Keep the refusal; if lookups are wanted, record the lookup as evidence.

### Added to OD-W3-02: a trade with no required credential (founder with counsel)

**Adopted by the lead 2026-11-07 under the owner's standing auto-adopt rule (keep the refusal): not a founder answer.** OD-W3-02, OD-W3-03 and OD-W3-09 and every money, legal or threshold value stay open.

- **Why.** An empty requirement set counts as "no requirements", so nobody is eligible. A trade that truly needs no credential could not be activated.
- **Recommendation.** Keep it; every supported trade names at least one credential or the rule is changed then.

## 3. Catalog corrections and amendments

**W3-C1 is applied** (round 7 item 1, 2026-11-07): the catalog row `FIX-ID-007`. **W3-C2 to W3-C5 (outline section 8) stay proposals**; no other Wave 3 row changed. The specification amendments the early-start branches carried were recorded as dated amendments for the lead to accept or drop; **the lead accepted both on 2026-11-07** (under the owner's delegation of specification amendments, recorded here, not as founder answers):

- FIX-SUP-001: `License` and `InsurancePolicy` are detail records of a `Credential`, which holds their state; `InsurancePolicy` is held by contractors only.
- FIX-SUP-003: the entry states of `REJECTED`, `SUSPENDED` and `INACTIVE`; invariant 4 extended to everyone of the contractor and to credential decisions; `EXPIRING` counts as current until its time.

## 4. Founder rounds 6 and 7 (2026-11-07), as they touch Wave 3

Founder answers (all the recommended options):

- The Wave 3 sequence and outline are approved as they stand on `main`. W3-C2 to W3-C5 stay proposals.
- OD-SUP-001-02 option A: the organization scope id is `supply.contractors.id`, with the ADR-0012 R9 amendment of 2026-11-07.
- OD-W3-07 takes its proposed default: a sole proprietor is a one-person organization.
- Round 7 item 1: one new Wave 3 catalog row, `FIX-ID-007` (W3-C1), sequence 03. The catalog is 227 rows, Wave 3 = 26.
- OD-W3-14 option A: the inviter copies a one-time link. The lifetime of OD-W3-08 stays a placeholder setting, undecided (decided 2026-11-08, round 8: 7 days; section 5).

Adopted by the lead, not founder answers (see the entries above): OD-SUP-003-01 option A, OD-SUP-003-02, OD-SUP-003-03 and the additions beside OD-W3-02 and OD-W3-11 (keep the refusals), and acceptance of the FIX-SUP-001 and FIX-SUP-003 specification amendments.

Still open: OD-W3-01 to -06, -09, -10, -11, -12 and -13, and every money, legal or threshold value. Decided 2026-11-08 (round 8, section 5): OD-W3-08 is 7 days, and one organization may have more than one `contractor_admin` user.

## 5. Founder round 8 (2026-11-08)

Asked by the lead in one batch, answered by the founder the same day (the recommended options throughout; the catalog question took all four items):

- **OD-W3-08:** an invitation link lives **7 days**; single use and revocation are unchanged. Setting the value in the environment templates and the deployed environments is engineering work owed.
- **`contractor_admin` multiplicity (raised by FIX-ID-007):** one organization may have **more than one** `contractor_admin` user; no schema change is needed.
- **W3-C2 to W3-C5 approved and applied** (outline section 8): the Wave 3 catalog rows carry their real dependencies; FIX-TECH-002 to 004 moved to Wave 4, FIX-CON-009 to Wave 5 and FIX-CON-010 to Wave 6, all still DRAFT (Wave 3 = 21, Wave 4 = 14, Wave 5 = 23, Wave 6 = 12); the interim credential-review path, once OD-W3-11 defines it, is recorded as the “Operations fallback” exit evidence rather than pulling FIX-OPSW-007 forward; and until Commerce ships, `PAYMENT_PENDING` is satisfied by a manual confirmation recorded by a person with authority (actor, reason, time), which FIX-SUP-002’s activation gate reads.
- **Pilot communities and ZIP codes (FD-01 F-1 and F-4):** decided later the same day. The pilot is a six-community cluster in the Richmond pocket: Aliana, Old Orchard, Windsor Estates and Shiloh Lake Estates (ZIP 77407), with Harvest Green and Pecan Grove (ZIP 77406); the service zone is the ZIP list 77406 and 77407 (the FD-01 record carries the amendment from two communities to the cluster). The region stays waitlist-only until the placeholder market is replaced by the real seeded geography.
- Cross-wave items answered the same round (recorded in the Wave 2 register and ADR-0014): the staff factor rule ratified; `revokeRole`, `suspendUser` and `retirePolicyVersion` join the 15-minute recent sign-in list; the advisory passkey gate stands until a pre-beta ADR; Cloudflare Access is the edge direction for staff hosts (ADR owed); media limits (OD-W2-02) and the $50 monthly AI ceiling (OD-W2-12) decided; the AI vendor evidence table is committed at `docs/01-business/founder-decisions/ai-vendor-evidence-2026-11.md` with the bake-off shortlist rule (no outright public-page failure; the founder confirms the final list before any account is created).

## 6. FIX-SUP-002 findings (2026-11-08)

The command and query layer was built (`docs/implementation/FIX-SUP-002-plan.md`). Nothing below is a founder answer; each placeholder fails closed.

### New: OD-SUP-002-01 Credential document types and size (founder)

- **Question.** Which file types and what maximum size may a contractor upload as credential evidence?
- **Why.** `RequestCredentialEvidenceUpload` needs the limits before it issues a signed link. The media limits of OD-W2-02 are for homeowner photos and clips and do not cover a PDF of a licence.
- **Blocks.** Issuing any evidence upload link. While the limits are unset the command answers `SUPPLY_EVIDENCE_LIMITS_NOT_SET` (and `SUPPLY_STORAGE_UNAVAILABLE` where no object store is composed). Without a confirmed upload a credential cannot be verified (G-5).
- **Recommendation.** Decide with OD-W3-11 (the credential review path), which also settles whether a reviewer reads the document.

### Placeholders this requirement leaves, by register ID

| ID | Placeholder | Behaviour |
| --- | --- | --- |
| OD-W3-02 | The required-credential list: the requirement-set port answers `null` until FIX-RISK-013 defines how one is published | Nobody is eligible and nobody activates |
| OD-W3-04 | No background-check provider: the production port refuses | `SUPPLY_BACKGROUND_CHECK_UNAVAILABLE` |
| OD-W3-05 | The real payment rule (Commerce): the recorded manual confirmation stands in (round 8) | The step is satisfied only by a staff record |
| OD-W3-10 | Training and sandbox content: both steps take a policy gate; no policy is declared | Refused and routed to a person |
| OD-W3-11 | The interim credential review path: evidence is not readable by a reviewer (no read link is issued) | Deferred; the "Operations fallback" evidence waits on it |
| OD-SUP-002-01 | Credential document limits (above) | `SUPPLY_EVIDENCE_LIMITS_NOT_SET` |
| FIX-RISK-010 | The eligibility block feed | Block state is `UNKNOWN`, a problem |

### Engineering follow-ups owed (not founder items)

- The database still allows one active `contractor_admin` per organization (migration `0030`, `organization_admin_unique_check`); founder round 8 allows several. An Identity migration lifting that guard is owed (FIX-ID follow-up). Supply assumes no single administrator.
- `ORGANIZATION_INVITATION_LIFETIME_MS` (7 days) is still unset in the environment templates and the deployed environments.
- FIX-CON-004 should tie the technician slot to the Identity invitation (hand-off H-10 of the FIX-SUP-002 plan): today any technician-role member of the same contractor can claim any open `INVITED` slot of it.

