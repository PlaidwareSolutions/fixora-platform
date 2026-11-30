# Founder Round 32: Four Answers on Deletion Reporting, Three Technician Rows, the Operations Agent's Entry and CI Traces

| Record | |
| --- | --- |
| Date | 2026-11-30 (UTC) |
| Decided by | The owner (one question round with the Waves 5 and 6 lead, held in chat; four answers) |
| Related | `docs/01-business/founder-decisions/founder-round-31.md`; `docs/execution/wave-5/founder-decisions-needed.md` (G-SVC-DEL-1, G-COM-DEL-1, G-FUL-DEL-1, G-SUP-DEL-1, G-ECO-DEL-1, G-TECH-016-1, G-TECH-016-2, G-TECH-015-FLAKE-1); `docs/execution/wave-8/founder-decisions-needed.md` (OD-ID-009-01, G-OPS-001-1); `docs/implementation/train-2.md` |

The owner answered in chat on 2026-11-30. In every question the owner chose the option engineering had labelled as recommended.

## The owner's answers

- **Account deletion, the "held" reports of four more domains: accepted.** Founder round 31 approved the reporting for Service Execution and Operations. The lead extended the same report to Marketplace Supply, Marketplace Fulfillment, Commerce and Ecosystem on 2026-11-29 as a lead ruling, and it merged with train 2 (`docs/implementation/train-2.md`). The owner accepts the extension: all six domains report, once per deletion intent, which of their tables are kept and under which retention class, and erase nothing. From this record on the authority for those four reports is this decision, not the lead ruling.
- **FIX-TECH-016, FIX-TECH-017 and FIX-TECH-018: counted as done, with the deferrals named.** Nothing is left to build on the three rows. Each is marked DONE at the next reconciliation, and each ledger row names the criteria that are deferred for the alpha and when they are asked again: no photo is kept on a technician's device (OD-TECH-016-01, before the paid pilot), no location is captured and no ETA is shown (OD-W4-05 and OD-W4-06, before the invited beta), and notes and completion-checklist progress are not queued offline (the lead's rulings on G-TECH-016-1 and G-TECH-016-2 of 2026-11-30, which stay registered and are asked again with OD-TECH-016-01 and G-TECH-012-2).
- **The operations agent's way into the Operations app: the credential-review read, and an entry of its own.** The `ops_agent` role holds `credential.review.read`, and the Operations app admits a person who holds that permission alone. Such a person sees credential work only; the role does not gain `diagnostic.review.read` and does not see the diagnosis review queues. This answers the hand-off H-1 of FIX-SUP-007 and the one-line question recorded under OD-ID-009-01; OD-ID-009-01 and OD-ID-009-02 themselves are not decided here.
- **Traces of failed browser runs in CI: kept for seven days.** When the browser job of the CI workflow fails, the Playwright traces and screenshots it already produces are uploaded as a workflow artifact and kept seven days. The CI contract check is loosened by exactly that one action and that one condition. The repository is public, so the artifacts can be downloaded by any signed-in GitHub user; the job has no secrets and the browser harness uses fixture identities only, and that is the condition under which the upload stays.

## Not decided here

- Erasure itself in any of the six domains, every counsel item and every retention period.
- OD-ID-009-01, OD-ID-009-02 and G-ID-009-1; OD-OPS-002-01 (escalation reasons); G-OPSW-007-1 (credential decision reason codes); OD-W6-07; G-SEC-005-3, G-SEC-005-4 and the live proof of FIX-SEC-005 (OD-W8-13); the ADR-0019 PC-7 amendment; the three questions on pull request #520; the softer rule for a failed independence read (G-HO-014-1).
- The product name and domain: nothing is renamed by this record.

## Context recorded the same day (not decisions of this round)

- The owner made the repository public on 2026-11-30. CI runs on GitHub-hosted runners without drawing on the monthly Actions budget, which is why the first two merge trains ran before the December reset. Everything committed, and every pull request text, is readable by anyone.

## What follows (engineering, no further decision)

1. The reconciliation after train 3 marks FIX-TECH-016, FIX-TECH-017 and FIX-TECH-018 DONE with the deferrals above in their ledger rows.
2. Customer & Identity adds `credential.review.read` to the `ops_agent` role in FIX-ID-009; the Operations app's entry rule admits on either review permission, each surface still gated by its own.
3. The CI workflow gains the failure-only upload step, and `scripts/check-ci-workflow.mjs` the matching rule.
4. The registers that cite "the lead's ruling of 2026-11-29" for the four held reports cite this record from their next edit on.
