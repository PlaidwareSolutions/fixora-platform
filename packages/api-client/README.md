# @fixora/api-client

The typed API client of the Fixora web clients, generated from `contracts/api/openapi.yaml`
(FIX-HO-001, decisions D1 and D2). Browser-safe: no Node.js built-in, no environment read, no
logging.

## Generated code

`src/generated/types.ts` (one type per component schema, and `OperationTypes`: the path
parameters, request body and success `data` of every operation) and `src/generated/operations.ts`
(`OPERATIONS`: method, path template, path parameters, security, idempotency, versioning, success
statuses) are written by `pnpm contracts:generate` and checked by `pnpm contracts:validate`
(`OAS_GENERATED_STALE` when they differ). The generator is the in-house renderer
`@fixora/platform-api-contract`'s `client.ts`, chosen by FIX-HO-001 under the owner's decision of
2026-10-31: no new dependency, one parser of the contract, and a closed schema vocabulary (an
unsupported keyword fails `contracts:validate` with `OAS_SHAPE` rather than producing a guessed
type). Never edit the generated files and never hand-write a path, type or DTO.

## Frozen interface (FIX-HO-001 section 1.9; FIX-HO-002 and FIX-HO-003 build on it)

| Export                                             | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createApiClient({ baseUrl, client, credential })` | `call(operationId, { params, body, idempotencyKey, correlationId, signal })`, typed by the generated table. Sends a fresh `x-request-id`, the action's `x-correlation-id`, `x-fixora-client`, `-client-version`, `-build-id`, `Authorization: Bearer` from `credential()` and the `Idempotency-Key` an idempotent operation requires. Returns `{ ok: true, data, status, replayed }` or `{ ok: false, failure }`; never throws on an HTTP or network failure. One 15 s deadline (`timeoutMs`) and `signal` cover the whole request, headers and body: a stalled body is `timeout` and one that breaks off is `network`, like missing headers, and neither says whether a write was made. `malformed` is a whole answer that cannot be read. Streams have no deadline |
| `classifyFailure(failure)`                         | the client state of a failure, by `code` (then the status), **never** the message: `session_expired`, `not_registered`, `provider_unavailable`, `forbidden`, `not_found`, `account_restricted`, `validation`, `conflict`, `key_reused`, `in_progress`, `rate_limited`, `unavailable`, `offline`, `timeout`, `aborted`, `unexpected`                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `createCorrelation()`, `createIntent()`            | one correlation id per user action; one `Idempotency-Key` per submission, held in memory                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `runCommand(send, { intent })`                     | the submission runner: retries a timeout, a network failure, `IDEMPOTENCY_REQUEST_IN_PROGRESS`, 429 (`Retry-After`) and 503 with the **same key**; a replay is success; `VERSION_CONFLICT` returns `currentVersion` for a refetch, never an overwrite; `IDEMPOTENCY_KEY_REUSED` is never retried                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

**Photos and films (`photoCopy(file, allowed)`).** The copy of a chosen photo or film that may be
sent: picture and sound without what the phone wrote beside them. A JPEG or PNG keeps its picture byte for byte and how it is
turned (a colour profile is left out as well); any other picture is drawn again as a type of
`allowed`; an MP4 or MOV, and the same with sound alone, keeps every sample of picture and sound
in its place and has the same size; nothing is encoded again, and what lies inside the samples is not
looked into. Another kind of film is refused. Any other file, such as a PDF, comes back as it is.
`undefined` means the details could not be taken out: the person is told, and the original is never
sent. Call it before the size and type of a file are declared to the server.

**Retries bound to the person (G-CMD-RETRY-PERSON-1, lead ruling 2026-11-29).** `runCommand(send,
{ stillCurrent })` asks `stillCurrent()` before every attempt after the first (after the wait); when
it answers `false` the run ends as `{ ok: false, state: 'aborted', failure: { kind: 'aborted' } }`
with the same intent and nothing sent. Pass the session controller's `session.bind().current` and
send through `bound.withRenewal`, so a retry never goes out under a person who signed in while the
run waited. Without `stillCurrent` the runner behaves exactly as before.

The credential hook is the transport seam of ADR-0013 (Accepted 2026-11-03): today the credential travels as a
bearer header; a cookie or backend-for-frontend decision changes this hook, not the screens.

## Boundaries

- Consumed only through its public entry point; deep imports are rejected by `@fixora/eslint-config`.
- No vendor SDK; nothing here names an endpoint by hand.
- `credentials: 'omit'` on every request: no cookie reaches the API (FIX-SEC-002 never sends
  `Allow-Credentials`).
