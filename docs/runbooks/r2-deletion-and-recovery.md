# R2 accidental deletion and recovery

**Owner:** recovery (FIX-DATA-006), by hand-off from FIX-DEP-005 (OD-DEP-005-07).
**Record:** `docs/implementation/FIX-DATA-006-plan.md` (D9). **Buckets:** `fixora-development-private`
and `fixora-staging-private` (`deploy/cloudflare/r2/<environment>.json`).

R2 holds Fixora's private files (photos, videos, documents). This runbook states, as it is today,
how a deletion is prevented, detected and recovered, and what Production will need.

## Position

| Stage       | Today                                                                                                                                                                                                                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Prevent** | The storage adapter has no delete operation; upload links carry `if-none-match: *`, so a stored object cannot be overwritten through one; each runtime token is limited to its own bucket (FIX-DEP-005 D5, D10); `scripts/cloudflare/r2.mjs apply` never deletes and writes no lifecycle rule (D7). A bucket-scoped token can still delete: it is overwrite-protected, not delete-protected. |
| **Detect**  | Nothing live. The documented options are R2 event notifications to a queue (object-deleted events) and R2 data access logs.                                                                                                                                                                                                                                      |
| **Recover** | **Impossible today.** R2's S3 API does not implement object versioning (`PutBucketVersioning`) or S3 object lock, and no replica exists. R2 bucket locks exist but need a retention value. Source: Cloudflare's R2 S3 API compatibility and bucket-lock documentation, read 2026-11-01; documented, not probed. A deleted object is lost.                    |

## Development and Staging

**A deleted file in Development or Staging is accepted as lost** (owner answer to OD-DATA-006-04,
2026-11-01). The buckets hold only the `proof/` objects that `r2.mjs prove` writes; FIX-DEP-005 D13
keeps them until their bucket is retired, and the record of that evidence is FIX-DEP-005 section 2
in git. If one is deleted:

1. Record the loss (which bucket, which key, when, by whom if known) in the environment's
   implementation record.
2. If the evidence must be shown live again, run `node scripts/cloudflare/r2.mjs prove --environment
<name>` and record the new run as a new entry. It writes new objects; it does not restore the
   cited ones.
3. Nothing else: no lifecycle, lock, bucket, queue or notification is created for these buckets.

## Production: decided later, with the retention values

No real user file may be stored before Production's protection is chosen (OD-DATA-006-04). Every
option needs a retention value, which is the owner's, and none is chosen here:

| Option                                                  | What it gives                         | What it needs from the owner                                                                                                                                         |
| ------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A second (backup) bucket with a copy job                | Recovery of a deleted object          | Spend; a keep-for period for the copies that matches FD-14 (a copy outliving a required deletion breaks it).                                                          |
| R2 bucket locks on prefixes                             | Deletion blocked for a minimum period | A minimum keep-for period, which also blocks the deletions FD-14 requires; an indefinite lock is a legal hold, which belongs to FD-14 F-6.                              |
| Deletion alerts (event notifications, Queues, a Worker) | Detection, not recovery               | A new queue technology and a new service: **needs an ADR**.                                                                                                          |

## Related

- Upload failures: `docs/runbooks/r2-upload-failure.md`.
- Retention, deletion and legal hold of stored files: FD-14 (F-4, F-6), applied by the owning
  domains when they store files.
- Deleted personal data surviving in backups: OD-DATA-006-05 (`docs/runbooks/postgresql-restore.md`).
