# @fixora/domain-growth

Growth & Demand Orchestration domain module. Owning PostgreSQL schema: `growth`. Specification:
[docs/04-domains/10-growth.md](../../docs/04-domains/10-growth.md).

> Own lifecycle, campaigns, audience/segment definitions, offers, campaign runs/recipients, attribution and capacity-aware demand orchestration.

## Status

Skeleton created by FIX-REPO-004. The package compiles, typechecks and lints; `manifest.yaml`
declares the boundary transcribed from the specification; both contract entry points are
intentionally empty. Entities, state machines, commands, queries, repositories, migrations, events
and tests arrive with the domain's foundation requirements (Build System Reference section 14,
Layer 2). The schema itself is created by FIX-DATA-001. Nothing is added ahead of those
requirements.

## Boundary

- The public surface is the exports map only: `@fixora/domain-growth` resolves to
  `src/contracts/public.ts` and `@fixora/domain-growth/events` to `src/contracts/events.ts`. The
  `domain/`, `application/` and `infrastructure/` layers are internal and cannot be imported
  by another package.
- No dependency on another domain package is declared. Cross-domain interaction goes through public
  interfaces or canonical events (Architecture Constitution section 3); how synchronous
  public-interface calls are wired between modules is not decided by FIX-REPO-004 (see
  `domains/README.md`).
- Layers under `src/` follow Repository & Workspace Specification section 5; `domains/README.md`
  documents the layout and the validator rules that keep it.
- Compiled with `@fixora/tsconfig/library.json`: no Node.js globals until a requirement adds
  Node-dependent infrastructure and switches the preset.
- Other domains never write the `growth` schema, and this domain never writes theirs.
