# contracts/api

The OpenAPI contract of the Fixora API (API & Contract Specification section 24; FIX-API-002), one
document: `openapi.yaml`. Validated by `@fixora/platform-api-contract` (`platform/api-contract`):
`pnpm contracts:validate` from the root, in CI on every pull request, and the contract suite under
`pnpm test:contract` and `pnpm test`.

| What the pipeline checks | Finding code          | Rule                                                                                                                                                                                                                                                                                                  |
| ------------------------ | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Syntax                   | `OAS_SYNTAX`          | The YAML parses; the document is a mapping with `openapi` 3.1.x, `info` (`title`, `version`) and `paths`                                                                                                                                                                                              |
| Shape                    | `OAS_SHAPE`           | Only the structural subset the pipeline reads: no `servers` (deployment URLs belong to deployment), JSON media type only, three-digit statuses, known keys                                                                                                                                            |
| Paths                    | `OAS_PATH`            | Under `/api/v1`, `/health` or `/webhooks`; lower-case literal segments or `{param}`; no trailing slash                                                                                                                                                                                                |
| Operation ids            | `OAS_OPERATION_ID`    | Present, the router's grammar, unique; the name the running API declares with `defineRoute`                                                                                                                                                                                                           |
| Security                 | `OAS_SECURITY`        | Every operation declares `security` explicitly (`[]` for anonymous) and names declared schemes only                                                                                                                                                                                                   |
| Error responses          | `OAS_ERROR_RESPONSE`  | Every non-2xx status is one of 400, 401, 403, 404, 409, 422, 429, 500, 502, 503 and carries `ErrorEnvelope` (section 6)                                                                                                                                                                               |
| References               | `OAS_REF`             | Every `$ref` is a local `#/components/<kind>/<name>` that exists                                                                                                                                                                                                                                      |
| DTO naming               | `OAS_DTO_NAME`        | A request body is a `*Request` component; a success body is a `*Response` component, alone or as `data` of the `{ data, meta }` envelope (section 25)                                                                                                                                                 |
| Generated artefacts      | `OAS_GENERATED_STALE` | `contracts/generated/api/openapi.json` and `operations.json` equal what `pnpm contracts:generate` writes for this document                                                                                                                                                                            |
| Breaking changes         | `OAS_BREAKING`        | Against the last accepted contract (`origin/main`): no removed path, operation, schema or response status, no changed operation id, no type change, no new request requirement, no removed response property (section 31); the remedy is a new versioned path or contract version, never an exemption |

## Changing the contract

1. Edit `openapi.yaml` in the requirement that adds or changes a route; declare the operation's
   `operationId`, `security` and every error response it can produce.
2. Run `pnpm contracts:generate`, which rewrites the artefacts under `contracts/generated/api`.
3. Run `pnpm contracts:validate` and `pnpm test:contract`; the API's own contract test
   (`apps/api/src/api.contract.test.ts`) fails when the router and the document disagree.

The one operation today is `getApiRoot` (`GET /api/v1`, FIX-API-001). Every business operation is
added by the domain requirement that owns it (section 33).
