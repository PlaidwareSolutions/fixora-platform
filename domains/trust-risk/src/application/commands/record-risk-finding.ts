import { AppError } from '@fixora/platform-errors';
import type { Transaction } from '@fixora/platform-database';
import { systemActorId } from '@fixora/platform-events';
import type { Outbox } from '@fixora/platform-outbox';

import { type RiskFindingAggregate, newRiskFinding } from '../../domain/aggregates/risk-finding.js';
import type { RiskFindingRepository } from '../../domain/aggregates/risk-finding-repository.js';
import { RISK_ACTOR_NOT_PERMITTED } from '../../domain/errors/risk-errors.js';
import { actorReference } from '../../domain/value-objects/actor-reference.js';
import { createRiskFindingRepository } from '../../infrastructure/repositories/risk-finding-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  SAFETY_ESCALATED_ACTOR_KEY,
  type TrustRiskOperation,
  commandRuntime,
  inputRecord,
  outboxOf,
  repositoryOptions,
} from './command-support.js';
import { RISK_FINDING_RECORD } from './permissions.js';
import { riskFindingCreatedEvent } from './risk-finding-events.js';

/**
 * `RecordRiskFinding` (FIX-RISK-006 decisions D-3, D-5 and D-6; Trust & Risk specification sections
 * 3, 6 and 7): stores one `OPEN` finding about a subject, writes the audit row `risk.finding.record`
 * and appends `RISK_FINDING_CREATED`, in the caller's transaction (the route's, or the consumer's
 * under `consumeOnce`). It is idempotent by operation id and by kind, subject and cause: a repeat
 * returns the stored finding with `replayed: true` and writes no audit row and appends no event.
 * The actor is a `user` (an authorised reviewer: permission `risk.finding.record`, authorised by
 * the caller) or the one registered system actor `trust-risk.safety-escalated`; any other system
 * actor is `RISK_ACTOR_NOT_PERMITTED`. Severity is `unclassified` until the founder decides the
 * scale (OD-W2-04). A finding is a record for review and never triggers adverse action by itself
 * (invariant 6). Nothing here reads or copies case content, and nothing it writes holds any.
 */

export interface RecordRiskFindingInput {
  readonly subject: { readonly type: string; readonly id: string };
  readonly kind: string;
  /** `unclassified` when absent. */
  readonly severity?: string;
  readonly policyVersionId?: string | null;
  readonly sourceEvent?: { readonly id: string; readonly type: string } | null;
  readonly causeId?: string | null;
  readonly operationId: string;
  readonly actor: unknown;
}

/** What `RecordRiskFinding` returns: the finding and whether it already existed. */
export interface RiskFindingDto {
  readonly id: string;
  readonly subject: { readonly type: string; readonly id: string };
  readonly kind: string;
  readonly severity: string;
  readonly policyVersionId: string | null;
  readonly sourceEventId: string | null;
  readonly status: string;
  readonly version: number;
  readonly createdAt: string;
}

export interface RecordRiskFindingResult {
  readonly finding: RiskFindingDto;
  readonly replayed: boolean;
}

export function riskFindingDto(finding: RiskFindingAggregate): RiskFindingDto {
  return Object.freeze({
    id: finding.id,
    subject: Object.freeze({ type: finding.subject.type, id: finding.subject.id }),
    kind: finding.kind,
    severity: finding.severity,
    policyVersionId: finding.policyVersionId,
    sourceEventId: finding.sourceEvent?.id ?? null,
    status: finding.status,
    version: finding.version,
    createdAt: finding.createdAt.toISOString(),
  });
}

export interface RecordRiskFindingDeps extends CommandDeps {
  /** The transactional outbox; required, so an event can never be silently dropped. */
  readonly outbox: Outbox;
  /** Test-only: a wrapper over the finding repository. */
  readonly findings?: RiskFindingRepository;
}

const NAME = 'RecordRiskFinding';

export function createRecordRiskFinding(
  deps: RecordRiskFindingDeps,
): TrustRiskOperation<RecordRiskFindingInput, RecordRiskFindingResult> {
  const runtime = commandRuntime(deps, NAME);
  const outbox = outboxOf(deps, NAME);
  const findings = deps.findings ?? createRiskFindingRepository(repositoryOptions(runtime));
  const consumerActorId = systemActorId(SAFETY_ESCALATED_ACTOR_KEY, runtime.registry);

  return Object.freeze({
    name: NAME,
    permission: RISK_FINDING_RECORD,
    resource: () => undefined,
    handle(tx: Transaction, input: RecordRiskFindingInput): Promise<RecordRiskFindingResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        // the actor first: a refused actor reads and writes nothing
        const actor = actorReference(fields.actor, `${NAME}: actor`, runtime.registry);
        if (actor.type === 'system' && actor.id !== consumerActorId) {
          throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
            details: { operation: 'record', actorType: actor.type },
          });
        }
        const checked = newRiskFinding(
          {
            subject: fields.subject,
            kind: fields.kind,
            severity: fields.severity,
            policyVersionId: fields.policyVersionId,
            sourceEvent: fields.sourceEvent,
            causeId: fields.causeId,
            operationId: fields.operationId,
            createdBy: actor,
          },
          runtime.registry,
        );
        const recorded = await findings.record(tx, checked);
        const { finding, replayed } = recorded;
        context.finding_id = finding.id;
        context.finding_kind = finding.kind;
        context.finding_severity = finding.severity;
        context.replayed = replayed;
        if (!replayed) {
          await runtime.audit(tx, {
            actor: { type: actor.type, id: actor.id },
            action: RISK_FINDING_RECORD.key,
            resource: { type: 'risk_finding', id: finding.id },
            after: { status: finding.status, kind: finding.kind, severity: finding.severity },
          });
          await outbox.append(tx, riskFindingCreatedEvent(finding));
        }
        return Object.freeze({ finding: riskFindingDto(finding), replayed });
      });
    },
  });
}
