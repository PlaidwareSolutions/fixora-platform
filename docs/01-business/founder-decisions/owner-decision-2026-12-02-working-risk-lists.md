# Owner Decision 2026-12-02: Working Complaint Category and Incident Reason Lists (Development and Staging)

| Record | |
| --- | --- |
| Date | 2026-12-02 (UTC) |
| Decided by | The owner, on a decision card in the project thread of the Operations overflow lane: "Approve for Dev and Staging now" |
| How reached | The lead reported that every new complaint and incident is refused until a list is approved (G-OPSW-009-4) and proposed two lists. Four options were offered: approve for Development and Staging now (recommended); approve for Production too, without counsel; use the TEST lists only; change the lists |
| Related | OD-W6-15 (`docs/execution/wave-6/founder-decisions-needed.md`); OD-W5-14 (`docs/execution/wave-5/founder-decisions-needed.md`); founder rounds 17 and 25; G-OPSW-009-4 (`docs/execution/wave-8/founder-decisions-needed.md`); runbook `docs/runbooks/risk-working-lists.md` |

## Decision

1. The complaint category list and the incident reason list below are approved **for Development and Staging**.
2. **Production stays refused** until counsel has reviewed the lists and that review is recorded as a founder decision. Founder round 17 (the founder and counsel approve the lists before use) stands for Production.

Complaint categories: `LATE_OR_NO_SHOW`, `WORK_QUALITY`, `INCOMPLETE_WORK`, `UNPROFESSIONAL_CONDUCT`, `SITE_LEFT_UNCLEAN`, `PRICE_OR_SCOPE_DISPUTE`, `POOR_COMMUNICATION`, `OTHER`.

Incident reasons: `PROPERTY_DAMAGE`, `PERSONAL_INJURY`, `WATER_DAMAGE`, `FIRE_OR_ELECTRICAL_EVENT`, `GAS_LEAK`, `SAFETY_HAZARD_FOUND`, `THEFT_OR_LOSS_REPORTED`, `THREAT_OR_HARASSMENT`.

## Options considered

- **Chosen:** approve for Development and Staging now; counsel reviews before Production.
- **Not chosen:** approve for Production too, without counsel review; use the `TEST_` lists only (founder round 25); change the lists first.

## Consequences (engineering reading, marked as such)

- Nothing is switched on by this record. Each list becomes a policy version the owner activates with the two staff identities, by the commands in `docs/runbooks/risk-working-lists.md`.
- The lists were drafted by the engineering lead without legal input; the codes carry no approved legal meaning and counsel may change any of them. A record made under a code keeps it.
- No server rule refuses these codes in Production (only `TEST_` values are refused there); the limit to Development and Staging is procedural (the staff script has no production target).
- No severity, consequence, eligibility effect, payout effect or notification is decided: the OD-W6-15 and OD-W5-14 placeholders stand. The claim outcome list (OD-W6-16) is not decided here.
- OD-W6-15 and OD-W5-14 stay open for Production; G-OPSW-009-4 stays open until the versions are active.
