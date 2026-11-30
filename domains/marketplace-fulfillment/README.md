# @fixora/domain-marketplace-fulfillment

Marketplace Fulfillment domain module. Owning PostgreSQL schema: `fulfillment`. Specification:
[docs/04-domains/05-marketplace-fulfillment.md](../../docs/04-domains/05-marketplace-fulfillment.md).

> Own service demand, matching, job offers, assignment, scheduling, dispatch, ETA and operational technician location projections.

## Status

Skeleton created by FIX-REPO-004; schema foundation added by FIX-FUL-001
([plan](../../docs/implementation/FIX-FUL-001-plan.md)). The package now holds migration `0041`
(the nine entities of specification section 3 and the idempotency key, in the `fulfillment`
schema), the aggregates and the domain-private repositories over it, the closed vocabularies, the
stable errors and the type-only public contract. FIX-FUL-003
([plan](../../docs/implementation/FIX-FUL-003-plan.md)) adds the state machines and the invariant
rules as pure functions in `src/domain/state-machines`. It holds no command or query (FIX-FUL-002),
no HTTP route and no policy: those arrive with their own requirements. Since FIX-FUL-004 the domain publishes its fourteen canonical events through the outbox, consumes four events and runs four time-driven jobs.

FIX-FUL-007 ([plan](../../docs/implementation/FIX-FUL-007-plan.md)) adds the visit read model: the
allowed actions of an appointment per viewer (`src/domain/state-machines/visit-allowance.ts`, the
pure function over the commands' own rules, and `src/application/queries/visit-allowance.ts`, the
one place that gathers the facts and previews the scheduling policy without recording a decision),
the homeowner's and the technician's appointment shapes, the request's current appointment id, the
technician's own appointment read and `ListMyAssignments`. Technician lists keep only the rows of
organizations the caller is authorised in and only appointments of live assignments. The homeowner's
replacement windows fail closed (OD-FUL-007-01).

## Layout

| Path                              | Holds                                                                                                                                        |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/value-objects`        | closed vocabularies (specification section 5), input checks, log context                                                                     |
| `src/domain/aggregates`           | aggregate types, repository interfaces, the DTOs of the public contract                                                                      |
| `src/domain/errors`               | the stable `FULFILLMENT_*` errors (repositories) and `FULFILLMENT_*` rule refusals                                                           |
| `src/domain/state-machines`       | transition tables and the pure operations of ServiceRequest, JobOffer, Assignment, Appointment                                               |
| `src/infrastructure/repositories` | PostgreSQL repositories, one per aggregate part, every call inside the caller's `Transaction`                                                |
| `src/contracts/public.ts`         | vocabularies and DTO types only; `events.ts` (FIX-FUL-004): the fourteen event identities, producer, aggregates and the consumed event types |

Admissions (plan D-3): a `MatchCandidate` is an _admission_ of a technician to a request, with its
own id and a write-once `withdrawn_at`. The database guarantees **admission-binding integrity**: a
technician has at most one current admission per request, an offer or an assignment is bound to an
admission id and holds the same request and technician as it (composite foreign key), an assignment
that rests on an offer rests on an offer made under the same admission, and re-admitting a
technician after a withdrawal is a new row. Whether an offer or assignment may _proceed_ against a
withdrawn admission is decided by the FIX-FUL-003 rules (`FULFILLMENT_ADMISSION_WITHDRAWN`), not by the database.

Aggregates (plan D-1): the **ServiceRequest** (request, match candidates, dispatch attempts,
fulfillment decisions), the **JobOffer**, the **Assignment**, the **Appointment**, and the two
ephemeral projections (**TechnicianOperationalLocation**, **ETARecord**). Roots carry `version` and
are saved by compare-and-set. Operation ids are recorded in `fulfillment.aggregate_operations`.

**G-FUL-DEL-1: retention classes and the held report** (plan
[`G-FUL-DEL-1-plan.md`](../../docs/implementation/G-FUL-DEL-1-plan.md), 2026-11-29). Every table has
a retention class (the eleven that had none are deferred on OD-FUL-RET-01). A sixth consumer,
`marketplace-fulfillment.erasure-held-report` on `ACCOUNT_ERASURE_REQUESTED`, writes one audit row
`account-erasure.held` per intent and generation listing every table of the retention registry this
package owns with its class (`erasure-held-report.ts`). It erases nothing and reads and writes no
`fulfillment` row; the erasure half stays open.

## Data classification

Everything is INTERNAL unless stated: requests and appointments are CONFIDENTIAL (a homeowner's
service need and the time a technician is expected), and the technician position is RESTRICTED. A
position, a postal code and an id are never logged; the repositories log nothing.

## Fail-closed placeholders (open decisions)

| Decision                   | Placeholder in this package                                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| OD-W4-02 offer rules       | no expiry length, offer count or retry count anywhere; expiry arrives as data of a versioned policy |
| OD-W4-03 ordering          | `rank` is null; no score or weight column exists                                                    |
| OD-W4-04 appointment model | a start and an end only; no lead time, overlap or reschedule limit                                  |
| OD-W4-05 location          | table and `expires_at` exist, one named retention class with no duration, nothing writes it         |
| OD-W4-06 ETA source        | opaque `source_code`, nothing writes it                                                             |
| OD-W4-08 price             | no fee, price, payment or estimate column                                                           |
| OD-W4-09 address           | area-level fields only (ZIP, service region); the address stays in Home Intelligence                |
| OD-W4-10 cancellation      | no reason or consequence column                                                                     |
| OD-FUL-007-01 replacement  | the homeowner's `reschedule.windows` is always empty: no replacement time is offered                |
| OD-W4-12 trades, urgency   | opaque `trade_code`; no urgency column                                                              |
| OD-FUL-RET-01 retention    | every table but the operation keys under a deferred retention class; nothing purged                 |

## Tests

`pnpm test` (unit, hermetic), `pnpm test:contract` (public surface), `pnpm test:integration` (real
PostgreSQL named by `DATABASE_URL`, one file at a time, marker-guarded test database).

## Boundary

- The public surface is the exports map only: `@fixora/domain-marketplace-fulfillment` resolves to
  `src/contracts/public.ts` and `@fixora/domain-marketplace-fulfillment/events` to `src/contracts/events.ts`. The
  `domain/`, `application/` and `infrastructure/` layers are internal and cannot be imported
  by another package.
- No dependency on another domain package is declared. Cross-domain interaction goes through public
  interfaces or canonical events (Architecture Constitution section 3); how synchronous
  public-interface calls are wired between modules is not decided by FIX-REPO-004 (see
  `domains/README.md`).
- Layers under `src/` follow Repository & Workspace Specification section 5; `domains/README.md`
  documents the layout and the validator rules that keep it.
- Compiled with `@fixora/tsconfig/node.json` since FIX-FUL-001 (the Node crypto and the database
  client need it).
- Other domains never write the `fulfillment` schema, and this domain never writes theirs.

## Automatic matching (FIX-FUL-009)

- The one assembly of cross-domain eligibility is `createCandidatePool` (`src/application/commands/
candidate-assembly.ts`) over the eligibility sources port; both deployables compose it through the
  byte-identical module `apps/api/src/composition/fulfillment.ts` = `apps/worker/src/fulfillment-composition.ts`
  (architecture rule `ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY`). The ports are declared in `manifest.yaml`.
- `fixora-worker` runs `MatchServiceRequest` and `DispatchRetry` only with `FULFILLMENT_MATCHING_ENABLED=true`;
  Production refuses it until the owner decides otherwise (hand-off in `deploy/railway/README.md`,
  "Before Production").
