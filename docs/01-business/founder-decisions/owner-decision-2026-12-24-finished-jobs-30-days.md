# Owner Decision 2026-12-24: Finished Background Jobs Keep an Account ID for at Most 30 Days

| Record | |
| --- | --- |
| Date | 2026-12-24 |
| Decided by | A part-owner of Fixora |
| How reached | Their own answer to a direct question. Not taken under the standing instruction |
| Related | G-PROD-005-1 (`docs/execution/wave-11/founder-decisions-needed.md`); FD-14 statement 8; `docs/implementation/FIX-PROD-005-plan.md` |

## Decision

**A finished background job may keep an account ID for at most 30 days, the same as sent events.** Counsel may shorten it later.

## Not enforced yet

The limit is decided, not built. The settings refuse a value above 30 days, but the queue removes an old job only when another job on it finishes. On a queue with no traffic, a job can stay longer. G-PROD-005-1 stays open until that is built.
