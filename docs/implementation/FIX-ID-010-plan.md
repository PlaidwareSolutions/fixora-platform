# FIX-ID-010 - Implementation Plan (consent to voice input for homeowners and technicians)

**Requirement:** `docs/requirements/wave-12/FIX-ID-010.md` (Wave 12, sequence 04, P1, owner `customer-identity`). **Review tier: HIGH** (consent).
**Branch:** `req/FIX-ID-010-voice-consent`, from `main` at `75829c44e`.
**Status of this plan:** Phase 1 only. **Nothing is built: the start is blocked by OD-W12-06.** Everything below was read in the code, not run.

## 1. Why the build does not start

OD-W12-06 (which consent covers voice input) is open.

| Source | What it says |
| --- | --- |
| `docs/execution/wave-12/founder-decisions-needed.md`, section 1 | OD-W12-06 is due "before voice starts" and blocks "FIX-ID-010 and every voice row after it" |
| `docs/execution/wave-12/execution-sequence.md` | Voice may start with its no-vendor half "once OD-W12-06 is decided and FIX-ID-010 is DONE"; an entry with no `Part 2:` or `live:` prefix gates the start, and this row lists OD-W12-06 without one |
| Owner decision of 2026-12-23, "Counsel status" | The consent for voice input is needed before real users, "not needed to plan or to build on synthetic data" |

The third source can be read as permission to build before the answer. It speaks of counsel's part, and the same record says it sets no consent wording. The register was written with it and holds the start. This plan does not choose between them: the lead or an owner does.

**What opens the start, either one:**

1. OD-W12-06 is answered, recorded under `docs/01-business/founder-decisions/`. The answer adds a consent to FD-14 statement 1, as the waitlist consent did by a dated amendment on 2026-11-02.
2. An owner, or the lead if the standing instruction is held to cover it, records that building on synthetic data may start on option A before the answer, and corrects the register and the sequence in the same change.

## 2. Facts read on `main`

- The consent types are a closed list of five in the ledger, seeded by migration `0007` and repeated in both consent event schemas and `@fixora/event-types`. Several tests pin the number five.
- **A type is grantable as soon as it is in that list.** No switch stands between the list and `GrantConsent`.
- `consent.grant`, `consent.withdraw` and `consent.read` are held by the `homeowner` role, which registration gives to every person. The `technician` role does not hold them.
- `GrantConsent` takes a wording version, but it is optional. `getEffectiveConsent` answers the status without the version.
- An unknown type in a stored row makes the history and the export fail (`IDENTITY_STATE_INVALID`). So a process of the earlier release cannot read the history of a person who has granted the new type.
- The history, the export and the ledger's list read every type; none filters. `EraseUserPersonalData` keeps the anonymous user id, and its description names no consent row.
- The withdrawal consumers of Diagnosis & AI, Growth, Home Intelligence and Intelligence each skip a type that is not theirs.
- The technician app has no consent or privacy screen. The homeowner's privacy page lists its own copy of the five types.

## 3. Proposed decisions (on option A, the register's recommendation; none adopted)

| # | Decision | Proposed | Rejected |
| --- | --- | --- | --- |
| D-1 | The type | One new key, `voice_input`, with its own record stream. `audio_narration` keeps its one purpose: neither stands in for the other | Widening `audio_narration` (option B) |
| D-2 | Homeowner and technician | One key for both: a consent is a person's, about their own voice, on the account scope. To confirm with OD-W12-06: a technician who is also a homeowner then answers once for both | Two keys, unless counsel wants different purposes |
| D-3 | Permission | None added. A test proves a technician can grant and withdraw | A `technician` link to the same three keys, which changes nothing for a registered person |
| D-4 | Off by default | Granting `voice_input` is refused unless the composition names a current wording version. Nothing names one, and production refuses one marked not for release. Withdrawing is always open | Relying on the screens not to show it |
| D-5 | The wording version | Required for this type and equal to the current one. The voice check asks for a grant of the current wording; an older one answers no | The optional version of today, which cannot tell a stale consent |
| D-6 | The check FIX-PLAT-012 uses | One facade question, "may this person's speech be sent now?", answered yes or no at decision time and never cached. A failed read refuses | Reading the status and comparing versions in each caller |
| D-7 | Events | `CONSENT_GRANTED` and `CONSENT_WITHDRAWN` stay at version 1 with the list widened, because every consumer in the repository skips other types. **For the reviewer:** the API contract treats a new value a client reads as breaking; if that rule is held to cover events, both go to version 2 | Version 2 without need |
| D-8 | Release order | First the key and the readers, with granting refused; granting only in a later release. After the first grant, a rollback to a release without the key breaks that person's history and export | One step |
| D-9 | What a withdrawal does | Stops the next send. It starts no deletion, because no recording or text is kept | A deletion consumer with nothing to delete |

## 4. Draft wording (for counsel; shown nowhere)

> **Speak instead of typing**
> When you press the microphone and speak, your recording is sent to Fixora and turned into text for the field you are filling in. Fixora does not keep the recording. You can read and change the text before you save it. You can always type instead, and you can turn this off at any time.
> The final text is being prepared. (Placeholder)

It may be shown only when each sentence is true of the code:

| Sentence | Made true by |
| --- | --- |
| Sent when you press the microphone | FIX-TECH-024 and FIX-HO-024: no sound is taken before the press |
| Turned into text | FIX-PLAT-012 |
| The recording is not kept | FIX-PLAT-012 and its test of storage, logs and events. It says nothing about a speech company, so it **must be rewritten** before one is connected (OD-W12-05) |
| You read and change it first; typing always works | FIX-TECH-024 and FIX-HO-024 |
| You can turn it off | This row, with a settings entry in both apps |

Not covered, and counsel's: other people's voices in the room, and whether a voice is a biometric matter (counsel brief, questions on audio and biometrics).

## 5. Steps, once the start is open

| Step | What | Tests first; each broken by hand once |
| --- | --- | --- |
| 1 | FD-14 amendment (the owner's), specification amendment, the key in the ledger, a migration with the next free number, both event schemas and types, generated clients | The seed equals the list; the schemas equal the list; the four consumers skip the type |
| 2 | The grant switch and the wording version (D-4, D-5) | Refused with no version, with an older one, and in production with draft wording; withdrawal stays open |
| 3 | The facade question (D-6) | No for: no record, withdrawn, old wording, unknown status, failed read, `audio_narration` alone; the other direction too |
| 4 | Both roles over HTTP, history, events, export and account deletion | The three acceptance criteria |

Files: `domains/customer-identity`, its two event contracts, `packages/event-types`, `contracts/api`, one migration, the composition of `apps/api`. No screen. No new table, permission or event type.

## 6. Open points

- **OD-W12-06:** option A or B, and D-2. Blocks step 1.
- **The settings entry** the requirement's flow asks for has no owner in either app. Proposed: FIX-TECH-024 and FIX-HO-024 each bring theirs.
- **Account deletion:** which consent rows stay after an erasure, and for how long, is to be read in full in step 4. No period is proposed here.

## 7. Acceptance criteria

None is met. This pull request changes one document and does not make the requirement DONE.
