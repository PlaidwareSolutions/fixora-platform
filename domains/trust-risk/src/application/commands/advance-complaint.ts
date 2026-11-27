import { VERSION_CONFLICT, type Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { Outbox } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import { type ComplaintAggregate, complaintAdvance } from '../../domain/aggregates/complaint.js';
import type { ComplaintRepository } from '../../domain/aggregates/complaint-repository.js';
import {
  COMPLAINT_NOT_FOUND,
  COMPLAINT_TRANSITION_INVALID,
  RISK_ACTOR_NOT_PERMITTED,
} from '../../domain/errors/risk-errors.js';
import {
  type ComplaintOperation,
  complaintStep,
} from '../../domain/state-machines/complaint-state-machine.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  COMPLAINT_TRANSITION_OPERATION_ID_CONSTRAINT,
  createComplaintRepository,
} from '../../infrastructure/repositories/complaint-repository.js';
import { rejectedWrite } from '../../infrastructure/repositories/sql.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
  outboxOf,
} from './command-support.js';
import { complaintResolvedEvent } from './complaint-events.js';
import { type ComplaintDto, complaintDto, complaintPolicyVersionLabel } from './open-complaint.js';
import { COMPLAINT_ADVANCE } from './permissions.js';

/**
 * The five complaint transitions (FIX-RISK-008 decisions D-5, D-6, D-8 and D-9; Trust & Risk
 * specification section 5 and section 7 with the amendment of 2026-11-27, outline A-3):
 * `TriageComplaint` (`OPEN -> TRIAGED`), `StartComplaintInvestigation` (`TRIAGED -> INVESTIGATING`),
 * `ProposeComplaintResolution` (`INVESTIGATING -> RESOLUTION_PENDING`), `ResolveComplaint`
 * (`RESOLUTION_PENDING -> RESOLVED`) and `CloseComplaint` (`RESOLVED -> CLOSED`). One factory over
 * the table of `complaint-state-machine.ts`.
 *
 * In order, before any write:
 * 1. The actor is a person (`user`; the route authorised `risk.complaint.advance`, `platform_admin`
 *    only); any system actor is `RISK_ACTOR_NOT_PERMITTED`: nothing moves a complaint by itself.
 * 2. The input: the complaint id, the expected version and the operation id.
 * 3. The operation id: the same step of the same complaint by the same person already stored is a
 *    replay (the complaint as it is now, `replayed: true`, nothing written); any other use is
 *    `RISK_WRITE_REJECTED` and nothing is loaded.
 * 4. The complaint, under a row lock (`COMPLAINT_NOT_FOUND`).
 * 5. The expected version (`VERSION_CONFLICT`, `details.current_version`).
 * 6. The state rule (`COMPLAINT_TRANSITION_INVALID`, `details.from` and `details.operation`).
 *
 * Then one step: the status and version change, one `risk.complaint_transitions` row, the audit row
 * `risk.complaint.<operation>` (before and after: the status only) and, for `ResolveComplaint` only,
 * `COMPLAINT_RESOLVED` through the outbox, all in the caller's transaction. No step carries content
 * (no severity, finding or outcome: OD-RISK-008-02) and none calls another command, consumer or
 * domain: no consequence for a technician, contractor or payout follows.
 */

export interface AdvanceComplaintInput {
  readonly complaintId: string;
  readonly expectedVersion: number;
  readonly operationId: string;
  readonly actor: unknown;
}

export interface AdvanceComplaintResult {
  readonly complaint: ComplaintDto;
  readonly replayed: boolean;
}

export interface AdvanceComplaintDeps extends CommandDeps {
  /** The transactional outbox; required, so `COMPLAINT_RESOLVED` can never be silently dropped. */
  readonly outbox: Outbox;
  /** Test-only: a wrapper over the complaint repository. */
  readonly complaints?: ComplaintRepository;
  /** Test-only: the `v<n>` label read of a complaint's list version (review MINOR-2). */
  readonly versionLabel?: (tx: Transaction, complaint: ComplaintAggregate) => Promise<string>;
}

export function createAdvanceComplaint(
  operation: ComplaintOperation,
  deps: AdvanceComplaintDeps,
): TrustRiskOperation<AdvanceComplaintInput, AdvanceComplaintResult> {
  const step = complaintStep(operation);
  const NAME = step.command;
  const runtime = commandRuntime(deps, NAME);
  const outbox = outboxOf(deps, NAME);
  const complaints = deps.complaints ?? createComplaintRepository();
  const versionLabel = deps.versionLabel ?? complaintPolicyVersionLabel;
  const auditAction = `risk.complaint.${operation}`;

  return Object.freeze({
    name: NAME,
    permission: COMPLAINT_ADVANCE,
    resource: () => undefined,
    handle(tx: Transaction, input: AdvanceComplaintInput): Promise<AdvanceComplaintResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        // 1. a person only: a refused actor reads and writes nothing
        const actor = fields.actor;
        if (!isRecord(actor) || actor.type !== 'user' || !isUuid(actor.id)) {
          throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
            details: {
              operation: `${operation}-complaint`,
              actorType: isRecord(actor) && actor.type === 'system' ? 'system' : 'unknown',
            },
          });
        }
        // 2. the input, before any read
        const complaintId = inputId(fields.complaintId, 'complaintId', NAME);
        context.complaint_id = complaintId;
        const at = runtime.now();
        const requested = complaintAdvance({
          complaintId,
          from: step.from,
          to: step.to,
          expectedVersion: fields.expectedVersion,
          actor: { type: 'user', id: actor.id },
          operationId: fields.operationId,
          at,
        });
        // 3. a retry of a step already stored is answered from the complaint as it is now
        const done = await complaints.findTransitionByOperation(tx, requested.operationId);
        if (done !== undefined) {
          // review NOTE-2: the same complaint, the same step and the same person, as open compares
          if (
            done.complaintId !== requested.complaintId ||
            done.toStatus !== step.to ||
            done.actor.id !== requested.actor.id
          ) {
            throw rejectedWrite(COMPLAINT_TRANSITION_OPERATION_ID_CONSTRAINT);
          }
          const current = await complaints.load(tx, requested.complaintId);
          // the foreign key guarantees the row; rows are never deleted
          if (current === undefined) throw new Error(`${NAME}: the stepped complaint is gone`);
          context.replayed = true;
          const label = await versionLabel(tx, current);
          return Object.freeze({ complaint: complaintDto(current, label), replayed: true });
        }
        // 4. to 6. the complaint under a row lock, its version, then the state rule
        const loaded = await complaints.loadForUpdate(tx, requested.complaintId);
        if (loaded === undefined) throw new AppError(COMPLAINT_NOT_FOUND);
        if (loaded.version !== requested.expectedVersion) {
          throw new AppError(VERSION_CONFLICT, { details: { current_version: loaded.version } });
        }
        if (loaded.status !== step.from) {
          throw new AppError(COMPLAINT_TRANSITION_INVALID, {
            details: { from: loaded.status, operation },
          });
        }
        const { complaint, transition } = await complaints.advance(tx, requested);
        context.replayed = false;
        await runtime.audit(tx, {
          actor: { type: 'user', id: transition.actor.id },
          action: auditAction,
          resource: { type: 'complaint', id: complaint.id },
          before: { status: loaded.status },
          after: { status: complaint.status },
        });
        if (step.to === 'RESOLVED') {
          await outbox.append(tx, complaintResolvedEvent(complaint, transition));
        }
        const label = await versionLabel(tx, complaint);
        return Object.freeze({ complaint: complaintDto(complaint, label), replayed: false });
      });
    },
  });
}
