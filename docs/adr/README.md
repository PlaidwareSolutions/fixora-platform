# Architecture Decision Records

Approved/proposed Fixora ADRs belong here. Material architecture changes must not be made silently.

| ADR | Title | Status |
|---|---|---|
| [ADR-0010](ADR-0010-policy-engine-semantics.md) | Policy engine semantics | Accepted 2026-11-02 |
| [ADR-0011](ADR-0011-cross-domain-call-pattern.md) | Cross-domain call pattern | Accepted 2026-11-02 |
| [ADR-0012](ADR-0012-role-vocabulary.md) | Role vocabulary | Accepted 2026-11-02 |
| [ADR-0013](ADR-0013-browser-session-transport.md) | Browser session transport | Accepted 2026-11-03 |
| [ADR-0014](ADR-0014-authentication-time-and-recent-sign-in.md) | Authentication time, factors and recent sign-in | Accepted 2026-11-03; amendment of 2026-11-27 (contact address verified by the sign-in proof, OD-ID-008-01 option A) Proposed |
| [ADR-0015](ADR-0015-staff-edge-access.md) | Staff web application edge access | Accepted 2026-11-08 |
| [ADR-0018](ADR-0018-money-representation.md) | Money representation | Accepted 2026-11-24 |
| [ADR-0019](ADR-0019-provider-call-idempotency.md) | Provider-call idempotency and unknown outcomes (OD-W6-24) | Accepted 2026-11-25 by the owner, with PC-5a option B (a person confirms); drafted by FIX-COM-006; amendment of 2026-12-24 (repeating a call within 24 hours): parts A and B accepted for test money; A and B built (see the ADR for who decided what) |
| [ADR-0020](ADR-0020-email-provider.md) | Transactional email provider: Resend (OD-W7-15) | Accepted 2026-11-28 (the owner merged #488) |
| [ADR-0021](ADR-0021-stripe-connect-payments-adapter.md) | Payments and payouts through Stripe Connect behind the payments port (OD-W6-17) | Accepted 2026-12-01 by the owner (decision card: direct charges with an application fee); drafted by FIX-COM-006 Part 2; amendment of 2026-12-24 (what a key and a list may be used for): accepted for test money; parts A and B of ADR-0019's amendment built (see the ADR for who decided what) |
| [ADR-0022](ADR-0022-staff-sessions-in-redis.md) | Staff sign-in sessions live in Redis, sealed (FIX-SEC-005 Part 3c) | Proposed 2026-12-03 (the owner chose Redis sessions with no extra spend; drafted by FIX-SEC-005 Part 3c) |
| [ADR-0023](ADR-0023-release-a-card-hold.md) | Releasing a card hold when a job is cancelled (G-COM-004-1) | Accepted 2026-12-24 for test money; not built |
| [ADR-0024](ADR-0024-business-settings-store.md) | A small store for business settings, with one setting: the support contact (FIX-MGMT-008 Part 2) | Proposed 2026-12-29 (recommended option taken under the part-owner's standing instruction) |

Numbering follows the Revised Roadmap's planned list (`docs/02-architecture/revised-roadmap.md`, section on ADRs): ADR-0001 to ADR-0009 stay reserved for its other planned records, and new records continue from ADR-0013. Each record carries exactly one `**Status:**` line (Proposed, Accepted, Rejected or Superseded), which the planning-document check and the progress tooling read; a Wave 1 requirement that depends on an ADR becomes eligible only once that ADR is Accepted on `main`.
