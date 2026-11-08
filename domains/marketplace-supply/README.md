# @fixora/domain-marketplace-supply

Marketplace Supply domain module. Owning PostgreSQL schema: `supply`. Specification:
[docs/04-domains/04-marketplace-supply.md](../../docs/04-domains/04-marketplace-supply.md).

> Own contractors, technicians, skills, credentials, insurance, background checks, service zones, availability and eligibility inputs.

## Status

FIX-SUP-001 adds the schema foundation (migration `0029`): every entity of specification section 3,
the aggregates, the domain-private repositories and the type-only public contract. FIX-SUP-003 adds
the state rules. FIX-SUP-002 adds the command and query layer (below), the routes in `apps/api`
(`routes/supply.ts`) and migrations `0031` (the recorded manual confirmation) and `0032` (the
Marketplace Supply permission rows, owner Customer & Identity). Events arrive with FIX-SUP-004.

## Commands, queries and ports (FIX-SUP-002)

The composition-root entry `@fixora/domain-marketplace-supply/application` exports
`createSupplyApplication`: `commands` run in the request transaction and take `(tx, input)`,
`queries` read on their own transaction, and `permissions` are the 24 declared keys. Each command
follows the order of specification section 7 (`commands/runtime.ts`: version and idempotency, then
policy and ports, then invariants, then the transition service, then the audit row); a refusal
propagates so the request transaction rolls back. The actor is always the signed-in caller. The
organization of a contractor-facing route is resolved from the resource (the technician's or the
credential's own contractor), never from a body.

| Port (ADR-0011 S2)            | Provider                                         | Production answer today                                            |
| ----------------------------- | ------------------------------------------------ | ------------------------------------------------------------------ |
| `DeciderScopePort`            | Customer & Identity `GetOrganizationMemberships` | the caller's active memberships; a failed read is an unknown scope |
| `StepGatePort`                | Trust & Risk `EvaluatePolicy`                    | refused (no policy is declared): undetermined, to a person         |
| `EligibilityRequirementsPort` | FIX-RISK-013                                     | `null` (OD-W3-02): nobody is eligible                              |
| `EligibilityBlockPort`        | FIX-RISK-010                                     | `UNKNOWN`                                                          |
| `ServiceAreaPort`             | Home Intelligence `getGeographyPath`             | covered when a zone names a known service region                   |
| `BackgroundCheckPort`         | none (OD-W3-04)                                  | refuses                                                            |

## State machines

`domain/state-machines/transitions.ts` is the one list of status moves; the operations beside it are
pure and service-only. `application/commands/transition-service.ts` runs one operation in the
caller's transaction: operation id, version check, operation, compare-and-set save. A caller that
catches a refusal must roll back. Guards take what they need as inputs: a step gate from policy, a
decider with the contractors they act for, and the eligibility inputs. Absent or unknown input
refuses, so nothing activates until FIX-SUP-002 can supply a requirement set (OD-W3-02).

## Aggregates

| Aggregate      | Tables                                                                                                                                                                       | Repository                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Contractor     | `contractors`                                                                                                                                                                | `contractor-repository.ts`   |
| Technician     | `technicians`, `service_profiles`, `technician_skills`, `equipment_expertise`, `job_preferences`, `minimum_tickets`, `availability`, `training_records`, `background_checks` | `technician-repository.ts`   |
| Credential     | `credentials`, `licenses`, `insurance_policies`, `evidence_objects`                                                                                                          | `credential-repository.ts`   |
| Service zones  | `service_zones`                                                                                                                                                              | `service-zone-repository.ts` |
| Reference data | `trades`, `skills`                                                                                                                                                           | `reference-repository.ts`    |
| Operation ids  | `aggregate_operations`                                                                                                                                                       | `operation-repository.ts`    |

Every repository method takes the caller's `Transaction`. Repositories log nothing and write no
audit row and no event.

## Data classification

Credential state, licence and policy numbers, background-check results, training records, the
evidence objects and their metadata are RESTRICTED. `legal_name` and user ids are CONFIDENTIAL.
Trades and skills are INTERNAL. Evidence bytes live in private R2 under
`contractors/{id}/credentials/`, `contractors/{id}/insurance/` and `technicians/{id}/credentials/`;
PostgreSQL holds metadata only, and a key is never authorization.

## What is deliberately absent

No role, permission or membership (Customer & Identity, OD-W3-07). No assignment (Fulfillment,
invariant 5). No minimum-ticket figure (FD-12, OD-SUP-001-01). No insurance minimum (OD-W3-03). No
retention duration: `SUPPLY_RETENTION_UNDECIDED` keeps everything until OD-W3-09 is decided. No
seeded trade, skill or credential list (OD-W2-03, OD-W3-02). No vendor (OD-W3-04). `provider_key` is
an opaque token.

## Boundary

- Since FIX-ID-007 the facade also exports `createMarketplaceSupplyFacade({ database })` with one
  query, `contractorExists(id)`, on its own transaction: the confirmation `apps/api` makes before
  Customer & Identity's authoriser decides inside a contractor company (the organization of ADR-0012
  R9). It stays; `GetContractor` is an application query beside it (FIX-SUP-002).
- The public surface is the exports map only: `@fixora/domain-marketplace-supply` resolves to
  `src/contracts/public.ts` and `@fixora/domain-marketplace-supply/events` to `src/contracts/events.ts`; the composition-root entry
  `@fixora/domain-marketplace-supply/application` (`src/contracts/application.ts`) is for `apps/api` only. The
  `domain/`, `application/` and `infrastructure/` layers are internal and cannot be imported
  by another package.
- No dependency on another domain package is declared. Cross-domain interaction goes through public
  interfaces or canonical events (Architecture Constitution section 3); how synchronous
  public-interface calls are wired between modules is not decided by FIX-REPO-004 (see
  `domains/README.md`).
- Layers under `src/` follow Repository & Workspace Specification section 5; `domains/README.md`
  documents the layout and the validator rules that keep it.
- Compiled with `@fixora/tsconfig/node.json` since FIX-SUP-001, for the repository infrastructure.
- Other domains never write the `supply` schema, and this domain never writes theirs.
