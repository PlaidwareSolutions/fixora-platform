# FIXORA
# Wave 2 Execution Sequence

**Requirements:** 12 catalog rows in sequence, plus carried-in items: FIX-HOME-005 part B, FIX-EVT-003B (new, proposed ID) and FIX-OPSW-001 and FIX-OPSW-005 (moved forward from Wave 8)
**Wave:** 2 - Diagnosis
**Status:** DRAFT proposal for the owner. It takes effect only when the owner approves it; the owner approved one early start on 2026-11-03 (lane A, FIX-DIAG-001 and FIX-DIAG-003) and no other. Nothing here changes the Wave 1 documents, the catalog, the progress report, `CLAUDE.md` or a specification: proposed corrections are listed at the end.
**Authority:** this plan follows `CLAUDE.md`'s order. Where the catalog's dependency column (`-`) disagrees with the specifications, the specification-derived dependency is used and the difference is listed under "Catalog corrections proposed".

## Purpose

Wave 2 builds the Diagnosis & AI domain and the homeowner diagnosis journey on the Wave 1 foundation: a homeowner starts a case on a property, answers guided questions, gives the consents, uploads video, photos and optional narration to private storage, and receives an auditable preliminary result, or a safe stop, with a person reviewing wherever the rules require it. It also delivers the privacy controls a homeowner needs before the first invited beta (FIX-ID-006), the risk-finding record for safety escalations (FIX-RISK-006), and the two pieces carried in from Wave 1: automatic waitlist removal (FIX-HOME-005 part B) and the Staging signed-upload smoke check (OD-DEP-007-04, carried by FIX-HO-005).

The revised roadmap's exit gate (section 10, Phase D): "An invited real user can submit an issue from a mobile browser and receive an auditable preliminary result with no unsafe automation."

## Count reconciliation

The coordinator's brief expected 13 catalog rows and noted that the progress report says 12.

- The catalog (`docs/06-build/master-requirements-catalog.md` and `.yaml`) has **12 rows with Wave 2**: FIX-ID-006, FIX-DIAG-001 to 005, FIX-RISK-006, FIX-VS-002, FIX-HO-004 to 007. The progress report's `wave_totals: 2=12` is correct and agrees with the catalog.
- **FIX-ID-006 and FIX-RISK-006 are counted.** Both carry `Wave 2` in the catalog (added 2026-11-02, catalog 210 to 219 rows). Without them Wave 2 would be 10, so the report's 12 already includes them.
- The thirteenth item is **FIX-HOME-005 part B**: it is not a catalog row, it is part of a Wave 1 row (FIX-HOME-005) that the founder moved to Wave 2 on 2026-11-03 (Q4). Counting it, the wave has 13 deliverables. The OD-DEP-007-04 smoke check is not a thirteenth row; it is an acceptance criterion of FIX-HO-005.
- Why it matters: the progress tooling reads one catalog row per ID. FIX-HOME-005 has no second ID, so part B cannot be shown as DONE or NOT STARTED separately. Correction C-2 proposes a child ID. This plan calls it FIX-HOME-005B until the owner approves one.

## Real dependencies, not the catalog's

Catalog `deps: -` is not reliable. The dependencies in the table below come from the specifications, ADR-0011's port graph and the Wave 1 requirement files. The main ones the catalog omits: every Diagnosis row needs Wave 0 storage (FIX-DATA-004), audit (FIX-SEC-003), migrations and transactions; FIX-DIAG-002 needs Identity consent and permissions, the Home facade and Trust & Risk policy; FIX-DIAG-004 needs the consumer runner (FIX-ID-004), the Home events (FIX-HOME-004), the retention registry (FIX-DATA-007) and the AI provider decision; FIX-HO-004 to 007 need the Wave 1 client requirements (FIX-HO-001, FIX-HO-003); FIX-VS-002 needs everything and FIX-VS-001; FIX-ID-006 needs the Diagnosis export section and the retention registry.

## Entry Gates

1. **Wave 1 exit gate met.** All 21 Wave 1 requirements DONE on `main`, FIX-VS-001 last, and the smoke check passed at the last Wave 1 merge. Early starts are the exception (below) and only with the owner's approval. The lane A exception is approved (2026-11-03): Wave 1 merges come first, and this lane pauses first if usage limits bite.
2. **This sequence approved** by the owner. It changes the order of work and proposes catalog changes, so it is the owner's.
3. **Counsel engagement sent** (OD-W2-07). Not a gate for building, a gate for any real-environment use of consent text, deletion and export.
4. Per requirement, the decisions in its Open Decisions table; each names what it blocks.

## Ordered Sequence

| Seq | Requirement | Title | Dependencies |
|---:|---|---|---|
| 01 | `FIX-DIAG-001` | Diagnosis & AI: schema, aggregate and repository foundation | FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-ID-001, ADR-0011, ADR-0012 |
| 02 | `FIX-DIAG-003` | Diagnosis & AI: state-machine and invariant enforcement | FIX-DIAG-001 |
| 03 | `FIX-DIAG-002` | Diagnosis & AI: command/query application layer | FIX-DIAG-001, FIX-DIAG-003, FIX-ID-002, FIX-HOME-002, FIX-RISK-002, FIX-API-003, FIX-API-004, FIX-DATA-004, ADR-0011, ADR-0012 |
| 04 | `FIX-DIAG-004` | Diagnosis & AI: canonical events and consumers | FIX-DIAG-002, FIX-ID-004, FIX-HOME-004, FIX-EVT-001, FIX-EVT-002, FIX-EVT-004, FIX-DATA-007, FIX-DEP-005, FIX-PLAT-008, FIX-RISK-002 |
| 05 | `FIX-RISK-006` | Trust & Risk: risk findings | FIX-RISK-002, FIX-RISK-004, FIX-DIAG-004, ADR-0010, ADR-0011 |
| 06 | `FIX-DIAG-005` | Diagnosis & AI: authorization, policy, audit and failure tests | FIX-DIAG-002, FIX-DIAG-004, FIX-ID-005, FIX-RISK-002, FIX-RISK-006, ADR-0010, ADR-0011, ADR-0012 |
| 07 | `FIX-HO-004` | Start diagnostic intake | FIX-HO-001, FIX-HO-003, FIX-DIAG-002, FIX-DIAG-005, FIX-HOME-005 |
| 08 | `FIX-HO-005` | Guided video capture and upload | FIX-HO-004, FIX-DIAG-002, FIX-DIAG-004, FIX-DATA-004, FIX-DEP-005, FIX-DEP-007, FIX-SEC-002 |
| 09 | `FIX-HO-006` | Diagnostic processing status | FIX-HO-005, FIX-DIAG-002, FIX-DIAG-004, FIX-API-006 |
| 10 | `FIX-HO-007` | Diagnostic result and safety guidance | FIX-HO-006, FIX-DIAG-002, FIX-DIAG-005, FIX-RISK-006 |
| 11 | `FIX-ID-006` | Customer & Identity: homeowner privacy controls and data export | FIX-ID-004, FIX-ID-005, FIX-HOME-005, FIX-HO-001, FIX-DIAG-004, FIX-DATA-007, FIX-RISK-002, ADR-0011, ADR-0014 |
| 12 | `FIX-VS-002` | Video-first Diagnose end-to-end | FIX-DIAG-001, FIX-DIAG-002, FIX-DIAG-003, FIX-DIAG-004, FIX-DIAG-005, FIX-RISK-006, FIX-HO-004, FIX-HO-005, FIX-HO-006, FIX-HO-007, FIX-ID-006, FIX-VS-001, FIX-DATA-004 |

The Dependencies column is a merge gate, identifiers only, as in Wave 1. An `ADR-NNNN` dependency is met when that ADR is Accepted on `main`. Part-level conditions that identifiers cannot carry are in the notes below.

### Carried in (not in the table above)

| Item | Title | Dependencies | Placed |
|---|---|---|---|
| `FIX-HOME-005B` | Home Intelligence: automatic waitlist removal (FIX-HOME-005 part B) | FIX-HOME-005, FIX-ID-004, FIX-RISK-002, ADR-0011; decisions OD-0011-2 and OD-RISK-002-04 | After seq 10, with FIX-ID-006; must merge before FIX-VS-002 |
| OD-DEP-007-04 | Staging signed-upload smoke check | carried by FIX-HO-005 (AC-08) | Seq 08 |
| `FIX-EVT-003B` (proposed ID; needs a catalog row, C-6) | Events: redispatch of a job lost from Redis after publication (FIX-EVT-003 follow-up; FIX-ID-004 plan open limitation N) | FIX-EVT-003, FIX-ID-004 | After FIX-ID-006 with FIX-HOME-005B; before the first invited users; must merge before FIX-VS-002 |
| `FIX-OPSW-001` (catalog Wave 8) | Authentication/role-gated shell | Catalog says `-`; the real dependencies (staff MFA, the Operations app shell) are to be confirmed in its requirement file, not yet written | Moved forward (OD-W2-05 option B, decided 2026-11-03): before the invited beta |
| `FIX-OPSW-005` (catalog Wave 8) | AI review queue/workbench | Catalog says `-`; expected: FIX-OPSW-001 and the review commands of FIX-DIAG-002. The Operations domain rows it may read (FIX-OPS-001 to 005, Wave 8) are not moved by the decision; that need is open analysis | Moved forward (OD-W2-05 option B, decided 2026-11-03): before the invited beta |

## Notes on the order

- **Diagnosis domain pattern.** FIX-DIAG-001, 003, 002, 004, 005 follow the order Wave 1 used for its three domains: foundation, state machine, application layer, events and consumers, authorization and failure tests.
- **FIX-DIAG-004 is delivered in four parts** (A events, B media jobs, C AI provider, D retention and deletion), each its own pull request, because the catalog row says "events and consumers" but specification section 16 also puts all eight jobs there and no other row owns them (`apps/ai-worker/README.md` records the gap). Correction C-1 proposes child IDs.
- **FIX-RISK-006 after FIX-DIAG-004 Part A.** Trust & Risk consumes `SAFETY_ESCALATED` (Trust & Risk specification section 10). It reads the event by its registered schema and declares no port (ADR-0011 E1, S4).
- **FIX-DIAG-005 before the screens.** Same reason as the Wave 1 `-005` rows: the clients run against enforced authorization.
- **Client rows in order 04 to 07**, all in `apps/homeowner`, so they run one after another or under a file-ownership agreement (Wave 1 Parallel Lanes rule 3).
- **FIX-EVT-003B.** Open limitation N of the FIX-ID-004 plan (section 1.11), decided 2026-11-03 (item 2): a lost job is redispatched from the outbox before the first invited users. It changes `platform/outbox`, `platform/queues` and `apps/worker`, so it waits for FIX-ID-004 on `main`. Its design is in its own plan.
- **FIX-ID-006 and FIX-HOME-005B before FIX-VS-002.** The catalog and the founder's 2026-11-02 decision place privacy controls "before the first invited homeowners"; the export also covers diagnosis media, which is why it follows FIX-DIAG-004.
- **Port graph (ADR-0011 S4).** Diagnosis declares ports to Customer & Identity (`GetEffectiveConsent`), Trust & Risk (`EvaluatePolicy`, `kind: command`; the hold query). Home Intelligence's property context is read by the route and passed in (R1). The graph stays acyclic: Diagnosis depends on three domains; none depends on it. Trust & Risk receives `SAFETY_ESCALATED` as an event. Proposed ADR-0011 table update A-9.
- **Events consumed by Diagnosis (specification section 10).** `PROPERTY_CREATED` and `EQUIPMENT_IDENTIFIED` are registered. `PROPERTY_FACT_CONFIRMED` is `pending` in the registry and `WORK_COMPLETED`, `SERVICE_OUTCOME_RECORDED` have no producer before Waves 5 to 7: they are not built in Wave 2 (A-3).
- **No operations domain.** The Operations domain and its AI review workbench are Wave 8 (FIX-OPS-001 to 005, FIX-OPSW-005). Specification section 25 item 11 ("Ops fallback exists") and the revised roadmap's human-review requirement therefore have no tool in Wave 2. Decided 2026-11-03 (OD-W2-05 and correction C-3): FIX-OPSW-001 and FIX-OPSW-005 move forward before the invited beta. The decision does not move the Operations domain rows (FIX-OPS-001 to 005); whether the reviewer surface needs them is open analysis. The interim fallback is the review queue, the job failure records and a runbook.
- **No policy is active anywhere.** With no safety policy active the outcome is human review (fail closed). The hazard list, thresholds and DIY catalog (FD-03, FD-04) are founder values (OD-W2-04).
- **ADR-0013 and OD-0011-1** are due for revisit before the invited beta (OD-W2-10).

## Which requirements could start before the Wave 1 exit gate (FIX-VS-001)

**Approved 2026-11-03: lane A only** (FIX-DIAG-001 and FIX-DIAG-003, alongside Wave 1). No other early start is approved; the rest of this table is analysis for the owner's later decisions. "Could" means every input is already DONE on `main` and the requirement touches no file a Wave 1 lane owns; it still needs a free implementation slot (the cap is three, and Wave 1 holds them) and the owner's approval. Reasons follow the Wave 1 precedent of 2026-11-03: start times may move; the merge order does not.

| Requirement | Could start early? | Reason |
|---|---|---|
| `FIX-DIAG-001` | Approved 2026-11-03 (lane A) | All inputs DONE; touches only `domains/diagnosis-ai`. Starts alongside Wave 1; Wave 1 merges come first. |
| `FIX-DIAG-003` | Approved 2026-11-03 (lane A) | Needs only FIX-DIAG-001; no client or Wave 1 input. Starts after FIX-DIAG-001 merges, or stacked on it. |
| `FIX-DIAG-002` | Plan now; implement after FIX-ID-005 merges | Permission seed rows and the real `Authorizer` belong to FIX-ID-005 until it merges. |
| `FIX-DIAG-004` | Part A and B could; Part C cannot (OD-W2-01); Part D cannot (OD-W2-11, OD-0011-2) | Consumer runner and Home events are DONE; the AI vendor and the hold protocol are undecided. |
| `FIX-RISK-006` | Could, after FIX-DIAG-004 Part A | Touches only `domains/trust-risk`; needs the registered `SAFETY_ESCALATED` contract. |
| `FIX-DIAG-005` | Cannot until FIX-ID-005 merges; then could | The proof is the matrix against the real `Authorizer`. |
| `FIX-HO-004` | Cannot | Runs on the shell, session, client and E2E harness of FIX-HO-001 and on a signed-in household with a property (FIX-HO-002, FIX-HO-003); stacking on FIX-HO-001 would be a new owner decision. |
| `FIX-HO-005` | Cannot | Follows FIX-HO-004; the Staging proof needs the Stytch adapter and the owner's R2 variables; consent text needs counsel. |
| `FIX-HO-006` | Cannot | Follows FIX-HO-005 in `apps/homeowner`. |
| `FIX-HO-007` | Cannot | Follows FIX-HO-006; safety wording needs founder and counsel. |
| `FIX-ID-006` | Cannot (as a whole) | Screens live in `apps/homeowner`; deletion and export need counsel and OD-0011-2; export needs FIX-DIAG-004. |
| `FIX-VS-002` | Cannot | It is the Wave 2 exit proof and needs FIX-VS-001 as evidence. |
| `FIX-HOME-005B` | Cannot until OD-0011-2 and OD-RISK-002-04 are decided; then could | Founder's own condition (Wave 1 sequence, 2026-11-03 Q4); code inputs are DONE. |

Summary: **approved** to start early: FIX-DIAG-001 and FIX-DIAG-003 (lane A, 2026-11-03), if a slot is free. **Could** start early, if the owner approves: FIX-DIAG-004 Parts A and B, FIX-RISK-006 (all server-side, in packages Wave 1 does not touch), FIX-DIAG-002 and FIX-DIAG-005 once FIX-ID-005 has merged. **Cannot** start before the gate: all four homeowner screens, FIX-ID-006, FIX-VS-002, FIX-DIAG-004 Parts C and D, FIX-HOME-005B, FIX-EVT-003B, FIX-OPSW-001 and FIX-OPSW-005.

## Parallel Lanes

| Lane | Requirements, in order | Owner |
|---|---|---|
| A - Diagnosis | FIX-DIAG-001, FIX-DIAG-003, FIX-DIAG-002, FIX-DIAG-004 (A, B, C, D), FIX-DIAG-005 | diagnosis-ai; FIX-DIAG-001 and FIX-DIAG-003 start alongside Wave 1 (approved 2026-11-03) and pause first if usage limits bite |
| B - Trust & Risk | FIX-RISK-006 | trust-risk |
| C - Identity and Home | FIX-HOME-005B, FIX-ID-006 | customer-identity, home-intelligence |
| D - Homeowner client | FIX-HO-004, FIX-HO-005, FIX-HO-006, FIX-HO-007, then FIX-VS-002 | client/homeowner; FIX-VS-002 diagnosis-ai |
| E - Platform events | FIX-EVT-003B | platform (outbox, queues, worker); after FIX-ID-004 is DONE |
| F - Reviewer surface | FIX-OPSW-001, FIX-OPSW-005 (before the invited beta) | client/operations; staff MFA is already decided (OD-HO-001-04) |

Rules (the Wave 1 conventions, proposed for approval): FIX-DIAG-001 runs alone first because it sets the `diagnosis` migration layout; afterwards at most **three requirements in implementation at once** (Wave 1 holds the slots; lane A takes a free one, and Wave 1 merges still come first); two requirements run in parallel only on disjoint packages. The shared files to watch: `apps/api/src/bootstrap.ts` (every domain composition), the Customer & Identity permission seed (FIX-DIAG-002, FIX-ID-006), `contracts/api/openapi.yaml`, `contracts/events/registry.json`, `@fixora/platform-retention` (FIX-DIAG-004 Part D), `apps/ai-worker` (FIX-DIAG-004 Parts B, C), `apps/homeowner` (lane D). Each plan records a file-ownership map before implementation.

## Wave 2 Exit Gate

Each criterion is checked on `main` by a test, a command or a recorded run.

- All 12 catalog rows and FIX-HOME-005 part B DONE; `node scripts/progress-metrics.mjs` shows Wave 2 at 12 / 12 (13 / 13 once part B has its own ID). FIX-EVT-003B and FIX-OPSW-001 and FIX-OPSW-005 DONE before the invited beta (their catalog rows are not in Wave 2 yet: C-3 and C-6).
- Diagnosis persists only in `diagnosis`, changes state only through its operations, and imports no other domain's repository; the architecture suite refuses a violation.
- Cross-domain calls follow ADR-0011; the Diagnosis port graph is acyclic.
- AI analysis, human review and technician finding are separate records; every AI result records provider, model, prompt, rule and property-context versions; a provider timeout or malformed output never produces a result (tests).
- A safety escalation stops the flow, creates a risk finding and cannot be cleared by a model result; with no active policy a case goes to review.
- Raw media is private; links are short-lived; no media, transcript, link or key in any log, event or analytics record (log-capture test).
- Consents are checked before each upload and fail closed; withdrawal blocks further upload.
- The raw-media retention class deletes one year after close unless held, and not while the hold query fails (integration test); nothing is deleted in a real environment until OD-0011-2 is decided.
- A homeowner can see and withdraw each consent, close the account, request deletion and request an export that includes diagnosis media (FIX-ID-006); waitlist entries go on withdrawal and deletion (FIX-HOME-005B).
- A job lost from Redis after publication is redispatched from the outbox and applied once per consumer (FIX-EVT-003B tests).
- The Staging signed-upload check is part of `scripts/railway/smoke.mjs` and passes on Development and Staging (OD-DEP-007-04 closed).
- FIX-VS-002 passes in CI and on Staging with one correlation id through the chain; the smoke check passes at the last Wave 2 merge.
- The beta entry checklist exists with every open item tied to its register ID: AI vendor terms (OD-W2-09), counsel answers (OD-W2-07), reviewer surface (OD-W2-05: alpha script; FIX-OPSW-001 and FIX-OPSW-005 before the beta; turnaround target open), ADR-0013 and OD-0011-1 revisits (OD-W2-10), safety policy (OD-W2-04), media limits (OD-W2-02).
- Every open decision met is recorded with its register ID.

## Catalog corrections proposed (none applied)

| # | Proposal | Reason | Decision |
|---|---|---|---|
| C-1 | Split FIX-DIAG-004 into FIX-DIAG-004 (events and consumers), plus new child rows for the media jobs, the AI provider adapter and orchestrator, and raw-media retention and deletion (IDs for the owner to assign; none exists in the catalog) | Row title covers one of four deliverables; specification section 16 jobs have no owner; Part C is blocked on a vendor decision, Part A is not | OD-W2-13 |
| C-2 | Give FIX-HOME-005 part B its own row (suggested `FIX-HOME-007`, Wave 2, home-intelligence, deps FIX-HOME-005, FIX-ID-004, FIX-RISK-002) | Part B cannot be tracked separately; catalog governance section 4 allows child IDs | OD-W2-13 |
| C-3 | Pull FIX-OPSW-001 and FIX-OPSW-005 forward to Wave 2, or record an interim reviewer procedure as the exit-gate evidence | The human review the specifications require has no tool before Wave 8 | Decided 2026-11-03 (pull forward before the invited beta; alpha uses the audited script). Catalog change not yet made |
| C-4 | Replace `-` and the short dependency lists of the 12 Wave 2 rows with the dependencies in the table above | The catalog column is unreliable; the tooling reads the sequence, not the catalog, for ordering | Delegated (decision record) |
| C-5 | No count change: the catalog and the report agree on 12 for Wave 2 | See "Count reconciliation" | None |
| C-6 | Add a catalog row for FIX-EVT-003B (proposed ID; Wave 2, platform, deps FIX-EVT-003, FIX-ID-004) and move FIX-OPSW-001 and FIX-OPSW-005 to Wave 2 (C-3) | The progress tooling reads one catalog row per ID; the carried-in items would otherwise be untracked | Item decided 2026-11-03 (item 2); the catalog change needs the owner's approval |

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
