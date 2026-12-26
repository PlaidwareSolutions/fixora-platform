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
`queries` read on their own transaction, and `permissions` are the declared keys (31 since FIX-SUP-006). Each command
follows the order of specification section 7 (`commands/runtime.ts`: version and idempotency, then
policy and ports, then invariants, then the transition service, then the audit row); a refusal
propagates so the request transaction rolls back. The actor is always the signed-in caller. The
organization of a contractor-facing route is resolved from the resource (the technician's or the
credential's own contractor), never from a body.

| Port (ADR-0011 S2)            | Provider                                         | Production answer today                                                   |
| ----------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------- |
| `DeciderScopePort`            | Customer & Identity `GetOrganizationMemberships` | the caller's active memberships; a failed read is an unknown scope        |
| `StepGatePort`                | Trust & Risk `EvaluatePolicy`                    | undetermined, to a person, until a version of the step's policy is active |
| `EligibilityRequirementsPort` | FIX-RISK-013                                     | `null` (OD-W3-02): nobody is eligible                                     |
| `EligibilityBlockPort`        | FIX-RISK-010                                     | `UNKNOWN`                                                                 |
| `ServiceAreaPort`             | Home Intelligence `getGeographyPath`             | covered when a zone names a known service region                          |
| `BackgroundCheckPort`         | none (OD-W3-04)                                  | refuses                                                                   |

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
evidence objects and their metadata are RESTRICTED. The typed licence and policy detail (number, issuing
authority, jurisdiction, carrier, policy number) is answered only by the staff reviewer's
`GetCredentialEvidence` (OD-SUP-007-01, founder round 31); every other read, every audit row, event
and log line withholds it. `legal_name` and user ids are CONFIDENTIAL.
Trades and skills are INTERNAL. Evidence bytes live in private R2 under
`contractors/{id}/credentials/`, `contractors/{id}/insurance/` and `technicians/{id}/credentials/`;
PostgreSQL holds metadata only, and a key is never authorization.

## Reference data, the post-review skill change and the technician's own availability (FIX-SUP-006)

Trades and skills are data staff enter (`CreateTrade`, `CreateSkill` in
`application/commands/reference-commands.ts`; the pilot codes `HVAC`, `PLUMBING`, `ELECTRICAL` with
`HVAC_SERVICE`, `PLUMBING_SERVICE`, `ELECTRICAL_SERVICE`, founder round 20): opaque codes, a duplicate
is `SUPPLY_WRITE_CONFLICT`, no rename, no delete, no seed. `ListTradesWithSkills` is the staff read.
`ReviseTechnicianSkills` (`technician-commands.ts`) replaces the skills of a technician in `REVIEW`,
`APPROVED`, `ACTIVE` or `SUSPENDED` for staff independent of the company (the invariant-4 check of the
approval), with a reason code, audited with the set before and after; `AssignSkill` stays locked for
the company from review on. `setMyAvailability`, `getMyAvailability` and the resolver
`contractorOfOwnTechnician` serve the technician's own availability routes (OD-W4-11 A). The five
permission keys (`trade.manage`, `technician.skills.revise`, `technician.availability.override`,
`technician.self.availability.read`, `technician.self.availability.set`) are seeded by the
identity-supply-reference-permissions migration; `technician.availability.set` is retired (its route refuses
everyone: the technician sets their own availability, OD-W4-11 A). A `REJECTED` or `INACTIVE` record
is closed to its technician's self routes (`SELF_AVAILABILITY_CLOSED`). The staff write needs a reason
from `TECHNICIAN_AVAILABILITY_REASONS`; the audit row of either write keeps the times before and after
(at most 200 in each summary; owner decision 2026-12-25, statement 3).

G-TECH-020-3: `serviceAreaOfTechnician` answers the distinct regions and ZIP codes of the technician's
own and their company's zones. The API route of `getMyAvailability` reads the time zones of these places
from Home Intelligence and sends the zone names only; Supply holds and reads no time zone.

FIX-TECH-014: `getMyCredentialStatus` (query `GetMyCredentialStatus`) answers the technician's own
account status, technician-held credentials and the `GetTechnicianEligibility` answer (one shared
function, `eligibilityOf`) in one READ COMMITTED transaction, for the caller's own record in any status; the resolver
`contractorOfOwnTechnicianRecord` serves its route. Key `technician.self.credentials.read`, seeded by
migration 0080.
No event is added: section 9 names none for reference data or skills.

## Events, consumers and jobs (FIX-SUP-004)

The fourteen events of specification section 9 are registered (`contracts/events/marketplace-supply/`,
`delivered-outbox-event`; `CONFIDENTIAL` for the five credential events, `INSURANCE_RECORDED` and
`TECHNICIAN_SUSPENDED`, `INTERNAL` for the rest) and appended through the required outbox in the transaction of
their state change, after the audit row: a replay, a refusal and an unchanged outcome append nothing,
and a failing append rolls the change back. Payloads carry identifiers, closed statuses, versions,
counts, caller-supplied pattern-checked codes and instants: never a licence number, policy number,
carrier or legal name. The `credential_code` and `reason_code` are strings checked only for a code
pattern, not closed vocabularies (OD-W3-02 owns the credential-code question), so those events are
CONFIDENTIAL and `SubmitCredential` and `RecordInsurance` refuse a code equal to the licence or
policy number of the same body (`SUPPLY_CREDENTIAL_CODE_IS_NUMBER`).
Rejecting and deactivating a technician publish nothing (section 9 names no event: hand-off H-2).
Events of one transaction share a version and are not ordered among themselves; a `VERIFIED`
credential past its expiry publishes `CREDENTIAL_EXPIRING` and `CREDENTIAL_EXPIRED` in one
transaction, and a consumer should treat the pair as one fact.

`createSupplyWorker` (the `./application` entry, imported by `fixora-worker` only) gives the worker
three consumers (`supply.policy-version-activated`, `supply.eligibility-block-created`,
`supply.eligibility-block-cleared`: each records one recalculation request per event and reads no
payload), the two expiration scans (`supply-credential-expiration-scan`,
`supply-insurance-expiration-scan`: each credential moves in its own transaction as its own system
actor) and `supply-eligibility-recalculation` (a change-only decision record). `CLAIM_OPENED` is not
consumed (no producer before Wave 6). `TechnicianActivationReviewProjection` and
`BackgroundCheckStatusSync` are not built (no reader; OD-W3-04). The warning window before expiry is
OD-SUP-004-01 (decided 2026-11-08: 30 days, set per environment, never in code): while unset, nothing is marked early. `supply.aggregate_operations`
is retention class `supply-aggregate-operation` (30 days, FD-14 statement 8). Since G-SUP-DEL-1
(found 2026-11-29) every other `supply` table has its own deferred class in the retention registry:
the licence, insurance and background-check records (`credentials`, `licenses`,
`insurance_policies`, `background_checks`, `evidence_objects`) are blocked by OD-W3-09, every other
record (the eligibility decisions and recalculation requests included) by OD-SUP-RET-01 (Wave 3
register). No retention job purges them and an account erasure erases nothing in them;
`src/infrastructure/repositories/retention.test.ts` and the schema suite require one class per table.
The held report of the ADR-0017 account-deletion run (G-SUP-DEL-1, reporting half):
`marketplace-supply.erasure-held-report` consumes `ACCOUNT_ERASURE_REQUESTED` and writes, once per
account intent and generation, one `account-erasure.held` audit row that lists every `supply` table
held under its class (built from the registry at run time); it reads and writes no `supply` row and
erases nothing. The erasure half stays open and blocks real customers.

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
