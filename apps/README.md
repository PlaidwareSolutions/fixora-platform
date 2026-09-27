# apps/

Deployable application workspaces. One directory per deployable, exactly one level deep.

Approved deployables (Architecture Constitution section 27, Repository & Workspace Specification section 2):

| Directory     | Railway service    | Kind                                    |
| ------------- | ------------------ | --------------------------------------- |
| `homeowner/`  | `homeowner-web`    | mobile-first PWA                        |
| `technician/` | `technician-web`   | mobile-first PWA                        |
| `operations/` | `operations-web`   | desktop-first internal web              |
| `contractor/` | `contractor-web`   | responsive contractor web               |
| `management/` | `management-web`   | desktop-first privileged web            |
| `api/`        | `fixora-api`       | modular-monolith API hosting 13 domains |
| `worker/`     | `fixora-worker`    | general async jobs, outbox, projections |
| `ai-worker/`  | `fixora-ai-worker` | AI/media specialised worker             |

Populated by **FIX-REPO-002**. Nothing in this directory is created by FIX-REPO-001.

Dependency rules (specification section 6): apps may import domain public contracts and
application facades, `platform/`, and `packages/`. Apps never import domain repositories or
infrastructure, never touch a database directly, and never receive secrets in browser bundles.
