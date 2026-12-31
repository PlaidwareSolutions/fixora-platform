# Owner Decision 2026-12-31: Five Limits Accepted for the Test Site Only

| Record | |
| --- | --- |
| Date | 2026-12-31 |
| Decided by | The engineering lead, at the recommended option, under the part-owner's standing instruction of 2026-12-31 |
| How reached | **Recommended option taken under the part-owner's standing instruction of 2026-12-31.** That instruction lets engineering take an approval without waiting when it is a matter like the test-money limits of FIX-COM-005. The part-owner did not answer any of the five below separately, and nothing here is their wording |
| Applies to | Staging only, with made-up people, homes and companies. No real money |
| Does not apply to | Production, real people or real money. Each point is asked again before that |
| Related | FIX-SEC-005, FIX-VS-008, FIX-VS-009, FIX-VS-011; ADR-0015; ADR-0022 |

## Engineering's reading of the instruction

It covers a limit that touches only test money or Staging, with made-up data and a clear recommendation. It does not cover real money, Production, legal or customer wording, how long personal data is kept, passwords and access, deletions, or a check that a person must really do.

Points 1, 3 and 4 touch staff sign-in on Staging. They give nobody a login, a password, a right or a place on the Access list; they only accept how the test site works today.

## Decision

1. **One person may hold several staff test logins** in every test run on Staging, Staff A, Staff B and Agent included. Each login stays an account of its own with its own two factors, and nobody gets a new right. **The server's rule does not change:** a step that needs two staff identities still needs two. Until now this was recorded for the Wave 5 run only (2026-12-26, answer 1).
2. **The four settings of the worker's fixture composition may be switched on for the reminder run and off again**, set and cleared by the engineering lead (FIX-VS-011, `docs/runbooks/vs-011-staging-run.md`, legs 2 and 5). For that one session, on `fixora-worker` of Staging, with made-up homeowners only. Known and accepted: while they are on, Growth and Engagement skip the older test events of Staging for good. The sheet's own checks before and after stay.
3. **The two Staging staff sites may be open behind Cloudflare Access before the sign-in proof is finished** (ADR-0015, decision 3), for that proof and for tests with made-up data. They have been open since 2026-12-29, before this record. Who may pass Access does not change.
4. **The three limits of staff sessions in Redis** (ADR-0022) are accepted for Staging. By area: sign-out while the session store is unavailable; a sign-out at the same moment as a renewal; more than one copy of a staff site (each runs one today). Detail with the engineering lead.
5. **FIX-VS-008, the forced failure:** the automatic tests are its proof. They show that a failed update of the home's history leaves the finished job as it is, is found, and is repaired by the administrator with a recorded reason. It is not forced on Staging: the one method rehearsed would stop the service history of every home for minutes and needs database write access that nobody has been given. This goes further than G-VS-005-2b-1, which a part-owner decided and where another forced failure stayed on Staging. The Staging half of that acceptance criterion stays recorded as not shown.

## What stays recorded as not met

- Two different people working together was not shown, wherever one person held the logins. The run record says who held them.
- AC-14 of FIX-SEC-005 stays open until every point of its live proof is recorded.
- The three limits of point 4 are not repaired.
- The forced failure of FIX-VS-008 was not shown on Staging. The record of that requirement says so.

**No other check that a person has to do is closed by this:** signing in, looking at a screen, listening, or walking through a run. Point 5 is the one exception: on Staging, no person repairs a forced failure of FIX-VS-008.

## Not decided here

- **A person on the suppression list who still gets a send request** (G-VS-011-2). That is how the product works everywhere, not a matter of the test site, so this record does not decide it. A part-owner decided it later on the same day, for every environment: [owner-decision-2026-12-31-campaign-entry-for-a-blocked-person.md](owner-decision-2026-12-31-campaign-entry-for-a-blocked-person.md).
- **When rule R-1 ends, for any environment** (item 2 of the amendment of ADR-0015). No Production host is bound by this.
- A way to make one notice fail on Staging (FIX-VS-010).

## Counsel status

Not asked. It changes no customer wording, no price and no rule about personal data.
