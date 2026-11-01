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
| D4 | Scope of a signed link | One object, one method, a bounded lifetime. An upload link is a `PUT` that also signs `content-type`, `content-length` and (amended in review) `if-none-match: *`, so R2 refuses another type or size and an overwrite; a read link is a `GET` that may set the download's `Content-Disposition`. A link is a bearer credential: it is returned as a `SecretValue`, which prints `[REDACTED]`, and must never be logged. Adopted |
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

## 2. Phase 2 implementation record (2026-10-31)

Implemented on `req/FIX-DATA-004-r2-objects` from `main` `2b70e42`, in the same pull request (#103) as the plan, in two implementation commits: the foundation, then the review fixes with this record. The section 1.2 decisions were adopted under the delegated-decision rule; D4 and D7 were amended in review (section 2.7). Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0, and on GitHub by the CI gate.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/storage/` (`package.json`, `tsconfig*.json`, `eslint.config.js`, `vitest.config.ts`, `README.md`) | D1: the new package `@fixora/platform-storage`, Node preset; runtime dependencies `@fixora/platform-adapters`, `@fixora/platform-config` and `@fixora/shared-types` only |
| `platform/storage/src/{index,config,keys,metadata,store,sigv4,r2,verify}.ts` | D2 to D8: the `storage` section and settings, `objectKey` and `ASSET_ID_PATTERN`, `ObjectMetadata` and `readObjectMetadata`, the `ObjectStore` port, Signature Version 4 query signing, `createR2ObjectStore`, `verifyUpload` |
| `platform/storage/src/testing.ts`, `storage.test.ts` | the in-memory store (`./testing`, lint-restricted to test files) and the package's tests |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| root `.env.example`, `apps/api/.env.example` | D8: the five `storage` variables, empty, with their meaning; composed by the first deployable requirement that stores an object |
| `scripts/validate-workspace.packages.test.mjs`, `platform/README.md`, `pnpm-lock.yaml` | the new package in the workspace list, its row in the platform table and the conventions; workspace links only, no external package |
| `docs/requirements/wave-0/FIX-DATA-004.md`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, this record | status DONE with the eleven boxes ticked; this requirement's own rows only (IN PROGRESS, awaiting merge); section 2 |

No migration, no table, no route, no event, no bucket, no external dependency.

### 2.3 Size

About 1,500 lines across 22 files, roughly half of them tests.

### 2.4 Tests

`@fixora/platform-storage` unit: 19.

- Signing: a plain read link, a read link with a disposition and an upload link equal, parameter for parameter, the links botocore 1.35.99 (AWS's own signer) produces for the same inputs, generated outside the repository as an independent oracle; the byte encoding of every character class.
- Keys: the owning domain's prefix and a UUID, and every refusal (empty, leading or trailing slash, empty, `.` or `..` segment, upper case, spaces, backslash, a filename or upper-case id, over 512 characters).
- Metadata: a complete record read into a frozen copy of exactly the contract; every out-of-contract field refused.
- Configuration: five required fields, two secrets, no defaults, the owner; redaction of the secrets; a malformed account or bucket, a lifetime outside 1 to 604800 seconds and an empty secret refused at startup.
- Links: an upload link is a `PUT` on the key signing `content-length`, `content-type`, `host` and `if-none-match`, for the configured lifetime; a read link is a `GET` with the disposition signed in; a shorter lifetime allowed, a longer one refused; invalid keys, types and sizes refused; a link prints `[REDACTED]` and never reaches JSON.
- Verification (AC-01) against a local R2 stand-in that re-derives each signature: a present object of the same size and type verified, with its entity tag; a missing object, another size or another type never verified; a refusal, an outage, an unusable answer or an unreachable endpoint a `PROVIDER_*` failure naming no key or link; a cancelled caller sending no request; a response without a usable length invalid rather than a size mismatch; a stored type with parameters matching; an invalid configured lifetime refused at construction.
- The in-memory store: the sign, upload, verify flow without a bucket; an overwrite refused; only returned links recorded; the disposition checked.

### 2.5 Review

- `/code-review` (medium): ten findings, unverified, judged here; all applied. An upload link could overwrite an object after it was verified (the link now signs `if-none-match: *`, D4 amended); a response without `Content-Length` read as a zero-byte object (now `PROVIDER_INVALID_RESPONSE`); `inspect` ignored the caller's cancellation (a cancelled caller sends nothing, and an `AbortSignal` cancellation aborts the request); the default lifetime skipped the Signature Version 4 cap (the configured lifetime is validated at construction); the in-memory store recorded refused links, skipped the disposition check and allowed overwrites (aligned with the adapter); the request path had a second encoder (the signer's is reused); the UUID pattern was duplicated (shared); a stored type with parameters compared unequal (parameters ignored); `@fixora/platform-errors` was a runtime dependency used only by tests (moved).
- Adversarial review workflow (ultracode: four lenses, signing correctness, security, verification and failures, tests and governance; eleven findings, one refuter each): seven confirmed, four refuted; several the same defect. Confirmed: the overwrite after verification, the missing length (three lenses), the in-memory store's gaps (three), all fixed above; on its suggestion `verifyUpload` now also returns the provider's entity tag so the owning domain can record the version it verified (D7 amended). Refuted: the stand-in's signature check is not independent evidence on its own (the botocore references are); the internal 60-second `HEAD` link is an implementation detail, now documented; the missing completion record (this section); `inspect`'s time bound (addressed by honouring the caller's cancellation).
- The secret scanner refused AWS's documented example access key in the first test vector. The scanner has no allowlist and changing it is reserved to the owner, so the vector was replaced by botocore references signed with a non-AWS-format test key rather than by any change to the scanner.

### 2.6 Commands executed and results

| Command | Result |
| --- | --- |
| `vitest run` in `platform/storage` | passed; 19 tests |
| Root `pnpm lint` (with `pnpm secrets:scan`), `format:check`, `typecheck`, `test:architecture`, `test`, `build`, `bundles:check`, `contracts:validate`, `db:validate`, `events:validate`, `test:contract`, `test:integration --concurrency=1`; the CI workflow and planning-doc checkers; `pnpm progress-site:build` | all passed on the final tree |
| `node scripts/progress-metrics.mjs --check` | the branch-state findings only; they clear at the section 24 reconciliation |
| GitHub Actions `CI` on pull request #103 | the run on the final head is the merge precondition under the delegated-merge rule |

### 2.7 Lifecycle, open decisions and follow-ups

- Requirement record: DONE with 11 of 11 boxes ticked; founder-facing DONE arrives at merge, followed by the section 24 reconciliation.
- ADR: none created or needed; no section 31 trigger. Proposed ADR pull request #62 stays parked: this first concrete adapter imports no SDK.
- Decisions amended during review, within the delegated boundary: D4 (an upload link also signs `if-none-match: *`); D7 (`verifyUpload` returns the entity tag with `verified`).
- Raised with the owner, not blocking (section 1.6): a generic platform registry of objects instead of the owning domains' tables would need an ADR; the link lifetime per environment, each purpose's size and type limits, and retention, deletion and legal hold (FD-14) are not chosen; an S3 SDK, only if a later need such as multipart upload of large video arises.
- Follow-ups: FIX-DEP-005 provisions one private bucket per environment with a least-privilege token and runs the first upload, read and verification against real R2, confirming the `if-none-match` condition there; the first owning domain (Diagnosis & AI) creates `diagnosis.media_assets` with the metadata contract and composes the `storage` section; checksum binding (`x-amz-checksum-sha256`) when a purpose needs content integrity beyond size, type and the entity tag.
