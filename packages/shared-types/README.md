# @fixora/shared-types

Framework-neutral, browser-safe TypeScript utility types and guards. It compiles with
`@fixora/tsconfig/library.json`, so it has no Node.js globals and no runtime dependencies.

| Export                                                            | Purpose                                                  |
| ----------------------------------------------------------------- | -------------------------------------------------------- |
| `Brand<T, Name>`                                                  | nominal typing for identifiers and units                 |
| `JsonPrimitive`, `JsonArray`, `JsonObject`, `JsonValue`           | data that survives a JSON round trip                     |
| `assertNever(value)`                                              | exhaustiveness guard for unions and state machines       |
| `isRecord(value)`                                                 | narrows `unknown` to a string-keyed object               |
| `whenText`, `dayText`, `clockText`, `utcText`, `ownZone`          | a time with the short name of its zone (`local-time.ts`) |
| `instantOfLocal`, `localInputOf`, `localTimeProblem`, `twiceText` | the one rule for a typed local time                      |

What does **not** belong here: business entities, identifiers of specific aggregates, error
taxonomies (FIX-PLAT-003), event envelopes (FIX-EVT-001), API contracts (FIX-API-002) or anything
owned by a domain. This package is a toolbox, not a contract.

`@fixora/test-utils` is a devDependency only, used for the shared Vitest preset.
