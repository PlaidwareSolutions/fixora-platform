import { AppError, isAppError } from '@fixora/platform-errors';
import type { Transaction } from '@fixora/platform-database';
import type { Outbox } from '@fixora/platform-outbox';
import { POLICY_UNRESOLVED, readVersion } from '@fixora/platform-policy';
import { isRecord } from '@fixora/shared-types';

import {
  type IncidentAggregate,
  isIncidentReasonCode,
  isSameIncidentRequest,
  newIncident,
} from '../../domain/aggregates/incident.js';
import type { IncidentRepository } from '../../domain/aggregates/incident-repository.js';
import {
  INCIDENT_OCCURRED_AT_INVALID,
  INCIDENT_REASONS_NOT_APPROVED,
  INCIDENT_REASON_NOT_LISTED,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_INPUT_SOURCE_UNAVAILABLE,
} from '../../domain/errors/risk-errors.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  INCIDENT_OPERATION_ID_CONSTRAINT,
  createIncidentRepository,
} from '../../infrastructure/repositories/incident-repository.js';
import { rejectedWrite } from '../../infrastructure/repositories/sql.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  INCIDENT_REASONS_POLICY_NAME,
  incidentReasonsPolicy,
} from '../../policies/incident-reasons.js';
import { createTrustRiskPolicySource } from '../queries/policy-source.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type CommandRuntime,
  type TrustRiskOperation,
  commandRuntime,
  inputRecord,
  outboxOf,
} from './command-support.js';
import { incidentOpenedEvent } from './incident-events.js';
import { INCIDENT_OPEN } from './permissions.js';

/**
 * `OpenIncident` (FIX-RISK-007 decisions D-3 to D-6; Trust & Risk specification sections 3, 5, 7, 9
 * and 15; OD-W5-14, founder round 17: "Only staff open an incident, from a closed reason list the
 * founder and counsel approve before use; nothing opens one automatically and no consequence,
 * eligibility effect or notification follows").
 *
 * In order, before any write:
 * 1. The actor is a person (`user`; the route authorised `risk.incident.open`, held by
 *    `platform_admin` only). Any system actor is `RISK_ACTOR_NOT_PERMITTED`: nothing opens an
 *    incident by itself.
 * 2. The input: the work order and its service request (facts the route read from Service
 *    Execution's facade, ADR-0011 S4), a reason code token, the operation id, and `occurredAt` no
 *    later than the command instant (`INCIDENT_OCCURRED_AT_INVALID`).
 * 3. The approved reason list: the ACTIVE version of `trust-risk.incident-reasons` at the global
 *    scope at the command instant, read in the caller's transaction through Trust & Risk's own
 *    policy source. No version, a governed placeholder, an ambiguity or a list the policy refuses is
 *    `INCIDENT_REASONS_NOT_APPROVED`; a code outside the list is `INCIDENT_REASON_NOT_LISTED`.
 *
 * Then it stores one `OPEN` incident naming the list's version, writes the audit row
 * `risk.incident.open` and appends `INCIDENT_OPENED`, all in the caller's transaction. A repeat with
 * the same operation id returns the stored incident with `replayed: true` and writes neither. It
 * calls no other command, consumer or domain: no block, override, hold, finding or notification
 * follows (OD-W5-14).
 */

export interface OpenIncidentInput {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly reasonCode: string;
  readonly occurredAt: Date;
  readonly operationId: string;
  readonly actor: unknown;
}

/** What the command and the staff reads return of an incident: no operation id, no opener. */
export interface IncidentDto {
  readonly id: string;
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly reasonCode: string;
  /** The `v<n>` label of the reason list version that listed the code. */
  readonly policyVersion: string;
  readonly occurredAt: string;
  readonly status: string;
  readonly version: number;
  readonly openedAt: string;
}

export function incidentDto(incident: IncidentAggregate, policyVersion: string): IncidentDto {
  return Object.freeze({
    id: incident.id,
    workOrderId: incident.workOrderId,
    serviceRequestId: incident.serviceRequestId,
    reasonCode: incident.reasonCode,
    policyVersion,
    occurredAt: incident.occurredAt.toISOString(),
    status: incident.status,
    version: incident.version,
    openedAt: incident.createdAt.toISOString(),
  });
}

export interface OpenIncidentResult {
  readonly incident: IncidentDto;
  readonly replayed: boolean;
}

export interface OpenIncidentDeps extends CommandDeps {
  /** The transactional outbox; required, so an event can never be silently dropped. */
  readonly outbox: Outbox;
  /** Test-only: a wrapper over the incident repository. */
  readonly incidents?: IncidentRepository;
}

const NAME = 'OpenIncident';
const GLOBAL_SCOPE = Object.freeze({ geography: Object.freeze({}) });

/** The approved list in force: its codes, the version row id and its `v<n>` label. */
export interface ReasonList {
  readonly codes: readonly string[];
  readonly policyVersionId: string;
  readonly label: string;
}

/** The two reads the reason list needs, so the refusing branches can be driven without a database. */
export interface ReasonListReads {
  /** The ACTIVE version at the global scope at `at`, or `undefined` (Trust & Risk's policy source). */
  readonly activeVersion: (at: Date) => Promise<unknown>;
  /** The id of the stored version row with that `v<n>` label, or `undefined`. */
  readonly versionIdOf: (label: string) => Promise<string | undefined>;
}

const notApproved = (): AppError => new AppError(INCIDENT_REASONS_NOT_APPROVED);

/**
 * The approved reason list at `at`, or `INCIDENT_REASONS_NOT_APPROVED` (fail closed): no ACTIVE
 * version, an ambiguity of resolution (`POLICY_UNRESOLVED`), a version that is not one of this policy,
 * a governed placeholder, a value that is not a list of strings, a list the policy logic refuses
 * (empty, or an entry outside the token grammar), or a version row that cannot be found. Any other
 * failure of the read is `RISK_INPUT_SOURCE_UNAVAILABLE` (`source: reason-list`, retryable).
 */
export async function readReasonList(reads: ReasonListReads, at: Date): Promise<ReasonList> {
  let version: unknown;
  try {
    version = await reads.activeVersion(at);
  } catch (cause) {
    // an ambiguity of resolution is no approved list; any other failure is a failed read
    if (isAppError(cause) && cause.code === POLICY_UNRESOLVED.code) throw notApproved();
    throw new AppError(RISK_INPUT_SOURCE_UNAVAILABLE, {
      details: { source: 'reason-list' },
      cause,
    });
  }
  if (version === undefined) throw notApproved();
  const reading = readVersion(version, incidentReasonsPolicy);
  // a governed placeholder (`unresolved('OD-W5-14')`) or a malformed version is no approved list
  if (reading.kind !== 'resolved') throw notApproved();
  const codes: unknown = reading.values.reasonCodes;
  if (!Array.isArray(codes) || !codes.every((code): code is string => typeof code === 'string')) {
    throw notApproved();
  }
  // the policy's own logic: an empty list or an entry outside the token grammar is refused
  const verdict = incidentReasonsPolicy.evaluate(
    { subjectKind: 'incident' },
    { reasonCodes: codes },
  );
  if (verdict.outcome !== 'allow') throw notApproved();
  const id = await reads.versionIdOf(reading.version);
  if (id === undefined) throw notApproved();
  return Object.freeze({
    codes: Object.freeze([...codes]),
    policyVersionId: id,
    label: reading.version,
  });
}

/** The production reads: Trust & Risk's own policy source and read repository, in `tx`. */
function reasonListReads(
  runtime: CommandRuntime,
  deps: OpenIncidentDeps,
  tx: Transaction,
): ReasonListReads {
  const source = createTrustRiskPolicySource({
    logger: runtime.logger,
    telemetry: deps.telemetry,
  }).forTransaction(tx);
  return {
    activeVersion: (at) => source.activeVersion(INCIDENT_REASONS_POLICY_NAME, GLOBAL_SCOPE, at),
    versionIdOf: async (label) =>
      (await policyVersionReadRepository.findByLabel(tx, INCIDENT_REASONS_POLICY_NAME, label))?.id,
  };
}

export function createOpenIncident(
  deps: OpenIncidentDeps,
): TrustRiskOperation<OpenIncidentInput, OpenIncidentResult> {
  const runtime = commandRuntime(deps, NAME);
  const outbox = outboxOf(deps, NAME);
  const incidents = deps.incidents ?? createIncidentRepository();

  return Object.freeze({
    name: NAME,
    permission: INCIDENT_OPEN,
    resource: () => undefined,
    handle(tx: Transaction, input: OpenIncidentInput): Promise<OpenIncidentResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        // 1. a person only: a refused actor reads and writes nothing
        const actor = fields.actor;
        if (!isRecord(actor) || actor.type !== 'user' || !isUuid(actor.id)) {
          throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
            details: {
              operation: 'open-incident',
              actorType: isRecord(actor) && actor.type === 'system' ? 'system' : 'unknown',
            },
          });
        }
        // 2. the input, before any read
        if (!isIncidentReasonCode(fields.reasonCode)) {
          throw new TypeError(`${NAME}: reasonCode must be an upper-case token`);
        }
        const now = runtime.now();
        const occurredAt = fields.occurredAt;
        if (!(occurredAt instanceof Date) || Number.isNaN(occurredAt.getTime())) {
          throw new TypeError(`${NAME}: occurredAt must be a valid Date`);
        }
        if (occurredAt.getTime() > now.getTime()) {
          throw new AppError(INCIDENT_OCCURRED_AT_INVALID);
        }
        const draft = {
          workOrderId: fields.workOrderId,
          serviceRequestId: fields.serviceRequestId,
          reasonCode: fields.reasonCode,
          occurredAt,
          openedBy: { type: 'user', id: actor.id },
          operationId: fields.operationId,
        };
        // the shape of every field is checked before the list is read (a placeholder uuid stands in)
        const requested = newIncident({ ...draft, reasonPolicyVersionId: fields.operationId });
        // review NOTE-1: a retry of an operation already stored is answered from the stored incident
        // before the list is read, so a replay still succeeds after the list was retired or replaced;
        // an operation id used for another incident is refused. A replay writes and appends nothing.
        const stored = await incidents.findByOperation(tx, requested.operationId);
        if (stored !== undefined) {
          if (!isSameIncidentRequest(stored, requested)) {
            throw rejectedWrite(INCIDENT_OPERATION_ID_CONSTRAINT);
          }
          context.incident_id = stored.id;
          context.replayed = true;
          const version = await policyVersionReadRepository.load(tx, stored.reasonPolicyVersionId);
          // the foreign key guarantees the row; a missing one is a broken invariant, never a blank label
          if (version === undefined) throw new Error(`${NAME}: the stored list version is gone`);
          return Object.freeze({ incident: incidentDto(stored, version.label), replayed: true });
        }
        // 3. the approved list in force at the command instant
        const list = await readReasonList(reasonListReads(runtime, deps, tx), now);
        if (!list.codes.includes(fields.reasonCode)) {
          throw new AppError(INCIDENT_REASON_NOT_LISTED, {
            details: { policy_version: list.label },
          });
        }
        const { incident, replayed } = await incidents.open(
          tx,
          newIncident({ ...draft, reasonPolicyVersionId: list.policyVersionId }),
        );
        context.incident_id = incident.id;
        context.replayed = replayed;
        // a replay names the version it was first opened under, which may precede the list in force
        const label =
          incident.reasonPolicyVersionId === list.policyVersionId
            ? list.label
            : ((await policyVersionReadRepository.load(tx, incident.reasonPolicyVersionId))
                ?.label ?? list.label);
        if (!replayed) {
          await runtime.audit(tx, {
            actor: { type: 'user', id: incident.openedBy.id },
            action: INCIDENT_OPEN.key,
            resource: { type: 'incident', id: incident.id },
            after: {
              status: incident.status,
              reasonCode: incident.reasonCode,
              policyName: INCIDENT_REASONS_POLICY_NAME,
              policyVersion: list.label,
              workOrderId: incident.workOrderId,
            },
          });
          await outbox.append(tx, incidentOpenedEvent(incident));
        }
        return Object.freeze({ incident: incidentDto(incident, label), replayed });
      });
    },
  });
}
