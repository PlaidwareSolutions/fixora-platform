# ADR-0024: A small store for business settings, with one setting

**Status:** Proposed 2026-12-29 (recommended option taken under the part-owner's standing instruction; built by FIX-MGMT-008 Part 2)
**Date:** 2026-12-29
**Deciders:** Engineering, under that instruction. No owner was asked this question separately

Rules are cited as BS-1, BS-2 and so on.

## Context

- The support pages of the homeowner and the contractor app need a phone number, an email address and hours. Staff must be able to change them without a release.
- Fixora had three places for a value, and none fits. A **policy** is a rule that decides something about a request. A **feature flag** chooses between two versions of the code. **Environment configuration** is read once when a process starts, and has no history or approval.
- The Management specification names `/manage/config` for "non-policy platform/business config". Option C of OD-W9-19 is a store for such values.

## Decision

- **BS-1. One store in the platform schema.** `platform.business_settings` holds the versions, append only. `platform.business_setting_changes` holds the changes and their steps. The package is `@fixora/platform-business-settings`.
- **BS-2. Only settings the code declares.** One exists: `SUPPORT_CONTACT`. A second one needs its value check in the code, its rule in the database and its place in the contract, reviewed as one change. There is no free key and no free text beyond the hours, which have a length limit.
- **BS-3. The steps.** Draft, validated, approved, activated; or declined before activation. One change per setting is open at a time. Every step takes a reason and the version the person saw, and writes one audit row in the same transaction.
- **BS-4. A second person approves.** The person who drafted a change cannot approve it. The database repeats this rule. Approval and activation need a recent sign-in (ADR-0014).
- **BS-5. Going back is a new version.** It drafts the value of the version before and takes the same steps. History is never changed.
- **BS-6. An example is marked, and Production refuses it.** A contact marked as a placeholder must use a 555-01xx number and a reserved example domain, and such a contact must be marked. Outside Development and Staging it is neither approved, activated nor shown.
- **BS-7. The public read shows the contact only.** Phone, email, hours and the mark; never who wrote or approved it. A process keeps its answer for 30 seconds.
- **BS-8. Who.** Three permissions, `platform_admin` only (ADR-0012, note of 2026-12-29).

## Options considered

| Option | Result |
| --- | --- |
| A store for declared settings (chosen) | One table to read, one set of steps; each new setting is a reviewed change |
| A policy version | The contact decides nothing; a policy for it blurs the line of Constitution section 13 |
| Environment configuration | No draft, approval or history, and a restart for each change |
| A store for any key and value | No check on the value, so a wrong number could reach every customer |

## Consequences

- A new contact is seen within 30 seconds of its activation on each API process.
- There is no "switch off". Staff can change the contact or go back, but not return to "no contact" once one was activated.
- No market or trade scope. A contact per market needs an amendment.
- Moving environment settings into this store is not decided here.
- The real contact stays open: FD-15 and OD-W11-09.
