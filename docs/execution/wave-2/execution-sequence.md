# FIXORA
# Wave 2 Execution Sequence

**Requirements:** 21 catalog rows in sequence: the 12 rows that already carried Wave 2, three new Diagnosis rows (FIX-DIAG-006 to FIX-DIAG-008, the split of FIX-DIAG-004), FIX-HOME-007 (FIX-HOME-005 part B), FIX-EVT-003B, FIX-HO-021 (password sign-up and passkeys) and, moved forward from Wave 8, FIX-OPSW-001 and FIX-OPSW-005, then FIX-SEC-004 (staff sign-in hardening, added 2026-11-07)
**Wave:** 2 - Diagnosis
**Status:** The plan merges to `main` on the founder's decision of 2026-11-04 (round 2, item 1); open decisions stay as named placeholders (`founder-decisions-needed.md`). The sequence itself still takes effect as an entry gate only as section "Entry Gates" says. The owner approved one early start on 2026-11-03 (lane A, FIX-DIAG-001 and FIX-DIAG-003) and no other. The catalog corrections the owner approved on 2026-11-04 are applied, and the one row the founder added on 2026-11-07 (FIX-SEC-004, round 7 item 1) (see the end of this file); the Wave 3 corrections W3-C2 to W3-C5 are not. Nothing here changes the Wave 1 documents, the progress report, `CLAUDE.md` or a specification.
**Authority:** this plan follows `CLAUDE.md`'s order. The catalog's dependency column for the Wave 2 rows now carries the specification-derived dependencies (correction C-4, applied 2026-11-04); see "Catalog corrections" at the end.

## Purpose

Wave 2 builds the Diagnosis & AI domain and the homeowner diagnosis journey on the Wave 1 foundation: a homeowner starts a case on a property, answers guided questions, gives the consents, uploads video, photos and optional narration to private storage, and receives an auditable preliminary result, or a safe stop, with a person reviewing wherever the rules require it. It also delivers the privacy controls a homeowner needs before the first invited beta (FIX-ID-006), the risk-finding record for safety escalations (FIX-RISK-006), and the two pieces carried in from Wave 1: automatic waitlist removal (FIX-HOME-005 part B) and the Staging signed-upload smoke check (OD-DEP-007-04, carried by FIX-HO-005).

The revised roadmap's exit gate (section 10, Phase D): "An invited real user can submit an issue from a mobile browser and receive an auditable preliminary result with no unsafe automation."

## Count reconciliation

Before the 2026-11-04 catalog corrections the catalog (`docs/06-build/master-requirements-catalog.md` and `.yaml`) had 219 rows, **12 of them in Wave 2**: FIX-ID-006, FIX-DIAG-001 to 005, FIX-RISK-006, FIX-VS-002, FIX-HO-004 to 007. The coordinator had expected 13 and the progress report said 12; the report was right, and the thirteenth deliverable was FIX-HOME-005 part B, which had no row of its own.

The owner approved the corrections on 2026-11-04 and they are applied. The catalog had **225 rows, 20 of them in Wave 2**, until the founder's round 7 (2026-11-07) added FIX-SEC-004 (it now has **227 rows, 21 of them in Wave 2**; see the last row of the table):

| Change | Rows | Wave 2 | Catalog |
| --- | --- | ---: | ---: |
| Before | the 12 rows above | 12 | 219 |
| C-1 split of FIX-DIAG-004: new rows FIX-DIAG-006 (media jobs), FIX-DIAG-007 (AI provider), FIX-DIAG-008 (retention and deletion) | +3 | 15 | 222 |
| C-2 FIX-HOME-005 part B gets its own row, FIX-HOME-007 | +1 | 16 | 223 |
| C-6 FIX-EVT-003B | +1 | 17 | 224 |
| New: FIX-HO-021 (password sign-up, email verification, password reset, passkey registration) | +1 | 18 | 225 |
| C-3 FIX-OPSW-001 and FIX-OPSW-005 move from Wave 8 to Wave 2 | 0 new rows | 20 | 225 |
| New (founder round 7, 2026-11-07, item 1): FIX-SEC-004 staff sign-in hardening; with FIX-ID-007 in Wave 3 the catalog total is 227 | +1 | 21 | 227 |

Wave totals are now `0=41,1=21,2=21,3=26,4=11,5=22,6=11,7=14,8=30,9=15,10=6,11=9` (sum 227; Wave 3 gains FIX-ID-007). FIX-DIAG-004 keeps its ID for Part A. The OD-DEP-007-04 smoke check is still not a row: it is an acceptance criterion of FIX-HO-005. IDs are never reused: FIX-HOME-007 is the final ID of the part B row (an earlier draft of this plan called it FIX-HOME-005B; the files were renamed before any work began).

## Real dependencies, not the catalog's

Catalog `deps: -` is not reliable. The dependencies in the table below come from the specifications, ADR-0011's port graph and the Wave 1 requirement files. The catalog column now records them. The main ones it had omitted: every Diagnosis row needs Wave 0 storage (FIX-DATA-004), audit (FIX-SEC-003), migrations and transactions; FIX-DIAG-002 needs Identity consent and permissions, the Home facade and Trust & Risk policy; FIX-DIAG-004 needs the consumer runner (FIX-ID-004), the Home events (FIX-HOME-004), the retention registry (FIX-DATA-007) and the AI provider decision; FIX-HO-004 to 007 need the Wave 1 client requirements (FIX-HO-001, FIX-HO-003); FIX-VS-002 needs everything and FIX-VS-001; FIX-ID-006 needs the Diagnosis export section and the retention registry.

## Entry Gates

1. **Wave 1 exit gate met.** All 21 Wave 1 requirements DONE on `main`, FIX-VS-001 last, and the smoke check passed at the last Wave 1 merge. Early starts are the exception (below) and only with the owner's approval. The lane A exception is approved (2026-11-03): Wave 1 merges come first, and this lane pauses first if usage limits bite.
2. **This sequence approved** by the owner. It changes the order of work and proposes catalog changes, so it is the owner's. Approved by the owner as it stands on 2026-11-05; open decisions stay placeholders.
3. **Counsel engagement sent** (OD-W2-07). Not a gate for building, a gate for any real-environment use of consent text, deletion and export.
4. Per requirement, the decisions in its Open Decisions table; each names what it blocks.

## Ordered Sequence

| Seq | Requirement | Title | Dependencies |
|---:|---|---|---|
| 01 | `FIX-DIAG-001` | Diagnosis & AI: schema, aggregate and repository foundation | FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-ID-001, ADR-0011, ADR-0012 |
| 02 | `FIX-DIAG-003` | Diagnosis & AI: state-machine and invariant enforcement | FIX-DIAG-001 |
| 03 | `FIX-DIAG-002` | Diagnosis & AI: command/query application layer | FIX-DIAG-001, FIX-DIAG-003, FIX-ID-002, FIX-HOME-002, FIX-RISK-002, FIX-API-003, FIX-API-004, FIX-DATA-004, ADR-0011, ADR-0012 |
| 04 | `FIX-DIAG-004` | Diagnosis & AI: canonical events and consumers (Part A) | FIX-DIAG-002, FIX-ID-004, FIX-HOME-004, FIX-EVT-001, FIX-EVT-002, FIX-EVT-004, FIX-RISK-002 |
| 05 | `FIX-DIAG-006` | Diagnosis & AI: media processing jobs (Part B) | FIX-DIAG-002, FIX-DIAG-004, FIX-ID-004, FIX-EVT-004, FIX-DATA-004, FIX-DEP-005, FIX-PLAT-008 |
| 06 | `FIX-RISK-006` | Trust & Risk: risk findings | FIX-RISK-002, FIX-RISK-004, FIX-DIAG-004, ADR-0010, ADR-0011 |
| 07 | `FIX-DIAG-005` | Diagnosis & AI: authorization, policy, audit and failure tests | FIX-DIAG-002, FIX-DIAG-004, FIX-ID-005, FIX-RISK-002, FIX-RISK-006, ADR-0010, ADR-0011, ADR-0012 |
| 08 | `FIX-HO-004` | Start diagnostic intake | FIX-HO-001, FIX-HO-003, FIX-DIAG-002, FIX-DIAG-005, FIX-HOME-005 |
| 09 | `FIX-HO-005` | Guided video capture and upload | FIX-HO-004, FIX-DIAG-002, FIX-DIAG-004, FIX-DATA-004, FIX-DEP-005, FIX-DEP-007, FIX-SEC-002 |
| 10 | `FIX-HO-006` | Diagnostic processing status | FIX-HO-005, FIX-DIAG-002, FIX-DIAG-004, FIX-API-006 |
| 11 | `FIX-HO-007` | Diagnostic result and safety guidance | FIX-HO-006, FIX-DIAG-002, FIX-DIAG-005, FIX-RISK-006 |
| 12 | `FIX-HO-021` | Password sign-up, email verification, password reset and passkey registration | FIX-HO-001, FIX-ID-005, FIX-SEC-002 |
| 13 | `FIX-DIAG-007` | Diagnosis & AI: AI provider adapters and orchestrator (Part C) | FIX-DIAG-006, FIX-DIAG-004, FIX-PLAT-008, FIX-RISK-002 |
| 14 | `FIX-DIAG-008` | Diagnosis & AI: raw-media retention and deletion (Part D) | FIX-DIAG-004, FIX-DIAG-006, FIX-ID-004, FIX-DATA-007, FIX-DATA-004, FIX-RISK-002, ADR-0011 |
| 15 | `FIX-HOME-007` | Home Intelligence: automatic waitlist removal (FIX-HOME-005 part B) | FIX-HOME-005, FIX-ID-004, FIX-RISK-002, ADR-0011 |
| 16 | `FIX-ID-006` | Customer & Identity: homeowner privacy controls and data export | FIX-ID-004, FIX-ID-005, FIX-HOME-005, FIX-HO-001, FIX-DIAG-004, FIX-DIAG-008, FIX-DATA-007, FIX-RISK-002, ADR-0011, ADR-0014 |
| 17 | `FIX-EVT-003B` | Events: redispatch of a job lost from Redis after publication | FIX-EVT-003, FIX-ID-004 |
| 18 | `FIX-OPSW-001` | Authentication/role-gated shell (moved from Wave 8) | FIX-HO-001, FIX-ID-005, FIX-SEC-002 |
| 19 | `FIX-OPSW-005` | AI review queue/workbench (moved from Wave 8) | FIX-OPSW-001, FIX-DIAG-002, FIX-DIAG-004, FIX-DIAG-005 |
| 20 | `FIX-VS-002` | Video-first Diagnose end-to-end | FIX-DIAG-001, FIX-DIAG-002, FIX-DIAG-003, FIX-DIAG-004, FIX-DIAG-005, FIX-DIAG-006, FIX-DIAG-007, FIX-DIAG-008, FIX-RISK-006, FIX-HO-004, FIX-HO-005, FIX-HO-006, FIX-HO-007, FIX-ID-006, FIX-HOME-007, FIX-EVT-003B, FIX-VS-001, FIX-DATA-004 |
| 21 | `FIX-SEC-004` | Staff sign-in hardening: multi-factor, session age and backend-for-frontend (added 2026-11-07) | FIX-HO-001, FIX-ID-005, FIX-SEC-002, FIX-OPSW-001, FIX-OPSW-005, ADR-0013, ADR-0014 |

The Dependencies column is a merge gate, identifiers only, as in Wave 1. An `ADR-NNNN` dependency is met when that ADR is Accepted on `main`. The catalog rows carry the same FIX identifiers (ADRs stay here). Part-level conditions that identifiers cannot carry are in the notes below. Two things the identifiers cannot carry: FIX-DIAG-007's real adapter waits for the AI vendor decision (OD-W2-01) and an Accepted AI provider ADR, whose number does not exist yet (the build proceeds on the fake provider); FIX-OPSW-001 has its requirement file (its dependencies are confirmed: FIX-HO-001, FIX-ID-005, FIX-SEC-002); FIX-OPSW-005 has none yet, so its dependencies are the analysis below, to be confirmed when its file is written.

**FIX-OPSW-001 and FIX-OPSW-005 and the Operations domain (FIX-OPS-001 to 005).** Analysed from the specifications on 2026-11-04; the OPS rows are not moved. The reviewer surface does not need them: the Operations App Specification (sections 7 and 8) wires the "AI review" journey to Diagnosis & AI ("AI review | Diagnosis & AI | review commands"), and the Diagnosis specification (sections 7, 8 and 20) owns the review queue and commands (`ListHumanReviewQueue`, `RequestHumanReview`, `CompleteHumanReview`, with `HUMAN_REVIEW_REQUESTED` and `HUMAN_REVIEW_COMPLETED`) and says Operations "may invoke approved commands". The journey is queue, evidence, model output, property context, disposition, audit: Diagnosis commands and queries, signed media reads, and the read-only Home context, plus staff authorisation (FIX-ID-005, ADR-0012 roles, staff multi-factor and the 15-minute step-up decided in OD-HO-001-04). `OpsCase`, `OpsQueue`, assignment and escalation (Operations specification sections 5 to 11) are for the dispatch, credential, payment and claim workbenches and the unified case timeline, not for AI review. **What would force them forward:** (1) wanting cases assigned, escalated or noted inside the tool (FIX-OPSW-010, Wave 8); (2) Diagnosis specification section 25 item 11 and Trust & Risk section 20 ("automation failure that requires human resolution creates or links an `OpsCase`"): for Wave 2 the interim fallback stays the job failure records plus the runbook, and the specification text is read as satisfied by that interim (proposed amendment A-6); (3) the Operations "queue dashboard" (FIX-OPSW-002), which is not moved. The conclusion rests on that reading; if the founder or counsel wants an `OpsCase` for every failed job before the beta, FIX-OPS-001 to 005 must move too, and FIX-OPS-001 (foundation), 002 (commands) and 004 (events) would be the minimum.

## Notes on the order

- **Diagnosis domain pattern.** FIX-DIAG-001, 003, 002, 004 (with 006 to 008 as its later parts), 005 follow the order Wave 1 used for its three domains: foundation, state machine, application layer, events and consumers, authorization and failure tests.
- **FIX-DIAG-004 is delivered as four catalog rows** (A events and consumers: FIX-DIAG-004; B media jobs: FIX-DIAG-006; C AI provider: FIX-DIAG-007; D retention and deletion: FIX-DIAG-008), each its own pull request, because the original row title covered one of four deliverables while specification section 16 also puts all eight jobs there and no other row owned them (`apps/ai-worker/README.md` records the gap). Applied 2026-11-04 (C-1). Only two other rows depended on the whole of the old row's deliverables: FIX-ID-006 now waits for FIX-DIAG-008 (deletion and export of media) and FIX-VS-002 for all three new parts. The detailed requirement stays in `docs/requirements/wave-2/FIX-DIAG-004.md` until each part's plan cuts its own file from it. **Diagnosis photos** are kept with the home record like key frames and deleted with personal media on account deletion (founder, 2026-11-04; OD-DIAG-001-02); the extracted audio track stays open.
- **FIX-RISK-006 after FIX-DIAG-004 Part A.** Trust & Risk consumes `SAFETY_ESCALATED` (Trust & Risk specification section 10). It reads the event by its registered schema and declares no port (ADR-0011 E1, S4).
- **FIX-DIAG-005 before the screens.** Same reason as the Wave 1 `-005` rows: the clients run against enforced authorization.
- **Client rows in order 04 to 07**, all in `apps/homeowner`, so they run one after another or under a file-ownership agreement (Wave 1 Parallel Lanes rule 3).
- **FIX-EVT-003B.** Open limitation N of the FIX-ID-004 plan (section 1.11), decided 2026-11-03 (item 2): a lost job is redispatched from the outbox before the first invited users. It changes `platform/outbox`, `platform/queues` and `apps/worker`. FIX-ID-004 is DONE on `main`, so nothing but a free slot holds it. Its design is in its own plan.
- **FIX-HO-021.** Founder decision 2026-11-04 (round 2, item 2): password sign-up with email verification, password reset and passkey registration become one new Wave 2 item, delivered before the first invited users. FIX-HO-001 hid password and passkey sign-in because no requirement owned the screens; a password created in the SDK has an unverified email, so an account could stick at `/account/pending`. It depends on no Diagnosis row, so it can run as soon as a slot and `apps/homeowner` are free, but it shares `apps/homeowner` with lane D and follows the file-ownership rule. Google and Apple need provider credentials, and Apple a paid developer account, a spend decision that stays the owner's (OD-HO-021-01).
- **FIX-ID-006 and FIX-HOME-007 before FIX-VS-002.** The catalog and the founder's 2026-11-02 decision place privacy controls "before the first invited homeowners"; the export also covers diagnosis media, which is why it follows FIX-DIAG-004.
- **Port graph (ADR-0011 S4).** Diagnosis declares ports to Customer & Identity (`GetEffectiveConsent`), Trust & Risk (`EvaluatePolicy`, `kind: command`; the hold query). Home Intelligence's property context is read by the route and passed in (R1). The graph stays acyclic: Diagnosis depends on three domains; none depends on it. Trust & Risk receives `SAFETY_ESCALATED` as an event. Proposed ADR-0011 table update A-9.
- **Events consumed by Diagnosis (specification section 10).** `PROPERTY_CREATED` and `EQUIPMENT_IDENTIFIED` are registered. `PROPERTY_FACT_CONFIRMED` is `pending` in the registry and `WORK_COMPLETED`, `SERVICE_OUTCOME_RECORDED` have no producer before Waves 5 to 7: they are not built in Wave 2 (A-3).
- **No operations domain.** The Operations domain and its AI review workbench are Wave 8 (FIX-OPS-001 to 005, FIX-OPSW-005). Specification section 25 item 11 ("Ops fallback exists") and the revised roadmap's human-review requirement therefore have no tool in Wave 2. Decided 2026-11-03 (OD-W2-05 and correction C-3), applied to the catalog 2026-11-04: FIX-OPSW-001 and FIX-OPSW-005 move forward before the invited beta. The Operations domain rows (FIX-OPS-001 to 005) are not moved; the analysis under the Ordered Sequence table finds the reviewer surface does not need them. The interim fallback is the review queue, the job failure records and a runbook.
- **No policy is active anywhere.** With no safety policy active the outcome is human review (fail closed). The hazard list, thresholds and DIY catalog (FD-03, FD-04) are founder values (OD-W2-04).
- **FIX-SEC-004 (added 2026-11-07, founder round 6 items 1 to 3 and round 7 item 1).** Staff sign-in hardening: server enforcement of staff multi-factor and the 8-hour session age on every staff route (Part 1), the TOTP setting in the provider project, an owner action at the lead's cue (Part 2), the enrolment and challenge screens (Part 3), and the staff session transport as a backend-for-frontend inside `apps/operations` (Part 4, ADR-0013 amendment). **The order is fixed and rule R-1 stands until all four parts are done.** It is sequence 21 because it gates going live, not because it follows FIX-VS-002: it is independent of the Diagnosis rows and merges before the invited beta. Part 4 proposes no new deployable; that reading needs a Constitution check in the plan, and a new deployable would need an ADR and the owner.
- **ADR-0013 and OD-0011-1** are due for revisit before the invited beta (OD-W2-10). ADR-0013 is settled for the staff consoles (option C, amendment of 2026-11-07); the homeowner app's choice stays.

## Which requirements could start before the Wave 1 exit gate (FIX-VS-001)

**Approved 2026-11-03: lane A only** (FIX-DIAG-001 and FIX-DIAG-003, alongside Wave 1). No other early start is approved; the rest of this table is analysis for the owner's later decisions. "Could" means every input is already DONE on `main` and the requirement touches no file a Wave 1 lane owns; it still needs a free implementation slot (the cap is three, and Wave 1 holds them) and the owner's approval. Reasons follow the Wave 1 precedent of 2026-11-03: start times may move; the merge order does not.

| Requirement | Could start early? | Reason |
|---|---|---|
| `FIX-DIAG-001` | Approved 2026-11-03 (lane A) | All inputs DONE; touches only `domains/diagnosis-ai`. Starts alongside Wave 1; Wave 1 merges come first. |
| `FIX-DIAG-003` | Approved 2026-11-03 (lane A) | Needs only FIX-DIAG-001; no client or Wave 1 input. Starts after FIX-DIAG-001 merges, or stacked on it. |
| `FIX-DIAG-002` | Plan now; implement after FIX-ID-005 merges | Permission seed rows and the real `Authorizer` belong to FIX-ID-005 until it merges. |
| `FIX-DIAG-004` (Part A) | Could, after FIX-DIAG-002 merges | Consumer runner and Home events are DONE. |
| `FIX-DIAG-006` (Part B, media jobs) | Could, on a fake provider, after Part A | Touches the AI worker only; FFmpeg in the worker image is a build change for the owner. |
| `FIX-DIAG-007` (Part C, AI provider) | Cannot (OD-W2-01) | The AI vendor and its ADR are undecided; the fake provider can be built first. |
| `FIX-DIAG-008` (Part D, retention and deletion) | Cannot (OD-W2-11, OD-0011-2) | The hold protocol is undecided; nothing is deleted in a real environment before OD-0011-2. |
| `FIX-RISK-006` | Could, after FIX-DIAG-004 Part A | Touches only `domains/trust-risk`; needs the registered `SAFETY_ESCALATED` contract. |
| `FIX-DIAG-005` | Cannot until FIX-ID-005 merges; then could | The proof is the matrix against the real `Authorizer`. |
| `FIX-HO-004` | Cannot | Runs on the shell, session, client and E2E harness of FIX-HO-001 and on a signed-in household with a property (FIX-HO-002, FIX-HO-003); stacking on FIX-HO-001 would be a new owner decision. |
| `FIX-HO-005` | Cannot | Follows FIX-HO-004; the Staging proof needs the Stytch adapter and the owner's R2 variables; consent text needs counsel. |
| `FIX-HO-006` | Cannot | Follows FIX-HO-005 in `apps/homeowner`. |
| `FIX-HO-007` | Cannot | Follows FIX-HO-006; safety wording needs founder and counsel. |
| `FIX-ID-006` | Cannot (as a whole) | Screens live in `apps/homeowner`; deletion and export need counsel and OD-0011-2; export needs FIX-DIAG-004. |
| `FIX-VS-002` | Cannot | It is the Wave 2 exit proof and needs FIX-VS-001 as evidence. |
| `FIX-HOME-007` | Cannot until OD-0011-2 and OD-RISK-002-04 are decided; then could | Founder's own condition (Wave 1 sequence, 2026-11-03 Q4); code inputs are DONE. |
| `FIX-HO-021` | Could, once a slot and `apps/homeowner` are free | FIX-HO-001 is DONE; no Diagnosis input. Live proof waits for the owner's Stytch variables and settings (OD-HO-021-02). |
| `FIX-EVT-003B` | Could, once a slot is free | FIX-ID-004 is DONE; touches the outbox, queues and worker only. |
| `FIX-OPSW-001`, `FIX-OPSW-005` | FIX-OPSW-001: started by the owner on 2026-11-05 (requirement file written); FIX-OPSW-005: started by the owner on 2026-11-06 (requirement file written) | FIX-OPSW-005 needs FIX-OPSW-001, FIX-DIAG-002, 004 and 005, all DONE; its requirement file is `docs/requirements/wave-2/FIX-OPSW-005.md`. *(2026-11-07: FIX-SEC-004 now carries the work that lifts R-1, in a fixed order; its Parts 1 and 3 are built on PR #242, not merged.)* **Binding rule R-1: FIX-OPSW-005 must not go live, and no staff may use real data, before the review routes declare staff multi-factor (FIX-OPSW-001 plan H-5a) and the founder has chosen the staff session transport (OD-OPSW-001-05). The FIX-OPSW-001 shell alone showed no data, but from FIX-OPSW-005 it carries the review screens: the provider configuration (H-3) must not happen before H-5a.** |

Summary: **approved** to start early: FIX-DIAG-001 and FIX-DIAG-003 (lane A, 2026-11-03), if a slot is free. **Could** start early, if the owner approves: FIX-DIAG-004 and FIX-DIAG-006 (Parts A and B), FIX-RISK-006 (all server-side, in packages Wave 1 does not touch), FIX-DIAG-002 and FIX-DIAG-005 once FIX-ID-005 has merged. **Cannot** start before the gate: all four homeowner screens, FIX-ID-006, FIX-VS-002, FIX-DIAG-007, FIX-DIAG-008, FIX-HOME-007 and FIX-OPSW-005 (FIX-OPSW-001 was started by the owner on 2026-11-05). FIX-HO-021 and FIX-EVT-003B could, if the owner approves and a slot is free.

## Parallel Lanes

| Lane | Requirements, in order | Owner |
|---|---|---|
| A - Diagnosis | FIX-DIAG-001, FIX-DIAG-003, FIX-DIAG-002, FIX-DIAG-004, FIX-DIAG-006, FIX-DIAG-007, FIX-DIAG-008, FIX-DIAG-005 | diagnosis-ai; FIX-DIAG-001 and FIX-DIAG-003 start alongside Wave 1 (approved 2026-11-03) and pause first if usage limits bite |
| B - Trust & Risk | FIX-RISK-006 | trust-risk |
| C - Identity and Home | FIX-HOME-007, FIX-ID-006 (FIX-ID-006's screens are in `apps/homeowner`: lane D's file rule applies) | customer-identity, home-intelligence |
| D - Homeowner client | FIX-HO-004, FIX-HO-005, FIX-HO-006, FIX-HO-007, FIX-HO-021, then FIX-VS-002 | client/homeowner; FIX-VS-002 diagnosis-ai |
| E - Platform events | FIX-EVT-003B | platform (outbox, queues, worker); after FIX-ID-004 is DONE |
| F - Reviewer surface | FIX-OPSW-001, FIX-OPSW-005, then FIX-SEC-004 Parts 1 to 4 in that order (before the invited beta) | client/operations and platform; staff MFA is already decided (OD-HO-001-04), and its build order was fixed on 2026-11-07 |

Rules (the Wave 1 conventions, proposed for approval): FIX-DIAG-001 runs alone first because it sets the `diagnosis` migration layout; afterwards at most **three requirements in implementation at once** (Wave 1 holds the slots; lane A takes a free one, and Wave 1 merges still come first); two requirements run in parallel only on disjoint packages. The shared files to watch: `apps/api/src/bootstrap.ts` (every domain composition), the Customer & Identity permission seed (FIX-DIAG-002, FIX-ID-006), `contracts/api/openapi.yaml`, `contracts/events/registry.json`, `@fixora/platform-retention` (FIX-DIAG-008), `apps/ai-worker` (FIX-DIAG-006, FIX-DIAG-007), `apps/homeowner` (lane D, which now includes FIX-HO-021). Each plan records a file-ownership map before implementation.

## Wave 2 Exit Gate

Each criterion is checked on `main` by a test, a command or a recorded run.

- All 21 catalog rows of Wave 2 DONE; `node scripts/progress-metrics.mjs` shows Wave 2 at 21 / 21. FIX-HO-021, FIX-EVT-003B, FIX-OPSW-001, FIX-OPSW-005 and FIX-SEC-004 are DONE before the first invited users or the invited beta, as their decisions say; FIX-VS-002 itself depends on FIX-EVT-003B and FIX-HOME-007 only.
- Diagnosis persists only in `diagnosis`, changes state only through its operations, and imports no other domain's repository; the architecture suite refuses a violation.
- Cross-domain calls follow ADR-0011; the Diagnosis port graph is acyclic.
- AI analysis, human review and technician finding are separate records; every AI result records provider, model, prompt, rule and property-context versions; a provider timeout or malformed output never produces a result (tests).
- A safety escalation stops the flow, creates a risk finding and cannot be cleared by a model result; with no active policy a case goes to review.
- Raw media is private; links are short-lived; no media, transcript, link or key in any log, event or analytics record (log-capture test).
- Consents are checked before each upload and fail closed; withdrawal blocks further upload.
- The raw-media retention class deletes one year after close unless held, and not while the hold query fails (integration test); nothing is deleted in a real environment until OD-0011-2 is decided.
- A homeowner can see and withdraw each consent, close the account, request deletion and request an export that includes diagnosis media (FIX-ID-006); waitlist entries go on withdrawal and deletion (FIX-HOME-007). Diagnosis photos are kept with the home record and deleted with personal media on account deletion (FIX-DIAG-008).
- A homeowner can create an account with a password, verify the email, reset the password and register a passkey, with no account stuck at `/account/pending` (FIX-HO-021); live proof is recorded or stated as not done.
- A job lost from Redis after publication is redispatched from the outbox and applied once per consumer (FIX-EVT-003B tests).
- The Staging signed-upload check is part of `scripts/railway/smoke.mjs` and passes on Development and Staging (OD-DEP-007-04 closed).
- FIX-VS-002 passes in CI and on Staging with one correlation id through the chain; the smoke check passes at the last Wave 2 merge.
- The beta entry checklist exists with every open item tied to its register ID: AI vendor terms (OD-W2-09), counsel answers (OD-W2-07), reviewer surface (OD-W2-05: alpha script; FIX-OPSW-001, FIX-OPSW-005 and FIX-SEC-004 before the beta, with rule R-1 lifted; turnaround target open), ADR-0013 and OD-0011-1 revisits (OD-W2-10), safety policy (OD-W2-04), media limits (OD-W2-02).
- Every open decision met is recorded with its register ID.

## Catalog corrections (applied 2026-11-04 and 2026-11-07; Wave 3 corrections W3-C2 to W3-C5 remain proposed)

The founder approved these in round 2 (2026-11-04, item 3) and they are applied to `docs/06-build/master-requirements-catalog.md` and `.yaml`. They were not applied by the progress report, which still carries the old counts until the next reconciliation (see "Tooling and counts").

| # | Correction | Applied as |
|---|---|---|
| C-1 | Split FIX-DIAG-004 into its four parts, each with a row | FIX-DIAG-004 stays Part A; new rows FIX-DIAG-006 (media processing jobs), FIX-DIAG-007 (AI provider adapters and orchestrator), FIX-DIAG-008 (raw-media retention and deletion) |
| C-2 | Give FIX-HOME-005 part B its own ID | FIX-HOME-007 (Wave 2, home-intelligence, deps FIX-HOME-005, FIX-ID-004, FIX-RISK-002) |
| C-3 | Move FIX-OPSW-001 and FIX-OPSW-005 to Wave 2 | Wave 8 to Wave 2; dependencies as in the sequence; the Operations domain rows FIX-OPS-001 to 005 are not moved (analysis under the Ordered Sequence table) |
| C-4 | Replace `-` and the short dependency lists of the Wave 2 rows | Done for all 12 original rows and the new rows: identifiers only, ADRs stay in this file |
| C-5 | No count change | Superseded by the new count: 225 rows, 20 in Wave 2 (see "Count reconciliation") |
| C-6 | Add FIX-EVT-003B | Added (Wave 2, platform, deps FIX-EVT-003, FIX-ID-004) |
| C-7 | Add the password and passkey item | FIX-HO-021 (homeowner client series, the first unused ID after FIX-HO-020; Wave 2, platform, deps FIX-HO-001, FIX-ID-005, FIX-SEC-002) |

The founder's rounds 6 and 7 (2026-11-07) approved the Wave 3 sequence and outline as they stand on `main` and applied one Wave 3 correction: **W3-C1** (FIX-ID-007, the Identity organization row; catalog 225 to 227 with FIX-SEC-004 in Wave 2). **W3-C2 to W3-C5 stay proposals** (`docs/execution/wave-3/outline.md`, section 8); nothing else in the catalog changes for Wave 3.

| # | Correction | Applied as |
| --- | --- | --- |
| C-8 | Add staff sign-in hardening (round 6 items 1 to 3; round 7 item 1) | FIX-SEC-004 (Wave 2, platform, clients Operations, deps FIX-HO-001, FIX-ID-005, FIX-SEC-002, FIX-OPSW-001, FIX-OPSW-005; ADRs stay here), applied 2026-11-07 |
| W3-C1 | Add the Identity organization work (round 7 item 1) | FIX-ID-007 (Wave 3, customer-identity, deps FIX-ID-002, FIX-ID-003, FIX-ID-004, FIX-ID-005, FIX-SUP-001), applied 2026-11-07 |

## Tooling and counts

- `scripts/progress-metrics.mjs` reads the catalog and the requirement files from the working tree, so it reports 227 requirements and Wave 2 at 21 (it reported 225 and 20 until 2026-11-07). The sequence table is parsed by its numeric rows, so all 21 are in the sequence. `FIX-HO-021`, `FIX-HOME-007` and `FIX-EVT-003B` have requirement files and catalog rows (no `NOT_IN_CATALOG`); the other new rows have no requirement file yet, which the tool allows.
- The progress report's claims block (`catalog_total: 219` and `wave_totals: ...2=12...8=32...`) is changed only by a reconciliation, so `node scripts/progress-metrics.mjs --check` will report `PROGRESS_COUNT_MISMATCH` for `catalog_total` and `wave_totals` as soon as this plan is on `main`, on top of the stale `main_sha` it already reports between reconciliations. The smallest compatible step is the next reconciliation (or a one-line claims update by whoever reconciles): `catalog_total: 225` and `wave_totals: 0=41,1=21,2=20,3=25,4=11,5=22,6=11,7=14,8=30,9=15,10=6,11=9`; the prose count in the report ("219") is changed in the same pass. No other claim moves.
- No pinned count exists in `scripts/validate-workspace.mjs` or the Wave 2 manifest: the manifest lists requirements, not totals.

## Specification amendments proposed (none applied)

| # | Document | Proposal |
|---|---|---|
| A-1 | Diagnosis & AI specification section 5 | The business plan (section 9.1) lists `SERVICE_REQUESTED`, `DIY_RESOLVED` and `ESCALATED`; the specification's state machine omits them. Decide whether to add them (Wave 4 for `SERVICE_REQUESTED`) |
| A-2 | Diagnosis & AI specification section 7 | No command creates `ModelVersion`, `PromptVersion` or `RuleVersion`. Add register commands or state that they are seeded and audited until the Management AI rollout surface (FIX-MGMT-007, Wave 9) |
| A-3 | Diagnosis & AI specification section 10 | Mark `PROPERTY_FACT_CONFIRMED`, `WORK_COMPLETED`, `SERVICE_OUTCOME_RECORDED` as consumed from the wave of their producer (5 to 7) |
| A-4 | Trust & Risk specification sections 5 and 8 | Add a `RiskFinding` state machine and a finding query; `ListRiskQueue` is the only listed query |
| A-5 | Customer & Identity specification sections 7, 8, 9, 16 | Add `RequestAccountDeletion`, `CancelAccountDeletion`, `RequestDataExport`, `GetPrivacyExportStatus` and the export and deletion-request events; describe `PrivacyExportPreparation` as event fan-out to the domains (T1, T3) |
| A-6 | Diagnosis & AI specification section 20 and 25 item 11 | State the interim Ops fallback before the Operations domain exists |
| A-7 | Canonical Event Catalog sections 5 and 14 | Add the Identity export events (A-5) and the Diagnosis payload example |
| A-8 | Homeowner App Specification section 5 | Add the privacy route group under Account (`/account/privacy`) |
| A-9 | ADR-0011 "Wave 1 port graph" | Add the Diagnosis rows (consent, policy, hold query). An ADR clarifying note; the owner's delegation of 2026-11-03 covers a note that records an existing decision, not a rule change |
