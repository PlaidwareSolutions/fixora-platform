# @fixora/api

| Item            | Value                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------ |
| Directory       | `apps/api`                                                                                 |
| Railway service | `fixora-api` (Deployment Manifest section 13)                                              |
| Kind            | Node.js process, compiled with `tsc` to `dist/`                                            |
| Purpose         | transactional and query API; the modular monolith that hosts the 13 logical domain modules |

Created by **FIX-REPO-002** as a buildable process skeleton: an entry point that exports nothing,
the shared `@fixora/tsconfig/node.json` preset and the shared `@fixora/eslint-config` `node`
lint preset.

## What is deliberately not here

- The HTTP server, `/api/v1` routing, request context and middleware composition (FIX-API-001)
  and the OpenAPI pipeline (FIX-API-002). The error taxonomy and envelope exist
  (`@fixora/platform-errors`, FIX-PLAT-003); the handler that applies `toErrorResponse` to a
  request arrives with FIX-API-001.
- The 13 domain modules (FIX-REPO-004 and the domain requirements). They are logical modules
  inside this one deployable and must never become 13 services (Architecture Constitution
  section 4).
- The Node.js API framework. The Repository & Workspace Specification (section 3) reserves that
  selection for the requirement that creates the server, FIX-API-001; this skeleton is
  framework-neutral.
- No `start` or `dev` script. A skeleton must not pretend to be a running process, so no fake
  server, queue consumer or hollow runtime loop exists here. The script arrives with the
  requirement that gives this deployable real work.
- The startup call that loads and validates this process's configuration. Typed configuration
  exists (`@fixora/platform-config`, FIX-PLAT-001) and `.env.example` names the variables this
  deployable requires; the call arrives with the process bootstrap (FIX-API-001).
  Health signals (FIX-OBS-001), Redis and R2 access (FIX-DATA-005, FIX-DATA-004), Railway
  configuration (FIX-DEP-001). Secret and environment conventions exist (FIX-SEC-001; root
  `README.md`, "Secrets and environment"); `pnpm secrets:scan` guards the tracked tree.
- The database handle. PostgreSQL access exists (`@fixora/platform-database`, FIX-DATA-001):
  the bootstrap of FIX-API-001 composes `databaseSection`, creates the handle with `createDatabase` from the
  loaded section and the root logger, and closes it on shutdown; `.env.example` names
  `DATABASE_URL`. Source-controlled migrations exist (FIX-DATA-002): `pnpm db:migrate` applies
  them to the database named by `DATABASE_URL` before this process starts, as a separate step the
  deployment requirements wire (FIX-DEP-007), never at startup; the bootstrap asserts the
  baseline with `assertSchemas()` and creates no structure itself. The transaction foundation
  exists (FIX-DATA-003): the application layer of a domain module runs each command as one
  `database.transaction(...)` and passes the `Transaction` to the domain's repositories; nothing
  here opens one yet. Readiness (FIX-OBS-001) arrives with its owner.
- Authentication of a request. The abstraction exists (`@fixora/platform-auth`, FIX-PLAT-004):
  the bootstrap of FIX-API-001 composes one `AuthenticationProvider` adapter, and its request
  handler calls `authenticate` with the `Authorization` header value, receives a `Principal` and
  translates a thrown `AppError` with `toErrorResponse`; which routes admit anonymous requests is
  its decision. No adapter exists because the identity vendor is unselected. Mapping the
  external identity to an internal user is the Customer & Identity domain's.
- Authorisation of a request. The primitives exist (`@fixora/platform-auth`, FIX-PLAT-005): the
  bootstrap of FIX-API-001 composes one `Authorizer` (`DENY_ALL_AUTHORIZER` until the Customer &
  Identity domain provides an implementation), and a privileged handler awaits `authorize` with
  the principal, its declared permission and the target resource before any mutation. Making
  every privileged route do so, and deciding when a resource is hidden as 404, is that handler
  composition's.
- The root logger and the request context. Structured logging and correlation exist
  (`@fixora/platform-observability`, FIX-PLAT-002): the bootstrap of FIX-API-001 creates the
  logger from the loaded runtime configuration and a sink, and its request handler reads the
  correlation headers, builds the request context, runs the handler inside it, passes it to
  `toErrorResponse` and echoes the headers; the request log line and HTTP boundary policy are
  FIX-API-001's.

## Boundaries

- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- It will import domain public contracts, `platform/` capabilities and `packages/` only
  (Repository & Workspace Specification section 6). It never imports a domain repository or
  infrastructure implementation and never writes another domain's tables.
- Vendor SDKs stay behind platform adapters (Architecture Constitution section 14).
- Dependencies are declared only when the skeleton actually imports them.
