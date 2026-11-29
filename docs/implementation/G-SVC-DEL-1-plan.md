# G-SVC-DEL-1 plan: the Service Execution held report in the ADR-0017 account-deletion run

Status: Phase 1 plan, shape agreed 2026-11-29. **The report shape (section 2) is agreed with the Operations participant of G-OPS-001-1 (session C, branch `req/FIX-OPS-001-erasure-report`), which adopts it unchanged; section 2 is kept identical on both branches.** The lead's rulings on the open questions are in section 7.

Decision: founder round 31 (`docs/01-business/founder-decisions/founder-round-31.md`), G-SVC-DEL-1: build the reporting half now. The deletion run reports each Service Execution table as held and under which retention class. Nothing is erased, no retention period is named, no Service Execution table is written. The gap stays registered as blocking real customers for the erasure half (counsel on FD-14 and OD-W5-11).

Sources read: ADR-0017; ADR-0011 (T3, E1, S6); `docs/04-domains/06-service-execution.md` (sections 10 and 12); `docs/execution/wave-5/founder-decisions-needed.md` G-SVC-DEL-1; `docs/runbooks/account-erasure.md`; `domains/customer-identity/src/application/commands/account-deletion-workflow.ts` and `account-deletion-request.ts`; the Engagement erasure participant (`domains/engagement/src/application/commands/erasure.ts`, FIX-ENG-004 D-12, the closest precedent: a participant that follows the account's own intent rather than publishing one of its own); the Diagnosis deletion participant (`domains/diagnosis-ai/src/application/commands/deletion-*.ts`); `platform/retention/src/registry.ts`; `platform/audit/src/record.ts` and `read.ts`.

## 1. Design summary

1. **How the run learns of the participant.** It does not have to. ADR-0017 participants are event consumers, not callbacks: Customer & Identity publishes `ACCOUNT_ERASURE_REQUESTED` (v1: `intent_id`, `generation`, `user_id`, `trigger`, `requested_at`) through the outbox when it records the account's erasure intent, and every participant consumes it (ADR-0011 T3). Service Execution adds one consumer, `service-execution.erasure-held-report`, on that event, composed in `fixora-worker` with the existing event route. Identity is unchanged and imports nothing (no new port, no new event).
2. **What it does.** In its own `consumeOnce` transaction it writes exactly one audit row (section 2) naming every Service Execution table and its class, and nothing else: no `service` table, no outbox event, no deletion. It never reads a `service` row (the report is per table, not per row: it states what is kept for any account, without disclosing or counting this person's records).
3. **How the list stays complete automatically.** The table list is computed at run time from `RETENTION_CLASSES` of `@fixora/platform-retention`, filtered to `owner === '@fixora/domain-service-execution'`; it is never a literal in the domain. A new `service` table already cannot ship without a registry class (the registry validation and the schema test); this change adds an integration test that the set of tables in the report equals `information_schema.tables WHERE table_schema = 'service'`, so a table without a class, or a class without a table, fails the build.
4. **Idempotency: one row per `intent_id`, `generation` and domain.** `consumeOnce` dedupes per event id (the consumer marker, `consumer-dedupe-marker`, 30 days). Customer & Identity appends exactly one `ACCOUNT_ERASURE_REQUESTED` per intent and generation (`recordErasureIntent` at generation 1, `reopenErasureIntent` at each later generation, `erasure-operations.ts`), so one event id stands for one (`intent_id`, `generation`) pair, and the domain is fixed by the consumer. A duplicate delivery of that event writes nothing; a delivered outbox row expires (30 days after delivery) before any marker written at or after it, so the event cannot be redelivered once its marker is gone. A re-opened intent (a released hold) is a new event with a higher `generation` and writes a new report. A second guard keyed in a `service` table (`service.aggregate_operations`) is deliberately not used: the decision is that no Service Execution table is written.
5. **Failure.** A malformed payload is a `TypeError` (the delivery retries and parks, as Engagement's). The audit write failing rolls back the marker, so the delivery retries. The report never blocks or delays Identity's erasure: it is informational, and erasure stays switched off for real people while the gap is open.

## 2. Report shape (to agree with the Operations participant before building)

**Participant contract (one per domain that keeps data an account erasure does not reach):**

- Consumer name `<domain>.erasure-held-report` (here `service-execution.erasure-held-report`; Operations would be `operations.erasure-held-report`), on `ACCOUNT_ERASURE_REQUESTED` v1, read through the registered schema (ADR-0011 E1), applied with `consumeOnce`.
- Its system actor is the consumer name, registered in `contracts/schemas/system-actors.json` (as every consumer's is, e.g. `engagement.erasure-requested`). See open question Q1.
- The held list is derived from the retention registry by owner package, never hand-written.
- One delivery writes one audit row and nothing else.

**The record: one row in `platform.audit_events` per delivery (no migration):**

| Field | Value |
| --- | --- |
| `actor_type`, `actor_id` | `system`, the actor of `<domain>.erasure-held-report` |
| `action` | `account-erasure.held` (the same action for every participant, so one action filter lists every domain's report) |
| `resource_type`, `resource_id` | `user`, the payload's `user_id` (so a staff audit read by resource shows every domain's report for one person beside Identity's own rows) |
| `before_summary` | null |
| `reason` | null (no free text) |
| `correlation_id` | the event's `correlation_id` (ties the row to the deletion run) |
| `after_summary` | the JSON below |

```json
{
  "report": "account-erasure-held.v1",
  "domain": "service-execution",
  "intent_id": "<payload intent_id>",
  "generation": 1,
  "erased": 0,
  "tables": [
    {
      "table": "service.work_orders",
      "retention_class": "service-work-order",
      "disposition": "HELD",
      "blocked_by": "OD-W5-11 period (founder with counsel; FD-14 follow-up F-4)"
    },
    {
      "table": "service.aggregate_operations",
      "retention_class": "service-aggregate-operation",
      "disposition": "EXPIRES",
      "window": { "days": 30 }
    }
  ]
}
```

- `disposition` is `HELD` for a `deferred` class (with its `blocked_by`, copied verbatim from the registry) and `EXPIRES` for an `active` class (with its `window`, copied verbatim from the registry). No value is ever written that the registry does not hold, so no period is named here.
- `tables` is ordered by registry order; `erased` is always 0 in this change (the field exists so the erasure half can report a count later without a new shape).
- Wording, for the runbook and the log: "`service.work_orders` held under class `service-work-order` (deferred, blocked by OD-W5-11)". The log line carries counts only (`held`, `expiring`), never ids.
- Size: 18 Service Execution tables today at about 200 bytes each, well under `MAX_AUDIT_SUMMARY_BYTES` (16 384).

**Where the run records it, and who sees it.**

- Engineer and runbook: `SELECT occurred_at, actor_id, after_summary FROM platform.audit_events WHERE action = 'account-erasure.held' AND resource_id = $1` (added to `docs/runbooks/account-erasure.md`). FIX-PROD-005's erasure test reads the same row.
- Staff audit read (FIX-PLAT-009): the row is listed by action and resource, but `after_summary` is withheld there by design (`platform/audit/src/read.ts`); the per-row reveal of OD-PLAT-009-01 is a `platform_admin` reveal, built with FIX-OPSW-012. Nothing here is personal or free text, so it could be shown, but changing that read is out of scope (Q3).
- Identity's own records (`identity.deletion_intents`, `identity.deletion_requests`) do not learn of the report: that would need a new event back to Identity (Q2).

**Alternative considered (B): a shared platform table** `platform.erasure_held_reports` (one row per intent, generation, domain and table), written through a helper in `@fixora/platform-retention`, migration 0099. Queryable without JSON and readable by a future ops screen, but it adds a platform table that itself needs a retention class (which would be deferred on FD-14), a migration both domains depend on, and a write path the audit row already gives. Recommendation: A now; B only if the lead wants a structured record for an ops screen.

## 3. Changes (once the shape is agreed)

- `domains/service-execution/src/application/commands/erasure-held-report.ts`: the consumer and a pure `serviceHeldReport(registry)` builder; exported from the consumer list `createServiceConsumers` and `SERVICE_CONSUMER_NAMES`.
- `domains/service-execution/src/contracts/events.ts` and `manifest.yaml` `consumes`: add `ACCOUNT_ERASURE_REQUESTED`; `docs/04-domains/06-service-execution.md` section 10 (consumes) and section 12 (spec amendment, dated, G-SVC-DEL-1), plus the catalog's consumer list for the event if it keeps one.
- `contracts/schemas/system-actors.json` and `platform/events/src/actors.ts`: the actor `service-execution.erasure-held-report` (Q1).
- `apps/worker`: route `ACCOUNT_ERASURE_REQUESTED` to the new consumer (inert until something is due).
- `docs/runbooks/account-erasure.md`: the report, the query, and that the gap stays open.
- `docs/execution/wave-5/founder-decisions-needed.md` G-SVC-DEL-1: a "Built" line (reporting half only; gap still open for erasure).
- No migration. No new event type. No `service` table written.

### As built (2026-11-29)

- The second claim (lead, agreed with session C): inside the handler, a `consumeOnce` under the namespace `service-execution.erasure-held-report.intent`, keyed by a name-based id of `intent_id` and `generation` (the domain's `derivedOperationId`, a SHA-256 cut to the UUID shape; session C uses a v5 UUID: the same property, a stable key per pair). A fresh event id for the same pair writes nothing. Limit: both markers expire with `consumer-dedupe-marker` (30 days); after that, a hand republish of the same generation would write a second, identical report (runbook, the held report beside step 2).
- An empty Service Execution class list throws (a report never says nothing is held), as session C's R-6.
- The system actor's `owner` is `service-execution`: the registry schema admits only a `FIX-XXX-nnn` id or a kebab-case name, so `G-SVC-DEL-1` cannot be the owner (session C's plan names `G-OPS-001-1`, which the schema refuses too).
- `correlation_id` is the delivery's unit-of-work correlation, which the router sets to the event's (`platform/outbox/src/dispatcher.ts`); the consumer passes nothing.
- G-SVC-DEL-2 is built as `platform/retention/src/erasure-coverage.contract.test.ts` (section 7).
- The end-to-end suite `apps/worker/src/identity-deletion.integration.test.ts` composes the consumer beside Identity's and Trust & Risk's: a vetoed then re-opened intent is reported once per generation, also when the generation-2 event is processed twice.

## 4. Pins to change

- The worker composition and consumer-route tests (`apps/worker/src/consumers.integration.test.ts` and the bootstrap suite): one more consumer on `ACCOUNT_ERASURE_REQUESTED`.
- `SERVICE_CONSUMER_NAMES` and any pin of the Service Execution consumer set.
- The system-actor registry tests (count and keys).
- The workspace domain validation that checks `consumes` against the catalog (`scripts/validate-workspace.domains.test.mjs`).

## 5. Tests

- Unit: the builder lists exactly the registry's Service Execution classes in order, `HELD` with `blocked_by` for deferred and `EXPIRES` with `window` for active, and copies those values verbatim; a malformed payload throws.
- Integration (`with-int-slot.sh`, database `fixora_test_svcdel`): one delivery writes one audit row of the section 2 shape and no `service` row (row counts of every `service` table unchanged); a redelivery writes nothing; a higher generation writes a second report; the report's table set equals the `service` schema's tables.
- Architecture: the consumer imports no other domain and no Identity package; the table list has no literal (`service.` strings only in tests).
- Break by hand: drop a table from the builder filter, add a fake `service` table in a test migration, skip the dedupe; each must fail its guard.

## 6. Risks

- The report reads the registry of the deployed build, so it states the classes in force at delivery, not at the account's creation. Acceptable: classes are append only.
- A report says what is kept, not whether this person has rows in each table. A per-person count would need user-id columns per table and reads of personal records; not built (Q4).
- A second consumer on `ACCOUNT_ERASURE_REQUESTED` in the worker is a new delivery that can park; watched as `event-consumer:service-execution.erasure-held-report` in `platform.job_failures`.

## 7. Rulings (lead, 2026-11-29, with session A) and the remaining gap

- **Q1, yes.** The consumer's own system actor `service-execution.erasure-held-report` is registered at registry version 28 (final; Operations takes 29).
- **Q2, no.** No Identity-side record of the reports.
- **Q3, no change.** The staff audit read (FIX-PLAT-009) keeps `after_summary` withheld, with no special case; the report is read by SQL through the runbook, and the per-row reveal of OD-PLAT-009-01 makes it readable to a `platform_admin` later.
- **Q4, no.** No per-table flag of whether the person has rows.
- **Q5, agreed.** Section 2 is the shared shape.
- **Condition.** The row carries no personal data beyond the user id as its resource: table names, class ids, the registry's `blocked_by` text and window, the intent id and the generation.
- **Runbook.** `docs/runbooks/account-erasure.md` gains a step "confirm every participant domain reported": the read by `intent_id` and action `account-erasure.held`, listing the domains expected today (`service-execution`; `operations` once G-OPS-001-1 lands).

### G-SVC-DEL-2 (new gap): nothing central knows which domains should report

Provenance: the lead's ruling with session A, raised in the G-SVC-DEL-1 review (2026-11-29); registered in `docs/execution/wave-5/founder-decisions-needed.md` with the same wording.

A domain with no participant consumer stays silent in the deletion run: no component lists the domains that hold a person's data and expects an answer from each. Interim checks: the runbook's list of expected reporting domains, and FIX-PROD-005's erasure test must assert completeness (every domain that holds data either erased it or reported it held). Built here because it fits the existing contract tests without new machinery: `platform/retention/src/erasure-coverage.contract.test.ts` requires every domain that owns a retention class to be named in one explicit table as an ADR-0017 participant (its manifest consumes `USER_DELETION_DUE` or `ACCOUNT_ERASURE_REQUESTED`), a held reporter (its manifest consumes `ACCOUNT_ERASURE_REQUESTED` for the report), the arbiter (Trust & Risk), or an exemption with its reason; an exempt domain whose manifest starts consuming either event fails until it is moved out of the exemption list. The exemptions today (each "no participant yet, registered under G-SVC-DEL-2"): Commerce, Ecosystem, Marketplace Fulfillment, Marketplace Supply and Operations (Operations until G-OPS-001-1 lands). The gap stays open: the test proves each domain is accounted for, not that an exempt domain's data is handled.

Proposed review tier: HIGH (ADR-0017 participant, a new consumer of a deletion event, the shared report shape).
