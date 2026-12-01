# Runbooks

Operational runbooks belong here as approved requirements create them. Each names its owner, its
implementation record and the steps that need the owner's approval.

| Runbook                                                        | Owner (requirement)     | Covers                                                                                                                        |
| -------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| [PostgreSQL restore](postgresql-restore.md)                    | recovery (FIX-DATA-006) | The restore paths for Development and Staging, the checks after any restore, the open deletion gap, and Redis (rebuilt, never restored) |
| [Restore drill](restore-drill.md)                              | recovery (FIX-DATA-006) | `scripts/recovery/restore-drill.mjs`: the standing approval, how to run it, its codes, the evidence record and the drill log   |
| [R2 accidental deletion and recovery](r2-deletion-and-recovery.md) | recovery (FIX-DATA-006) | Prevent, detect, recover for the private buckets; Production's options                                                       |
| [R2 upload failure](r2-upload-failure.md)                      | recovery (FIX-DATA-006) | `verifyUpload` outcomes, provider errors, 412, 403, CORS errors                                                               |
| [Diagnosis review](diagnosis-review.md)                        | diagnosis-ai (FIX-DIAG-005) | The interim reviewer fallback (OD-W2-05): the queue, routing a held case, the safety close, and the gap to specification section 25 item 11 |
| [Diagnosis slice](diagnosis-slice.md)                          | diagnosis-ai (FIX-VS-002) | The Wave 2 exit proof: where each proof runs, the Staging browser run, the controlled real-provider run, the smoke record and the beta entry checklist |
| [Staff second factor](staff-second-factor.md)                  | platform (FIX-SEC-004)  | The staff rules the server enforces (two factors, 8-hour session, recent sign-in), enrolment, a lost authenticator, the order of the parts and the owner's Part 2 steps |
| [Staff script](staff-script.md) | platform (FIX-VS-003) | `scripts/staff/staff-call.mjs`, the audited API client of OD-W2-05, OD-W3-11 and OD-W4-01: what it may call, handing it the session, the record, and the staff legs of the exit proofs |
| [Onboarding run on Staging](onboarding-staging-run.md) | platform (FIX-VS-003) | The run sheet of the FIX-VS-003 Part 2b joint session: who does what, each call in order, the evidence recorded |
| [Dispatch run on Staging](dispatch-staging-run.md) | marketplace-fulfillment (FIX-VS-004) | The run sheet of the FIX-VS-004 Part 2 joint session: fixture policy versions, booking, staff-driven matching, accept, schedule, en route and arrived, the forced-failure run, the evidence, and the readiness items that block it today |
| [TEST lists for incidents, complaints and claims](risk-test-lists.md) | trust-risk (FIX-RISK-009, founder round 25) | DRAFT: the proposed `TEST_` lists of the three Trust & Risk policies, the owner's create, approve and activate commands for Development and Staging, retirement, and what keeps them out of Production |
| [Withdrawing a claim opened in error](claim-withdrawal.md) | trust-risk (FIX-RISK-009 withdrawal, founder rounds 25 and 31) | The deploy order of the two parts (Part B never before Part A's worker), who may withdraw a claim and when, what it records and publishes, and the staff command |
| [Redelivering one event to one consumer](event-redelivery.md) | platform (G-PLAT-EVT-REDELIVER-1) | `requestEventRedelivery` and `getEventRedelivery`: when to use it, the event id and consumer from the failure record, the refusals and outcomes, and the events past the marker window that no command redelivers |

The remaining runbooks of IDS section 57 ("Redis unavailable" included) belong to FIX-PROD-006, and
the Production backup restore drill to FIX-PROD-001.
