# @fixora/domain-growth

Growth & Demand Orchestration domain module. Owning PostgreSQL schema: `growth`. Specification:
[docs/04-domains/10-growth.md](../../docs/04-domains/10-growth.md).

> Own lifecycle, campaigns, audience/segment definitions, offers, campaign runs/recipients, attribution and capacity-aware demand orchestration.

## Status

**FIX-GROW-001 (schema foundation).** Migration `0108_growth-foundation.sql` creates eleven entity
tables of specification section 3 and `growth.aggregate_operations`. This package holds the
aggregates, the domain-private repositories, the closed vocabularies and the stable errors, all
tested against real PostgreSQL. `Offer` and `Promotion` (OD-W9-08 A) and `ExperimentVariant`
(OD-W9-11 A) are not built. There is no command, query, route, event, consumer or job yet. Those
arrive with FIX-GROW-003 (state machines and invariants), FIX-GROW-002 (commands and queries) and
FIX-GROW-004 (events, consumers, jobs and the erasure participant). The plan and its decision list
are in `docs/implementation/FIX-GROW-001-plan.md`.

**FIX-GROW-003 (state machines and invariants).** `src/domain/state-machines/` holds the
`Campaign` and `CampaignRecipient` transition tables of specification section 5 and its dated
amendment, one pure operation per move, and invariants 1 to 6 as pure rules. A state is saved only
from a change an operation minted: `saveCampaignState` and `saveRecipientState` refuse anything
else. A send request is saved only while the campaign is `RUNNING`, so no send request commits
after a pause. Uncertain consent or eligibility facts suppress, never make a recipient eligible.
The rules take every policy value (frequency decision, consent-read freshness bound, attribution
rule, economics rules) as an input and fail closed without it. The plan is
`docs/implementation/FIX-GROW-003-plan.md`.

## Aggregates

| Aggregate          | Tables                                                                                          | Concurrency                                      |
| ------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| AudienceDefinition | `audience_definitions`, `segments`                                                              | append only; frozen once a version names it      |
| Campaign           | `campaigns`, `campaign_versions`, `campaign_triggers`, `eligibility_rules`, `suppression_rules` | `version`; every version or child write bumps it |
| CampaignRun        | `campaign_runs`                                                                                 | `version`; created under the campaign version    |
| CampaignRecipient  | `campaign_recipients`                                                                           | compare-and-set on the state                     |
| Attribution        | `attributions`                                                                                  | append only; one fact per event per recipient    |
| LifecycleState     | `lifecycle_states`                                                                              | compare-and-set on the state                     |

## Rules the schema holds

- **No contact, consent or preference record (FD-14 statement 1).** A recipient or a lifecycle row
  names a person only by a Customer & Identity user id (and, optionally, a Home Intelligence
  property id), with no foreign key. No column is named or typed to hold a contact address, a
  consent, money, message content or a score. The one exception is `consent_checked_at`, which
  holds the instant of the live consent read and never a consent.
- **One campaign type (OD-W9-04 (i)).** `SEASONAL_MAINTENANCE_REMINDER`, started by
  `STAFF_SCHEDULED` only.
- **The audience allowlist (OD-W9-07).** Segments use five attributes of a closed allowlist.
  `EQUIPMENT_TYPE` and `PAST_SERVICE` are refused (`segments_attribute_gated_check`) until counsel
  answers the purpose-limitation question. A segment value is an upper-case code or a uuid
  reference, never free text.
- **Invariant 4.** A campaign version that has a run accepts no change to its audience, trigger or
  rules. The schema serializes a run start against a concurrent version edit or segment insert.
  The guards assume READ COMMITTED and refuse a write made at any other isolation level.
- **Invariant 2 in storage.** A send request, and every state after it, holds the consent-read
  instant, written once. A refusal names its reason, and only a refusal does.
- **Lifecycle (OD-W9-26 A).** Five states derivable from registered events; never a score.
- **Nothing is deleted (OD-W9-21).** Every entity table refuses DELETE and TRUNCATE and is a
  deferred retention class. The erasure participant is FIX-GROW-004's, and erasure is not
  activated for real users before it (`docs/runbooks/account-erasure.md`). The idempotency-key
  class is activated by FIX-GROW-002 with its expiry operation.

## Boundary

- The public surface is the exports map only. `@fixora/domain-growth` resolves to
  `src/contracts/public.ts` (the closed vocabularies), and `@fixora/domain-growth/events` resolves
  to `src/contracts/events.ts` (empty until FIX-GROW-004). The `domain/`, `application/` and
  `infrastructure/` layers are internal and cannot be imported by another package.
- No dependency on another domain package. The repositories name only `growth.*` tables and take
  the caller's `Transaction`. `boundary.test.ts` scans the SQL text and imports.
- Other domains never write the `growth` schema, and this domain never writes theirs.

## Tests

- `pnpm test` runs the unit and contract tests:
  - the state machines against specification section 5 and its amendment, every operation and
    invariant rule, and the source scans of FIX-GROW-003
  - vocabularies against the specification and the register
  - checks and errors
  - the static column scan and the boundary scan
  - retention and transaction checks
- `pnpm test:integration` runs the schema, campaign, audience, run and recipient, attribution and
  lifecycle, and state-save suites. Set `DATABASE_URL` to the dedicated test database first.
