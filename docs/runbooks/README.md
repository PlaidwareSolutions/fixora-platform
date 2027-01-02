# Runbooks

Operational runbooks belong here as approved requirements create them. Each names its owner, its
implementation record and the steps that need the owner's approval.

| Runbook                                                        | Owner (requirement)     | Covers                                                                                                                        |
| -------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| [PostgreSQL restore](postgresql-restore.md)                    | recovery (FIX-DATA-006) | The restore paths, the part for Production, the checks after any restore, the open deletion gap, and Redis (rebuilt, never restored) |
| [Restore drill](restore-drill.md)                              | recovery (FIX-DATA-006) | `scripts/recovery/restore-drill.mjs`: the standing approval, how to run it, its codes, the evidence record and the drill log   |
| [R2 accidental deletion and recovery](r2-deletion-and-recovery.md) | recovery (FIX-DATA-006) | Prevent, detect, recover for the private buckets; Production's options                                                       |
| [R2 upload failure](r2-upload-failure.md)                      | recovery (FIX-DATA-006) | `verifyUpload` outcomes, provider errors, 412, 403, CORS errors                                                               |
| [Diagnosis review](diagnosis-review.md)                        | diagnosis-ai (FIX-DIAG-005) | The interim reviewer fallback (OD-W2-05): the queue, routing a held case, the safety close, and the gap to specification section 25 item 11 |
| [Diagnosis slice](diagnosis-slice.md)                          | diagnosis-ai (FIX-VS-002) | The Wave 2 exit proof: where each proof runs, the Staging browser run, the controlled real-provider run, the smoke record and the beta entry checklist |
| [Staff second factor](staff-second-factor.md)                  | platform (FIX-SEC-004)  | The staff rules the server enforces (two factors, 8-hour session, recent sign-in), enrolment, a lost authenticator, the order of the parts and the owner's Part 2 steps |
| [Staff hosts behind Cloudflare Access](staff-edge-access.md) | platform (FIX-SEC-005 Part 3, ADR-0015) | The owner's steps after the staff hosts are bound in the repository, the bypass check of the origin, the smoke, the first sign-in, and what is still unproven |
| [Staff script](staff-script.md) | platform (FIX-VS-003) | `scripts/staff/staff-call.mjs`, the audited API client of OD-W2-05, OD-W3-11 and OD-W4-01: what it may call, handing it the session, the record, and the staff legs of the exit proofs |
| [Onboarding run on Staging](onboarding-staging-run.md) | platform (FIX-VS-003) | The run sheet of the FIX-VS-003 Part 2b joint session: who does what, each call in order, the evidence recorded |
| [Dispatch run on Staging](dispatch-staging-run.md) | marketplace-fulfillment (FIX-VS-004) | The run sheet of the FIX-VS-004 Part 2 joint session: fixture policy versions, booking, staff-driven matching, accept, schedule, en route and arrived, the forced-failure run and the evidence; run on 2026-11-26 |
| [Homeowner screen-reader check](homeowner-screen-reader-check.md) | homeowner application (FIX-HO-020) | Not run: the VoiceOver and TalkBack check on real phones, screen by screen, and its record (G-HO-020-1) |
| [Staff screen-reader and keyboard check](staff-screen-reader-check.md) | Operations and Management applications (FIX-OPSW-015, FIX-MGMT-015) | Not run: the VoiceOver and keyboard check of both staff applications on a Mac, in parts of 20 to 30 minutes, and its record |
| [No technician is available](no-technician-available.md) | Operations application (FIX-OPSW-006) | What staff do when nobody can take a request; the lead, the waiting times and the words to the homeowner are placeholders |
| [Service execution run on Staging](service-execution-staging-run.md) | service-execution (FIX-VS-005, FIX-VS-006) | DRAFT, not run: what is needed before the session, and the run sheet of the Part 2b joint session: findings, scope, two changes, the forced failure, completion, and the two steps no screen offers |
| [Partner run on Staging](partner-staging-run.md) | ecosystem (FIX-VS-012) | Not run: the two-session run sheet of the Staging partner outage beside a homeowner's visit, the switch the owner sets and clears, and an empty run record |
| [Exceptions run on Staging](vs-009-staging-run.md) | operations (FIX-VS-009) | Not run: the run sheet of the Wave 8 exit proof on the Operations screens, its open preconditions and an empty run record |
| [Notification run on Staging](vs-010-staging-run.md) | engagement (FIX-VS-010) | Not run: the run sheet of the Wave 7 exit proof: a notice after a technician acts, a preference switched off, one notice made to fail on purpose and closed by a person, and an empty run record |
| [Campaign run on Staging](vs-011-staging-run.md) | growth (FIX-VS-011) | Not run: the run sheet of the Wave 9 exit proof with the worker's fixture composition, its open owner approvals and an empty run record |
| [TEST lists for incidents, complaints and claims](risk-test-lists.md) | trust-risk (FIX-RISK-009, founder round 25) | DRAFT: the proposed `TEST_` lists of the three Trust & Risk policies, the owner's create, approve and activate commands for Development and Staging, retirement, and what keeps them out of Production |
| [Working lists for complaints and incidents](risk-working-lists.md) | trust-risk (owner decision 2026-12-02) | DRAFT: the complaint category and incident reason lists the owner approved for Development and Staging, the create, approve and activate commands, and why Production waits for counsel |
| [Withdrawing a claim opened in error](claim-withdrawal.md) | trust-risk (FIX-RISK-009 withdrawal, founder rounds 25 and 31) | The deploy order of the two parts (Part B never before Part A's worker), who may withdraw a claim and when, what it records and publishes, and the staff command |
| [A dispute item on a payment](payment-dispute-item.md) | commerce (FIX-COM-005, G-COM-005-2) | What each dispute item means, and what to check at the provider before closing one: closing can let the payout go |
| [Redelivering one event to one consumer, and starting a parked event again](event-redelivery.md) | platform (G-PLAT-EVT-REDELIVER-1, G-PROD-006-2) | `restartParkedEvent` for an event that never reached the queue; `requestEventRedelivery` and `getEventRedelivery`: when to use it, the event id and consumer from the failure record, the refusals and outcomes, and the events past the marker window that no command redelivers |
| [Resending a payment webhook from Stripe](payment-webhook-resend.md) | platform with commerce (G-COM-006-2) | Which Stripe resend may be used (the Dashboard's, not the command line's), why, and what a very old resend does |
| [Card holds of ended jobs](card-hold-release.md) | platform with commerce (G-COM-004-1) | The order in which the release goes live, how to see that the check has finished once, and what to do with each item |
| [The worker's fixture composition](worker-fixture-composition.md) | platform (FIX-PLAT-011) | The run sheet for made-up inputs of a campaign on Staging; the worker refuses to start with them in Production |
| [Changing a key or a secret](key-rotation.md) | platform (TM-I-10) | Not tried: every kind of key that the code and the deployment files use, who holds it, the order without an outage, the check, the way back, and what is not known |
| [Account erasure](account-erasure.md) | identity (FIX-ID-006 Part B, ADR-0017) | Built and switched off: what happens in order, the veto, and the owner's steps to switch it on |
| [Diagnosis media deletion](diagnosis-media-deletion.md) | diagnosis-ai (FIX-DIAG-008, ADR-0017) | Built and switched off: retention marks, the veto, deletion, and the owner's steps to switch it on |
| [Home waitlist deletion](home-waitlist-deletion.md) | home-intelligence (FIX-HOME-007, ADR-0017) | Built and switched off: deletion of waitlist entries, the veto, and the owner's steps to switch it on |

## Incident runbooks (IDS section 57, FIX-PROD-006)

Every incident runbook follows one template (OD-W11-19 A): symptom, detection, first five minutes,
steps with **[owner]** markers, verification, customers, and a header with the escalation role, the
person ("not named" until FD-15 names one, OD-W11-09) and the date last drilled (the drills are
FIX-PROD-004's). None tells anyone to edit a table by hand. Where a detection signal or tool is
missing, the runbook names the gap (G-PROD-006-1 to 4, `docs/execution/wave-11/founder-decisions-needed.md`).

| IDS section 57 runbook | Where | Owner (escalation role) |
| --- | --- | --- |
| PostgreSQL restore | [postgresql-restore.md](postgresql-restore.md), with its Production part; the Production restore drill is FIX-PROD-001's | recovery (platform on-call) |
| PostgreSQL unavailable | [postgresql-unavailable.md](postgresql-unavailable.md) | platform (platform on-call) |
| Redis unavailable | [redis-unavailable.md](redis-unavailable.md) | platform (platform on-call) |
| Worker queue backlog | [worker-queue-backlog.md](worker-queue-backlog.md) | platform (platform on-call) |
| R2 upload failure | [r2-upload-failure.md](r2-upload-failure.md) | recovery (platform on-call) |
| AI provider outage | [ai-provider-outage.md](ai-provider-outage.md) | diagnosis-ai with platform (diagnosis on-call) |
| Payment provider outage | [payment-provider-outage.md](payment-provider-outage.md); no environment has a payment provider yet | commerce with platform (commerce on-call) |
| Messaging provider outage | [messaging-provider-outage.md](messaging-provider-outage.md) | engagement with platform (engagement on-call) |
| Authentication provider outage | [authentication-provider-outage.md](authentication-provider-outage.md) | customer-identity with platform (platform on-call) |
| Cloudflare issue | [cloudflare-issue.md](cloudflare-issue.md) | platform (platform on-call) |
| Railway service outage | [railway-service-outage.md](railway-service-outage.md) | platform (platform on-call) |
| Bad deployment rollback | [bad-deployment-rollback.md](bad-deployment-rollback.md); the full procedures are in `deploy/railway/README.md` | platform (platform on-call) |

`scripts/runbooks.test.mjs` (in `pnpm workspace:test`) holds these twelve to the template and this list, and
every runbook to the rule against changes in the tables and against contact data.
