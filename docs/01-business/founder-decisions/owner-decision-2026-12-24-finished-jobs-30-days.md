# Owner Decision 2026-12-24: Finished Background Jobs Keep an Account ID for at Most 30 Days

| Record | |
| --- | --- |
| Date | 2026-12-24 |
| Decided by | A part-owner of Fixora |
| How reached | Their own answer to a direct question. Not taken under the standing instruction |
| Related | G-PROD-005-1 (`docs/execution/wave-11/founder-decisions-needed.md`); FD-14 statement 8; `docs/implementation/FIX-PROD-005-plan.md` |

## Decision

**A finished background job may keep an account ID for at most 30 days, the same as sent events.** Counsel may shorten it later.

## How it is enforced

The worker checks every queue once an hour and removes each finished job, successful or failed, that ended more than 29 days ago. It does so on a queue with no traffic too. The day in between leaves room for a check that fails. It works in an environment once that worker is deployed there (`docs/implementation/G-PROD-005-1-plan.md`).

Not covered: a job that has not ended yet has no limit, and nothing is removed while the worker or Redis is down. Records of failures that a person still has to handle are kept in the database, as before.
