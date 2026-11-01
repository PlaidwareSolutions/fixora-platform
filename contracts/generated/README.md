# contracts/generated

Reproducible generated artefacts, never edited by hand (Repository & Workspace Specification
section 10). `pnpm contracts:validate` fails when any of them is stale.

| Directory | Written by                | Contents                                                                                                             |
| --------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `api/`    | `pnpm contracts:generate` | `openapi.json`, the contract rendered as canonical JSON; `operations.json`, every operation with its method, path and security schemes, sorted |

Generated clients and types (`packages/api-client`) arrive with the first client requirement that
consumes them. The directory is excluded from Prettier: its formatting is the generator's.
