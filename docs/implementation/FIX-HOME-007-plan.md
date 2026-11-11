# FIX-HOME-007 - Implementation Plan (Phase 1; automatic waitlist removal, FIX-HOME-005 part B)

**Requirement:** `docs/requirements/wave-2/FIX-HOME-007.md` (already cut from FIX-HOME-005 part B; no new file is needed, unlike FIX-DIAG-008). Status READY, single part.
**Branch:** `req/FIX-HOME-007-waitlist-removal`, worktree `/Users/nawaz/projects/fixora-home7`, from `main` `e9a0a3c0` (includes ADR-0017 and FIX-DIAG-008). Review tier STANDARD (requirement DoD); the Trust & Risk addition is additive and reuses the FIX-DIAG-008 decision table, so no HIGH tier is proposed.
**Binding:** ADR-0017; ADR-0011 ("Waitlist", "Account deletion", S2, S6, T3); FD-14 statement 2 and the 2026-11-02 amendment; FD-01 statement 7; Constitution (outbox, idempotent consumers, no cross-domain writes); FIX-HOME-006 (waitlist, `RemoveUserWaitlistEntries`, hand-off H-2); FIX-DIAG-008 (reference implementation).

## 1. What the feature is (correction of the brief)

The lead's brief described "automatic removal when a zone becomes covered, with notify/convert". **No source says that.** The requirement, ADR-0011 and the FIX-HOME-005 part B text all define this requirement as: a waitlist entry is removed when (a) the homeowner withdraws the **waitlist consent** (`CONSENT_WITHDRAWN`, type `waitlist`, OD-0011-3) or (b) the account is deleted (`USER_DELETION_DUE`). Nothing converts or notifies a waitlisted user when a ZIP opens; that is product behaviour no founder decision records, so it is **not built** and is not invented here (listed in section 6 as an observation, not a gap in this requirement). The pilot ZIPs 77406/77407 are data in FIX-HOME-006 and play no part here.

Facts read on `main`:
- `home.waitlist_entries` holds user id, ZIP, market only. `deleteEntries` (hard delete, one audit row per entry) and `removeUserWaitlistEntries` exist; its system-actor allow-list `REMOVE_USER_WAITLIST_ENTRIES_KEYS` is empty (H-2).
- Home has no event consumers and no intent table yet. `USER_DELETION_DUE` and `CONSENT_WITHDRAWN` are registered; per the Diagnosis consumer's note, `USER_DELETION_DUE` is published by nothing while OD-0011-2 is open.
- Trust & Risk's deletion decision table, veto-window policy, sweep and veto/clear/re-open events are generic (`source_domain`); only the intent consumer is bound to the Diagnosis intent event type.
- Deployment composition of the Diagnosis protocol (consumers, sweep job, hard-delete job) is deliberately not wired in production (runbook step 4). Home follows the same rule.

## 2. Position on ADR-0017 (the question the brief asked)

**The protocol applies; waitlist removal is true erasure.** Removal today is a hard `DELETE` of the entry (data architecture section 15, FD-14 statement 2), not a status change; "REMOVED/archived" would keep personal data (user id with a ZIP) and contradict FD-14. ADR-0017's context names "property media (FIX-HOME-005 part B)" as hold-eligible and its consequences say "all three deletion consumers (Home, Diagnosis, Identity) use this one protocol". Holds are keyed by user, so a held user's waitlist row is within a hold's reach. Therefore both triggers (account deletion and consent withdrawal) go through intent, veto window and hard delete, one code path. This also satisfies the requirement's AC-03 and invariant "nothing is deleted in a real environment before OD-0011-2": with no ACTIVE `trust-risk.deletion-veto-window` version nothing is ever cleared, and nothing is wired into production.

Consequence recorded as accepted: after a consent withdrawal the entry stays until the window ends (24 h initial, plus a sweep). `LeaveWaitlist` (the user's own action) stays immediate: it is a user-initiated delete of their own row, outside this protocol and unchanged. No Wave 2 feature contacts waitlisted users; any future contact job must read the consent through the port, not the entry.

## 3. Design

**Migration `0046_home-waitlist-deletion-intents.sql`** (provisional; the lead reserved 0047 with 0046 for FIX-FUL-002 Part B, but this branch's `main` ends at 0045 and `db:validate` requires contiguous versions, so the file is 0046 here and is renumbered at merge to whatever follows the merged set). One table `home.waitlist_deletion_intents` (id, user_id nullable only when DELETED, reason `CONSENT_WITHDRAWN`|`ACCOUNT_DELETION`, generation, state `REQUESTED|CLEARED|VETOED|DELETED`, requested_at, window_ends_at, decided_at, deleted_at, version, timestamps), the same guard trigger as `diagnosis.deletion_intents` (fields fixed, state moves, DELETED final, user link erased on DELETED), reject-delete/truncate triggers, one open intent per (user, reason). No change to `home.waitlist_entries`. Expand-only.

**Home application** (`domains/home-intelligence/src/application/commands/waitlist-deletion-*.ts`):
- Phase 1: `recordWaitlistDeletionIntent` (actor `home-intelligence.account-deleted` or `.consent-withdrawn`): records the intent only if the user has at least one entry (no entries: skipped, nothing recorded), appends `HOME_WAITLIST_DELETION_REQUESTED` through the outbox in the same transaction. Entries untouched.
- Consumers under `consumeOnce`, names `<domain>.<handler>`: `home-intelligence.consent-withdrawn` (only consent type `waitlist`; any other type skipped, AC-12), `home-intelligence.account-deleted` (`USER_DELETION_DUE`), `home-intelligence.deletion-cleared`, `.deletion-vetoed`, `.deletion-reopened` (decisions for another `source_domain` or a stale generation skipped).
- Phase 3: `runWaitlistHardDeletePass` (actor `home-intelligence.hard-delete`): per intent, own transaction, lock the intent row, re-check CLEARED and window ended on the injected clock, then delete the user's entries **created on or before the intent's requested-at** (a consent re-granted and a new entry joined after the request survive a consent-withdrawal intent) through the existing `removeUserWaitlistEntries` path (hard-delete key added to `REMOVE_USER_WAITLIST_ENTRIES_KEYS`; unlisted actor still refused), mark the intent DELETED and erase its user link, one audit row per entry (entry id and market only, never the ZIP). A failure rolls back and the intent stays for the next pass.
- The hold query: Home calls no Trust & Risk port at all. ADR-0017 moved the hold check into Trust & Risk's own consumer. The requirement's step 1 ("declare Home's hold-query port") is superseded by ADR-0017 (higher authority) exactly as FIX-DIAG-008 did; the manifest gains no `ports` entry for it, and the AC-03 "hold query fails" case is proved at the Trust & Risk consumer (unreadable hold: retryable, no decision, so no clearance, so no delete).

**Trust & Risk (additive):** a second intent consumer `trust-risk.home-deletion-requested` on `HOME_WAITLIST_DELETION_REQUESTED` calling the existing `recordDeletionRequest` (source domain from the event's producer). The sweep, decision table and events are unchanged.

**Contracts:** one new event `home_waitlist_deletion_requested.v1` (schema, examples, registry, catalog, canonical YAML; payload `intent_id`, `user_id`, `generation`, `reason`, `requested_at`, as the Diagnosis intent event), and system actors `home-intelligence.account-deleted`, `.consent-withdrawn`, `.deletion-reopened`, `.hard-delete`, `trust-risk.home-deletion-requested` (registry version bump; kinds consumer/job). Existing `deletion-cleared/vetoed/reopened` consumers are new registrations for the same events. Census and route-count tests move in the same commit. No API route, no OpenAPI change.

**Docs:** Home domain spec section 10 (events consumed) amendment, Trust & Risk spec line, Home README, a short runbook `docs/runbooks/home-waitlist-deletion.md` (deployment composition step, same shape as the Diagnosis runbook), requirement file completion record and DONE flip, progress report line.

**Not wired in production** (same as FIX-DIAG-008): the worker bootstrap composes nothing new; the runbook records the deployment change that composes consumers and the two jobs, taken only after OD-0011-2 and the owner's first veto-window activation.

## 4. Decision register

| ID | Decision | Basis |
| --- | --- | --- |
| D1 | Two-phase protocol applies to both triggers; removal is erasure | Section 2; ADR-0017 names this requirement |
| D2 | Feature is consent-withdrawal and account-deletion removal, not zone-coverage conversion | Section 1; requirement, ADR-0011, HOME-005 part B |
| D3 | Home has no hold port; hold check lives in Trust & Risk (requirement step 1 superseded) | ADR-0017 outranks the requirement file |
| D4 | One open intent per (user, reason); hard delete limited to entries created at or before `entries_cutoff_at` (superseded by D11) | Avoids deleting an entry joined after re-consent |
| D5 | No intent when the user has no entries | Nothing to delete; idempotent |
| D6 | No "deleted" event; one audit row per entry | Requirement: Events Published none; only the intent event is a gap (ADR-0017 requires it) |
| D7 | Nothing wired into production bootstrap | OD-0011-2 open; FIX-DIAG-008 precedent |
| D8 | `LeaveWaitlist` unchanged and immediate | User deleting their own row |
| D9 | Migration numbered 0046 on this branch (contiguity), provisional | `db:validate` MIGRATION_VERSION_GAP; renumber at merge |
| D10 | The hard-delete pass deletes entries through its own repository statement (cut-off by created_at), not `RemoveUserWaitlistEntries`; that command and its empty system-actor allow-list are unchanged | The pass runs on a pool with no `CommandRuntime`; the audit shape is the same |

## 5. Open items and questions for the lead

| ID | Item | Recommendation (adopted for the build) |
| --- | --- | --- |
| Q-1 | AC-13 says account deletion also "clears the household reference" on properties. Home cannot map a user to households without an Identity read, and clearing a household's reference when other members remain is a rule no decision records. | **Not built here.** Opened as `OD-HOME-007-01` (household reference and provenance actor ids on account deletion; needs the Identity household-list read, or an event field, and the rule for households with other members). Fails closed: nothing is cleared. Lead to confirm, or to assign a follow-up row. AC-04 (anonymised property facts remain) holds because no property data is touched. |
| Q-2 | Withdrawal leaves the entry readable for the window | Accepted (section 2); alternative (a pending flag hiding entries from the list and demand queries) not built, no recorded need. |

OD-0011-2 (erasure semantics, counsel) stays open: it blocks real deletion; the build is fail-closed. OD-RISK-002-04 is decided (ADR-0017).

## 6. Observation outside scope

No requirement builds contacting or converting a waitlisted homeowner when their ZIP opens. If the lead intended that, it needs a product decision and a row of its own.

## 7. Acceptance map (planned)

AC-01: consent-withdrawn consumer to deleted entries (integration with a fake decision path and with the real Trust & Risk consumer and sweep). AC-02: duplicate delivery changes nothing. AC-03: with no hold, entries are removed after clearance; with a hold or an unreadable hold, none. AC-04: property rows untouched (asserted). AC-05: architecture test (no import of another domain's package; extended scan). AC-06: completion report cites the Wave 1 exit-gate item "account deletion" as carried here for the waitlist half, with Q-1 as the stated remainder.

## 8. Fix round (combined review, 2026-11-11; coordinator rulings)

Two columns, two jobs: `requested_at` is only the veto-window anchor (reset by every re-open or reset); the new `entries_cutoff_at` is the erasure cutoff, set from the withdrawal's `effective_at` (the account deletion's for that reason), never moved by a re-open, advanced only by a protocol reset. The hard delete uses `entries_cutoff_at` only. Migration 0046 is amended in place (it has not merged).

| Finding | Fix | Proof |
| --- | --- | --- |
| M1 a second withdrawal during an open intent was dropped | D11: on a later `CONSENT_WITHDRAWN` while an intent is REQUESTED, CLEARED or VETOED, a PROTOCOL RESET: cutoff to the later instant, REQUESTED at generation+1, window and decision cleared, `requested_at` restarted, a fresh `HOME_WAITLIST_DELETION_REQUESTED`. An older or equal instant is a replay. Trust & Risk records a new decision row per (intent, generation) (`ON CONFLICT (intent_id, generation) DO NOTHING`); the old generation's decision, if it clears later, is stale for Home | worker suite M1 (both decision rows, the second entry survives the first window and goes after its own) |
| M2 a re-open widened the cutoff | falls out of the split | worker suite M2 (hold, re-consent entry joined during the veto, release, re-open, clear: that entry survives) |
| Minor: queue lag | cutoff from the event's `effective_at`, not the consumer clock | M1 and M2 use event instants |
| Minor 1 plain Error on an out-of-order re-open | typed retryable `HOME_WAITLIST_DELETION_OUT_OF_ORDER` (domain errors, on no route list) | unit and worker tests assert the code |
| Minor 2 erasure not enforced by the DB | CHECK `(state = 'DELETED') = (user_id IS NULL)`; the cutoff guard | break-by-hand: the old CHECK or no cutoff guard fails a named test |
| Minor 3 random completion audit resource id | the intent id | worker test |
| Minor 4 architecture scan misses `"risk"."x"` | the regex accepts quoted identifiers | break-by-hand: the old regex fails the scan's own self-test |

Recorded limitations (no code): `listDue` is oldest-first, so persistently failing intents can crowd a batch (the Diagnosis pattern; operators watch the retained count); the exported clearance and veto appliers carry no actor check (the Diagnosis precedent; in-process only, reachable only through `./application`).
