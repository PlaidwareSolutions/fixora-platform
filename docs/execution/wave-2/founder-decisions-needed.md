# FIXORA
# Founder Decisions Needed for Wave 2 and Wave 3

**Status:** Merged to `main` on the founder's decision of 2026-11-04; open decisions stay as named placeholders. Rounds 6 and 7 (2026-11-07) are recorded in section 1 and in the entries they change. This file asks nothing by itself: the owner answers in question rounds, not in pull request approvals, and an answer is then recorded in a founder-decision record (`docs/01-business/founder-decisions/`).
**Covers:** Wave 2 (Diagnosis) and Wave 3 (Supply / Technician Onboarding).
**Rule:** this file invents no value and chooses no vendor (Architecture Constitution section 33; `CLAUDE.md`, "Core Rules"). Where a recommendation is given it is about the order, the process or a safe default, never a threshold or a vendor.

Register IDs: `OD-W2-nn` for Wave 2, `OD-W3-nn` for Wave 3. Existing IDs (FD-nn, OD-nnnn-n) keep their own.

## 1. Already decided: do not ask again

| Subject | Decision | Source |
| --- | --- | --- |
| Launch corridor | West / Southwest Greater Houston (Katy, Fulshear, Richmond, Sugar Land); two pilot communities, one newer master-planned with an HOA and one established; same corridor; named before Wave 3 supply onboarding; a service zone is a ZIP list; the communities and ZIPs were named on 2026-11-08: the six-community Richmond cluster, ZIPs 77406 and 77407 (FD-01 record) | FD-01 statements 1 to 6 and the 2026-11-08 naming |
| Out-of-area homeowners | Account plus waitlist; keeping details follows FD-14 | FD-01 statement 7; ADR-0011 OD-0011-3 | **Counsel approved the implemented default (round 14, 2026-11-11); OD-0011-3 waitlist consent wording and the retention default are approved as implemented.**
| Consents | Four separate, individually withdrawable consents (media capture, audio narration, AI training and evaluation, marketing) plus a fifth for the waitlist; without media capture a homeowner can still book without video intake; without AI training consent the data serves only that customer | FD-14 statement 1 and the amendment of 2026-11-02 |
| Account deletion | Personal data and personal media deleted; the property keeps anonymised service history; legally required records kept with personal data removed where possible | FD-14 statement 2 |
| Audit records | Unchanged; the identity link is erased on deletion | FD-14 statement 3 |
| People in media | Capture screens say to keep people out of frame; the homeowner confirms permission for anyone visible; reviewers can flag and restrict; no automatic blurring | FD-14 statement 4 |
| Raw diagnosis media | Raw video and audio deleted one year after the job closes; key frames, transcript and confirmed findings kept with the home record; a legal or claim hold overrides | FD-14 statement 5 |
| Home sale | Facts pass to the next owner; photos and video only if the seller agrees | FD-14 statement 6 |
| AI vendors | At most 30 days of safety and abuse retention, under contract, never for training; the privacy notice discloses it | FD-14 statement 7 |
| Technical records | Outbox and duplicate markers 30 days, resolved failures one year, idempotency keys 30 days | FD-14 statement 8 |
| Identity provider | Stytch; sign-in methods; staff MFA; 15-minute recent sign-in for account closure, deletion and sign-in email change; session lengths | `docs/01-business/founder-decisions/OD-HO-001-04-identity-provider.md` |
| Browser session transport | Option A (Bearer) now; revisit before the invited homeowner beta | ADR-0013 |
| Household roles | `owner` and `member`; several owners; last owner closing promotes the earliest member | ADR-0012 R20; OD-0012-1 |
| Registration screening | None in Wave 1; revisited before beta | ADR-0011 OD-0011-1 |
| Out-of-area property creation | Allowed | OD-HOME-006-01 |
| Policy self-approval | Sole `platform_admin` in Development only | ADR-0010 OD-0010-1 |
| Release path | Sandbox, internal alpha, invited homeowner beta, controlled paid pilot | `docs/01-business/master-business-plan.md` section 14.1 |
| Homeowner diagnosis screens | FIX-HO-004 to 007 are Wave 2; FIX-ID-006 and FIX-RISK-006 are Wave 2 rows | Wave 1 execution sequence, founder decisions of 2026-11-02 |
| FIX-HOME-005 part B | Ships in Wave 2 with FIX-ID-006, after OD-0011-2 and OD-RISK-002-04 | Wave 1 execution sequence, 2026-11-03 Q4 | **OD-0011-2 answered (counsel round 14, 2026-11-11): gate cleared.**
| Signed-upload smoke | FIX-HO-005 adds the Staging signed-upload check (OD-DEP-007-04) | `docs/implementation/FIX-DEP-007-plan.md` D8 |
| Hosting | Railway Development and Staging in the existing workspace, $50 monthly monitored budget; Cloudflare account of solutions@plaidware.com | Progress report; Railway decisions of 2026-11-01 |
| Contractor roles (proposed default only) | One `contractor_admin` per organization, a sole proprietor holds both roles: proposed in ADR-0012 OD-0012-2, not yet decided | ADR-0012 (listed in section 4 as OD-W3-07) |
| Wave 2 early start (lane A) | `FIX-DIAG-001` and `FIX-DIAG-003` start alongside Wave 1 as one lane. Wave 1 merges always come first; this lane pauses first if usage limits bite | Founder decision round 1, 2026-11-03, item 1 |
| Lost-job redispatch | A job lost from Redis after its outbox row was marked published is redispatched from the outbox. This closes open limitation N (`docs/implementation/FIX-ID-004-plan.md` section 1.11) as the new Wave 2 item `FIX-EVT-003B` (proposed ID, needs a catalog row), delivered before the first invited users; its design is in its own plan | Founder decision round 1, 2026-11-03, item 2 |
| Case review, alpha and beta (OD-W2-05) | Internal alpha: an audited script or API client run by a named engineer. Before the invited beta: `FIX-OPSW-001` and `FIX-OPSW-005` move forward into Wave 2 (correction C-3). The turnaround target stays open and is the founder's number | Founder decision round 1, 2026-11-03, item 3 |
| Estimates in Wave 2 (OD-W2-06) | Build the versioned estimate record (FIX-DIAG-001 to 003); show no figures in Wave 2 | Founder decision round 1, 2026-11-03, item 4 |
| Plan merges now (round 2, item 1) | The Wave 2 plan merges to `main` now; open decisions stay as named placeholders | Founder decision round 2, 2026-11-04, item 1 |
| Password and passkey sign-up (round 2, item 2) | Password sign-up with email verification, password reset and passkey registration become one new Wave 2 item, `FIX-HO-021`, delivered before the first invited users. It covers: a password created in the SDK has an unverified email so an account can stick at `/account/pending`; `Manage user data` is off in Stytch and may need turning on (OD-HO-021-02); the `HOMEOWNER_OFFERED` configuration brings the hidden buttons back; Google and Apple need provider credentials and Apple needs a paid developer account, which stays a spend decision (OD-HO-021-01) | Founder decision round 2, 2026-11-04, item 2 |
| Catalog corrections (round 2, item 3) | Approved and applied: FIX-DIAG-004 split into four rows (FIX-DIAG-004, -006, -007, -008); FIX-HOME-007 for FIX-HOME-005 part B; FIX-EVT-003B; FIX-HO-021; the real dependencies in place of `-` for the Wave 2 rows; FIX-OPSW-001 and FIX-OPSW-005 moved to Wave 2 (round 1, C-3). Catalog now 225 rows, 20 in Wave 2. Whether FIX-OPS-001 to 005 must also move: no, per the analysis in the sequence; they are not moved. Wave 3 corrections are not approved and stay proposed | Founder decision round 2, 2026-11-04, item 3 |
| Diagnosis photos (round 2, item 4) | Treated like key frames: kept with the home record, deleted with personal media on account deletion (FIX-DIAG-001 OD-DIAG-001-02; FIX-DIAG-004 and FIX-DIAG-008). The extracted audio track stays open: FD-14 statement 5 names raw audio deleted one year after close and lists key frames, transcript and findings as kept, but does not name the extracted track (default reading: deleted with the raw media). Counsel may still review | Founder decision round 2, 2026-11-04, item 4; FD-14 statements 2 and 5 |
| DIY guidance (OD-W2-04, in part) | No do-it-yourself outcome in Wave 2: every non-trivial case is reviewed by a person. The hazards that always stop automation and the review thresholds stay open | Founder decision round 3, 2026-11-05 |
| Concluding an escalated case (OD-W2-04, the release blocker) | A named human reviewer closes a safety-escalated case with approved safety guidance, and the close is audited. Counsel approves the wording before any invited user reaches it. The operations are not built: FIX-DIAG-005 builds them with a Diagnosis specification amendment, with no new catalog row (founder, 2026-11-05) | Founder decision round 3, 2026-11-05 |
| A case the safety check refused (OD-W2-04, FIX-DIAG-002 addition 1) | A reviewer may take the case and close it with safety guidance, but may not clear the refusal or send it to AI analysis | Founder decision round 3, 2026-11-05 |
| Safety order (OD-W2-04, round 4 decision 1) | A server safety check runs after the safety questions and before the camera opens. The check at submit stays the final record. Submit moves after capture | Founder decision round 4, 2026-11-05 |
| No active policy (OD-W2-04, round 4 decision 2) | `no active policy` means held for a person, not refused. A reviewer may conclude such a case with a preliminary result they write themselves; AI analysis stays off until a policy is active; a real `deny` still ends only in a safety close. Built with the routing in FIX-DIAG-007 (no new catalog row), not in FIX-HO-004 | Founder decision round 4, 2026-11-05 |
| Safety answers as policy input (OD-W2-04, round 4 decision 3) | The safety answers feed the safety check as closed values: question key and chosen answer, never free text. The founder chooses which answers mean stop, with counsel on wording. Built with the policy work; a blocker for invited users. Until then no screen implies the answers were assessed | Founder decision round 4, 2026-11-05 |
| Reviewer free text (OD-W2-04, round 5 decision 1) | Free text the reviewer writes for the household (the scope prose of a written result) is allowed in the internal alpha. A release gate refuses it for invited users until counsel approves a template or wording; a production composition refuses scope prose unless a governed approval exists. No template is written here | Founder decision round 5, 2026-11-06 |
| A policy's `review` (OD-W2-04, round 5 decision 2) | A real policy's `review` outcome is treated like no active policy: held for a person, a reviewer may write the result, AI stays off for that case. A real `deny` stays safety-close only. An absent check stays refused | Founder decision round 5, 2026-11-06 |
| More evidence from a held case (OD-W2-04, round 5 decision 3) | A reviewer may send a case held for a person back for more evidence (`MORE_EVIDENCE_REQUIRED`, back to `DRAFT`); the safety check runs again at the next submit. An escalated or truly refused case still cannot go back | Founder decision round 5, 2026-11-06 |
| Floor for a written result (OD-DIAG-002-02, in part, round 5 decision 4) | A reviewer-written result needs at least one verified, processed media asset and no upload in progress; a failed upload beside good evidence is allowed and shown in the hold reasons; with nothing usable the conclusion is refused with a stable code and the reviewer asks for more or closes. A floor, not the full minimum-evidence rule: OD-DIAG-002-02 stays open | Founder decision round 5, 2026-11-06 |
| Evidence returns (OD-DIAG-003-01, in part; round 5 additions) | A case may go back for more evidence **twice**: `maxEvidenceReturns = 2`, governed configuration on the API composition (not a code default), used by Development and Staging as well. The founder's value covers only the return count; "how long a case may wait" (`maxWaitSeconds`) stays open | Founder decision, 2026-11-06 |
| Recommendation codes for invited users (OD-W2-04; round 5 additions) | For invited users a reviewer may pick a recommendation code only from a list counsel and the founder approve. In a release composition `ConcludeHeldCaseWithResult` refuses any code not on the governed list; an empty list approves nothing. The internal alpha is unchanged. No code list is written | Founder decision, 2026-11-06 |
| Approved templates only for invited users (OD-W2-04; round 5 additions) | Approval means approved templates only: for invited users a reviewer picks a counsel-approved template and free prose stays off. This replaces the yes/no gate of round 5 decision 1. No template is written | Founder decision, 2026-11-06 |
| AI vendor criteria (OD-W2-01, in part) | Criteria adopted: a contract that meets FD-14 statement 7 in writing, US processing, a data-processing agreement, no training on inputs, a documented deletion route, a price Fixora can model. Option A: one multimodal provider. A short bake-off on non-customer test media comes before the founder chooses. No vendor is chosen; the spend ceiling (OD-W2-12) is asked with prices in hand | Founder decision round 3, 2026-11-05 |
| Staff multi-factor, build order (OD-OPSW-001-03; round 6 item 1) | Staff multi-factor is built next, in this fixed order: server enforcement on every staff route; then the TOTP setting in the provider project (an owner action at the lead's cue); then the enrolment and challenge screens. Carried by the new row `FIX-SEC-004` (round 7 item 1). Rule R-1 stands until all of it is done | Founder decision round 6, 2026-11-07, item 1 |
| Staff 8-hour session (OD-OPSW-001-04, option (a); round 6 item 2) | The 8-hour staff session is a server-side session-age check beside `requiredFactors` in the API pipeline, in one Stytch project; no separate staff project. Needs the session start time on the verdict: ADR-0014 amendment of 2026-11-07 | Founder decision round 6, 2026-11-07, item 2 |
| Staff session transport (OD-OPSW-001-05, option C; round 6 item 3) | The staff session transport for the staff consoles is a backend-for-frontend, recorded as the ADR-0013 amendment of 2026-11-07. Proposed shape: a server route layer inside `apps/operations`, no new deployable; a Constitution check is owed in FIX-SEC-004's plan before code. The homeowner app's choice (OD-W2-10) is not decided | Founder decision round 6, 2026-11-07, item 3 |
| Wave 3 sequence and organization scope (round 6 item 4) | The Wave 3 execution sequence and outline are approved as they stand on `main` (W3-C2 to W3-C5 stay proposals). OD-SUP-001-02 option A: the organization scope id is `supply.contractors.id`, with the ADR-0012 R9 amendment of 2026-11-07. OD-W3-07 takes its proposed default: a sole proprietor is a one-person organization | Founder decision round 6, 2026-11-07, item 4 |
| Password and passkey only for FIX-HO-021 (OD-HO-021-01 and -02; round 6 item 5) | FIX-HO-021 delivers password and passkeys only. The owner turns on Stytch `Manage user data` at the lead's cue. Google and Apple come later (OD-HO-021-01 stays open: credentials, and Apple's paid membership is a spend decision) | Founder decision round 6, 2026-11-07, item 5 |
| Two new catalog rows (round 7 item 1) | `FIX-SEC-004` (Wave 2) and `FIX-ID-007` (Wave 3, W3-C1) added; catalog 227 rows, Wave 2 = 21, Wave 3 = 26 | Founder decision round 7, 2026-11-07, item 1 |
| Invitation delivery (OD-W3-14, option A; round 7 item 2) | The inviter copies a one-time link and sends it themselves: no vendor, no spend. The invitation lifetime (OD-W3-08) stays a placeholder setting, undecided | Founder decision round 7, 2026-11-07, item 2 |
| Counsel brief (OD-W2-07; round 7 item 3) | The lead updates the brief (done: the Wave 2 additions and one new question, 2026-11-07). The owner chooses the lawyer and sends it | Founder decision round 7, 2026-11-07, item 3 | **Sent and reviewed: counsel approved the platform approach and its safe defaults on 2026-11-11 (round 14, `docs/01-business/founder-decisions/counsel-round-14.md`).**
| AI vendor evidence (OD-W2-01, in part; round 7 item 4) | The lead prepares an evidence table with no recommendation and no spend; the owner then picks who enters the bake-off. No vendor is chosen | Founder decision round 7, 2026-11-07, item 4 |
| Adopted by the lead under the owner's standing auto-adopt rule (2026-11-07). **Not founder answers** | OD-SUP-003-01 option A: a `REVOKED` credential state, built later and before any real technician. OD-SUP-003-02: a suspended technician returns to `ACTIVE` through a person with a recorded reason after the same eligibility check; inactive and rejected start a new onboarding; before the paid pilot. OD-SUP-003-03 and the additions beside OD-W3-02 and OD-W3-11: keep the refusals. The FIX-SUP-001 and FIX-SUP-003 specification amendments are accepted. OD-OPSW-005-03 (b): a hand-over by a second administrator with a reason, audited, and the named-reviewer check on `completeHumanReview`; not built. The founder may overrule any of these | Lead, 2026-11-07, under `owner-auto-adopt-recommended`; see the Wave 3 register |

## 2. How the decisions are grouped

Decisions go to the owner in a few rounds, one subject per round, each question with its trade-offs (the interview format of FD-01, FD-14 and OD-HO-001-04). Suggested order: round A (counsel's brief, no founder choice, send now), round B (AI vendor, in one sitting with media limits), round C (safety, review and intake content), round D (Wave 3 supply rules, held until Wave 2 is under way).

Who decides: **Founder** (a business position), **Counsel** (a legal answer the founder then records), **Vendor choice** (founder selects after engineering has filtered by criteria, as in OD-HO-001-04).

## 3. Wave 2 decisions

### OD-W2-01 AI vendor and model (vendor choice)

**DECIDED 2026-11-09: Anthropic, model `claude-sonnet-5-5`.** The founder picked from the live bake-off of 2026-11-09 (four providers, eight synthetic cases, results and raw answers committed at `scripts/ai-bakeoff/results/run-2026-11-09/`): every entrant passed every objective criterion (schema, fault match, the planted hazard, the deliberate refusal); the differences were median latency and cost. The pick was made with the recorded conflict disclosed at decision time — the engineering assistant preparing the evidence is an Anthropic model and made no recommendation and no ranking at any stage (round 9 design). Azure OpenAI and Bedrock were judged on paper per round 9. The choice sits behind the provider adapter (Constitution section 11 rule 6) and is recorded in ADR-0016 for the founder's acceptance; the signed vendor terms meeting FD-14 statement 7 stay the beta entry gate (OD-W2-09), and the $50 monthly ceiling (OD-W2-12) stands. Earlier state: criteria and option A decided 2026-11-05; the vendor open until this round.

- **Question.** Which company's AI service reads the homeowner's video, audio and photos, and which model?
- **Why it matters.** It is the largest recurring cost and the largest privacy exposure: home interiors, voices and people may be sent to it (`docs/04-domains/03-diagnosis-ai.md` section 18). FD-14 statement 7 already limits it: at most 30 days' safety retention, under contract, never training. The Constitution (section 11, rule 6) requires every provider SDK to sit behind an adapter, so the choice stays replaceable.
- **Who.** Vendor choice by the founder; engineering filters by criteria and records the evidence, makes no recommendation of a vendor.
- **Blocks.** FIX-DIAG-004 Part C (provider adapter and orchestrator), the real analysis in FIX-HO-006/007, FIX-VS-002. Everything else builds on a fake provider.
- **Options.**

| Option | Trade-off |
| --- | --- |
| A. One multimodal provider for video, audio and reasoning | Fewest contracts and adapters; one data processor to disclose; less choice per task |
| B. Separate providers for transcription, vision and reasoning (the five interfaces of Initial Deployment Specification section 42) | Best tool per task; several contracts, several disclosures, more cost tracking |
| C. Self-hosted open models | Media never leaves Fixora; needs GPU hosting, a new service and therefore an ADR (Constitution section 31) and spend approval |

- **Recommendation.** Decide the criteria now, the vendor later: a contract that meets FD-14 statement 7 in writing, US processing, a data-processing agreement, no training on inputs, a documented deletion route, a price Fixora can model against the $50 budget plus a to-be-set AI budget. Run a short bake-off on non-customer test media before the round. Engineering recommends no vendor. Record the choice in an ADR (FD-14 consequences table, "Media sent to AI vendors").
- **Related.** A monthly AI spend ceiling is a separate commercial value (OD-W2-12).
- **Round 7, item 4 (2026-11-07).** The lead prepares an evidence table of candidate vendors against the adopted criteria, with **no recommendation and no spend**; the owner then picks who enters the bake-off. The vendor, the model and the spend ceiling stay open.

### OD-W2-02 Media rules: length, size, types, number of clips (founder, engineering proposes)

**Decided 2026-11-08 (round 8): the engineering proposal, held in server configuration, never in code or the client alone.** Per case: 3 video clips of at most 60 seconds and 500 MB in all; 10 photos of at most 15 MB each; 2 minutes of audio; video up to 1080p, H.264 or HEVC; photos JPEG, PNG or HEIC. Revisited when the AI vendor is chosen, since the vendor’s input limits may tighten them. Wiring the values into `RequestMediaUpload` validation and the capture screens is engineering work owed.

**Wired 2026-11-16 (FIX-VS-002 F-1).** The decided values are carried into server configuration, per environment, as `DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES`, `DIAGNOSIS_MEDIA_MAX_SIZE_BYTES`, `DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE` and `DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS` in `deploy/railway/development.json` and `staging.json`, for `fixora-api` and `fixora-ai-worker`; the capture-requirements response serves them. Open inside the decision, not invented: the audio format (so audio uploads refuse until named), the per-kind photo (15 MB) and video-total (500 MB) limits that the one flat limit set cannot express, the video container types and the 1080p/codec checks. See `docs/implementation/FIX-VS-002-plan.md` section 9.

- **Question.** How long, how large and what kind of video, audio and photo may a homeowner upload for one case?
- **Why it matters.** It sets upload failure rates on mobile networks, AI cost per case and storage. `docs/05-platform/` and the storage package choose no limit (`platform/storage/README.md`, "Boundaries"); Initial Deployment Specification section 66 requires validation before expensive processing but sets no number.
- **Who.** Founder, on an engineering proposal built from the chosen vendor's limits (so it depends on OD-W2-01).
- **Blocks.** `RequestMediaUpload` validation in FIX-DIAG-002, FIX-HO-005 capture screens and compression.
- **Options.** Strict limits (cheap, more re-captures); generous limits (better evidence, higher cost); strict first with a flag-free server setting that can change without a release.
- **Recommendation.** Keep every limit in server configuration or governed data, never in code or in the client alone; start strict for internal alpha. The numbers wait for the founder.

- **G-HO-005-1, found and closed 2027-01-02: a video chosen from the device was sent as the phone saved it.** The second of the two ways was built: the page rewrites an MP4 or MOV on the device before sending, without encoding it again (`packages/api-client/src/movie-parts.ts`). Only what a player needs is kept, and of the media data only the samples of picture and sound, so notes between the picture data go too. The retention of originals (OD-W2-11) is not touched. **What stays:** the samples themselves are not looked into, so pictures that were cut away on the phone stay when the phone kept them in the file; a video of another kind or format, or in fragments, is refused; it was tested with films made by Apple's film library and by FFmpeg, not yet with files of real phones.

### OD-W2-03 Trades and supported job types (FD-02, founder)

**Trade list decided 2026-11-24 (founder, round 20; `docs/01-business/founder-decisions/founder-round-20.md`): the pilot trades are HVAC, plumbing and electrical.** It is the real pilot list, used on Staging and later in Production. Supply holds the trades as data entered by staff (FIX-SUP-006). The per-trade licence, credential and insurance requirements still come from counsel before real technicians onboard (OD-W3-02, OD-W3-03 unchanged). The problem types Diagnosis covers per trade, and per-trade intake, are not decided by this answer.

- **Question.** Which trades and problem types does the diagnosis cover at the start?
- **Why it matters.** Intake questions, safety rules and the AI's coverage are all per trade (`docs/01-business/master-business-plan.md` sections 8.3, 11.2); an out-of-scope case must come back as `UNSUPPORTED` (domain specification section 5).
- **Blocks.** Real intake question sets (FIX-HO-004), the supported list used by `StartAnalysis`. Placeholders keep the build going.
- **Options.** One or two trades first (cheapest to test and review); a wider list (more demand, thinner quality); trades chosen from the supply side after the pilot communities are named (FD-01 F-1).
- **Recommendation.** A narrow list, chosen together with the supply conversation of Wave 3, since a diagnosis for a trade with no technician cannot be served. The list is the founder's.

### OD-W2-04 Safety rules, review thresholds and do-it-yourself guidance (FD-03, FD-04, founder; counsel for wording)

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). Emergencies and safety incidents need a path, and safety escalation comes first in the order of work. Which answers stop a case, the thresholds and the wording stay open. G-HO-004-1 below is the first step (C-14).

**Partly decided 2026-11-05 (section 1): no DIY in Wave 2, how an escalated case ends, and refused cases. The hazard list, the review thresholds and the wording stay open.**

- **Question.** Which conditions always stop automation (gas smell, smoke, arcing, active flooding, possible structural problems are given only as examples in the business plan section 4.5), when must a person review, and is any "you may fix this yourself" guidance allowed at all?
- **Why it matters.** Safety decisions must not rest on model confidence alone (Constitution section 11, rule 4) and thresholds may not be invented (section 33, "DIY eligibility thresholds", "AI auto-approval thresholds"). Wrong reassurance is the first owner-stated risk (business plan section 4.2).
- **Who.** Founder for the rules; counsel for the homeowner-facing wording and liability (FD-13 for warranty and insurance language).
- **Blocks.** Activating any real safety policy version; FIX-HO-007 wording; the "approved low-risk DIY" outcome.
- **Options.** (A) No DIY outcome in Wave 2, every non-trivial case reviewed by a person; (B) a small approved DIY catalog from the start; (C) wait for counsel before showing any guidance.
- **RELEASE BLOCKER found by FIX-DIAG-003 (2026-11-04).** In the state machine as built, an escalated case cannot be concluded by any actor: no analysis or review result clears a recorded safety escalation, a human review cannot complete with a safety, unsupported or review-required outcome, and `ESCALATED` is not a state. Only cancelling ends such a case. What concluding means (a safety-guidance close, a referral, and who may clear an escalation) is the founder's and counsel's decision and must be made before any invited user can reach a safety outcome. See `docs/implementation/FIX-DIAG-003-plan.md` (D-4, D-5, D-7).
- **No operation yet for `EscalateSafety` and `RequestHumanReview`.** The Diagnosis specification's two commands have no domain operation, so a policy-triggered or human-triggered escalation cannot be recorded; today an escalation exists only when a provider analysis returns `SAFETY_ESCALATION`. They need the answer above before they are built.
- **FIX-DIAG-002 additions (2026-11-04).** (1) May a human reviewer override a safety `deny`? As built, a case whose stored submit-time check is not `allow` is never analysed (`DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED`) and no table row sends it to a reviewer, so it waits until it is cancelled; whether a reviewer may take such a case, and under which conditions, is this decision (it would add `MEDIA_PROCESSING` to `REVIEW_REQUIRED`, proposed amendment A-7). (2) A production API cannot start until OD-W2-02 (media limits) and OD-DIAG-003-01 (evidence returns) are answered and the governed values are wired into the composition: `createDiagnosisApplication` refuses the placeholders when `APP_ENV` is `production`. (3) Open item OD-DIAG-002-02: the minimum verified evidence a case needs before it may be submitted (none is required today beyond "no unconfirmed upload"). (4) Whether media capture consent covers the voice on a video track, or only the separate audio purpose does (counsel).
- **Found by FIX-DIAG-005 (2026-11-05); decided by the founder, round 4, 2026-11-05 (section 1: "No active policy").** With no active safety policy every submit stores `review`, and the Diagnosis amendment A-13 treats anything but `allow` as refused. So no case can be analysed, a reviewer cannot give a result or ask for more evidence, and an ordinary case can only end in a safety close. This fails closed, but the Wave 2 exit gate (a preliminary result) cannot be reached until this decision says whether a reviewer may conclude such a case another way, or a policy version is activated.
- **G-HO-004-1, found 2026-12-26 (placeholder wording): an answer to a safety question has no effect. Blocks the invited beta.** Round 4 decision 3 (section 1) already names the first half as a blocker for invited users; the other two halves were not registered.
  1. The safety check never sees what a person answered. Its context holds the number of answers only (`domains/diagnosis-ai/src/policies/safety-check.ts` lines 17 to 26; `domains/diagnosis-ai/src/application/commands/case-commands.ts` line 201), so a "yes" cannot stop a case.
  2. Nobody is alerted. No event, notice or staff record follows from an answer (`domains/diagnosis-ai/src/application/commands/case-commands.ts` line 165 writes the answer and nothing else).
  3. The reviewer does not see the answers. The review reads carry none (`domains/diagnosis-ai/src/application/queries/dto.ts` lines 179 to 207), and `apps/operations/src/components/review/` shows none. The AI request carries the question's key and the answer (`apps/ai-worker/src/analysis/orchestrator.ts` line 374), and no rule depends on it.
  Until it is built, the two safety prompts are sentences to read and understand, with the general advice to leave and call 911 or the gas company; no hazard question is asked. Needed: the answers as policy input (with the founder's and counsel's list of answers that stop a case), the answers on the staff review screen, and a decision on who is alerted. A separate piece of work; checklist line Z-97.
  **Update 2026-12-28, the cautious part is built** (`docs/implementation/G-HO-004-1-plan.md`, amendment A-58): a yes to a safety question, and a safety question with no readable answer, always bring the case to a person, before the others and whatever the policy or a model says; the staff home shows a notice while a case with a yes waits; and the reviewer reads the questions and the answers first. **Still the owner's and counsel's, so the beta stays blocked:** which answers stop a case, what the household is then told, the final questions and wording (with the sentence "Nobody is alerted"), whether somebody is paged (G-OPS-004-10), whether an answer changed after the case was sent may ever release it (until decided: never, a person decides), and whether staff should learn of an answer that was changed before the case was sent. The line numbers above are those of 2026-12-26.
- **Recommendation.** Option A for the internal alpha and the invited beta: with no active policy the system already fails closed to human review, so nothing needs inventing. The hazard list, if the founder wants it automatic, is data in an approved policy version, drafted by engineering from the business-plan examples and approved by the founder.

### OD-W2-05 Who reviews cases, and with what tool (founder; sequence change)

- **Question.** Who reads cases that need a person, how fast, and on what screen?
- **Why it matters.** Human review is mandatory where the specifications identify uncertainty or safety (Constitution section 11, rule 8). The catalog places the Operations domain and its AI review workbench in Wave 8 (FIX-OPS-001 to 005, FIX-OPSW-001 and 005), but the Wave 2 exit gate is an invited real user receiving a result "with no unsafe automation" (revised roadmap section 10). With no reviewer tool, every case waits.
- **Who.** Founder (staffing, turnaround: FD-15 support hours and roster; the sequence change is the owner's).
- **Blocks.** FIX-DIAG-005 operational proof, FIX-HO-006 wait messages, FIX-VS-002 and the invited beta.
- **Options.**

| Option | Trade-off |
| --- | --- |
| A. Reviews by an audited script or API client run by a named engineer in internal alpha only | No new client; fine for a handful of internal cases; cannot serve invited users |
| B. Pull FIX-OPSW-001 and FIX-OPSW-005 (shell and AI review workbench) forward into Wave 2 | A real tool for the beta; moves two Wave 8 rows, needs staff MFA and the Operations app earlier |
| C. Delay the invited beta to the Operations wave | Safest scope; the first real user comes much later |

- **Recommendation.** A for the internal alpha, B before the invited beta. This is a catalog and sequence change and needs the owner (catalog correction C-3 in the Wave 2 execution sequence). The turnaround target is the founder's number and is not proposed here.
- **Decided 2026-11-03 (founder, round 1, item 3).** Option A for the internal alpha: an audited script run by a named engineer. Option B before the invited beta: `FIX-OPSW-001` and `FIX-OPSW-005` move forward into Wave 2 (correction C-3). The turnaround target stays open and is the founder's number. The options above stay as the record of what was considered.

### OD-W2-06 Estimates in Wave 2 (FD-12 pricing inputs, founder)

- **Question.** Does the homeowner see any price range from the diagnosis in the beta, and where would the numbers come from?
- **Why it matters.** The estimate is separate from diagnosis and scope and has no price commitment until a technician confirms (business plan section 8.7; domain specification section 6 invariant 5). Labour rates, parts and minimum ticket are unresolved commercial values (FD-12).
- **Blocks.** Showing any range in FIX-HO-007; the estimate content of `CreateEstimateVersion`.
- **Options.** (A) Build the versioned estimate record and show no figures; (B) show a range from a founder-approved rate table; (C) show a range from AI output unreviewed (not offered: it would put an unreviewed number in front of a homeowner).
- **Recommendation.** A for Wave 2.
- **Decided 2026-11-03 (founder, round 1, item 4).** Option A: the versioned estimate record is built (FIX-DIAG-001 to 003) and no figure is shown in Wave 2 (FIX-HO-007). Options B and C are not taken for Wave 2.

### OD-W2-07 Counsel's questions for Wave 2 (counsel) — DECIDED 2026-11-11 (round 14: approach and implemented defaults approved; concrete value lists still to come)

> **Counsel approved the implemented default (round 14, 2026-11-11).** Counsel reviewed the privacy brief (ten questions) and approved the approach and every implemented safe default as they stand. See `docs/01-business/founder-decisions/counsel-round-14.md`. OD-0011-2 (erasure semantics; closing an account is a deletion request, as recorded) is answered; OD-0011-3 (waitlist consent wording and retention) and the FD-14 follow-ups (F-1 review, F-6 hold placement) are approved as implemented.

- **Question.** The answers a lawyer must give before invited homeowners upload media. The existing brief (`docs/01-business/founder-decisions/counsel-brief-2026-11.md`) covers eight questions; Wave 2 makes four of them urgent and needs additions.
- **Who.** Counsel; the founder records the answers.
- **Blocks.** Release of any consent text; FIX-HO-005 in any real environment; FIX-ID-006 deletion and export; the invited beta.
- **What must be answered first, in this order.**
  1. Brief question 8 (FD-14 F-1), the checklist items on audio recording consent, images of children and guests, and AI-vendor disclosure: they decide whether the capture screen can ask for media at all.
  2. Brief question 1 (OD-0011-2): when deleted data is erased, whether closing an account is a deletion request, and the consumer rights the app must offer (access, copy, correction, deletion) with their deadlines; it decides FIX-ID-006 and FIX-HOME-005 part B.
  3. Brief question 3 (OD-ID-001-01): terms and privacy notice text.
  4. Brief question 4 (FD-14 F-6): when a hold applies to raw media, who may place it.
  5. Wording of the five consents (brief question 2 and 8).
  6. **Additions proposed for the brief:** the homeowner-facing wording of safety guidance and disclaimers (FD-13); liability for AI-assisted guidance and for any DIY outcome (FD-04); whether voice or face in media is a biometric concern under Texas law (the brief's state-law list item 3 covers it as a question; ask for an answer); whether media may be shown to Fixora reviewers and to the AI vendor under the consents as worded; export format and deadline. **Done 2026-11-07 (round 7 item 3):** these five additions are in the brief as its section 9, with one more question (section 10, below). The lead updated the brief; **the owner chooses the lawyer and sends it.**
  7. **Added to the brief 2026-11-07:** what a household reads, and what is recorded, when a reviewer closes a case with no safety concern (OD-OPSW-005-03 (a)). A question only; no legal wording is written.
- **Recommendation.** One counsel engagement, as the brief already suggests, sent as soon as the founder agrees; the brief's own priority order above.
- **Added 2026-12-27 for counsel, not decided.** Whether the media consent must name (1) the outside AI provider that receives the files and (2) the technician's access to them. The draft wording names neither. Listed in `docs/execution/wave-11/counsel-cpa-broker-tracker-draft.md`.
- **G-HO-CONSENT-1, found 2026-12-27: an older consent cannot be tied to its wording, and nobody is asked again when the wording changes.** Since this date a consent is recorded with the wording set and version it was given under (`policy_or_terms_version`). A consent given before holds none. The consent history returns the version of each entry; the read of the current consents, which the capture page uses, does not. The app could therefore find an old consent, but not renew it: a second grant of a consent that is already given changes nothing on the server (`domains/customer-identity`), so a new version is recorded only after a withdrawal. Needed: a grant that records a newer version and, for one read less, the version in the current-consents read. It is a server change with its own review; due before real consent wording is released (checklist line Z-98).

### OD-W2-08 Data export: scope, format, deadline (counsel, then founder) — DECIDED 2026-11-14 (round 15)

> **Counsel approved the implemented default (round 14, 2026-11-11).** The rights list and the export approach are approved as implemented.
>
> **Round 15 (owner, 2026-11-14) set the concrete values** (`docs/01-business/founder-decisions/founder-round-15.md`): one zip archive of per-domain JSON files plus an index; generated asynchronously with a 24-hour target and a 30-day outer deadline; other household members' personal data excluded (only the references the requester already sees). Export file retention is 7 days (OD-ID-006-02). FIX-ID-006 Part C builds to these values.
>
> **Content widened 2026-12-28 (recommended option, confirmed by the part-owner on 2026-12-28; G-PROD-005-3).** The copy also holds the person's requests, jobs and own problem reports; somebody whose account is closed gets only what they wrote themselves. Format, deadline and the 7 days are unchanged. No retention time and no legal wording is decided by it.

- **Question.** What does "a copy of my data" contain, in what format, and how quickly?
- **Why it matters.** FIX-ID-006 builds it; `PrivacyExportPreparation` is named in the Customer & Identity specification (section 16) but its content and timing are not. The export has to reach several domains, which is a design question (see proposed amendment A-5 in the Wave 2 execution sequence).
- **Blocks.** FIX-ID-006's export part.
- **Options.** Machine-readable archive with a media list (JSON plus signed links); human-readable PDF summary; both.
- **Recommendation.** Wait for counsel's list of rights (OD-W2-07 item 2); build the request and status flow meanwhile with an empty, clearly marked placeholder export.

### OD-W2-09 AI vendor contract terms (founder with counsel) — OWNER SELF-REVIEW ADOPTED 2026-11-14 (round 16)

> **Round 16 (2026-11-14, `docs/01-business/founder-decisions/founder-round-16.md`):** the owner reviews Anthropic's published commercial terms directly against the five written criteria (checklist prepared by engineering) and accepts them; only synthetic test media flows until counsel confirms. Counsel review remains the beta gate for customer media.

> **2026-11-14, later:** the terms (effective 2025-06-17) are filed with the checklist: `docs/01-business/founder-decisions/anthropic-terms-review-2026-11-14.md`. Met on the filed text: no training (Section B), price. The DPA (effective 2025-02-24) is filed beside them the same day. The retention exception is decided (2026-11-14, FD-14 Amendment 2026-11-14: accepted and disclosed). The acceptance is recorded (`anthropic-terms-acceptance-2026-11-14.md`). Left: engineering's gate flip and the US-residency configuration, folded into the sealing session.

- **Question.** Will the chosen vendor sign terms that match FD-14 statement 7 (30 days, no training, deletion on request)?
- **Blocks.** Sending any real customer media to the vendor (beta). Test media may be sent earlier.
- **Recommendation.** Make the signed terms a hard entry condition of the invited beta, recorded as a checklist item in FIX-VS-002.

### OD-W2-10 Items already due to be revisited before the invited beta (founder)

> **Round 14 (2026-11-11):** neither item below is counsel-gated (the ADR-0013 transport and OD-0011-1 registration screening are founder choices), so both stay OPEN; counsel's approval of the privacy approach does not answer them.

- ADR-0013: keep Bearer transport, move to the cookie mode or a backend-for-frontend (ADR-0013 consequence 3). **Staff consoles settled 2026-11-07 (option C, backend-for-frontend; ADR-0013 amendment); the homeowner app's choice stays open.**
- ADR-0011 OD-0011-1: is registration screened by risk before beta.
- Both are scheduled by their own records; they are listed here so the beta checklist has one place.
- **Recommendation.** Ask them in the same round as the beta checklist, after Wave 2 is built, not now.

### OD-W2-11 Hold check for raw-media deletion and account deletion — DECIDED 2026-11-10 (round 13)

- **Question.** The protocol by which a deletion job asks the Trust & Risk hold query and then deletes without a race (OD-RISK-002-04, "check-then-act").
- **Decision.** Two-phase tombstone with a veto window: deletion intent + outbox event, Trust & Risk veto or clearance within the window, hard delete only past the window with no veto. The window is the policy value `trust-risk.deletion-veto-window`, initial value 24 hours. Recorded as `docs/adr/ADR-0017-deletion-with-legal-holds.md`; settled once for Home, Diagnosis and Identity, as recommended.
- **Unblocks.** FIX-HOME-005 part B, the raw-media retention class in FIX-DIAG-004, FIX-DIAG-008 and, after it, FIX-ID-006.

- **G-HOME-007-1, found 2027-01-02: a new join that comes before the withdrawal was recorded.** A person who gives the waitlist consent again and joins again for the same ZIP code stays on the list (FIX-HOME-007, amended that day), once the consumer has recorded the withdrawal. If the join comes before that, the entry keeps its old date and goes at the end of the window. Engineering proposes that the consent port of Home Intelligence also answers when the standing consent was given, so that `JoinWaitlist` renews every entry older than it. To be settled before the erasure pass is wired into the worker; it does not run today.

### OD-OPSW-001-01 to OD-OPSW-001-06 Operations shell: hosting, access and staff sign-in (founder; owner actions)

Raised by FIX-OPSW-001 (`docs/requirements/wave-2/FIX-OPSW-001.md`, plan sections 1 and 2). Engineering recommends; the founder decides in a question round. The shell as built by FIX-OPSW-001 alone showed no data; with the FIX-OPSW-005 review screens it carries data screens, so H-3 (the provider configuration) must not happen before H-5a, and it is not safe to deploy configured before these are decided; the binding rule R-1 is that FIX-OPSW-005 must not go live, and no staff may use real data, before the review routes declare staff multi-factor (plan H-5a) and OD-OPSW-001-05 is decided.

- **OD-OPSW-001-01 Public origin of `operations-web`.**
  - **Question.** Which hostname does `operations-web` get on Development and on Staging?
  - **Why it matters.** Today `hosts["operations-web"]` is `null` in both Cloudflare configs and the Railway manifests set no custom domain or `PORT`, so the shell cannot be reached.
  - **Blocks.** Running the shell on a deployed environment (and smoke check 8 for this service).
  - **Who.** Founder (domain choice, owner action).
  - **Recommendation.** A host on the same temporary zone as the other web roles, after OD-OPSW-001-06 is decided; a restricted host only.
- **OD-OPSW-001-02 CORS and provider allow-list.**
  - **Question.** Confirm adding that origin to `API_CORS_ALLOWED_ORIGINS` and to the identity provider project's authorised domains, per environment.
  - **Blocks.** Sign-in and the browser's API call.
  - **Who.** Founder (owner action in the dashboard) and lead (manifest).
  - **Recommendation.** Yes, exactly the one origin per environment; no wildcard, no loopback outside Development.
- **OD-OPSW-001-03 Staff multi-factor.**
  - **Question.** Turn on TOTP in the provider project, have the review routes declare `requiredFactors: 'multi'` (ADR-0014 decision 3), and build the enrolment and challenge screens?
  - **Why it matters.** OD-HO-001-04 item 4 requires multi-factor for staff; today no route enforces it and the sign-in port has no TOTP call.
  - **Blocks.** FIX-OPSW-005 going live and any staff use of real data (R-1); not the shell.
  - **Who.** Founder (the setting); engineering (routes and screens, a requirement the lead names).
  - **Recommendation.** Yes, in that order: the server enforcement first (it is the control), the setting, then the screens.
  - **Decided 2026-11-07 (founder, round 6, item 1).** Yes, in that order, built as `FIX-SEC-004` Parts 1 to 3. The TOTP setting is an owner action at the lead's cue. R-1 stands until it is done.
- **OD-OPSW-001-04 How the staff 8-hour session rule is enforced.**
  - **Question.** A staff account can hold a 30-day session made in the homeowner application, which breaks OD-HO-001-04 item 7. Which control enforces 8 hours?
  - **Options.** (a) a server-side staff session-age check beside `requiredFactors` in the API pipeline; (b) a separate provider project for staff. A project-wide provider limit would also cut homeowners and is not offered.
  - **Trade-off.** (a) is one code change and keeps one project and one set of users, but needs the session start time on the verdict (an amendment to ADR-0014). (b) separates the credentials fully, but adds a project, a second account store and a token per environment (possible spend).
  - **Blocks.** Treating 8 hours as enforced; decided before the invited beta.
  - **Recommendation.** (a); engineering does not choose.
  - **Decided 2026-11-07 (founder, round 6, item 2).** Option (a), one Stytch project; the ADR-0014 amendment of 2026-11-07 records the session start time on the verdict. Built in `FIX-SEC-004` Part 1.
- **OD-OPSW-001-05 Session transport for staff (ADR-0013 decisions 1 and 3).**
  - **Question.** Option A (bearer from the provider's script-readable cookies, accepted for Development, Staging and the alpha), B (HttpOnly cookie mode with a custom domain) or C (a backend-for-frontend)?
  - **Why it matters.** A script-readable 8-hour staff session is a larger exposure than a homeowner's; the ADR already says to revisit before the beta.
  - **Blocks.** FIX-OPSW-005 going live and any staff use of real data (R-1).
  - **Recommendation.** C for the staff consoles at the latest when they ship (the ADR's own view); B only if the homeowner choice is B.
  - **Decided 2026-11-07 (founder, round 6, item 3).** Option C, recorded in the ADR-0013 amendment of 2026-11-07. Built in `FIX-SEC-004` Part 4, the final part; proposed inside `apps/operations` with no new deployable, with a Constitution check owed in the plan.
- **OD-OPSW-001-06 Edge access mechanism for `operations-web`.**
  - **Question.** `platform/security/edge/baseline.json` lists `operations-web` as `access: restricted` with `accessMechanism` unresolved (OD-SEC-002-06) and `originLock` unresolved (OD-SEC-002-07). What restricts the host at the edge?
  - **Blocks.** Binding a hostname (OD-OPSW-001-01).
  - **Recommendation.** Decide with OD-SEC-002-06 and -07 in one round; no hostname before an access mechanism.
  - **Still open (2026-11-07).** OD-SEC-002-06 (the Operations and Management access mechanism; Cloudflare Access would be an ADR candidate) and OD-SEC-002-07 (origin lock-down) were not part of rounds 6 and 7. `FIX-SEC-004` states them as open and does not replace them.
  - **Decided 2026-11-08 (round 8), direction:** Cloudflare Access on the Fixora Cloudflare account restricts the staff hosts at the edge (OD-SEC-002-06), with the origin locked to Cloudflare (OD-SEC-002-07); free tier, no new spend. An Architecture Decision Record is drafted for the owner’s approval, and no hostname is bound before FIX-SEC-004 Part 4 is merged and the AC-14 live proof passes (rule R-1).

### OD-OPSW-005-01 to OD-OPSW-005-03 AI review workbench: media, lists and stranded reviews (owner; founder)

Raised by FIX-OPSW-005 (`docs/requirements/wave-2/FIX-OPSW-005.md`, plan sections 1 and 2). The rule R-1 above also binds this application: it must not go live, and no staff may use real data in it, before OD-OPSW-001-03 and OD-OPSW-001-05 are decided and built.

- **OD-OPSW-005-01 The storage origin of the evidence links.**
  - **Question.** Which origin do the signed evidence links point at on Development and on Staging (the bucket host or a custom host)?
  - **Why it matters.** The operations application only lets the browser load media from one named origin (`PUBLIC_EVIDENCE_ORIGIN`); without it reviewers see counts and types, not the media.
  - **Blocks.** Seeing evidence in the application.
  - **Who.** Owner (deployment variable and manifest, FIX-OPSW-005 hand-off H-11).
  - **Recommendation.** Name exactly the one origin per environment; no wildcard.
  - **2026-12-28.** The recommended option taken under the part-owner's standing instruction, now that the host is known: the storage endpoint of `deploy/cloudflare/r2/<environment>.json`, in the manifests of Development and Staging. Live once a person applies it (FIX-OPSW-005 plan, H-11).
- **OD-OPSW-005-02 A reviewer read of the approved lists.**
  - **Question.** Should the Diagnosis domain serve the approved guidance references and recommendation codes to a reviewer, so the screen offers a choice instead of a typed value?
  - **Why it matters.** Today a reviewer types a reference or a code and learns of an unapproved one from the refusal; the production composition supplies neither list yet (counsel's).
  - **Blocks.** Nothing; typed entry works.
  - **Who.** Engineering lead (a Diagnosis change, FIX-OPSW-005 hand-off H-13a).
  - **Recommendation.** Yes, read-only, when counsel's lists exist.
- **OD-OPSW-005-03 What a close with no safety concern tells the household and records (reopened, narrow), and a review whose named reviewer is gone.**
  - **Settled, not asked.** A case held for a person with nothing usable may be ended by the safety close: founder round 5 decision 4 ("the reviewer asks for more or closes"), A-20, A-27 and runbook step 5. The screen offers it. A-20 names only a no-policy review; extending it to a policy's `review` (`SAFETY_POLICY_REVIEW_REQUIRED`) is an inference from round 5 decision 2.
  - **Question (a), founder and counsel.** For such a close the household today sees the safety-stop notice (the notice of a deny) and the review records the outcome safety escalation, the closure basis safety check not allowed and a safety-closed event, though no deny or escalation was stored. What should the household read, and what should be recorded, for a close with no safety concern? (Needs its own step or wording; none is invented here.)
  - **Question (b), founder.** What happens to a review whose named reviewer is gone, since no operation reassigns a review? And should `completeHumanReview` check the named reviewer? It does not today: another administrator can complete or send back a review through the API.
  - **Blocks.** (a) invited users (hand-off H-13f); (b) a clean ending for a stranded review (H-13b, H-13e).
  - **Recommendation.** (a) Decide with counsel before invited users; until then the screen says what really happens. (b) A hand-over by a second administrator with a reason, audited, and the named-reviewer check as the other two commands have it; neither built.
  - **2026-12-28.** One part of (b) is built as the recommended option taken under the part-owner's standing instruction: a review whose named reviewer is **not independent of the case** (they asked for it, or belong to its household) can be taken over by an independent reviewer, audited (Diagnosis amendment A-57). A reviewer who is gone, and the named-reviewer check on `completeHumanReview`, are not built and stay as recorded here.
  - **2026-11-07.** (b) adopted by the lead under the owner's standing auto-adopt rule (not a founder answer; not built). (a) stays open for the founder and counsel, and is now a question in the counsel brief (section 10).
  - **2026-11-11 (round 14).** Counsel approved the implemented default (round 14, 2026-11-11): question (a), the household wording and record for a close with no safety concern, is approved as implemented (OD-OPSW-005-03 (a) DECIDED on that basis). Counsel-approved template and recommendation-code lists for invited users are still to come and stay fail-closed.

### OD-W2-12 AI monthly spend ceiling (founder; spend)

**Decided 2026-11-08 (round 8): $50 per month, monitored**, across Development, Staging and the bake-off, in the same manner as the hosting budget: shown on the progress report once the AI worker spends at all, an alert on approach, no hard stop. Revisited before the invited beta.

- **Question.** How much may Fixora spend on AI per month in Development, Staging and the beta?
- **Why it matters.** Initial Deployment Specification section 65 requires cost tracking and budget alerts but sets no number; the $50 hosting budget excludes it.
- **Blocks.** Production-grade enabling of the AI worker with a real provider.
- **Recommendation.** Ask after OD-W2-01, with the vendor's price sheet in hand.

### OD-W2-13 Child IDs for the catalog corrections (owner)

- **Decided 2026-11-04 (round 2, item 3).** C-1, C-2, C-3, C-4 and C-6 are approved and applied to the catalog, with FIX-HO-021 added: new IDs FIX-DIAG-006, FIX-DIAG-007, FIX-DIAG-008, FIX-HOME-007, FIX-EVT-003B and FIX-HO-021; FIX-OPSW-001 and FIX-OPSW-005 now Wave 2. Totals: 225 rows, Wave 2 = 20, Wave 8 = 30. See the execution sequence, "Catalog corrections". Wave 3 corrections (`docs/execution/wave-3/outline.md`) were not approved on that date. **2026-11-07 (round 7, item 1):** two further rows were added, `FIX-SEC-004` (Wave 2) and `FIX-ID-007` (Wave 3, W3-C1): 227 rows, Wave 2 = 21, Wave 3 = 26; W3-C2 to W3-C5 stay proposals.

### OD-HO-021-01 and OD-HO-021-02 Sign-in provider setup for FIX-HO-021 (owner)

- **OD-HO-021-01.** Credentials for Sign in with Google (an OAuth client) and Sign in with Apple (a paid Apple Developer Program membership). Apple's membership is a spend decision and stays the founder's. Blocks only offering Google or Apple in `HOMEOWNER_OFFERED`.
- **Round 6, item 5 (2026-11-07).** FIX-HO-021 delivers password and passkeys only; Google and Apple come later and OD-HO-021-01 stays open.
- **OD-HO-021-02.** Turn on `Manage user data` (and any other SDK setting the plan names) in the Stytch project, with the sealed variables of OD-HO-001-03. Blocks the live proof and password and passkey in a real environment. **The owner turns it on at the lead's cue (round 6, item 5, 2026-11-07).**
- **OD-HO-021-03.** Any password rule beyond the provider's policy is a founder value; none is proposed.
- **H1 (FIX-HO-021, engineering proposes; ADR-level).** Passkeys are added and removed at the identity provider from the browser, so the 15-minute recent sign-in rule cannot be enforced by the server for them; Fixora offers an advisory check (`GET /api/v1/me/recent-sign-in`) that also refuses accounts whose address is not proven. Options: accept the advisory check (recommended for the invited beta), or have the server make the provider's passkey calls on the person's behalf (an ADR; more server work). Blocks nothing now. The live proof also asks whether a code verification plus `resetBySession` ends the provider’s other sessions, and whether passkeys registered before verification are removed or flagged once the address verifies; if neither holds, an attacker’s session or passkey could survive the real owner’s verification and the choice above needs revisiting. **Decided 2026-11-08 (round 8): the advisory check stands through the internal alpha; the server-mediated question is decided by an Architecture Decision Record before the invited beta; the AC-11 live checks named here run first.**
- **H3 (FIX-HO-021, engineering proposes; ADR-level, only if the live check shows it).** Whether the provider's raw answers to sign-up and reset differ for known and unknown addresses to a script holding the public token. If they do, server-mediated sign-up and reset are needed to resist enumeration at the network level. Decided after the live proof (AC-11), together with the two session and passkey survival checks named under H1.

## 4. Wave 3 decisions

The ZIP codes and the pilot communities (FD-01 F-1, F-4) were named on 2026-11-08: the six-community Richmond cluster, ZIPs 77406 and 77407 (FD-01 record). None of the decisions below blocks Wave 2. **Round 6 (2026-11-07) approved the Wave 3 sequence and outline as they stand; the entries below note what rounds 6 and 7 settled. OD-W3-01 to -06, -09, -10, -11, -12 and -13 stay open.**

### OD-W3-01 Contractor legal classification (FD-05, counsel)

> **Counsel approved the implemented default (round 14, 2026-11-11) — approach approved.** The independent-contractor classification approach is approved; the agreement wording still arrives as a governed version (`agreementVersion`), so no wording exists in code and the acceptance stays fail-closed until it does. Round 14: DECIDED as to approach; wording pending.

- **Question.** Are contractors independent businesses, and what agreement binds them?
- **Why.** It shapes the invitation flow, the terms shown, who is the account holder and what Fixora may control (business plan section 16). Counsel must agree before supply activation.
- **Blocks.** FIX-CON-001, 002, FIX-SUP activation, FIX-VS-003.
- **Options.** Independent-contractor model with a signed marketplace agreement; employment-style control (not the plan's position).
- **Recommendation.** Counsel first; engineering builds the agreement acceptance as a versioned placeholder record.

### OD-W3-02 Licence and credential requirements by trade and jurisdiction (FD-06, founder with counsel)

> **Counsel approved the implemented default (round 14, 2026-11-11) — approach approved, VALUES PENDING.** The concrete list (credentials per trade / insurance minimums / retention periods) has not been returned by counsel or the broker; the gate stays OPEN and fail-closed (no active policy, nobody eligible; nothing deleted).

- **Blocks.** The policy version behind credential eligibility (FIX-RISK-010, 013), FIX-CON-005, FIX-SUP-003 states.
- **Recommendation.** Founder lists required credentials per supported trade (depends on OD-W2-03). Software enforces the configuration; engineering invents none.

### OD-W3-03 Insurance minimums and additional-insured status (FD-07, founder with counsel and broker)

> **Counsel approved the implemented default (round 14, 2026-11-11) — approach approved, VALUES PENDING.** The concrete list (credentials per trade / insurance minimums / retention periods) has not been returned by counsel or the broker; the gate stays OPEN and fail-closed (no active policy, nobody eligible; nothing deleted).

- **Question.** What coverage must a contractor hold? The business plan only records the owner exhibit's proposal; broker and counsel approval is required.
- **Blocks.** FIX-CON-006, FIX-RISK-013, activation. Needed before the paid pilot per the register; needed earlier if any real technician is activated.
- **Options.** The exhibit's proposal; a different minimum by trade; manual verification only for the first technicians.
- **Recommendation.** Manual verification with placeholder values in Development; real values from the broker before the first real invitation.

### OD-W3-04 Background checks: provider, scope, re-screening (FD-08, vendor choice and counsel)

- **Question.** Which screening company, which checks, how often. A consumer-reporting law question for counsel.
- **Why.** `BackgroundCheck` is an owned entity (supply specification section 3) and `BackgroundCheckStatusSync` a job; a vendor is a new data processor.
- **Blocks.** Part of FIX-SUP-002 and 004 (adapter), the REVIEW and APPROVED states for real people.
- **Recommendation.** Port and fake provider in Wave 3; vendor selected in a round like OD-HO-001-04 only when real onboarding is near. Engineering recommends no vendor.

### OD-W3-05 Payment readiness and payout reporting (FD-10, FD-11, FD-12; founder, counsel, tax adviser)

- **Question.** What does a contractor see about money, and what must be set up for them to be paid?
- **Why.** The onboarding state machine has a `PAYMENT_PENDING` step (supply specification section 5) and the contractor app has earnings and payout reports (FIX-CON-010, FIX-TECH-013), but Commerce arrives in Wave 6, and the merchant of record, payment provider, take rate and payout timing are unresolved (Constitution section 33). The contractor specification says Commerce remains financial truth and the portal only reports.
- **Blocks.** `PAYMENT_PENDING` for real activation; FIX-CON-010.
- **Options.**

| Option | Trade-off |
| --- | --- |
| A. Wave 3 builds the state and a manual "payment readiness confirmed by Operations" step; reports wait for Wave 6 | Honest scope; onboarding completes without a provider |
| B. Pull payment onboarding forward with the provider adapter | Real readiness check; needs FD-11 and a provider choice now |
| C. Skip the state until Commerce | Changes the specified state machine (specification amendment) |

- **Recommendation.** A, and move FIX-CON-010 and FIX-TECH-013 to Wave 6 (catalog correction W3-C4).

### OD-W3-06 Pilot communities and ZIP coverage (FD-01 F-1 and F-4, founder)

- Already decided as a process; the names and codes are the open values. Needed before Wave 3 supply onboarding begins.
- **Blocks.** FIX-CON-007 real coverage, SUP service zones in Staging with real data, FIX-VS-003 on real data.

### OD-W3-07 Partner roles (OD-0012-2, founder) and organization authorization (ADR-0012 R9)

- **Question.** Is the contractor admin a distinct role from the technician; are owner and office manager separate; is a sole proprietor both? Proposed default in the ADR: one `contractor_admin` per organization, a sole proprietor holds both roles.
- **Blocks.** FIX-SUP-001, FIX-CON-001, FIX-CON-011, the organization-scope part of the `Authorizer` (R9 needs an ADR amendment by the first requirement that seeds such a role).
- **Recommendation.** Adopt the proposed default; the R9 amendment is an ADR change for the founder.
- **Decided 2026-11-07 (founder, round 6, item 4).** The proposed default is taken: a sole proprietor is a one-person organization. The organization scope id is `supply.contractors.id` (OD-SUP-001-02 option A), with the ADR-0012 R9 amendment of 2026-11-07. The row is `FIX-ID-007`. Whether one organization may have more than one `contractor_admin` user is not decided.

### OD-W3-08 Invitations to organizations (OD-ID-002-01, OD-ID-003-01, founder)

- **Question.** How long an invitation is valid and what marks it as sent.
- **Blocks.** FIX-CON-004 and technician invitation (`InviteTechnician`); Wave 1 deferred invitations for this reason (Wave 1 FIX-HO-001, Open Decisions).
- **Recommendation.** Ask with the Wave 3 round; engineering proposes values only as placeholders in configuration.
- **2026-11-07 (round 7, item 2).** The lifetime stays a placeholder setting, **undecided**: no default in code, and creating an invitation fails closed in a real environment until it is set (`FIX-ID-007`).

### OD-W3-09 Retention of credential and insurance documents (FD-14 F-4, founder with counsel)

> **Counsel approved the implemented default (round 14, 2026-11-11) — approach approved, VALUES PENDING.** The concrete list (credentials per trade / insurance minimums / retention periods) has not been returned by counsel or the broker; the gate stays OPEN and fail-closed (no active policy, nobody eligible; nothing deleted).

- **Question.** How long are licence, insurance and background-check documents kept, and what happens when a technician leaves?
- **Blocks.** The retention class for `contractors/*/credentials` and `technicians/*/credentials` objects; deletion rules for technicians (they are users too).
- **Recommendation.** Keep, delete nothing, until the founder decides (the safe default used in Wave 1).

### OD-W3-10 Training and sandbox test (founder)

- **Question.** What training modules and what sandbox test does a technician complete (`TRAINING_PENDING`, `SANDBOX_TEST`)? No source defines the content.
- **Recommendation.** Build the states and a manual attestation; the content is the founder's.

### OD-W3-11 How credentials are reviewed before the Operations app exists (founder; sequence change)

- Same shape as OD-W2-05: credential review workbench is FIX-OPSW-007 in Wave 8, but the Wave 3 exit is "Operations fallback" (revised roadmap section 11). Options: audited script (small numbers), pull forward the Operations shell, or pre-activate by hand in Development only.
- **Recommendation.** Decide together with OD-W2-05, since one Operations shell could serve both.

### OD-W3-12 Rows that cannot be finished in Wave 3 (owner; catalog change)

- FIX-TECH-002, 003, 004 (offers, accept or decline, schedule) read Marketplace Fulfillment, which is Wave 4 (FIX-FUL-001 to 005); FIX-CON-009 (jobs and performance) reads Fulfillment and Service Execution; FIX-CON-010 reads Commerce. See the Wave 3 outline, section 4.
- **Recommendation.** Move FIX-TECH-002 to 004 to Wave 4, FIX-CON-009 to Wave 5 and FIX-CON-010 to Wave 6; Wave 3 keeps empty-state screens only if the owner prefers to keep them.

### OD-W3-13 Quality thresholds for suspension (FD-09, founder)

- Not needed to build Wave 3; the `SUSPENDED` state exists, manual only. Needed before the paid pilot.

### OD-W3-14 Invitation delivery before Engagement exists (founder; sequence)

- **Question.** How does an invited technician or contractor receive the invitation before the email service exists (Wave 7)?
- **Why it matters.** Wave 1 deferred invitations for the same family of reasons; Wave 3 ships them (FIX-CON-004).
- **Blocks.** FIX-CON-004 in practice.
- **Options.** (A) The inviter copies a one-time link and sends it themselves: no vendor, fine at pilot scale. (B) The identity provider sends it: ties invitations to the vendor. (C) Pull an Engagement email slice forward: a new provider and a catalog change.
- **Recommendation.** A for the pilot; it needs no vendor or spend.
- **Decided 2026-11-07 (founder, round 7, item 2).** Option A. Carried out in `FIX-ID-007`; blocks nothing further.

## 5. Asks in order

1. Send the counsel engagement now (OD-W2-07), because counsel is the longest lead time. The brief is updated (2026-11-07); the owner chooses the lawyer and sends it. **Done: counsel reviewed and approved the approach and defaults on 2026-11-11 (round 14).**
2. Round B: OD-W2-01 and OD-W2-02 together; OD-W2-12 right after.
3. Round C: OD-W2-03, OD-W2-04. OD-W2-05 and OD-W2-06 are decided (2026-11-03, section 1).
4. Round D: OD-W3-01 to OD-W3-14, starting with OD-W3-12, OD-W3-07, OD-W3-06. Rounds 6 and 7 (2026-11-07) settled OD-W3-07, OD-W3-14 and OD-SUP-001-02 and approved the sequence; the rest of round D stays to ask.
5. Catalog corrections OD-W2-13: decided 2026-11-04 (Wave 3 corrections still to ask).
