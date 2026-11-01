# FIX-DATA-004 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-DATA-004.md` (R2 private object metadata and signed access; Wave 0, sequence 30 of 41, P0; owner `storage`; dependencies FIX-PLAT-001 and FIX-PLAT-008, both DONE).
**Branch and PR:** `req/FIX-DATA-004-r2-objects`, from `main` `2b70e42` (after the FIX-API-006 reconciliation, pull request #102).
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3). The recommended option of every decision in section 1.2 lies inside the delegated boundary and is adopted by the engineering lead; implementation follows at once on this branch. The owner may object or redirect on this pull request at any time. Section 1.6 lists what is raised with the owner; none of it blocks the work.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

Photos, videos and documents (diagnostic media, equipment photos, work-order evidence, credentials, claims evidence) live in Cloudflare R2, private by default. The rules are fixed at the top of the authority order: "Sensitive media and documents MUST be private by default"; "Signed URLs MUST be scoped and time limited" (Constitution section 16); "Object storage does not replace transactional ownership of object metadata and authorization" (section 3); "signed upload URL issued != upload completed" (section 23); "PostgreSQL stores metadata and object keys, not large binaries"; "Retention/deletion status MUST be represented in metadata"; "Sensitive media MUST NOT be placed in application logs" (Day-4 section 13). The flow is the API authorising, a metadata row, a short-lived signed upload straight to R2, a confirmation the server verifies, then the owning domain's event (Data Architecture section 18; API & Contract Specification section 19; Initial Deployment Specification sections 21 and 22).

No source fixes a signed-link lifetime, a size limit, the allowed content types, a retention period, the bucket names or a vendor library. A ready-made S3 client would be a new external dependency, which needs the owner (as `yaml` did in FIX-API-002); R2's signed links are AWS Signature Version 4, which needs only SHA-256 and HMAC-SHA256 from `node:crypto`.

One conflict between sources is resolved by the authority order of `CLAUDE.md`. The Day-4 source of truth (authority 3) gives `MediaAssetMetadata` to the Diagnosis & AI domain, and the Initial Deployment Specification (5) lists `diagnosis.media_assets`; the Data Architecture (8) describes a metadata record with `owner_domain`, and the requirement (11) says a platform record belongs to the platform capability. A generic platform registry of every object would move that ownership and need an ADR. This requirement therefore keeps metadata where the higher sources put it: the platform defines the metadata contract and its lifecycle, the signing and the verification; each owning domain stores its metadata rows in its own schema and transaction when its requirement arrives (decision D2).

Sources read: Constitution sections 3, 6, 10, 14, 16, 23, 31 and 33; Day-4 sections 13, 18 and the source of truth; the Initial Deployment Specification sections 13, 20 to 23, 29, 30, 33 and 52; the API & Contract Specification sections 19 and 28; the Data Architecture sections 9 and 16 to 21; the Railway and Cloudflare Deployment Manifest section 12; the Diagnosis & AI domain specification and manifest; the canonical event registry; FIX-DEP-005; the FIX-PLAT-001, FIX-PLAT-008, FIX-SEC-001 and FIX-API-002 records; `platform/adapters`, `platform/config`, `platform/database`; proposed ADR pull request #62 and the handover assessment's recommendation on it.

### 1.2 Decisions

| ID | Decision | Option |
| --- | --- | --- |
| D1 | Placement | A new package `platform/storage` (`@fixora/platform-storage`, Node preset; the canonical tree's `platform/storage/`), server-only: the `ObjectStore` port, the object metadata contract, the key builder, verification, the R2 adapter and its configuration section, and a `./testing` in-memory store. No migration, no table, no event, no route, no queue, no deployable. Adopted |
| D2 | Metadata ownership | The package defines `ObjectMetadata` (the Data Architecture section 17 columns: `asset_id`, `owner_domain`, `owner_entity_type`, `owner_entity_id`, `bucket`, `object_key`, `content_type`, `size_bytes`, `checksum`, `classification`, `retention_policy`, `deletion_status`, `uploaded_by`, `uploaded_at`, `verified_at`, `processing_status`), and the readers that validate it; the upload lifecycle is `verified_at`, null until `verifyUpload` confirms the object, and the domain's own `processing_status` records a rejection. The rows live in the owning domain's schema, written in its transaction, starting with `diagnosis.media_assets` when Diagnosis & AI arrives. The identifier is `asset_id` (Data Architecture and API specification) rather than `media_asset_id`. Adopted |
| D3 | Signing without an SDK | AWS Signature Version 4 query signing on `node:crypto`, proven against reference signatures from botocore, AWS's own signer: path-style URLs on `https://<account>.r2.cloudflarestorage.com/<bucket>/<key>`, region `auto`, service `s3`, `UNSIGNED-PAYLOAD`. No new external dependency; the adapter imports nothing but Node built-ins and workspace packages. Adopted |
| D4 | Scope of a signed link | One object, one method, a bounded lifetime. An upload link is a `PUT` that also signs `content-type` and `content-length`, so R2 refuses another type or size; a read link is a `GET` that may set the download's `Content-Disposition`. A link is a bearer credential: it is returned as a `SecretValue`, which prints `[REDACTED]`, and must never be logged. Adopted |
| D5 | Lifetime and limits | `STORAGE_SIGNED_URL_TTL_SECONDS`, required with no default, each environment states it (1 to 604800, Signature Version 4's own cap). A caller may ask for less, never more. Content type and size are the owning domain's per purpose and are passed with each upload request; the package requires them and binds them, and chooses none. Adopted |
| D6 | Keys | `objectKey(prefix, assetId)`: the owning domain's prefix (Data Architecture section 16, for example `work-orders/<id>/before`), validated segment by segment (lower-case letters, digits, `-`, `_`, `.`; no empty, `.` or `..` segment; no leading or trailing slash), and a UUID asset id, so a key never carries a filename or a client-chosen path. The key is not authorisation (Initial Deployment Specification section 21): access is decided by the owning domain's metadata before any link is signed. Adopted |
| D7 | Server verification (AC-01) | `verifyUpload(store, expected, context)` inspects the stored object with a signed `HEAD` and compares it with the metadata: `verified` (present, same size, same content type), `missing`, or `mismatch` with the differing fields. An unreachable or failing provider is a `PROVIDER_*` failure (FIX-PLAT-008), never `verified` (Constitution section 23). The owning domain then marks its row and publishes its own event (`MEDIA_UPLOADED` is Diagnosis & AI's). Adopted |
| D8 | Configuration | The `storage` section of the package: `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY` (secret), `R2_SECRET_KEY` (secret), `STORAGE_SIGNED_URL_TTL_SECONDS`, all required, no defaults, the names of the Initial Deployment Specification section 29. One bucket per environment, so no production object shares a namespace with another environment (Manifest section 12); provisioning it is FIX-DEP-005's. Listed in the root and API templates, empty; composed by the first deployable requirement that stores an object. Adopted |
| D9 | Proposed ADR pull request #62 | Stays parked and is not a prerequisite. This first concrete adapter imports no SDK, so there is nothing for a file-level SDK registry to register; the existing architecture rules already keep third-party imports out of domains and applications. Its acceptance remains the owner's decision. Adopted |
| D10 | Tests | Unit: reference signatures from botocore (AWS's own signer) for a plain read, a read with a disposition and an upload; upload and read links (method, signed headers, lifetime cap, encoding of every key character); keys and their refusals; the metadata readers; the configuration section; verification against a local HTTP server standing in for R2 (present, missing, wrong size, wrong type, provider refusal, unavailable, a signature the stand-in recomputes); the in-memory store; a link never appearing in a log or an error. No real bucket exists yet, so the proof against R2 itself runs with FIX-DEP-005's provisioning. Adopted |

Boundary check: no vendor beyond the Cloudflare R2 the architecture already fixes, no new external dependency, no founder, legal or commercial threshold, no section 31 trigger (no new deployable, database, queue technology, domain ownership or cross-domain write), no change to sequence, infrastructure or spend, no security control relaxed.

### 1.3 Scope

Created: `platform/storage` (package files, `src/{index,config,keys,metadata,sigv4,store,r2,verify}.ts`, `src/testing.ts`, tests, README). Modified: the root `.env.example` and `apps/api/.env.example` (the `storage` variables, empty); the workspace package lists (`scripts/validate-workspace.packages.test.mjs`, `platform/README.md`); the requirement record, the progress report (own rows), this record.

### 1.4 Design

```text
owning domain (e.g. diagnosis), in its route handler:
  authorize -> insert metadata row (pending)                        its schema, its transaction
  -> store.signUpload({ key: objectKey(prefix, assetId), contentType, contentLength })
       -> { url: SecretValue, method: 'PUT', headers, expiresAt }    returned to the client
client -> PUT url (R2 checks signature, type, length, expiry)
client -> confirm
  -> verifyUpload(store, { key, contentType, sizeBytes })  -> signed HEAD
       verified | missing | mismatch                      | PROVIDER_* failure (never verified)
  -> row verified (or rejected) + the domain's own event, one transaction
read: authorize on the row -> store.signRead({ key }) -> short-lived GET link
```

### 1.5 Size and risks

Target about 1,500 lines, roughly half tests. Risks: a hand-written signer must match R2 exactly, which botocore's reference signatures and the stand-in server cover but only a real bucket fully proves (FIX-DEP-005); a leaked link grants access until it expires, which D4's redaction and D5's bounded lifetime limit.

### 1.6 Raised with the owner (not blocking)

- **Metadata ownership.** This plan follows the Day-4 ownership (each domain's own table). A single platform registry of every object, which the Data Architecture's `owner_domain` column suggests, would need an ADR.
- **Values per environment.** The signed-link lifetime, each purpose's size and type limits, and retention, deletion and legal hold (FD-14) are not chosen here.
- **An S3 SDK.** Not needed now; if a later need (multipart uploads of large video) calls for one, adding it is an owner decision.

## 2. Phase 2 implementation record

Appended after the implementation is verified.
