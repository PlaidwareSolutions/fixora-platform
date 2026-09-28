/**
 * fixora-api entry point (`apps/api`).
 *
 * FIX-REPO-002 establishes this deployable workspace only: it compiles to `dist/`, typechecks and
 * lints through the shared tooling packages. The HTTP server, `/api/v1` routing, request context
 * and middleware are owned by FIX-API-001. The 13 domain modules this process hosts arrive with
 * FIX-REPO-004 and the domain requirements; they are logical modules inside this one deployable,
 * never 13 services.
 *
 * There is deliberately no `start` or `dev` script yet. A skeleton must not pretend to be a
 * running process; the script arrives with the requirement that gives this deployable real work.
 */
export {};
