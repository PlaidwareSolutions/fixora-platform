# @fixora/platform-api-contract

The OpenAPI contract pipeline of the Fixora API (**FIX-API-002**; API & Contract Specification
section 24). Server-only tooling on the Node.js preset: it reads files, compares documents and runs
`git` to read the last accepted contract; it serves nothing and wires nothing.

| Command                   | What it does                                                                                                                            |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm contracts:validate` | validates `contracts/api/openapi.yaml`, checks `contracts/generated/api` is current and refuses a breaking change against `origin/main` |
| `pnpm contracts:generate` | rewrites the artefacts under `contracts/generated/api` from a valid document; never edit them by hand                                   |

`node dist/cli.js validate [--root <repository>] [--baseline <git ref>] [--no-baseline]` exits 0
when the contract is clean, 1 on any finding (an unreadable contract or baseline included), 2 on a
usage error or when no repository root is found. The rules, finding codes and the change procedure
are in [`contracts/api/README.md`](../../contracts/api/README.md).

## Modules

- `src/rules.ts`: the document rules as `OAS_*` findings with JSON pointers, never values; the
  operation summary; `CONTRACT_GRAMMAR`, the path and operation-id grammar shared with the router
  of `apps/api` (its contract test asserts they agree).
- `src/load.ts`: strict YAML 1.2 parsing (no duplicate keys, anchors, aliases or unresolved tags),
  the staleness check, the lazy baseline comparison, the generator's writer.
- `src/generate.ts`: the deterministic artefacts (canonical JSON, LF, code-point order).
- `src/baseline.ts`: reading the last accepted contract through `git` in the C locale, and the
  breaking-change rules.
- `src/cli.ts`: the two commands. `src/testing.ts` (test-only `./testing` entry): a fixture
  document and fixture repositories.

## Boundaries

- `yaml` (catalog, exact) is this package's only third-party dependency; no domain, application or
  browser package imports it.
- The contract test of `apps/api` imports this package as a development dependency to keep the
  router and the document equal; nothing at runtime depends on it.
