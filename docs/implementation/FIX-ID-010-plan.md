# FIX-ID-010 - Implementation Plan (consent to voice input for homeowners and technicians)

**Requirement:** `docs/requirements/wave-12/FIX-ID-010.md` (Wave 12, sequence 04, P1, owner `customer-identity`). **Review tier: HIGH** (consent).
**Branch:** `req/FIX-ID-010-voice-consent`, with `main` at `2df41ea03`.
**Status of this plan:** Phase 1 only, second version (2026-12-29). Nothing is built. The first version (2026-12-26) found the start blocked by OD-W12-06; the founder direction of 2026-12-28 has answered its rule since. Everything below was read in the code, not run.

## 1. What opens the start, and what stays closed

| Point | Source | Reading |
| --- | --- | --- |
| Which consent | Founder direction 2026-12-28, statement 7: "Voice input requires separate, explicit, revocable consent. Preserve non-voice alternatives." The register records it as option A of OD-W12-06 "at rule level" | **R-1:** this opens the build. It decides no wording |
| Who | The same text names nobody. The record calls technicians "a reading" | **R-2:** a consent is a person's, about their own voice, so one key serves both |
| Recordings | OD-W12-07, adopted 2026-12-23: not kept | Nothing to delete on a withdrawal |
| The wording | Counsel's, and out of scope of the requirement. Statement 7 is held "off until counsel's wording exists" (C-17) | **Granting stays closed in every environment.** This row ships no way to open it |

R-1 and R-2 are readings. The lead confirms both in the review of this plan, before step 1. If R-1 is not accepted, the start stays blocked and nothing below is built.

**Can the row reach DONE without counsel?** Yes, if R-1 and R-2 hold. The three criteria ask that granting works for both people, that nothing can be granted while the decision is missing, and that export and deletion cover it. All three are proved with a test wording, and closed everywhere else. OD-W12-06 has no `live:` prefix in this row, unlike in FIX-PLAT-012, so its rule is what this row needs. DONE would mean "built and closed", never "voice may be used". The completing pull request has to say so.

## 2. Facts read on `main`

- The consent types are a closed list of five in the ledger, seeded by migration `0007` and repeated in both consent event schemas and `@fixora/event-types`. Several tests pin the number five.
- **A type is grantable as soon as it is in that list.** No switch stands between the list and `GrantConsent`.
- The version of the wording is optional, comes from the client and is stored as sent.
- **A second grant is a repeat, whatever its version.** The state machine allows a grant only from `NOT_GRANTED` or `WITHDRAWN`, and the command answers a repeat with "unchanged" and stores nothing. So a person who agreed to an older wording could never agree to a newer one without withdrawing first. The first version of this plan missed this.
- `getEffectiveConsent` answers the status without the version, so a caller cannot see an outdated grant.
- `consent.grant`, `consent.withdraw` and `consent.read` are held by the `homeowner` role, which registration gives to every person. The `technician` role does not hold them.
- An unknown type in a stored row makes the history and the export fail (`IDENTITY_STATE_INVALID`). So a release without the key cannot read the history of a person who has granted it.
- The history, the export and the ledger's list read every type; none filters. `EraseUserPersonalData` keeps the anonymous user id, and with it the consent rows.
- The withdrawal consumers of Diagnosis & AI, Growth, Home Intelligence and Intelligence each act on their own types only.
- The homeowner's privacy page shows its own copy of the five types, so a sixth in the answer changes nothing there. The technician app has no consent screen.

## 3. Decisions (recommended option taken, open to the review)

| # | Decision | Taken | Rejected |
| --- | --- | --- | --- |
| D-1 | The type | One new key, `voice_input`, with its own record stream. `audio_narration` keeps its one purpose; neither stands in for the other | Widening `audio_narration` (option B) |
| D-2 | Homeowner and technician | One key for both, on the account scope (R-2). A person who is both answers once | Two keys, unless counsel wants different purposes |
| D-3 | Permission | None added. A test proves that a technician can grant and withdraw | Linking the same three keys to `technician`, which changes nothing for a registered person |
| D-4 | Closed by default | Granting `voice_input` needs a current wording version, which is an option of the composition. No composition passes one and **no environment variable can**. Opening it is a later reviewed change with counsel's wording. Withdrawing is always open | An environment variable, which one wrong setting could open; or relying on the screens |
| D-5 | The wording version | Required for this type, and equal to the current one, or refused. So no free text from a client is stored | The optional version of today |
| D-6 | A newer wording | For `voice_input`, a grant of the current wording over an older grant is a change: it appends a record and publishes the event. The same wording again stays a repeat. The other five types behave as today | Withdrawing first, which makes a person say no in order to say yes |
| D-7 | The check FIX-PLAT-012 uses | One facade question, "may this person's speech be sent now?", read from current data and never cached. Yes only for an open account whose latest record is a grant of the current wording. With no current wording the answer is no, also for an earlier grant. A failed read is an error, which the caller treats as no | The status alone, with versions compared by each caller |
| D-8 | What an app can ask | One read for the signed-in person, `GET /api/v1/me/voice-input-consent`: whether it is offered, the current version, and `NOT_GRANTED`, `GRANTED`, `WITHDRAWN` or `OUTDATED`. This is what "voice input is not offered" is tested on | Adding fields to the shared answer for all types |
| D-9 | Refusals | Two new codes: the consent is not offered; the wording is not the current one | `IDENTITY_TRANSITION_NOT_ALLOWED`, which an app would show as a conflict |
| D-10 | Events | `CONSENT_GRANTED` and `CONSENT_WITHDRAWN` stay at version 1 with the list widened. The Catalog asks for a new version on a breaking change of meaning or required fields; this is neither. **For the reviewer:** the API contract does treat a new value a client reads as breaking | Version 2 of both |
| D-11 | Release order | One release brings the key, closed. Opening it is a later release, once every process knows the key. After the first grant, going back to a release without the key breaks that person's history and export; the runbook line says so | One step |
| D-12 | Settings entry | FIX-TECH-024 and FIX-HO-024 each bring the consent and its settings entry to their app, on D-8. This row has no client application | A screen for something nobody can be offered |

## 4. Draft wording (for counsel; shown nowhere)

> **Speak instead of typing**
> When you press the microphone and speak, your recording is sent to Fixora and turned into text for the field you are filling in. Fixora does not keep the recording. You can read and change the text before you save it. You can always type instead, and you can turn this off at any time. (Placeholder)

It may be shown only when each sentence is true of the code:

| Sentence | Made true by |
| --- | --- |
| Sent when you press the microphone | FIX-TECH-024 and FIX-HO-024: no sound is taken before the press |
| Turned into text | FIX-PLAT-012 |
| The recording is not kept | FIX-PLAT-012 and its test of storage, logs and events. It says nothing about a speech company, so it **must be rewritten** before one is connected (OD-W12-05) |
| You read and change it first; typing always works | FIX-TECH-024 and FIX-HO-024 |
| You can turn it off | This row, with the settings entries of D-12 |

Not covered, and counsel's: other people's voices in the room, and whether a voice is a biometric matter (counsel brief, questions on audio and biometrics).

## 5. Steps, after the review of this plan

Tests come first in each step. Each rule is broken by hand once, and a named test has to fail.

| Step | What | Rules to break |
| --- | --- | --- |
| 1 | Records: a dated FD-14 amendment that transcribes statement 7 and decides nothing more, the specification amendment, the register and the sequence. The key in the ledger, a migration with the next free number that adds one row, both event schemas and types | The seed equals the list; the schemas equal the list; each of the four consumers skips the type and writes nothing |
| 2 | The closed grant, the version and the newer wording (D-4 to D-6, D-9) | Refused with no current wording, with no version, with another version; a newer wording appends; the same one does not; withdrawal while closed; the other five types unchanged |
| 3 | The facade question and the read (D-7, D-8), the contract, the generated clients | No for: no record, withdrawn, older wording, closed again after a grant, closed account, `audio_narration` alone; and `voice_input` alone never opens narration. A failed read is never a yes. One person never sees another's answer |
| 4 | The criteria over HTTP on PostgreSQL, for a homeowner and for a technician: grant, withdraw, grant again, with history and events. The export and the deletion. A test that every shipped composition is closed | A composition that passes a version; a type left out of the export; an erased person whose question answers yes |

Files: `domains/customer-identity`, its two event contracts, `packages/event-types`, `contracts/api`, `packages/api-client` (generated), one migration, `apps/api` (one read and the composition), and the records of step 1. No screen, no new table, permission or event type.

## 6. Risks and open points

- **For the review:** R-1, R-2 and D-10.
- **Account deletion.** The consent rows stay with the anonymous id, as for the other five types. How long they may stay is part of the open identity retention question, not of this row. No period is proposed here.
- **Counsel, before voice is offered to anybody:** the wording, other people's voices, and the biometric question. None is needed to build this closed.
- **What follows.** FIX-PLAT-012 Part 1 (#972) may start when this row is DONE. Its plan has to use D-7 and be brought up to date.

## 7. Acceptance criteria

| Criterion | Proved by | State |
| --- | --- | --- |
| Grant, withdraw and re-grant work for a homeowner and for a technician, each with its history and event | Step 4, with a test wording | Open |
| No decision in OD-W12-06 means the type cannot be granted and voice input is not offered | Steps 2 to 4. "No decision" is read as "no current wording" | Open |
| Export and account deletion cover the new consent | Step 4 | Open |

This version changes one document. The requirement keeps its status.
