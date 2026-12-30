# @fixora/platform-storage

The private object storage foundation of **FIX-DATA-004**. Photos, videos and documents live in Cloudflare R2, private by default. A client gets a short-lived, scoped link only after the API has authorised it, uploads straight to R2, and the server verifies the upload before anything relies on it. The implementation record is `docs/implementation/FIX-DATA-004-plan.md`.

Server-only. It imports no SDK, creates no table, route, event or bucket, and chooses no limit.

## The rules it implements

- Objects are private; a link is scoped to one object and one method and lives a bounded time (Constitution section 16).
- Metadata and authorisation stay in PostgreSQL with the owning domain; the object key is never authorisation (Data Architecture sections 17 and 18).
- An issued upload link is not an upload, and an upload is not verified until the server has checked it (Constitution section 23).

## What it provides

- **`ObjectStore`**, the port (FIX-PLAT-008 conventions): `signUpload`, `signRead`, `inspect`, and the `bucket` it signs for.
  - An upload link is a `PUT` that also signs `content-type`, `content-length` and `if-none-match: *`, so R2 refuses another type or size and refuses to overwrite an object already stored: a verified object cannot be replaced through the same link. The client must send `headers` unchanged.
  - A read link is a `GET`, `inline` or `attachment`.
  - Each link lives the configured lifetime, or less if the caller asks; never more.
  - A link is a bearer credential. It is a `SecretValue` that prints `[REDACTED]`; reveal it only into the response that hands it to the client, and never log it.
- **`ListableObjectStore`**: a store that also answers which keys are under a prefix (`list`, one page of at most 1,000). For a clean-up that must find what another version of the program wrote. An answer it cannot read is a failure, never "nothing there". The R2 adapter is one; its list was tested against scripted answers, not against R2.
- **`verifyUpload(store, { key, contentType, sizeBytes }, context)`**: a signed `HEAD` (an internal link of at most 60 seconds, used at once and never handed out), compared with the metadata. `verified` only when the object is present with the same size and type, with the provider's `etag` for the domain to record; otherwise `missing`, or `mismatch` with the differing fields. A provider that cannot answer raises `PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED` or `PROVIDER_INVALID_RESPONSE`, provider `r2`: never verified.
- **`objectKey(prefix, assetId)`**: the owning domain's prefix (Data Architecture section 16, for example `work-orders/<id>/before`) and a lower-case UUID, segment by segment validated; no filename, no `.` or `..`, at most 512 characters.
- **`ObjectMetadata`** and `readObjectMetadata`: the Data Architecture section 17 record, as the owning domain stores it in its own schema. `verified_at` stays null until `verifyUpload` has confirmed the object. `classification` is one of `PUBLIC`, `INTERNAL`, `CONFIDENTIAL`, `RESTRICTED`; `retention_policy`, `deletion_status` and `processing_status` are the owning domain's vocabulary.
- **`createR2ObjectStore({ settings })`**: the R2 adapter. AWS Signature Version 4 query signing on `node:crypto`, matching botocore, AWS's own signer, on reference links, path-style on `https://<account>.r2.cloudflarestorage.com/<bucket>/<key>`, region `auto`.
- **`storageSection`** and `storageSettingsFrom`: the `storage` configuration category.

  | Variable                         | Secret | Meaning                                                                  |
  | -------------------------------- | ------ | ------------------------------------------------------------------------ |
  | `R2_ACCOUNT_ID`                  | no     | the Cloudflare account (32 hexadecimal characters)                       |
  | `R2_BUCKET`                      | no     | this environment's private bucket; never shared with another environment |
  | `R2_ACCESS_KEY`                  | yes    | access key id of an R2 token limited to this bucket                      |
  | `R2_SECRET_KEY`                  | yes    | its secret access key                                                    |
  | `STORAGE_SIGNED_URL_TTL_SECONDS` | no     | the longest a link lives, 1 to 604800 seconds                            |

  All required, no defaults: each environment states its own values. The first deployable requirement that stores an object composes the section.

- **`@fixora/platform-storage/testing`** (test files only, enforced by lint): `createMemoryObjectStore()`, with `put` standing in for a client's upload.

## How an owning domain uses it

1. Authorise the caller, insert its metadata row (`verified_at` null) and sign an upload link for `objectKey(prefix, assetId)` with the purpose's type and exact size, in its own transaction and schema.
2. The client uploads with the link and the headers, then confirms.
3. Run `verifyUpload`; on `verified`, set `verified_at` and publish the domain's own event (for diagnostic media, `MEDIA_UPLOADED` of Diagnosis & AI) in one transaction; otherwise keep or reject the row in the domain's own vocabulary.
4. For a read, authorise on the row, then `signRead`.

## Boundaries

- No bucket is created here; provisioning one private bucket per environment, with a least-privilege token, is FIX-DEP-005's: `deploy/cloudflare/r2/<environment>.json` and `scripts/cloudflare/r2.mjs` (see `deploy/cloudflare/README.md`), whose `prove` runs this package's signer against the real bucket.
- No limit is chosen: the link lifetime is each environment's, the size and types are each purpose's, retention, deletion and legal hold are FD-14's.
- No SDK: multipart upload of large video, if a purpose needs it, would add one, which is an owner decision.
