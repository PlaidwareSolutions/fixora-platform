# Runbooks

Operational runbooks belong here as approved requirements create them. Each names its owner, its
implementation record and the steps that need the owner's approval.

| Runbook                                                        | Owner (requirement)     | Covers                                                                                                                        |
| -------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| [PostgreSQL restore](postgresql-restore.md)                    | recovery (FIX-DATA-006) | The restore paths for Development and Staging, the checks after any restore, the open deletion gap, and Redis (rebuilt, never restored) |
| [Restore drill](restore-drill.md)                              | recovery (FIX-DATA-006) | `scripts/recovery/restore-drill.mjs`: the standing approval, how to run it, its codes, the evidence record and the drill log   |
| [R2 accidental deletion and recovery](r2-deletion-and-recovery.md) | recovery (FIX-DATA-006) | Prevent, detect, recover for the private buckets; Production's options                                                       |
| [R2 upload failure](r2-upload-failure.md)                      | recovery (FIX-DATA-006) | `verifyUpload` outcomes, provider errors, 412, 403, CORS errors                                                               |

The remaining runbooks of IDS section 57 ("Redis unavailable" included) belong to FIX-PROD-006, and
the Production backup restore drill to FIX-PROD-001.
