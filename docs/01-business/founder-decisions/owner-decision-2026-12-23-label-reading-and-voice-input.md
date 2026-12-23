# Owner Decision 2026-12-23: Label Reading and Voice Input Join the Plan

| Record | |
| --- | --- |
| Date | 2026-12-23 (UTC) |
| Decided by | The owner (Nawaz), in the project chat |
| How reached | The owner asked whether the app reads text from video, and whether homeowners and professionals could speak instead of typing. Told that neither was planned, and that both could be scoped together with technicians first for voice, the owner answered: "Yeah, we'll add it to the plan and schedule it." |
| Related | `docs/execution/wave-12/outline.md`; `docs/execution/wave-12/execution-sequence.md`; `docs/execution/wave-12/founder-decisions-needed.md`; FD-14; ADR-0016 |

## Decision

1. Reading appliance labels and voice input for homeowners and professionals are added to the plan and scheduled.

## Consequences (engineering reading, marked as such)

- Nine rows are added as a new Wave 12, Low-Typing Input: FIX-DIAG-013, FIX-HO-023, FIX-TECH-023, FIX-ID-010, FIX-PLAT-012, FIX-DIAG-014, FIX-TECH-024, FIX-HO-024, FIX-VS-013. The catalog grows from 262 to 271. No ID is reused or renumbered and no existing row changes.
- "Professionals" is read as technicians in the field. The contractor, Operations and Management screens are out of scope.
- **Placement and order are the engineering recommendation**, taken under the owner's standing rule (take the recommended option on every decision that is not Production, spend, an owner-only value or irreversible): Wave 12 never holds the paid pilot, open rows of Waves 5 to 11 keep priority, label reading goes first and may start when a thread is free, and voice starts with technicians.
- This decision chooses no speech vendor, approves no spend and sets no consent wording. Those are OD-W12-04 to OD-W12-06 and OD-W12-08 to OD-W12-10.

## Options considered

- **Chosen:** plan and schedule both.
- **Placement not chosen:** rows inside Waves 5 to 9, which would reopen their exit proofs; or before the paid pilot, which would delay it.

## Counsel status

Needed before real users: the consent for voice input, bystanders' voices, and technicians' photos taken in a customer's home (OD-W12-04, OD-W12-06). Not needed to plan or to build on synthetic data.
