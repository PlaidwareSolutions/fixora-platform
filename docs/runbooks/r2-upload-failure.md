# R2 upload failure

**Owner:** recovery (FIX-DATA-006), by hand-off from FIX-DEP-005 (OD-DEP-005-07).
**Record:** `docs/implementation/FIX-DATA-006-plan.md` (D9). **Code:** `@fixora/platform-storage`
(`platform/storage/README.md`), `scripts/cloudflare/r2.mjs`. **Last drilled:** never (FIX-PROD-004).
**Rehearsed:** locally and in CI with a stand-in for the bucket (drills 5 to 7 of
`docs/implementation/FIX-PROD-004-plan.md`).

An upload goes in three steps: the API authorises the caller and signs a short-lived upload link;
the client sends the file straight to R2 with that link and its headers; the server runs
`verifyUpload` before anything relies on the file. A failure at any step leaves the owning domain's
metadata row unverified (`verified_at` null); nothing downstream may treat the file as stored.

## Symptoms and what they mean

| Symptom                                                         | Meaning                                                                                                                                                                                         | Action                                                                                                                                                                   |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `verifyUpload` returns `missing`                                | The object is not in the bucket: the client never uploaded, or its upload failed.                                                                                                               | The client requests a new link and uploads again. Do not mark the row verified.                                                                                          |
| `verifyUpload` returns `mismatch` (with the differing fields)   | The stored object's size or type differs from the metadata.                                                                                                                                     | Keep the row unverified or reject it in the owning domain's vocabulary. The object cannot be replaced through the same key (see 412 below): issue a new key if retrying. |
| `PROVIDER_UNAVAILABLE` (provider `r2`)                          | R2 did not answer (network, timeout, 5xx).                                                                                                                                                      | Retry later; check the Cloudflare status page (R2). Never verified.                                                                                                      |
| `API_REQUEST_TIMEOUT` when an upload is confirmed | R2 took the question and did not answer before the request's time limit. | Retry later, as for `PROVIDER_UNAVAILABLE`. The request ends and keeps no database connection (#798). Never verified. |
| `PROVIDER_REJECTED` (provider `r2`)                             | R2 refused the signed `HEAD` (credentials, signature, permission).                                                                                                                              | Check the environment's `R2_*` settings and the token's bucket scope; run `node scripts/cloudflare/r2.mjs verify --environment <name>`. Never verified.                  |
| `PROVIDER_INVALID_RESPONSE` (provider `r2`)                     | R2 answered with something the adapter cannot read.                                                                                                                                             | Retry; if it persists, compare with `r2.mjs prove`. Never verified.                                                                                                      |
| The client's `PUT` gets **412 Precondition Failed**             | An object already exists at that key: the link carries `if-none-match: *`, so R2 refuses an overwrite (proven live by `r2.mjs prove`).                                                         | Expected for a second upload to one key. Verify the existing object, or issue a new key.                                                                                 |
| The client's `PUT` or `GET` gets **403** (`SignatureDoesNotMatch` and similar) | A tampered or re-encoded link, headers not sent exactly as signed (`content-type`, `content-length`, `if-none-match`), another content type, more bytes than signed, or an expired link. | The client sends the headers unchanged and the exact bytes; request a new link if it may have expired.                                                                   |
| The browser reports a **CORS error**                            | An expired (or otherwise refused) link answers 403 without CORS headers, so the browser shows a CORS error rather than the 403 (FIX-DEP-005). Or the page's origin is not one the bucket allows. | Treat an opaque failure as "request a new link". If the origin is wrong, `r2.mjs verify` reports `R2_CORS`; the origins come from the environment's bound web roles.     |
| `r2.mjs verify` reports `R2_CORS`                               | The bucket's CORS rule differs from the one derived from `deploy/cloudflare/<environment>.json`.                                                                                                | `r2.mjs plan`, then `apply`, under FIX-DEP-005's rules.                                                                                                                  |

## Checks

1. `node scripts/cloudflare/r2.mjs verify --environment <name>`: the bucket, its privacy, location and
   CORS rule (read-only; needs `CLOUDFLARE_R2_API_TOKEN`).
2. `node scripts/cloudflare/r2.mjs prove --environment <name>`: a full signed upload, verification,
   read and the negatives against the real bucket (writes a new `proof/` object; record the run).
3. Cloudflare's status page for R2 incidents.

No step here deletes an object, changes a lifecycle rule or widens a token. A deleted object cannot
be recovered: `docs/runbooks/r2-deletion-and-recovery.md`.
