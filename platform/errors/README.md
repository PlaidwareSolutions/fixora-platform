# @fixora/platform-errors

Stable application errors and the standard API error envelope for every Fixora deployable.
Created by **FIX-PLAT-003**; the second package under `platform/`. Framework-neutral and
browser-safe: it defines and translates errors and wires nothing.

| Item         | Value                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/errors` (Repository & Workspace Specification section 2)                                                                                      |
| Entry point  | `@fixora/platform-errors`                                                                                                                               |
| Preset       | `@fixora/tsconfig/library.json`: no Node.js types, usable by servers, workers and web clients                                                           |
| Dependencies | `@fixora/shared-types` at runtime (the JSON types); tooling in `devDependencies` only                                                                   |
| Authority    | API & Contract Specification sections 6 and 7; Initial Deployment Specification sections 50 and 51; Client & Experience Architecture Standard section 8 |

## What it does

- **Declares** a stable application error with `defineError`: code, category, HTTP status,
  retryability, client-facing message and owning requirement, all explicit, validated and frozen.
- **Throws** it as `AppError`, the one error class every handler, worker and test recognises.
- **Translates** any thrown value into the status and body of an HTTP error response with
  `toErrorResponse`, exactly the envelope of API & Contract Specification section 6.
- **Normalises** anything that is not an `AppError` into the single built-in `INTERNAL_UNEXPECTED`
  without letting the original value reach a client.
- **Classifies** failures for workers through `toAppError(value).retryable`.
- **Reads** an error envelope on the client side with `isErrorEnvelope`.

It does not select an HTTP framework, log, generate request or correlation identifiers, read
configuration, or define any code other than `INTERNAL_UNEXPECTED`.

## Defining an error

A requirement declares its codes in its own package, next to the code that throws them (domains
under `src/domain/errors/`, Repository & Workspace Specification section 5):

```ts
import { defineError } from '@fixora/platform-errors';

export const SCOPE_VERSION_CONFLICT = defineError({
  code: 'SCOPE_VERSION_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The scope changed before this approval was processed.',
  owner: 'FIX-API-004',
});
```

- `code` is the stable identifier clients act on: uppercase letters and digits in
  underscore-separated segments, starting with a letter. It is never reused for another meaning.
- `category` is one of the twelve categories below and is **declared, never inferred from the code
  text** (FIX-PLAT-003 decision S-3). The authoritative examples name codes both with and without a
  category-like prefix (`PAYMENT_AUTHORIZATION_FAILED`, `SCOPE_VERSION_CONFLICT`,
  `CONSENT_REQUIRED`), so a consumer that needs the category reads the property; nothing parses
  the code.
- `status` is one of the error statuses of API & Contract Specification section 7. The body's code,
  not the status, is authoritative for client behaviour.
- `retryable` says whether the same operation may be retried unchanged. Fixed per code.
- `message` is presentation text, fixed for every occurrence of the code. Clients never parse it
  and there is no per-occurrence message: occurrence-specific data goes in `details`.
- `owner` is the requirement that introduced the code. It never reaches the wire.

A definition with any problem throws one `ErrorDefinitionError` listing every finding, at module
load, so a bad definition never reaches a running process.

## Throwing

```ts
throw new AppError(SCOPE_VERSION_CONFLICT, {
  details: { current_scope_version_id: currentVersionId },
  cause: staleVersionError,
});
```

`details`, `unknownFields` and `cause` are the only per-occurrence data. `unknownFields` lists the names
in `details.fields` that the caller made up; the log counts them and never repeats them. Any code that
puts a sent name in `details.fields` lists it there. `cause` stays on the standard `Error.cause`
for the server-side log and is never serialised; `JSON.stringify(error)` yields the public body
only.

### `details` is client-visible data

`details` travels to the client verbatim. Its `JsonObject` type fixes the shape (a JSON object,
never an `Error`, a function or a `Date`) and nothing more. Never put in it:

- secrets, credentials or tokens;
- RESTRICTED data (Data Architecture section 9);
- stack traces or `Error` objects;
- raw provider responses;
- internal diagnostic information.

The tests of this package prove the shape and that `cause` never leaks; what a caller chooses to
place in `details` is that caller's responsibility, reviewed with the code that throws.

## Translating on the server

```ts
import { toErrorResponse } from '@fixora/platform-errors';

const { status, body, error } = toErrorResponse(thrown, { request_id, correlation_id });
// status: 409                      -> the HTTP status to send
// body:   { error: {...}, meta: {...} } -> the JSON body, frozen
// error:  AppError                 -> with cause intact, for the structured log (FIX-PLAT-002)
```

- The identifiers come from the request context (FIX-API-001, FIX-PLAT-002). This package
  **never generates one**: a missing or blank identifier is a programming error in the caller and
  `toErrorResponse` throws a `TypeError` before building any envelope. For valid metadata it does
  not throw, whatever the thrown value is.
- Only `request_id` and `correlation_id` are copied from the metadata object; anything else on it
  never reaches the body.
- A value that is not an `AppError` (an `Error`, a string, `null`, anything) becomes the
  `INTERNAL_UNEXPECTED` envelope, identical for every such value; the value is kept on
  `error.cause` for the log.

The handler that applies this to a request, and the framework it runs in, belong to FIX-API-001.

## Classifying in workers

```ts
const failure = toAppError(caught);
failure.retryable; // the failure classification of Initial Deployment Specification section 18
failure.code; // what platform.job_failures.last_error_code will record (FIX-EVT-003)
```

## Reading on the client

```ts
import { isErrorEnvelope } from '@fixora/platform-errors';

if (isErrorEnvelope(json)) act(json.error.code, json.error.retryable);
```

`isErrorEnvelope` checks the shape of a parsed JSON body; it does not know which codes exist. The
envelope carries the code but not the category (section 6 defines no such field), so a browser
client that needs category semantics needs the definitions; how they reach clients is an open
finding recorded in the FIX-PLAT-003 implementation record, owned by specification governance
and FIX-API-002.

## The envelope

Exactly API & Contract Specification section 6; `details` is present only when the occurrence
carries some:

```json
{
  "error": {
    "code": "SCOPE_VERSION_CONFLICT",
    "message": "The scope changed before this approval was processed.",
    "retryable": false,
    "details": { "current_scope_version_id": "uuid" }
  },
  "meta": { "request_id": "uuid", "correlation_id": "uuid" }
}
```

## Categories and statuses

```text
AUTH  VALIDATION  POLICY  CONFLICT  NOT_FOUND  PAYMENT
PROVIDER  AI  MEDIA  QUEUE  INTEGRATION  INTERNAL

400 401 403 404 409 422 429 500 502 503
```

Both lists are closed (`ERROR_CATEGORIES`, `ERROR_STATUSES`) and change only through the API &
Contract Specification. The categories carry no status of their own: every definition declares
its status.

## Built-in definitions

| Code                  | Category   | Status | Retryable | Owner        | Meaning                                                                                   |
| --------------------- | ---------- | ------ | --------- | ------------ | ----------------------------------------------------------------------------------------- |
| `INTERNAL_UNEXPECTED` | `INTERNAL` | 500    | no        | FIX-PLAT-003 | Any thrown value that is not an `AppError`. The value stays on `cause`, never on the wire |

Nothing else is defined here. Route, parsing, authentication, policy, payment, provider, AI,
queue and rate-limit codes are defined by the requirements that own those behaviours.

## Composing a catalog

There is no global registry. A process bootstrap composes the definitions it knows once, and
duplicates are caught where the definitions meet, the way configuration sections are:

```ts
const catalog = createErrorCatalog([INTERNAL_UNEXPECTED, ...platformErrors, ...domainErrors]);
catalog.get('SCOPE_VERSION_CONFLICT'); // the definition, or undefined
```

Two distinct definitions with one code fail with `TAXONOMY_DUPLICATE_CODE`; the same definition
object listed twice is kept once; every entry is re-validated so a hand-built object cannot bypass
`defineError`.

## Failure codes

Programming errors at definition or composition time, never API errors:

| Code                          | Raised when                                                  | Raised by                           |
| ----------------------------- | ------------------------------------------------------------ | ----------------------------------- |
| `TAXONOMY_CODE_INVALID`       | the code has the wrong syntax, or the input is not an object | `defineError`, `createErrorCatalog` |
| `TAXONOMY_CATEGORY_UNKNOWN`   | the category is not one of the twelve                        | `defineError`, `createErrorCatalog` |
| `TAXONOMY_STATUS_UNSUPPORTED` | the status is not an error status of the API specification   | `defineError`, `createErrorCatalog` |
| `TAXONOMY_RETRYABLE_INVALID`  | `retryable` is not a boolean                                 | `defineError`, `createErrorCatalog` |
| `TAXONOMY_MESSAGE_EMPTY`      | the message is missing or blank                              | `defineError`, `createErrorCatalog` |
| `TAXONOMY_OWNER_MISSING`      | no owning requirement is named                               | `defineError`, `createErrorCatalog` |
| `TAXONOMY_DUPLICATE_CODE`     | two distinct definitions in one catalog carry the same code  | `createErrorCatalog`                |

A finding prints as `CODE [errorCode]: message (owner FIX-XXX-nnn)`.

## Boundaries

- Consumed only through its entry point; the workspace validator and the architecture suite
  enforce the package contract. It imports no domain (`ARCH_FOUNDATION_DOMAIN_IMPORT`) and depends
  on `@fixora/shared-types` only.
- No I/O, no console output, no process exit, no singleton; every result is frozen.
- HTTP wiring: FIX-API-001. Structured logging of the returned error: FIX-PLAT-002, whose
  `describeError` logs the public facts of the `AppError` and, by decision, never its `cause` or
  stack. OpenAPI transcription of the envelope: FIX-API-002. Job failure persistence:
  FIX-EVT-003. Error tracking vendor abstraction: FIX-OBS-002.
