import type { OwningDomain } from '../../domain/state-machines/invariants.js';

/**
 * The manual-action ports of FIX-OPS-002 Part 2 (plan D-21 to D-24; ADR-0011 S2, S3 amendment of
 * 2026-12-01; OD-W8-17 A). One port per declared kind, in Operations' own vocabulary: the call names
 * the owning domain's one staff operation, the record it changes, the person who executes it, the
 * recorded reason and the action's `execution_operation_id` as the owning command's operation id,
 * so a repeat of the same call is the same call. The composition root implements each port over the
 * owning domain's application, OUTSIDE any Operations transaction (the action is already saved
 * `EXECUTING`), and answers an `ExecutionAnswer`:
 *
 * - `APPLIED`: the owning domain committed the operation.
 * - `REFUSED`: its rules refused the operation and it committed nothing (its stable error code is
 *   the outcome code).
 * - `FAILED`: it failed and committed nothing.
 *
 * Anything else (a rejection, a timeout, an answer of another shape, another action's operation id)
 * is unresolved: the action stays `EXECUTING` and waits for reconciliation and a person
 * (FIX-OPS-003 D-9, G-OPS-003-3). A port never answers `REFUSED` or `FAILED` for an error whose
 * effect is unknown (FIX-OPS-003 D-10).
 */
export interface ManualActionCall {
  readonly kind: string;
  readonly owningDomain: OwningDomain;
  readonly operation: string;
  readonly targetType: string;
  readonly targetId: string;
  /** The person who executes the action: the owning command's actor and its own checks' subject. */
  readonly actorUserId: string;
  /** Who proposed and who authorized it, as the action records them: an owning rule may ask about them too. */
  readonly proposedByUserId: string;
  readonly authorizedByUserId: string | null;
  /** The reason the proposal recorded (invariant 3), passed to an owning command that takes one. */
  readonly reasonCode: string;
  /** FIX-OPS-006 D-7: the input the proposal recorded; the adapter sends exactly it. `{}` for none. */
  readonly input: Readonly<Record<string, string | number>>;
  /** The action's `execution_operation_id`. */
  readonly idempotencyKey: string;
}

export type ManualActionPort = (call: ManualActionCall) => Promise<unknown>;

/** The composed ports by kind. A declared kind without a port here cannot be proposed (D-22). */
export type ManualActionPorts = Readonly<Record<string, ManualActionPort>>;
