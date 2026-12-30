# R2 upload failure

**Owner:** recovery (FIX-DATA-006), by hand-off from FIX-DEP-005 (OD-DEP-005-07).
**Record:** `docs/implementation/FIX-DATA-006-plan.md` (D9). **Code:** `@fixora/platform-storage`
(`platform/storage/README.md`), `scripts/cloudflare/r2.mjs`. **Applies to:** every environment; in
Production once FIX-DEP-003 exists and its storage is switched on. **Last drilled:** never (FIX-PROD-004).
**Rehearsed:** locally and in CI with a stand-in for the bucket (drills 5 to 7 of
`docs/implementation/FIX-PROD-004-plan.md`). **Escalation:** the platform on-call role; person not named
(FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

An upload goes in three steps: the API authorises the caller and signs a short-lived upload link;
the client sends the file straight to R2 with that link and its headers; the server runs
`verifyUpload` before anything relies on the file. A failure at any step leaves the owning domain's
metadata row unverified (`verified_at` null); nothing downstream may treat the file as stored.

## Symptom

A homeowner, a technician or a company cannot add a photo, a video or a document: the app says that it could
not be sent or checked, and offers to try again. Everything that needs no file keeps working.

## Detection

| Signal | Where |
| --- | --- |
| `api request` lines with `error_code` `PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED`, `PROVIDER_INVALID_RESPONSE` or `API_REQUEST_TIMEOUT` on the routes that confirm an upload | `fixora-api` logs. An upload that fails between the person's device and R2 leaves **no** line at Fixora |
| `r2.mjs verify` reports a finding | run by hand (below) |
| An R2 incident | Cloudflare's status page |
| Alert | **none yet**: OD-W11-22 names the error rate, not this signal |

## First five minutes

1. One person or everybody? One person: the table below, usually "request a new link". Everybody: go on.
2. Did it start with a change of ours (a release, a new address of an app, a changed key)? Then look at
   `R2_CORS` and `PROVIDER_REJECTED` in the table first.
3. Look at Cloudflare's status page for R2, and note the UTC start time.
4. Mark no file as received because somebody says that it was sent.

## Steps

1. **R2 is down or does not answer:** wait. No upload is lost silently: the file stays unconfirmed, and the
   person can send it again.
2. **The address of an app is not allowed (`R2_CORS`):** `r2.mjs plan`, then `apply`. On Production:
   **[owner]**.
3. **The key was withdrawn, is wrong or has ended:** **[owner]** sets a new one in the service's variables;
   never in the repository.
4. Every other answer: the table and the checks below.

### What each answer means

| Symptom                                                         | Meaning                                                                                                                                                                                         | Action                                                                                                                                                                   |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `verifyUpload` returns `missing`                                | The object is not in the bucket: the client never uploaded, or its upload failed.                                                                                                               | The client requests a new link and uploads again. Do not mark the row verified.                                                                                          |
| `verifyUpload` returns `mismatch` (with the differing fields)   | The stored object's size or type differs from the metadata.                                                                                                                                     | Keep the row unverified or reject it in the owning domain's vocabulary. The object cannot be replaced through the same key (see 412 below): issue a new key if retrying. |
| `PROVIDER_UNAVAILABLE` (provider `r2`)                          | R2 did not answer (network, timeout, 5xx).                                                                                                                                                      | Retry later; check the Cloudflare status page (R2). Never verified.                                                                                                      |
| `API_REQUEST_TIMEOUT` when an upload is confirmed | R2 took the question and did not answer before the request's time limit. | Retry later, as for `PROVIDER_UNAVAILABLE`. The request ends and keeps no database connection (#798). Never verified. |
| `PROVIDER_REJECTED` (provider `r2`)                             | R2 refused the signed `HEAD` (credentials, signature, permission).                                                                                                                              | Check the environment's `R2_*` settings and the token's bucket scope; run `node scripts/cloudflare/r2.mjs verify --environment <name>`. Never verified.                  |
| `PROVIDER_INVALID_RESPONSE` (provider `r2`)                     | R2 answered with something the adapter cannot read.                                                                                                                                             | Retry; if it persists, run `r2.mjs verify`, and on Development or Staging also `r2.mjs prove`. On Production `prove` is **[owner]** (Checks, 2). Never verified.                                                                                                      |
| The client's `PUT` gets **412 Precondition Failed**             | An object already exists at that key: the link carries `if-none-match: *`, so R2 refuses an overwrite (proven live by `r2.mjs prove`).                                                         | Expected for a second upload to one key. Verify the existing object, or issue a new key.                                                                                 |
| The client's `PUT` or `GET` gets **403** (`SignatureDoesNotMatch` and similar) | A tampered or re-encoded link, headers not sent exactly as signed (`content-type`, `content-length`, `if-none-match`), another content type, more bytes than signed, or an expired link. | The client sends the headers unchanged and the exact bytes; request a new link if it may have expired.                                                                   |
| The browser reports a **CORS error**                            | An expired (or otherwise refused) link answers 403 without CORS headers, so the browser shows a CORS error rather than the 403 (FIX-DEP-005). Or the page's origin is not one the bucket allows. | Treat an opaque failure as "request a new link". If the origin is wrong, `r2.mjs verify` reports `R2_CORS`; the origins come from the environment's bound web roles.     |
| `r2.mjs verify` reports `R2_CORS`                               | The bucket's CORS rule differs from the one derived from `deploy/cloudflare/<environment>.json`.                                                                                                | `r2.mjs plan`, then `apply`, under FIX-DEP-005's rules. On Production: **[owner]**.                                                                                                                  |

### Checks

1. `node scripts/cloudflare/r2.mjs verify --environment <name>`: the bucket, its privacy, location and
   CORS rule (read-only; needs `CLOUDFLARE_R2_API_TOKEN`).
2. On Development or Staging: `node scripts/cloudflare/r2.mjs prove --environment <name>`, a full signed
   upload, verification, read and the negatives against the real bucket. It uses the service's own key and
   writes a `proof/` object that is **kept**; record the run. On Production: **[owner]**, because that object
   stays among customers' files. Check 1 and the next real upload answer most questions without it.
3. Cloudflare's status page for R2 incidents.

No step here deletes an object, changes a lifecycle rule or widens a token. A deleted object cannot
be recovered: `docs/runbooks/r2-deletion-and-recovery.md`.

## Verification

- `r2.mjs verify` reports nothing for the environment.
- One new upload goes through from an app to "received", tried by a person on Staging. On Production the
  first good upload of a customer shows it.
- No new `PROVIDER_*` line appears on the upload routes.

## Customers

A person whose upload failed sees that in the app and can try again; nothing else is sent to them.
**[owner]** decides whether customers are told about a longer outage. No wording is fixed here.
