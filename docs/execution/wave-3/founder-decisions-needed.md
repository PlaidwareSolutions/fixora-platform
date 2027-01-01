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
- **Built so far (FIX-RISK-012, on its branch until merged).** The adopted semantics are applied in Trust & Risk: the override record for a reinstatement needs a person, a reason, a sign-in within 15 minutes, a suspended technician and a passed eligibility check; an inactive or rejected one is told to start a new onboarding. Marketplace Supply's `SUSPENDED` to `ACTIVE` row is not built, so a recorded reinstatement authorises nothing yet.
- **Recommendation.** Suspended returns to `ACTIVE` through a person with a recorded reason, after the same eligibility check; inactive and rejected start a new onboarding. Needed before the paid pilot.

### New: OD-SUP-003-04 Technician onboarding after an ended record (owner)

- **Area.** Marketplace Supply, onboarding and review. The question itself goes to the owner directly and is not written here.
- **Blocks.** Building the new onboarding that OD-SUP-003-02 adopts for an inactive or rejected technician. Until it is answered, the screens say that they cannot start again at that company yet.

### OD-SUP-003-03 Credentials with no expiry (founder with counsel)

**Adopted by the lead 2026-11-07 under the owner's standing auto-adopt rule (keep the refusal): not a founder answer.** Whether any required credential has no expiry stays with OD-W3-02, which is open.

**Counsel approved the implemented default (round 14, 2026-11-11):** the refusal is the approved default; the answer still comes with the OD-W3-02 list (values pending, OPEN).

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

**Counsel approved the implemented default (round 14, 2026-11-11):** keeping the refusal for a trade with no required credential is the approved default; the OD-W3-02 list is still to come (OPEN).

- **Why.** An empty requirement set counts as "no requirements", so nobody is eligible. A trade that truly needs no credential could not be activated.
- **Recommendation.** Keep it; every supported trade names at least one credential or the rule is changed then.

### New: OD-RISK-010-01 Eligibility block duration and auto-expiry (founder; raised by FIX-RISK-010)

- **Question.** Does an eligibility block ever end by itself (for example a fixed period for a manual block), or does it last until a person clears it?
- **Why.** Trust & Risk specification section 5 draws `ACTIVE -> CLEARED / EXPIRED` and section 16 lists an `EligibilityBlockExpiration` job, but no duration is decided. FIX-RISK-010 therefore stores no end time: the value is **absent** and the design fails closed.
- **Blocks.** The `EligibilityBlockExpiration` job and any writer of `EXPIRED` (the database refuses a block born `EXPIRED`, and the only change of an `ACTIVE` block is to `CLEARED`). Nothing else waits on it.
- **Status.** Decision pending; no threshold is proposed here. Until it is answered a block lasts until a person clears it.

### New: OD-SUP-RET-01 Retention of Supply records other than the credential documents (founder with counsel; raised by G-SUP-DEL-1, 2026-11-29)

- **Question.** (founder with counsel) Retention of Supply records other than the licence, insurance and background-check documents that OD-W3-09 covers: contractor and technician records, service profiles, skills, equipment expertise, job preferences, minimum tickets, availability, service zones, training records, manual onboarding confirmations, eligibility decisions and recalculation requests, contractor agreement acceptances, and the trade and skill reference codes: how long each is kept and what an account deletion does to them.
- **Why.** Found 2026-11-29 (G-SUP-DEL-1): 21 Supply tables shipped since Wave 3 (migrations 0029, 0031, 0033 and 0038) with no retention class. OD-W3-09 asks only about licence, insurance and background-check documents (counsel annex A-4), so it does not cover the rest; technicians are account holders, so the FD-14 deletion questions apply to their records too.
- **Blocks.** Activating any of these classes, and the erasure half of G-SUP-DEL-1 for these tables. Real customers (with G-SUP-DEL-1); not the build.
- **Placeholder until decided (fails closed).** A deferred class, never purged, reported held in a deletion run: each table is registered as a deferred class in `platform/retention/src/registry.ts` (blockedBy OD-SUP-RET-01), no retention job purges it and an account erasure erases nothing in it. A trigger refuses DELETE only on `supply.trades`, `supply.skills` and `supply.contractor_agreement_acceptances` (elsewhere no trigger refuses DELETE, although an in-schema foreign key may still refuse deleting a parent while child rows exist); the domain's own commands replace a technician's skills, equipment expertise, job preferences, minimum tickets and availability, and a contractor's or technician's service zones, by deleting the previous set.
- **Overlap with OD-W3-09 (answer them together).** The Wave 2 register (`docs/execution/wave-2/founder-decisions-needed.md`, OD-W3-09) says OD-W3-09 also blocks "deletion rules for technicians (they are users too)". That part overlaps this decision: what an account deletion does to a technician's records is one counsel answer covering both OD-W3-09 and OD-SUP-RET-01, so it must not be split across the two registers. Credentials of kind OTHER are filed under OD-W3-09: its title is credential and insurance documents, although counsel annex A-4 names only licence documents, insurance certificates and background-check outcomes.
- **See also.** FD-14 (follow-up F-4), OD-W3-09 (the documents: `supply.credentials`, `supply.licenses`, `supply.insurance_policies`, `supply.background_checks`, `supply.evidence_objects`, registered as deferred classes blocked by OD-W3-09), G-SUP-DEL-1 (`docs/execution/wave-5/founder-decisions-needed.md`).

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

Still open: OD-W3-01 to -06, -09, -10, -11, -12 and -13, and every money, legal or threshold value. **Round 14 (2026-11-11): OD-W3-01's approach is approved (wording pending); OD-W3-02, -03 and -09 have an approved approach but values pending.** **Round 16 (2026-11-14, `docs/01-business/founder-decisions/founder-round-16.md`): owner interims adopted while counsel's returns are awaited — OD-W3-02 the published Texas licensing requirements (cited evidence file), OD-W3-03 $1M/$2M general liability, OD-W3-01 an agreement version labeled "INTERIM — pending counsel review" (owner-reviewed, test environments only); wired 2026-11-15: the API bootstrap serves `INTERIM-2026-11` outside production (`interimAgreementVersion`), production stays not available; OD-W3-09 needs no interim (fail-closed keeps everything). Interims apply to Development, Staging and the internal alpha only; counsel's answers supersede them.** Decided 2026-11-08 (round 8, section 5): OD-W3-08 is 7 days, and one organization may have more than one `contractor_admin` user.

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

## 6a. FIX-CON-001 finding (2026-11-09)

### New: OD-CON-001-01 Contractor administrator session length (founder; raised by FIX-CON-001)

- **Question.** How long may a contractor administrator stay signed in (one session)?
- **Why.** OD-HO-001-04 item 7 sets homeowners at 30 days, technicians at 12 hours and staff at 8 hours; no value exists for a contractor administrator. The sign-in adapter requires a duration, and engineering does not invent one.
- **Blocks.** Turning on sign-in for `contractor-web`. The app reads the optional `PUBLIC_SESSION_MINUTES`; with the identity provider selected and no value, sign-in is "not available yet" (fail closed). The fixture adapter (development and tests) is unaffected.
- **Recommendation.** Ask with the other session lengths, alongside the technician session-age item (FIX-TECH-001), in the next founder round.
- **Decided, founder round 10 (2026-11-09): 12 hours** — a working day, matching the technician value's field-shift logic; an administrator acts only for their own company. The value goes to `contractor-web` as `PUBLIC_SESSION_MINUTES=720` when the owner seals the token and flips the provider.

### Placeholders this requirement leaves, by register ID

| ID | Placeholder | Behaviour |
| --- | --- | --- |
| OD-W3-02 | The required-credential list: the requirement set is the policy `trust-risk.technician-compliance` (FIX-RISK-013); no version exists, and none may be activated until counsel's list is approved (two-person approval binds Staging and Production; in Development a sole admin may approve their own version, OD-0010-1) | No active policy: no requirement set (`NO_ACTIVE_POLICY`), the port answers `null`, nobody is eligible and nobody activates | **Round 14 (2026-11-11): approach approved, list still to come; fail-closed stands.**
| OD-W3-03 | Insurance types and minimum limits: a required insurance type is one more credential code of the same policy; a minimum amount per type has **no field** (a new policy definition name when the broker answers) | Same as above: no version, no requirement set, not eligible | **Round 14 (2026-11-11): approach approved, minimums still to come from counsel and the broker; fail-closed stands.**
| OD-W3-04 | No background-check provider: the production port refuses | `SUPPLY_BACKGROUND_CHECK_UNAVAILABLE` |
| OD-W3-05 | The real payment rule (Commerce): the recorded manual confirmation stands in (round 8) | The step is satisfied only by a staff record |
| OD-W3-10 | Training and sandbox content: both steps take a policy gate; the gate is declared (FIX-VS-003 section 7.3) and no version is active | Refused and routed to a person |
| OD-W3-15 | Whether a named staff member's attestation may satisfy the identity, documents and approval steps (**decided 2026-11-23: yes for the pilot**) | Each environment still needs its own approved and activated policy version; none is active in Production |
| OD-W3-11 | The interim credential review path: evidence is not readable by a reviewer (no read link is issued) | Deferred; the "Operations fallback" evidence waits on it |
| OD-SUP-002-01 | Credential document limits (above) | `SUPPLY_EVIDENCE_LIMITS_NOT_SET` |
| FIX-RISK-010 | Block duration and auto-expiry (OD-RISK-010-01): the feed and enforcement are implemented (DONE at the FIX-RISK-010 merge), and a block lasts until a person clears it | `EXPIRED` has no writer; no job, no value |

### Engineering follow-ups owed (not founder items)

- The database still allows one active `contractor_admin` per organization (migration `0030`, `organization_admin_unique_check`); founder round 8 allows several. An Identity migration lifting that guard is owed (FIX-ID follow-up). Supply assumes no single administrator. *Done 2026-11-09 by FIX-CON-011: migration `0040` lifts it and keeps the last-administrator guard (`organization_admin_last_check`).*
- `ORGANIZATION_INVITATION_LIFETIME_MS` (7 days) was set in the environment templates (#249), the Railway manifests (#254) and the deployed environments (applied and verified with `apply.mjs`, 2026-11-08).
- FIX-CON-004 should tie the technician slot to the Identity invitation (hand-off H-10 of the FIX-SUP-002 plan): today any technician-role member of the same contractor can claim any open `INVITED` slot of it.

## 6b. FIX-CON-002 findings (2026-11-09)

Nothing below is a founder answer; each placeholder fails closed.

### New: OD-CON-002-01 What a contractor company profile contains (founder, with counsel for any legal field)

- **Question.** Beyond the legal name, which facts does Fixora keep in a company's business profile (for example a trading name, a business address, a contact person, a phone number, a tax or registration identifier, the business structure)?
- **Why.** The Contractor entity of the Supply specification names the legal name only, the contractor app specification names the screen "Business profile and contacts" without listing fields, and several candidate fields are personal data or legal facts (a tax identifier, a classification, a contact person) that engineering does not decide.
- **Blocks.** Nothing now: the profile screen edits the legal name. Each added field is one expand migration, one command change and one form row.
- **Recommendation.** Decide with OD-W3-01 (the classification and agreement answer), because the legally required profile facts follow from it.

### Placeholder: OD-W3-01 the contractor agreement

| ID | Placeholder | Behaviour |
| --- | --- | --- |
| OD-W3-01 | No agreement version is active and no wording exists. The acceptance record stores a version label, the person and the time, never wording. The active version comes from the `agreementVersion` option of the Supply application, which the API leaves at `() => null` (the worker does not use it) | `GET .../agreement` answers `NOT_AVAILABLE`; `POST .../agreement/acceptance` answers 422 `SUPPLY_AGREEMENT_NOT_AVAILABLE` and writes nothing; the screen offers nothing to accept | **Round 14 (2026-11-11): classification approach approved; the wording still arrives as a governed version.**

Hand-off for the requirement that adopts counsel's wording: it must supply the version label source, the surface where the administrator reads the wording before accepting (the accept button reads only a label today), and the decision whether an earlier acceptance must be repeated for a new version (today a new version reads as pending again and the earlier acceptance stays as history).

## 6d. FIX-CON-004 findings (2026-11-09)

Nothing below is a founder answer; each item fails closed. Decided and built before this requirement: removal of a member is `removeOrganizationMember` (FIX-ID-007), which ends the membership and the member's roles in the company, access ending on the next request. The screens use exactly that and nothing more.

### New: OD-CON-004-01 Does removing a member also deactivate their technician record (founder, with the lead)

- **Question.** When an administrator removes a member who is a technician, should the Supply technician (`ACTIVE` or any other status) also be deactivated (`INACTIVE`, terminal), and with which reason code?
- **Why.** Membership removal (Identity) and technician status (Supply) are separate records with no event between them. After a removal the technician row stays as it was and the roster still lists it. Joining them is a cross-domain effect (an event consumed by Supply, or a route that composes two commands), and `deactivateTechnician` is terminal.
- **Blocks.** Nothing now: the screens say only that the person's access to the company ends.
- **Recommendation.** Supply consumes the Identity `ORGANIZATION_MEMBERSHIP_ENDED` event and suspends (not deactivates) the technician it belongs to, so a re-invited person can be reinstated under OD-SUP-003-02. Decide with that item.

### New: OD-CON-004-02 How an administrator tells which member is which technician (founder, with counsel)

- **Question.** What may a contractor administrator see about a person: a display name, a phone number, an e-mail address?
- **Why.** `TechnicianResponse` never carries the person (`user_id` stays on the server) and `listOrganizationMembers` carries no name, so the members screen shows a short reference, the role and the join date, and the administrator cannot map a member to a roster row. Any answer is personal data shown to a third party.
- **Blocks.** Nothing now; the members screen works, with an opaque reference.
- **Recommendation.** Ask the person for a display name at sign-up with a purpose statement, and expose it to the company administrator only.

### Engineering hand-offs (not founder items)

- **H-10 of FIX-SUP-002 stays open.** Tying a technician slot to the Identity invitation needs Supply to read an invitation or membership fact from Identity, a port that the ADR-0011 graph does not declare (only `GetOrganizationMemberships`). It needs an ADR. The reviewed residual risk of the FIX-SUP-002 plan (D8) stands.
- **The acceptance screen has no home.** `acceptOrganizationInvitation` is routed and tested, but no app has a screen at `/organization-invitations/accept`, nor a sign-up and sign-in hand-through for an invitee with no account. The link is placed on the contractor app's own origin (FIX-ID-007 hand-off H-5). The lead decides which app hosts it (the technician app is the natural one) and sequences it before an invitation is sent to a real person.
- **Orphan slot.** If the invitation call fails and the administrator leaves the page, the `INVITED` slot stays unattached and the next attempt creates a second one; it resolves together with the list route below.
- **Pending invitations have no list route.** An invitation can be cancelled only while its id is known, that is, from the create answer in the same session; a link already handed out and forgotten cannot be listed or revoked from a screen.

## 6c. FIX-CON-011 finding (2026-11-09)

### New: OD-CON-011-01 Does the last-administrator rule count account status (founder; raised by FIX-CON-011)

- **Question.** Should "at least one administrator always remains" mean at least one **active** (not suspended) administrator account, or stay assignment-based with platform-staff recovery?
- **Why.** Today it counts role assignments (migration 0030/0040). An administrator can promote a suspended member through the Team screen and then demote themselves, leaving only a suspended administrator. Staff can recover (a staff role change, `assignRole`, an invitation, or reinstatement).
- **Blocks.** Nothing now; it fails safe toward staff recovery.
- **Recommendation.** Stay assignment-based with staff recovery for the pilot; revisit if it happens. **Decided 2026-11-10 (lead-adopted under the owner's standing auto-adopt rule; the founder may overrule): stay assignment-based with staff recovery for the pilot; revisit if it occurs.**

## 6e. H-S1 review finding (2026-11-09)

### New: OD-SEC-H-S1-01 May staff accept an organization invitation they issued, and should staff-created relationships be marked staff-kind? (founder; raised by the H-S1 reviews)

- **Question.** A platform staff member can issue an organization invitation through a management route and accept it themselves, becoming a member and administrator of that organization through the organization membership. That relationship is then a partner grant, so the staff strength rule (which follows the allowing grant) does not apply to what it allows. Should staff be refused the acceptance of an invitation they issued (or any relationship they created for themselves), and should relationships a staff member creates be marked staff-kind so their later use is held to staff strength?
- **Why.** The household path of the same bootstrap is closed in code (a staff member cannot grant a household they belong to access to a property). The invitation path was proven end to end by the security review and is recorded as a residual, not fixed here, because it changes the invitation state machine and what a founder may expect staff to do for a customer organization.
- **Blocks.** Nothing now. Interim: only a staff member with the staff factors and session can issue the invitation; the later acceptance and use are not held to staff strength.
- **Recommendation.** Refuse self-acceptance (the accepting user may not be the issuing staff user), enforced in the invitation command like the household check. Include an audit marker as part of that future requirement (record when a staff-created relationship is accepted by its creator); the marker is not part of this change. The household variant has a matching future item: when household invitations ship, an acceptance into a household holding grants the accepting staff user issued must be refused (today nobody can join a household after a grant, so the household path stays closed; verified in the fix-range security check). **Decided 2026-11-10 (founder, round 12): refuse self-acceptance.** The accepting user may not be the issuing staff user, enforced in the invitation command like the household check. The audit marker (recording when a staff-created relationship is accepted by its creator) ships with that future requirement. The household variant is recorded for when household invitations ship. **Built 2026-12-28:** nobody accepts an organization invitation they issued themselves (`docs/implementation/OD-SEC-H-S1-01-plan.md`). The refusal writes nothing, so no relationship exists that the audit marker would describe; the household variant is unchanged.

## 7. Founder round 9 (2026-11-08, evening)

Asked by the lead in two batches; the founder took the recommended option in each. Items marked "lead-adopted" follow the owner's standing auto-adopt rule and the founder may overrule them.

- **AI bake-off (OD-W2-01, cross-wave):** all six entrants confirmed (Google Gemini on Vertex AI, OpenAI direct, Microsoft Azure OpenAI, Amazon Bedrock, Anthropic direct, Mistral; the Gemini API direct stays excluded). A media trial runs on synthetic, non-customer cases shaped as the merged DIAG-007 port sends them (key frames, transcript, intake answers), scored on an objective rubric with every raw answer published and no ranking by engineering (the preparer is an Anthropic model and Anthropic is a candidate); Azure and Bedrock are judged on paper against the direct APIs' trial results. Written vendor confirmations go to the finalists after the trial; signed terms stay the beta gate (OD-W2-09). The founder creates the trial accounts and keys at the lead's cue; spend sits inside the $50 monthly AI ceiling (OD-W2-12).
- **OD-W3-10 (training and sandbox):** manual attestation by a named staff member, audited, satisfies `TRAINING_PENDING` and `SANDBOX_TEST` for the pilot; the founder owes a one-page training outline before the first real technician activates; real modules arrive with Engagement. **Built 2026-11-22 (FIX-VS-003 plan section 7.3):** the step gates are declared as structure (`supply.onboarding.<step>.staff-attestation`), each with one switch set only by an approved and activated policy version per environment; a training version in Production still waits on the founder's training outline. Whether the same attestation may satisfy identity, documents and approval is the open item **OD-W3-15** below.
- **OD-W3-11 (credential review before the workbench):** an audited script run by a named person, the same discipline as the Diagnosis script-then-app decision (OD-W2-05); the state licence lookup is recorded as evidence; this is the "Operations fallback" exit evidence per correction W3-C4.
- **OD-SUP-002-01 (credential evidence limits):** PDF, JPEG, PNG and HEIC; at most 20 MB per document; at most 5 open upload slots per credential (already enforced). Held in server configuration.
- **OD-SUP-004-01 (credential expiry warning window; raised by FIX-SUP-004):** **30 days**. The worker setting `SUPPLY_EXPIRY_WARNING_WINDOW_DAYS=30` is applied per environment by engineering; no value lives in code.
- **OD-W3-13 (suspension quality thresholds):** deferred to the pre-pilot founder round (lead-adopted; zero effect until the paid pilot — suspension stays manual).
- **OD-W3-12 (rows that cannot finish in Wave 3):** closed by correction W3-C3, applied in round 8; recorded here for the register.
- **OD-W3-04 (background checks): DECIDED 2026-11-09 (founder round 10 addendum) — Checkr**, picked by the founder from the evidence table at `docs/01-business/founder-decisions/background-check-vendor-evidence-2026-11.md`. The founder created the account on 2026-11-09 under solutions@plaidware.com. The dashboard confirms Essential at $59.99 per report (the Texas page's $54.99 was the outlier). Still to confirm during setup: API access on this tier, FCRA-data retention, and Fort Bend County court coverage. Setup steps outstanding: business verification and billing. **No check is ordered on any person** — no technician exists, nothing consumes an outcome yet, and an FCRA consumer report needs a permissible purpose; the port stays fail-closed until the account's keys are sealed and the integration requirement lands (FD-08).
- **OD-W3-01, -02, -03 and -09 (classification, licences, insurance, document retention):** routed to counsel and the broker through the licensing annex at `docs/01-business/founder-decisions/counsel-annex-licensing-2026-11.md`, which the founder sends with the privacy brief. Interim stays fail-closed: nothing activates and nothing is deleted. **Round 14 (2026-11-11): counsel approved the approach and the implemented safe defaults; OD-W3-01 approach approved (wording arrives as a governed version); OD-W3-02, -03 and -09 values pending and fail-closed stands. The four remaining Wave 3 rows (FIX-CON-005, 006, 012, FIX-VS-003) are cleared to build on this basis.**

## 8. Founder round 10 (2026-11-09, evening; AskUserQuestion, three questions, all recommended options taken)

1. **Override route ratified on the 15-minute list (FIX-RISK-012 H-3, ADR-0014).** `overrideEligibilityBlock` stays a power action requiring a sign-in within fifteen minutes. No change; this records the founder's approval of the list addition the lane made on the requirement text.
2. **OD-CON-001-01 decided: 12 hours** for a contractor administrator's session (see the section above).
3. **Technician session age, server-side (ADR-0014 item 4): enforce now.** The twelve-hour technician value (OD-HO-001-04 item 7) is today only what the technician app requests from the provider; a thirty-day token obtained through the homeowner app passes every technician route. The founder chose immediate enforcement: a `technician` session-age rule on the technician self routes, with the ADR-0014 note the amendment requires. The lead builds it as a small change (FIX-TECH-001 hand-off H-4 closes with it).

**Auto-adopted the same evening under the standing rule (product mechanics, recommended option, reported): OD-CON-004-01** — removing an organization member does **not** deactivate the Supply technician record. Removal ends access; deactivation is terminal and stays a deliberate, staff-governed act through the existing route. OD-CON-004-02 (how an administrator maps a member to a technician) stays open.

### OD-W3-15 May a staff attestation satisfy the identity, documents and approval steps? (founder; raised by FIX-VS-003 Part 2b, 2026-11-22; DECIDED 2026-11-23)

- **Question.** OD-W3-10 decided that a named staff member's audited attestation satisfies training and the sandbox test for the pilot. The other three gated onboarding steps (identity confirmed, documents looked at, final approval) have no decided rule. May the same attestation satisfy them for real technicians in the pilot, or does any of them need something more (for example an identity check by the background-check vendor) before a real technician passes it?
- **Why it matters.** These steps stand between a person and work inside customers' homes. Licences, insurance and skills are not affected: they are the compliance requirement set (OD-W3-02, OD-W3-03), checked at activation.
- **Blocks.** Nothing in the build. The gates are declared as structure (`supply.onboarding.<step>.staff-attestation`) and nothing opens without an approved, activated policy version. Interim: versions for these three steps are activated only for the synthetic Staging proof and retired after it; none is activated for a real technician until the founder answers.
- **Recommendation.** Yes for the pilot: these are already staff-only confirmations by an independent staff member with two factors, each audited, and activation stays closed until the compliance values exist. Revisit identity when the background-check integration lands (FD-08).
- **Decided 2026-11-23 (founder): yes for the pilot.** A named, independent staff member's audited attestation satisfies the identity, documents and approval steps for real technicians in the pilot, as it does for training and the sandbox test (OD-W3-10). Nothing changes in the build: each step opens in an environment only through a policy version that one staff member authors and another approves and activates, and activation still needs the compliance values (OD-W3-02, OD-W3-03). Identity is revisited when the background-check integration lands (FD-08).

