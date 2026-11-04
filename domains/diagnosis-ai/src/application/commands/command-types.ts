import type { Transaction } from '@fixora/platform-database';

import type { SystemActor, UserActor } from './runtime.js';

/** What a command returns: the DTO and the aggregate it concerns. */
export interface CommandResult<D> {
  readonly outcome: 'created' | 'changed' | 'unchanged';
  readonly aggregateId: string;
  readonly data: D;
}

export type Command<I, R> = (tx: Transaction, input: I) => Promise<CommandResult<R>>;

/** The property facts the route reads from Home Intelligence and passes in (D-3; ADR-0011 S4). */
export interface PropertyContext {
  readonly propertyId: string;
  readonly householdId: string | null;
  /** The Property version: the property-context version a case is opened against. */
  readonly version: number;
  /** `{ geography: {...} }`, the subject path of the safety policy (ADR-0010 PE-2). */
  readonly scope: unknown;
  /** True when Home Intelligence reports the property archived (FIX-DIAG-002 L3). */
  readonly archived: boolean;
  /** Whether the equipment is the property's own, asked of Home Intelligence (L3). */
  readonly hasEquipment: (equipmentId: string) => Promise<boolean>;
}

export interface UserCommandBase {
  readonly actor: UserActor;
  /** A uuid per handler run; a job retry reuses it (D-20). */
  readonly operationId: string;
}
export interface WorkerCommandBase {
  readonly actor: SystemActor;
  readonly operationId: string;
}
