import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { NOOP_TELEMETRY, type Telemetry } from '@fixora/platform-observability';

import type {
  Credential,
  CredentialAggregate,
  CredentialRepository,
  OperationRepository,
  Technician,
  TechnicianAggregate,
  TechnicianRepository,
} from '../../domain/aggregates/model.js';
import {
  SUPPLY_CREDENTIAL_NOT_FOUND,
  SUPPLY_IDEMPOTENCY_MISMATCH,
  SUPPLY_SELF_APPROVAL_REFUSED,
  SUPPLY_TECHNICIAN_NOT_FOUND,
} from '../../domain/errors/supply-errors.js';
import {
  type CredentialOperationResult,
  type CredentialTransitionRecord,
  expireCredential,
  markCredentialExpiring,
  rejectCredential,
  startVerification,
  verifyCredential,
} from '../../domain/state-machines/credential-operations.js';
import type { EligibilityInput } from '../../domain/state-machines/eligibility.js';
import type { Decider, StepGate } from '../../domain/state-machines/guards.js';
import {
  CREDENTIAL_TRANSITION,
  TECHNICIAN_TRANSITION,
  type TransitionResult,
} from '../../domain/state-machines/metrics.js';
import {
  type TechnicianOperationResult,
  type TechnicianTransitionRecord,
  activateTechnician,
  approveTechnician,
  completeTraining,
  confirmDocuments,
  confirmIdentity,
  confirmPaymentReadiness,
  deactivateTechnician,
  passSandboxTest,
  rejectTechnician,
  startProfile,
  submitProfile,
  suspendTechnician,
} from '../../domain/state-machines/technician-operations.js';
import {
  CREDENTIAL_OPERATIONS,
  type CredentialOperation,
  TECHNICIAN_OPERATIONS,
  type TechnicianOperation,
} from '../../domain/state-machines/transitions.js';
import { isUuid, isVersionNumber } from '../../domain/value-objects/checks.js';
import type { OperationAggregate } from '../../domain/value-objects/vocabulary.js';

/**
 * Runs one FIX-SUP-003 operation inside the caller's transaction (decision D-10, the FIX-DIAG-003
 * pattern): records `(aggregate, operationId)` once, loads the aggregate, refuses a stale version,
 * applies the pure operation, then saves by compare-and-set. A thrown refusal rolls the caller's
 * unit of work back, so nothing is written and the operation id is not kept. A repeat of a committed
 * operation id for the same operation returns the aggregate as it now is, with `replayed: true`, and
 * applies nothing; the same id for a different operation is `SUPPLY_IDEMPOTENCY_MISMATCH` (only the
 * operation name is stored, not the payload).
 *
 * CONTRACT FOR FIX-SUP-002: the service records the operation id before it applies the operation, so
 * a caller that catches a refusal from `run*` MUST roll its transaction back (let the unit of work
 * throw). Committing after a caught refusal would keep an operation id that changed nothing, and a
 * retry of it would replay a transition that never happened. The pure operations are service-only.
 * The service opens no transaction, writes no audit row and publishes no event: FIX-SUP-002 and
 * FIX-SUP-004 do. It takes `now` from its clock for the guards that read time.
 */

type Gated =
  | 'confirmIdentity'
  | 'confirmDocuments'
  | 'confirmPaymentReadiness'
  | 'completeTraining'
  | 'passSandboxTest';

export type TechnicianCommand =
  | { readonly operation: 'startProfile'; readonly userId: string }
  | { readonly operation: 'submitProfile' }
  | { readonly operation: Gated; readonly gate: StepGate | null }
  | {
      readonly operation: 'approveTechnician';
      readonly decider: Decider;
      readonly gate: StepGate | null;
    }
  | {
      readonly operation: 'rejectTechnician';
      readonly decider: Decider;
      readonly reasonCode: string;
    }
  | {
      readonly operation: 'activateTechnician';
      readonly actorUserId: string;
      /** The eligibility inputs FIX-SUP-002 read; the credentials are loaded here (decision D-8). */
      readonly eligibility: Omit<EligibilityInput, 'credentials' | 'skillIds' | 'now'>;
    }
  | {
      readonly operation: 'suspendTechnician' | 'deactivateTechnician';
      readonly actorUserId: string;
      readonly reasonCode: string;
    };

export type CredentialCommand =
  | { readonly operation: 'markCredentialExpiring' | 'expireCredential' }
  | {
      readonly operation: 'startVerification' | 'verifyCredential';
      readonly decider: Decider;
    }
  | {
      readonly operation: 'rejectCredential';
      readonly decider: Decider;
      readonly reasonCode: string;
    };

interface Request<Command> {
  /** Stable per external attempt (specification section 13). */
  readonly operationId: string;
  /** The version the caller read; a different current version is `VERSION_CONFLICT`. */
  readonly expectedVersion: number;
  readonly command: Command;
}

export type TechnicianRequest = Request<TechnicianCommand> & { readonly technicianId: string };
export type CredentialRequest = Request<CredentialCommand> & { readonly credentialId: string };

export interface TechnicianOutcome {
  readonly replayed: boolean;
  readonly technician: Technician;
  /** Absent on a replay: the prior record is not stored, the current row is the result. */
  readonly transition: TechnicianTransitionRecord | undefined;
}

export interface CredentialOutcome {
  readonly replayed: boolean;
  readonly credential: Credential;
  readonly transition: CredentialTransitionRecord | undefined;
}

export interface TransitionServiceDeps {
  readonly technicians: TechnicianRepository;
  readonly credentials: CredentialRepository;
  readonly operations: OperationRepository;
  readonly telemetry?: Telemetry;
  readonly clock?: () => Date;
}

export interface TransitionService {
  runTechnician(tx: Transaction, request: TechnicianRequest): Promise<TechnicianOutcome>;
  runCredential(tx: Transaction, request: CredentialRequest): Promise<CredentialOutcome>;
}

function assertRequest(id: string, request: Request<unknown>, operation: string): void {
  if (!isUuid(id)) throw new TypeError(`${operation}: id must be a lowercase uuid`);
  if (!isUuid(request.operationId)) {
    throw new TypeError(`${operation}: operationId must be a lowercase uuid`);
  }
  if (!isVersionNumber(request.expectedVersion)) {
    throw new TypeError(`${operation}: expectedVersion must be a positive integer`);
  }
}

const stale = (currentVersion: number): AppError =>
  new AppError(VERSION_CONFLICT, { details: { current_version: currentVersion } });

export function createSupplyTransitionService(deps: TransitionServiceDeps): TransitionService {
  const clock = deps.clock ?? ((): Date => new Date());
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const technicianCounter = telemetry.counter(TECHNICIAN_TRANSITION);
  const credentialCounter = telemetry.counter(CREDENTIAL_TRANSITION);

  function count(
    counter: typeof technicianCounter,
    operation: string,
    from: string,
    to: string,
    outcome: TransitionResult,
  ): void {
    try {
      counter.add(1, { operation, from, to, result: outcome });
    } catch {
      // telemetry never fails the work it observes
    }
  }

  /** `true` when the operation is new; `false` on a replay; a different command is refused. */
  async function claim(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
    command: string,
  ): Promise<boolean> {
    const { recorded } = await deps.operations.recordOperation(tx, aggregate, operationId, command);
    if (recorded) return true;
    const prior = await deps.operations.commandOf(tx, aggregate, operationId);
    if (prior !== command) throw new AppError(SUPPLY_IDEMPOTENCY_MISMATCH);
    return false;
  }

  async function currentCredentialsOf(tx: Transaction, technician: Technician) {
    const own = await deps.credentials.listCredentialsForTechnician(tx, technician.id);
    const held = await deps.credentials.listCredentialsForContractor(tx, technician.contractorId);
    return [...own, ...held];
  }

  /**
   * G-3 does not rest on the caller's scope alone: a technician of the contractor is one of its people
   * even if the scope came back empty. This reads Supply's own rows; the scope still covers
   * administrators, who are not technicians.
   */
  async function refuseColleague(
    tx: Transaction,
    contractorId: string,
    decider: Decider,
  ): Promise<void> {
    if (await deps.technicians.isTechnicianOf(tx, contractorId, decider.userId)) {
      throw new AppError(SUPPLY_SELF_APPROVAL_REFUSED);
    }
  }

  async function applyTechnician(
    tx: Transaction,
    aggregate: TechnicianAggregate,
    command: TechnicianCommand,
  ): Promise<TechnicianOperationResult> {
    const t = aggregate.technician;
    switch (command.operation) {
      case 'startProfile':
        return startProfile(t, command.userId);
      case 'submitProfile':
        return submitProfile(t);
      case 'confirmIdentity':
        return confirmIdentity(t, command.gate);
      case 'confirmDocuments':
        return confirmDocuments(t, command.gate);
      case 'confirmPaymentReadiness':
        return confirmPaymentReadiness(t, command.gate);
      case 'completeTraining':
        return completeTraining(t, command.gate);
      case 'passSandboxTest':
        return passSandboxTest(t, command.gate);
      case 'approveTechnician': {
        const outcome = approveTechnician(t, { decider: command.decider, gate: command.gate });
        await refuseColleague(tx, t.contractorId, command.decider);
        return outcome;
      }
      case 'rejectTechnician': {
        const outcome = rejectTechnician(t, {
          decider: command.decider,
          reasonCode: command.reasonCode,
        });
        await refuseColleague(tx, t.contractorId, command.decider);
        return outcome;
      }
      case 'activateTechnician':
        return activateTechnician(t, {
          actorUserId: command.actorUserId,
          eligibility: {
            ...command.eligibility,
            credentials: await currentCredentialsOf(tx, t),
            skillIds: aggregate.skillIds,
            now: clock(),
          },
        });
      case 'suspendTechnician':
        return suspendTechnician(t, command);
      case 'deactivateTechnician':
        return deactivateTechnician(t, command);
    }
  }

  async function holderUserOf(tx: Transaction, credential: Credential): Promise<string | null> {
    if (credential.technicianId === null) return null;
    const holder = await deps.technicians.loadTechnician(tx, credential.technicianId);
    if (holder === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
    return holder.technician.userId;
  }

  async function applyCredential(
    tx: Transaction,
    aggregate: CredentialAggregate,
    command: CredentialCommand,
  ): Promise<CredentialOperationResult> {
    const c = aggregate.credential;
    const now = clock();
    switch (command.operation) {
      case 'startVerification': {
        const outcome = startVerification(c, {
          decider: command.decider,
          technicianUserId: await holderUserOf(tx, c),
        });
        await refuseColleague(tx, c.contractorId, command.decider);
        return outcome;
      }
      case 'verifyCredential': {
        const outcome = verifyCredential(aggregate, {
          decider: command.decider,
          technicianUserId: await holderUserOf(tx, c),
          now,
        });
        await refuseColleague(tx, c.contractorId, command.decider);
        return outcome;
      }
      case 'rejectCredential': {
        const outcome = rejectCredential(c, {
          decider: command.decider,
          technicianUserId: await holderUserOf(tx, c),
          now,
          reasonCode: command.reasonCode,
        });
        await refuseColleague(tx, c.contractorId, command.decider);
        return outcome;
      }
      case 'markCredentialExpiring':
        return markCredentialExpiring(c);
      case 'expireCredential':
        return expireCredential(c, now);
    }
  }

  return Object.freeze<TransitionService>({
    async runTechnician(tx: Transaction, request: TechnicianRequest): Promise<TechnicianOutcome> {
      assertRequest(request.technicianId, request, 'runTechnician');
      const operation: TechnicianOperation = request.command.operation;
      if (!TECHNICIAN_OPERATIONS.includes(operation)) {
        throw new TypeError('runTechnician: unknown operation');
      }
      const fresh = await claim(
        tx,
        { type: 'Technician', id: request.technicianId },
        request.operationId,
        operation,
      );
      const aggregate = await deps.technicians.loadTechnician(tx, request.technicianId);
      if (aggregate === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
      const { technician } = aggregate;
      if (!fresh) {
        count(technicianCounter, operation, technician.status, technician.status, 'replayed');
        return Object.freeze({ replayed: true, technician, transition: undefined });
      }
      if (technician.version !== request.expectedVersion) throw stale(technician.version);
      try {
        const applied = await applyTechnician(tx, aggregate, request.command);
        const saved = await deps.technicians.saveTechnician(tx, applied.state);
        count(technicianCounter, operation, applied.transition.from, saved.status, 'applied');
        return Object.freeze({
          replayed: false,
          technician: saved,
          transition: applied.transition,
        });
      } catch (error) {
        if (isAppError(error)) {
          count(technicianCounter, operation, technician.status, 'none', 'refused');
        }
        throw error;
      }
    },

    async runCredential(tx: Transaction, request: CredentialRequest): Promise<CredentialOutcome> {
      assertRequest(request.credentialId, request, 'runCredential');
      const operation: CredentialOperation = request.command.operation;
      if (!CREDENTIAL_OPERATIONS.includes(operation)) {
        throw new TypeError('runCredential: unknown operation');
      }
      const fresh = await claim(
        tx,
        { type: 'Credential', id: request.credentialId },
        request.operationId,
        operation,
      );
      const aggregate = await deps.credentials.loadCredential(tx, request.credentialId);
      if (aggregate === undefined) throw new AppError(SUPPLY_CREDENTIAL_NOT_FOUND);
      const { credential } = aggregate;
      if (!fresh) {
        count(credentialCounter, operation, credential.status, credential.status, 'replayed');
        return Object.freeze({ replayed: true, credential, transition: undefined });
      }
      if (credential.version !== request.expectedVersion) throw stale(credential.version);
      try {
        const applied = await applyCredential(tx, aggregate, request.command);
        const saved = await deps.credentials.saveCredential(tx, applied.state);
        count(credentialCounter, operation, applied.transition.from, saved.status, 'applied');
        return Object.freeze({
          replayed: false,
          credential: saved,
          transition: applied.transition,
        });
      } catch (error) {
        if (isAppError(error)) {
          count(credentialCounter, operation, credential.status, 'none', 'refused');
        }
        throw error;
      }
    },
  });
}
