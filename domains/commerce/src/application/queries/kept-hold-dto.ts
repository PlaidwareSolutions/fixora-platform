import { type MoneyWire, toWire } from '@fixora/money';

import type {
  ChargedFor,
  KeptHoldDecision,
  WorkRecordKind,
} from '../../domain/aggregates/model.js';

/** One staff decision about a kept hold, as staff see it (FIX-COM-005 box 4). */
export interface KeptHoldDecisionDto {
  readonly id: string;
  readonly outcome: string;
  readonly status: string;
  readonly charge: {
    readonly amount: MoneyWire;
    readonly held: MoneyWire;
    /** The most that could be charged when it was proposed. */
    readonly limit: MoneyWire;
    readonly charged_for: ChargedFor;
    readonly evidence: { readonly kind: WorkRecordKind; readonly id: string };
  } | null;
  readonly proposed_by_user_id: string;
  readonly proposed_at: string;
  readonly decided_by_user_id: string | null;
  readonly decided_at: string | null;
  readonly ended_at: string | null;
}

export const toKeptHoldDecisionDto = (decision: KeptHoldDecision): KeptHoldDecisionDto =>
  Object.freeze({
    id: decision.id,
    outcome: decision.outcome,
    status: decision.status,
    charge:
      decision.charge === null
        ? null
        : Object.freeze({
            amount: toWire(decision.charge.amount),
            held: toWire(decision.charge.held),
            limit: toWire(decision.charge.limit),
            charged_for: decision.charge.chargedFor,
            evidence: Object.freeze({ ...decision.charge.evidence }),
          }),
    proposed_by_user_id: decision.proposedByUserId,
    proposed_at: decision.proposedAt.toISOString(),
    decided_by_user_id: decision.decidedByUserId,
    decided_at: decision.decidedAt?.toISOString() ?? null,
    ended_at: decision.endedAt?.toISOString() ?? null,
  });
