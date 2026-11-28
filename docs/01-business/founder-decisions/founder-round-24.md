# Founder Round 24: Wave 10 Opened; a Scripted Partner Only; Nothing About Homeowners, Homes or Jobs Crosses a Partner Connection

| Record | |
| --- | --- |
| Date | 2026-11-27 (US Central) |
| Decided by | The owner (founder decision interview, round 24, held in chat as question rounds; four answers) |
| Related | The Wave 10 planning package on PR #473, branch `docs/wave-10-opening` (not yet on `main`): `docs/execution/wave-10/outline.md`, `execution-sequence.md` and `founder-decisions-needed.md` (OD-W10-01 to OD-W10-16), the six drafts in `docs/requirements/wave-10/` and the draft of the new row FIX-ECO-006, each cited here as "on PR #473"; the Wave 8 package on PR #447 (founder round 23); FD-13; FD-14 (statement 1, follow-up F-4); ADR-0017; ADR-0019; round 18 (OD-W6-08); round 19 (OD-W7-19) |

The owner answered the Wave 10 round in chat on 2026-11-27. Round 23 recorded the Wave 8 answers the same day, so this is round 24. The round opens Wave 10. No partner, agreement, data licence, spend or counsel work is approved; each answer below fixes the rule, not a number, and every value the register marks as the founder's or counsel's keeps its fail-closed placeholder.

## Wave 10 is open

- **OD-W10-01, approved in full (option A)**: the order, the lane split, the entry gates and corrections W10-C1 to W10-C9 of the outline on PR #473. The new row **FIX-ECO-006** (integrations: the partner port, the scripted fake partner, the `/webhooks/integrations/<partner>` ingress and the signed outbound transport with its destination guard; owner `platform`) is added (W10-C3), and **FIX-MGMT-009** (partner and integration administration) moves from Wave 9 to Wave 10, after FIX-ECO-005 (W10-C4), keeping its catalog owner. W10-C5 is conditional on OD-W10-05 option B and so does not apply: **FIX-HOME-010 is not added**. Relative to `main`, Wave 10 holds **8 rows**, Wave 9 14, the catalog 243; combined with the Wave 8 package (round 23), Wave 10 = 8, Wave 9 = 16 and the catalog 249. The specification amendments (W10-C8) land as dated notes with wording closed at planning.
- **OD-W10-02, start now (option A)**: Wave 10's group 1 (FIX-ECO-001, 003, 006, 002, 004, 005 and FIX-VS-012 Part 1) may start in a free lane, inside the shared slot limit the lead sessions run; **every earlier wave keeps priority** when both are ready.

## The founder's answers

- **OD-W10-03, a scripted partner only (option A).** Every environment uses the fake partner and a Fixora-controlled test receiver; **no agreement, no spend, no counsel work**. **Part 2 of FIX-ECO-006 (a real partner's adapter) is dropped from the row**: a real partner's adapter becomes a later new row when a partner exists, so FIX-ECO-006 is DONE after Part 1 and its dependants depend on Part 1 only. No real partner, endpoint, credential or data exists in any environment, and the scripted partner is composed only outside Production.
- **OD-W10-04 with OD-W10-05, what crosses a partner connection (option A for both).** **Nothing about homeowners, homes or jobs goes to any partner**: the only exposable events are Ecosystem's own integration-health events and a test event, carrying partner identifiers only; no payload carries a user, household, property or work-order identifier. **Nothing from a partner enters a home record**: Ecosystem stores external identifiers and catalogue references only (source, id, version, last-synced time), and no partner fact reaches Home Intelligence. No homeowner consent for partner sharing is added (FD-14 is unchanged).

## Lead-adopted under the founder's standing delegation (2026-11-03), not founder decisions

The recommended option of each, as the register on PR #473 states it:

- **OD-W10-06 (integration secrets): A.** One Railway variable per integration, set by the owner at the lead's cue; the database stores only the variable's name as the `IntegrationCredentialReference`; a new or rotated secret needs a deploy. No spend, no vendor.
- **OD-W10-07 (counsel annex): B, wait for a real partner.** Because Questions 3 and 4 were answered A, no real data crosses an integration and no annex is drafted now; the annex is drafted when a real partner exists.
- **OD-W10-08 (partner-facing API): A.** No partner pull API in Wave 10; partners interact only through signed webhooks in both directions; no route under `/api/v1/ecosystem`. A later pull API needs its own authentication ADR.
- **OD-W10-09 (outbound delivery): A.** A signature over the body and a timestamp with a per-endpoint secret; a stable delivery id; `ACKNOWLEDGED` only on a 2xx answer within the timeout, and a timeout or lost answer is `RETRYING`, never acknowledged; retry count, backoff and timeout are named engineering settings set by the FIX-ECO-006 plan; HTTPS only, destinations registered by staff only, behind the destination guard of the FIX-ECO-006 draft. Redelivery with the same delivery id departs, on purpose, from ADR-0019's never-repeat-blind rule, which covers payment-provider calls.
- **OD-W10-10 (inbound webhooks): A.** Verified by the partner adapter's verifier, deduplicated by the partner's event id, recorded by `RecordInboundWebhook` and applied only to `ecosystem` state; other domains learn only through Ecosystem's events; an unverifiable or unknown delivery is refused before any statement.
- **OD-W10-11 (health and degrade): A.** The health check records results; automatic degrade and recovery use a versioned policy value; until a value is named, only a staff command degrades, recovers or disables.
- **OD-W10-12 (entitlements): A.** A closed list of entitlement keys, granted per partner with a version, a granting staff member and a reason, audited; deny by default; a revoked entitlement stops the next delivery.
- **OD-W10-13 (administration before the screen): A.** A named engineer uses an audited staff script calling the `/manage` routes, with a two-factor sign-in within the recent-sign-in window, a reason and an audit record for every action (the OD-W6-08 shape), test data only.
- **OD-W10-14 (failure fallback before Operations): A.** A staff list query of items needing a person, read through the audited script, each resolution recorded through a governed, audited command; linked to an `OpsCase` once Operations exists.
- **OD-W10-15 (documents, manuals, partner warranty data): A.** Not Wave 10: recorded as unscheduled Home Intelligence work with no row (W10-C7).
- **OD-W10-16 (where integration jobs run): A.** In the existing `fixora-worker`, in their own queues with per-integration concurrency and timeouts; no new Railway service (the Staging test receiver adds none either).

## What follows (engineering, no further decision)

1. The Wave 10 package on PR #473 records these answers: the register marks each question decided or adopted, the sequence becomes approved with the OD-W10-01 and OD-W10-02 gates lifted, and the drafts move from DRAFT to READY for planning with their gate lines following the answers.
2. The catalog change on PR #473 (W10-C1 to W10-C4: the real dependencies, the new row FIX-ECO-006, FIX-MGMT-009 moved to Wave 10) and FIX-ECO-006's requirement file in `docs/requirements/wave-10/`.
3. The first starts in a free lane, earlier waves keeping priority: FIX-ECO-001 alone first, then FIX-ECO-003 beside FIX-ECO-006 Part 1.
4. FIX-MGMT-009 waits for FIX-MGMT-001 (Wave 8); its live use, and FIX-VS-012 Part 2's Staging run, wait for FIX-SEC-005 (Wave 8) and the OD-W8-13 owner actions.

## Not decided

- **Any real partner**, agreement, data licence or integration spend. A real partner's adapter is a later new row, asked when a partner exists.
- **The retention period of Ecosystem records** (webhook deliveries, inbound payloads, external identifiers, sync checkpoints) and how erasure reaches a partner's copy. Counsel and the owner name it when a real partner exists (OD-W10-07 B); until then every Ecosystem table is a deferred retention class, never purged by a job, deleted only through the ADR-0017 erasure path.
- **The policy value for automatic degrade and recovery** (OD-W10-11). Until it is named, no automatic transition runs.
- **The edge values of the `api-partner` surface** (OD-SEC-002-01, OD-SEC-002-02) and per-partner rate limits: unused while no partner API exists.
- Carried, not reopened here: OD-W7-05 (the maintenance source; no manufacturer intervals come from Wave 10), FD-13 (warranty records stay what the homeowner types in), any partner-sharing consent wording, and any wording for real people.

## What this round does not settle

No Wave 10 requirement has started. Approval does not approve any draft's body, choose a partner or vendor, authorise spend, approve any sharing of data, name any retention period, health threshold or rate limit, or switch an integration on in Production. Each requirement needs its plan.
