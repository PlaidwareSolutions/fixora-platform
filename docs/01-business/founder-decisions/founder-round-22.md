# Founder Round 22: Equipment Facts From a Finished Job, Who Verifies a Contact Address, and Removing an Address

| Record | |
| --- | --- |
| Date | 2026-11-27 |
| Decided by | The owner (question round in chat with the Wave 7 lead; three answers) |
| Related | G-HOME-008-1, OD-ID-008-01 and G-ID-008-2 (`docs/execution/wave-7/founder-decisions-needed.md`); OD-W7-08 option A and OD-W7-22 option A (round 19); FIX-HOME-008 amendment A-1 (`docs/requirements/wave-7/FIX-HOME-008.md`); `docs/implementation/FIX-HOME-008-plan.md` D-3; `docs/implementation/FIX-ID-008-plan.md` D-3, D-4; ADR-0014 decision 1; OD-HO-001-04 rule 8 |

The lead put three items raised by the FIX-HOME-008 and FIX-ID-008 plans and reviews to the owner on 2026-11-27. Each question below states the options as offered and the owner's answer. Values the owner did not name stay undecided.

## The owner's answers

- **G-HOME-008-1, how a technician-confirmed equipment fact reaches the Digital Twin: a new Wave 7 requirement row.**
  - Options in the register: remedy (a), recommended, a new Service Execution event version carried by a new or amended requirement row, with a catalog change and no ADR; remedy (b), rejected, an ADR-0011 amendment letting a worker read the owner's facade; remedy (c), acceptable only as an interim step, equipment facts only through a person-driven route, which would need OD-W7-22 re-adopted with a new option. Adding a requirement row is the owner's.
  - Answer: **a new Wave 7 row**, carrying remedy (a). Service Execution publishes a second version of its parts event, or a new catalogued event, carrying the part's make, model and serial number and the home's equipment id. The technician screen picks the equipment. Home Intelligence records the fact as technician-confirmed (OD-W7-22 option A). No ADR is needed.
  - The row adds one catalog row, which the owner approves on its own pull request (labelled `needs-owner`). Until that row merges and is built, the placeholder stands: no equipment fact is written from an event, and FIX-HOME-008 Part 2 waits.
- **OD-ID-008-01, who verifies a contact address: option A, reuse the sign-in proof.**
  - Options offered: (A) the sign-in provider's verified email address, carried by an amendment of ADR-0014; (B) an email code sent to the address through FIX-ENG-006; (C) A, with B for an address that differs from the sign-in email.
  - Answer: **option A.** The sign-in adapter maps the provider's verified primary email onto the authentication facts, and a registered system actor marks the stored address `VERIFIED` when it equals that verified sign-in email. Nothing is sent.
  - It covers only the email the person signs in with. Option B (a code-based verification) is not chosen, so an address that differs from the sign-in email stays `UNVERIFIED`.
  - It needs an amendment of ADR-0014, proposed on its own pull request (labelled `needs-owner`). Until that amendment is accepted and built, the placeholder stands: `VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS` is empty and no address is verified in any deployed environment.
- **G-ID-008-2, may a person remove their stored contact address while keeping the account: yes, keep a marker (option B).**
  - Options offered: (A) a delete route and a `RemoveContactAddress` command that deletes the row and writes an audit row without the address; (B) removal through a replace only, clearing the address to an empty state that keeps the row as a tombstone (no address, state `REMOVED`), so the history of a change is visible without the value; (C) no removal while the account exists.
  - Answer: **option B.** The person may clear the address. The address is wiped, and the row stays as a tombstone with no address and state `REMOVED`, recording that an address existed and when it was removed.
  - The build is a follow-up for Customer & Identity, scheduled by the lead. Until it is built, the placeholder stands: no removal operation exists, and the address stays until the person replaces it or the account is erased.

## Not decided here

- The position of the new equipment-facts row in the Wave 7 sequence and its body: both are on its own `needs-owner` pull request.
- The text of the ADR-0014 amendment: it is proposed on its own `needs-owner` pull request and is not accepted by this record.
- Any code lifetime, attempt limit or send for a code-based verification (option B was not chosen).
- Counsel's answer on messaging consent (OD-W7-12): no email is sent to real people until it arrives, whether or not an address is verified.
- How long a `REMOVED` tombstone is kept: the contact-address retention class stays deferred (OD-W7-14); the account erasure still removes the row.

## What follows (engineering, no further decision)

1. A `needs-owner` pull request proposing the new Wave 7 row for equipment facts from a finished job (drafted as FIX-SVC-007, renamed FIX-SVC-008 on 2026-11-28 because Wave 8 published FIX-SVC-007), its catalog entry and its place in the Wave 7 sequence.
2. A `needs-owner` pull request proposing the ADR-0014 amendment for option A.
3. A Customer & Identity follow-up for the address tombstone (G-ID-008-2 option B), scheduled by the lead.
