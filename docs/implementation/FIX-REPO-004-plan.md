# FIX-REPO-004 - Implementation Record

**Requirement:** FIX-REPO-004 - Implement domain package skeletons and manifests
**Wave / Sequence:** 0 - Platform Foundation / 04 of 41
**Branch:** `req/FIX-REPO-004-domain-package-skeletons` (created from `main` commit `b0c11a7`)
**Plan approved:** 2026-09-28, with guardrails (section 1.3)
**Status:** DONE. Implemented and verified on branch 2026-09-28; reviewed, committed as `6ed550e` and merged into `main` through pull request #8 (merge commit `e41284a`) on 2026-09-28. The requirement record's status closure was applied after the merge (section 2.10).

This record exists because the Repository & Workspace Specification section 11 places implementation
plans at `docs/implementation/<requirement-id>-plan.md`. It does not override architecture
authority and does not repeat the Phase 1 plan; it records the approved decisions, what was built,
the evidence and what remains open. The Master Requirements Catalog is not modified.

## 1. Approved Plan

### 1.1 Understanding

Create the thirteen domain workspace packages under `domains/` as buildable skeletons with the
specification's layer layout, a closed public boundary enforced by each package's exports map, and a
machine-readable `manifest.yaml` transcribed from the domain architecture specification. Extend the
workspace validator so the domain set, package identity, layout, boundary and manifests are
checked against the approved domain table and the canonical event registry. No entity, migration,
endpoint, event emission, dependency between domains or business threshold is introduced. The
domains remain logical modules of the future `apps/api` process.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution; Claude Build System Reference; Claude Engineering Operating
Manual; Repository & Workspace Specification (sections 2, 4, 5, 6, 9, 11, 14); Day-4 Target
Architecture (sections 6, 53 to 57); Initial Deployment Specification (sections 4, 6 to 9, 35, 68
to 73); Data Architecture (sections 3, 4, 9, 29, 32); Canonical Event Catalog and registry; all
thirteen domain specifications (sections 1, 3, 4, 5, 7 to 11, 16 to 20, 23, 25); the requirement,
prompt, execution sequence and catalog entry; the FIX-REPO-002 and FIX-REPO-003 records; the
objectives of FIX-REPO-005, FIX-DATA-001, FIX-DATA-003 and FIX-EVT-001. No ADRs exist.
FIX-REPO-001 and FIX-REPO-003 are merged and frozen.

### 1.3 Approved decisions and guardrails (review of 2026-09-28)

| #   | Decision                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Package name `@fixora/domain-<slug>`; directories exactly as the Repository & Workspace Specification                                                                                                     |
| D2  | Layers `domain/`, `application/`, `infrastructure/`, `contracts/` under `src/` so the shared presets apply unchanged; leaf subdirectories are created by the first requirement that needs them, and the validator restricts files to the specification's leaf names |
| D3  | `manifest.yaml` per the Repository & Workspace Specification, carrying every Day-4 section 57 field                                                                                                       |
| D4  | `@fixora/tsconfig/library.json` baseline; `node.json` allowed once Node-dependent infrastructure exists                                                                                                   |
| D5  | Contract entry points export nothing; no facade, DTO, event type or auth behaviour is invented ahead of the domain requirements                                                                            |
| D6  | The validator reads `docs/05-platform/canonical-event-registry.yaml` as transitional input until FIX-EVT-001 creates `contracts/events/registry.yaml`                                                     |
| D7  | `SERVICE_REQUEST_CANCELLED` stays unresolved: not added to the registry, no publisher invented, no specification repaired                                                                                  |
| D8  | No data-classification level is assigned; sensitivity statements are transcribed                                                                                                                          |
| G1  | Manifests are transcription artifacts: only fields and values supported by authoritative specifications; nothing inferred, embellished, normalised or invented                                             |
| G2  | No package-level dependency between domain packages; the cyclic synchronous-dependency finding is recorded, not resolved; ports plus composition root remains a recommendation, not an approved decision  |
| G3  | The co-founder progress report is not updated on this branch; it is reconciled post-merge                                                                                                                  |
| G4  | This record is created because the workspace specification requires the location; it does not duplicate the Phase 1 plan                                                                                    |
| G5  | Nothing beyond the skeletons: no schemas, repositories, endpoints, runtime events or jobs, DTOs, auth behaviour or Wave 1+ logic                                                                           |

### 1.4 Architecture gate

| Gate item               | Answer                                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | thirteen `domains/*` packages, validator rules and YAML reader, fixture and tests, READMEs, lockfile, this record             |
| Owner/boundary          | repository foundation; each domain owns exactly its approved schema; exports map closes internals; no domain-to-domain dependency |
| Data/migrations         | none; manifests declare ownership only                                                                                       |
| HTTP/OpenAPI            | none                                                                                                                         |
| Events/jobs             | none emitted or scheduled; manifests declare `publishes`, `consumes`, `jobs` from the specifications and are checked against the registry |
| Auth/authz/policy       | none; no privileged surface; no threshold                                                                                    |
| Idempotency/concurrency | install, build, validator and fixture runs deterministic and re-runnable; no runtime                                        |
| Audit/observability     | validator stable codes and JSON; manifests carry the specification's observability label; lockfile records every importer   |
| Failure behaviour       | validator exits non-zero on every domain rule; the YAML reader rejects unsupported syntax instead of guessing; strict compiler and lint; no hollow scripts |
| Tests                   | 18 domain validator tests, 10 YAML reader tests, live failure demonstrations (section 2.6)                                    |
| Environment/deployment  | none; no environment variable, secret, Railway or Cloudflare change, no catalog pin                                          |
| ADR/open decisions      | none required for the skeletons; findings in section 2.8                                                                     |

## 2. Completion Record (2026-09-28)

Verification ran on macOS with system Node v26.4.0 and pnpm 12.6.0; `pnpm run` scripts executed with
the pinned Node v24.21.0.

### 2.1 Files created

| Path                                                                                                                      | Purpose                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `domains/<domain>/` for the thirteen domains: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `manifest.yaml`, `README.md`, `src/contracts/public.ts`, `src/contracts/events.ts`, `src/{domain,application,infrastructure}/.gitkeep` | buildable skeleton with closed boundary and transcribed manifest (143 files) |
| `scripts/manifest-yaml.mjs`                                                                                               | constrained, dependency-free YAML reader for manifests and the registry                                    |
| `scripts/manifest-yaml.test.mjs`                                                                                          | 10 reader tests: accepted subset, rejected constructs with line numbers, committed files readable          |
| `scripts/validate-workspace.domains.test.mjs`                                                                             | 18 tests: approved set, positive runs, transcription check against the specifications, one violation per rule, CLI |
| `docs/implementation/FIX-REPO-004-plan.md`                                                                                | this record                                                                                               |

### 2.2 Files modified

| Path                                                             | Change                                                                                                                          |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/validate-workspace.mjs`                                 | `APPROVED_DOMAINS`, layer, entry, preset, vocabulary and registry constants; eleven `REPO_DOMAIN_*` rules (34 rules total)        |
| `scripts/test-support/workspace-fixture.mjs`                     | fixture contains the thirteen domains, a fixture registry, manifest and package builders, a minimal YAML emitter                  |
| `scripts/validate-workspace.test.mjs`, `scripts/validate-workspace.packages.test.mjs` | canonical workspace list grows from 19 to 32; no rule weakened                                                      |
| `pnpm-lock.yaml`                                                 | 13 importers added; no external dependency added or changed                                                                     |
| `domains/README.md`                                              | domain table, package contract, layout, manifest fields, cross-domain dependency rule and unresolved findings                    |
| `README.md`, `scripts/README.md`                                 | domains table, validator description and the new codes, reader description                                                      |
| `docs/requirements/wave-0/FIX-REPO-004.md`                       | status IN_PROGRESS, implementation record                                                                                       |

Not modified: `pnpm-workspace.yaml`, `turbo.json`, every `apps/*`, `platform/`, `contracts/`,
`tests/`, every `packages/*`, the Master Requirements Catalog, the canonical event registry, every
architecture and governance document, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`.

### 2.3 Workspace dependency graph

```text
domains (13)     dependencies:    none
                 devDependencies: @fixora/tsconfig, @fixora/eslint-config (workspace:*), typescript, eslint (catalog:)
apps             unchanged: no application depends on a domain yet (FIX-API-001 wires apps/api)
```

No domain depends on another domain (validator `REPO_DOMAIN_DEPENDENCY`). The graph of
FIX-REPO-002 and FIX-REPO-003 is unchanged and acyclic.

### 2.4 Commands executed and results

| Command                                   | Result                                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `pnpm install`                            | exit 0; 33 workspace projects; "Already up to date" for external packages; lockfile gains 13 importers     |
| `pnpm lint`                               | exit 0; validator OK (34 rules, 32 packages); root ESLint clean; 32 package lint tasks                     |
| `pnpm format:check`                       | exit 0                                                                                                    |
| `pnpm typecheck`                          | exit 0; 31 typecheck tasks                                                                                |
| `pnpm test`                               | exit 0; 220 tooling tests (192 previous plus 28 new) and 28 package tests pass                             |
| `pnpm build`                              | exit 0; 30 build tasks (17 previous plus 13 domains)                                                       |
| `pnpm test:architecture`                  | 0 tasks executed / not yet applicable (FIX-REPO-005)                                                       |
| `pnpm test:integration`, `test:contract`, `test:e2e` | 0 test tasks; the one task Turborepo reports is an upstream `^build`. Not yet applicable        |
| `pnpm db:migrate`, `db:validate`, `contracts:validate`, `events:validate` | not defined (FIX-DATA-002, FIX-API-002, FIX-EVT-001)                    |
| `git diff --check`                        | clean                                                                                                     |

### 2.5 Acceptance criteria evidence

See the Implementation Record in `docs/requirements/wave-0/FIX-REPO-004.md`.

### 2.6 Deliberate failure-path evidence

| Violation                                                                    | Caught by                                                | Result                  |
| ---------------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------- |
| a fourteenth directory under `domains/`; an approved domain removed          | `REPO_DOMAIN_UNAPPROVED`, `REPO_DOMAIN_MISSING`          | tests                   |
| package name other than `@fixora/domain-<dir>`                               | `REPO_DOMAIN_NAME`                                       | tests                   |
| exports map exposing `infrastructure/`, or replacing the contract entries    | `REPO_DOMAIN_EXPORTS`                                    | tests + live run, exit 1 |
| domain depending on another domain (runtime and dev)                         | `REPO_DOMAIN_DEPENDENCY`                                 | tests + live run, exit 1 |
| `next.json` preset                                                           | `REPO_DOMAIN_TSCONFIG_PRESET`                            | tests                   |
| missing layer, missing contract entry, file outside a layer leaf, stray layer | `REPO_DOMAIN_LAYOUT`                                     | tests                   |
| manifest missing, unreadable (flow syntax), incomplete, unknown key, wrong version, empty commands | `REPO_DOMAIN_MANIFEST_MISSING` / `_INVALID`  | tests                   |
| manifest domain, schema or observability label disagreeing with the table    | `REPO_DOMAIN_MANIFEST_IDENTITY`                          | tests                   |
| unregistered published event, another owner's event, omitted own event, unknown consumed event, malformed or duplicate constant | `REPO_DOMAIN_MANIFEST_EVENT` | tests + live run, exit 1 |
| dependency vocabulary widened or narrowed                                     | `REPO_DOMAIN_MANIFEST_DEPENDENCY`                        | tests                   |
| registry missing or unreadable                                               | `REPO_DOMAIN_EVENT_REGISTRY`                             | tests                   |
| deep import of `@fixora/domain-commerce/infrastructure/...` and `.../src/...` from a probe file | `tsc` TS2882 (exports map); ESLint `no-restricted-imports` for `src/` | live run: tsc exit 2, eslint exit 1; `./events` resolves |
| tabs, document markers, flow collections, anchors, aliases, tags, block scalars, duplicate keys, empty values, multi-line scalars, bare scalars, malformed quotes | `YamlSubsetError` with line number | tests                   |

### 2.7 Deviations from the approved plan

- `sync_dependencies` holds the specifications' statements verbatim rather than a map keyed by
  domain or capability, and `allowed_dependencies` / `forbidden_dependencies` hold the fixed
  vocabulary of Repository & Workspace Specification section 6 and Constitution section 14 for every
  domain rather than per-domain target lists (guardrail G1: the specifications do not define
  per-domain narrowing, and resolving prose to package names would be inference).
- The specifications' consumption-by-policy statements (Intelligence, Ecosystem) are transcribed
  verbatim in `consumes_statement` instead of the `consumes_policy` enumeration mentioned in Phase 1.
- Prose fields (`consistency`, `failure_mode`, `data_classification`, `manual_fallback`,
  `future_extraction`) are lists of verbatim paragraphs; comments name the specification section
  of every field.
- Pre-commit review correction (2026-09-28): the manifest keys are exactly the Day-4 section 57
  fields plus `spec` and `consumes_statement`, both in the approved Phase 1 shape. An `unresolved`
  field that held the `SERVICE_REQUEST_CANCELLED` finding and a `title` field were removed because
  no authoritative specification permits them; the validator rejects unknown keys. The finding
  lives in section 2.8 and the completion report only.
- Added a transcription test that compares every committed manifest's entities, commands, queries,
  published events, purpose, synchronous-dependency statements and observability label with the
  specification Markdown, so a manifest cannot drift from its specification unnoticed.
- Added a live deep-import probe as boundary evidence; the probe file was deleted afterwards.
- Manifests and READMEs were produced with a throwaway generator from the specification Markdown to
  avoid transcription error; the generator is not committed, and the transcription test plus the
  registry cross-check are the reproducible evidence.

### 2.8 Unresolved findings and follow-ups

- **Cyclic synchronous dependencies in the specifications.** Service Execution and Marketplace
  Fulfillment, Service Execution and Commerce, and Customer & Identity and Trust & Risk name each
  other in section 11; the generic statements of Trust & Risk and Operations widen the graph. The
  Constitution section 30 and the Initial Deployment Specification section 7 prohibit circular domain
  dependencies, and Turborepo cannot build a cyclic package graph. No package-level dependency
  between domains exists; how public-interface calls between modules are wired is undecided.
  Ports under `application/ports/` resolved by a composition root in `apps/api` is a candidate, not
  an approved decision. Owner: FIX-REPO-005 or an ADR.
- **`SERVICE_REQUEST_CANCELLED`.** Consumed by the Marketplace Fulfillment specification (section
  10); published by no specification; absent from the canonical event registry. Not transcribed into
  the fulfillment manifest's `consumes`; the manifest carries no field for it. Recorded here, in
  `domains/README.md` and in the completion report. Owner: specification and registry governance.
- **Catalog owner metadata.** The Master Requirements Catalog lists owner `platform`; the requirement
  file says `repository`. Catalog untouched.
- **Registry location.** The validator reads `docs/05-platform/canonical-event-registry.yaml`;
  FIX-EVT-001 creates `contracts/events/registry.yaml` and repoints `EVENT_REGISTRY_PATH`.
- **Presets.** A requirement adding Node-dependent infrastructure to a domain switches that domain to
  `@fixora/tsconfig/node.json`; the validator already allows it.
- **Application wiring.** `apps/api` declares no domain dependency; FIX-API-001 wires the modules.
- **`test:architecture` stays at 0 tasks.** The root command runs the `test:architecture` task in
  workspaces that define it; none does. The domain validation of this requirement runs in the
  workspace validator under `pnpm lint` and its tests under `pnpm test`, the channel FIX-REPO-001,
  FIX-REPO-003 and FIX-REPO-002 use for structural checks. Architecture tests and the `tests/`
  suites are assigned to FIX-REPO-005 by the Wave 0 execution sequence (position 05, dependency
  FIX-REPO-004), the FIX-REPO-005 requirement, `tests/README.md` and the root README command table;
  Repository & Workspace Specification section 6 says architecture tests enforce the dependency
  rules. Initial Deployment Specification section 35 lists "Domain manifests exist and remain valid"
  among CI architecture checks; CI satisfies it through `pnpm lint`. FIX-REPO-005 decides whether the
  architecture suite also invokes the manifest validation (`validateWorkspace` and
  `APPROVED_DOMAINS` are exported for reuse).

### 2.9 Security, privacy and observability

No secrets, tokens, credentials or environment variables. Domain packages compile with the
browser-safe library preset, so no Node.js global enters domain logic by accident. Manifests contain
only names and verbatim specification statements; no customer data, threshold or provider detail.
The validator reports stable codes, paths and JSON; the YAML reader names the failing line.

### 2.10 Git status

Implemented on branch `req/FIX-REPO-004-domain-package-skeletons`; at verification time nothing was
committed or pushed, per instruction. After review the change set was committed as `6ed550e`
(`FIX-REPO-004 implement domain package skeletons and manifests`) and merged into `main` through
pull request #8, merge commit `e41284a`, on 2026-09-28. That commit carried the requirement record
with status IN_PROGRESS: the closure to DONE was missed and applied after the merge on branch
`docs/close-FIX-REPO-004`, together with this section and section 2.11. The change set comprised:
Modified: `README.md`, `domains/README.md`, `pnpm-lock.yaml`, `scripts/README.md`,
`scripts/test-support/workspace-fixture.mjs`, `scripts/validate-workspace.mjs`,
`scripts/validate-workspace.packages.test.mjs`, `scripts/validate-workspace.test.mjs`,
`docs/requirements/wave-0/FIX-REPO-004.md`.
Untracked: the thirteen `domains/<domain>/` directories, `scripts/manifest-yaml.mjs`,
`scripts/manifest-yaml.test.mjs`, `scripts/validate-workspace.domains.test.mjs`, this record.

Progress report: not updated on this branch (approved guardrail); reconciled after merge.

### 2.11 Recommended next step

Review, commit (`6ed550e`), pull request #8 and merge (`e41284a`) are complete. Remaining: merge the
closure of this record from branch `docs/close-FIX-REPO-004`, then run the post-merge
reconciliation of Operating Manual section 24 before FIX-REPO-005.
