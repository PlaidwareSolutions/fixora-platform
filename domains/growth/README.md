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

**FIX-GROW-002 (commands and queries).** `src/application/` holds the staff campaign and segment
commands, the system recipient commands, the six queries and the ports (Customer & Identity
contact facts and staff grants, Home Intelligence property region, Trust & Risk frequency
policy). `@fixora/domain-growth/application` is the composition-root entry; `apps/api` composes
the port adapters and serves fourteen staff routes under `/api/v1/manage/growth`, and two staff lists added for the
Management screen (FIX-MGMT-010 D-2: `listCampaigns`, `listAudiences`, both `campaign.read`). Migration
`0126_growth-campaign-approval.sql` records who drafted, validated and approved, and freezes a
version from validation; `0127_identity-growth-campaign-permissions.sql` seeds the four
`campaign.*` permissions to `platform_admin` only. A second staff member approves each campaign
(OD-W9-06). Every unknown fact suppresses the recipient; with no frequency policy, every
recipient is suppressed, and with no consent-read freshness bound no send is requested. The plan
is `docs/implementation/FIX-GROW-002-plan.md`.

**FIX-GROW-004 Part A (events, consumers, jobs, erasure).** Six events are registered and written
through the outbox in their state change's transaction (`application/commands/growth-events.ts`;
the composition requires an outbox). `fixora-worker` composes six consumers: a marketing consent
withdrawal or marketing switched off suppresses the person's pending recipients, and four ADR-0017
erasure consumers keep the tombstone `growth.erasure_intents` (migration
`0133_growth-events-and-erasure.sql`). It also schedules `growth-evaluate-campaign-audience` and
`growth-process-campaign-recipients`, and exposes the erasure pass without scheduling it. No
candidate source exists yet, so the audience job pauses a running campaign (`RUN_FAILED`,
G-GROW-004-2). What is not built is listed with its reason in `src/contracts/events.ts` and
pinned by `deferred.test.ts`. The plan is `docs/implementation/FIX-GROW-004-plan.md`.

**FIX-GROW-004 Part B (the outcome of a requested send).** Two more consumers read Engagement's
`NOTIFICATION_DELIVERED` and `NOTIFICATION_FAILED` (version 2). Only the one event per promotional
send that names the recipient is an outcome: `DELIVERED` moves the recipient to `SENT`, `REFUSED`
and `FAILED` to `FAILED`. Anything else moves nothing, so a provider timeout never becomes `SENT`,
and a send that is never settled stays `SEND_REQUESTED`. Plan section 13.

**FIX-VS-011 (what followed a reminder, OD-W9-10 A).** Two consumers, of `SERVICE_REQUESTED` and
`WORK_COMPLETED`, write one `growth.attributions` row when the home of a `SENT` recipient later asks
for service or has a job completed. A fact only: the recipient stays `SENT`, no event is published
and nothing claims the reminder caused it. The person reminded, and the person who asked, must both
have the marketing consent and no erasure under way. The plan is `docs/implementation/FIX-VS-011-plan.md`,
section 10.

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
- **Nothing is deleted except by erasure (OD-W9-21).** Every entity table refuses TRUNCATE and is
  a deferred retention class. Since FIX-GROW-004 (migration `0133`), campaign recipients,
  attributions and lifecycle states admit DELETE only for a person whose erasure intent is CLEARED
  past its window, or DELETED; every other table refuses DELETE. The staff columns are kept. The
  idempotency-key class `growth-aggregate-operation` is active at 30 days.

## Boundary

- The public surface is the exports map only. `@fixora/domain-growth` resolves to
  `src/contracts/public.ts` (the closed vocabularies), `@fixora/domain-growth/events` resolves
  to `src/contracts/events.ts` (the registered and consumed events), and `@fixora/domain-growth/application`
  to `src/contracts/application.ts` (the composition root only). The `domain/`, `application/` and
  `infrastructure/` layers are internal and cannot be imported by another package.
- No dependency on another domain package; other domains are reached through the ports of
  `src/application/ports/`, composed in `apps/api` and `fixora-worker`. The repositories name only `growth.*` tables and take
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
  lifecycle, and state-save suites, and the campaign and recipient command suites. Set `DATABASE_URL` to the dedicated test database first.
