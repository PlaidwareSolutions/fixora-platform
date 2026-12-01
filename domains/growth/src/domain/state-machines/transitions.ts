import {
  CAMPAIGN_STATES,
  RECIPIENT_STATES,
  type CampaignState,
  type RecipientState,
} from '../value-objects/vocabulary.js';

/**
 * The transition tables of FIX-GROW-003 (plan section 3). They are the only place a state move is
 * listed: every operation looks its target up here, and tests hold each table EQUAL to the arrows
 * of Growth specification section 5 plus its dated amendment of 2026-12-01 (decisions D-3 and
 * D-5), to the plan, and to every state pair. A pair the tables do not list is refused with
 * `GROWTH_INVALID_STATE_TRANSITION`.
 *
 * A definition holds states and operations only: no threshold, window or count (Constitution
 * section 13 rule 5). Those are inputs of the rules (`recipient-facts.ts`), never constants here.
 *
 * `COMPLETED` and `CANCELLED` are terminal for a campaign; `CONVERTED`, `SUPPRESSED`,
 * `INELIGIBLE` and `FAILED` for a recipient. The campaign's state is the state of its one run
 * (G-GROW-001-3, decision D-6): no run machine exists.
 */

export interface Transition<State extends string, Operation extends string> {
  readonly from: State;
  readonly operation: Operation;
  readonly to: State;
}

export const CAMPAIGN_OPERATIONS = Object.freeze([
  'validateCampaign',
  'approveCampaign',
  'cancelCampaign',
  'startCampaignRun',
  'pauseCampaign',
  'resumeCampaign',
  'completeCampaign',
] as const);
export type CampaignOperation = (typeof CAMPAIGN_OPERATIONS)[number];

export const RECIPIENT_OPERATIONS = Object.freeze([
  'markEligible',
  'markIneligible',
  'suppressRecipient',
  'requestSend',
  'recordSent',
  'recordSendFailure',
  'recordConversion',
] as const);
export type RecipientOperation = (typeof RECIPIENT_OPERATIONS)[number];

const row = <State extends string, Operation extends string>(
  from: State,
  operation: Operation,
  to: State,
): Transition<State, Operation> => Object.freeze({ from, operation, to });

export const CAMPAIGN_TRANSITIONS: readonly Transition<CampaignState, CampaignOperation>[] =
  Object.freeze([
    // the arrows of specification section 5
    row('DRAFT', 'validateCampaign', 'VALIDATED'),
    // the approval step of OD-W9-06 (decision D-4): ScheduleCampaign carries the approver
    row('VALIDATED', 'approveCampaign', 'SCHEDULED'),
    row('SCHEDULED', 'startCampaignRun', 'RUNNING'),
    row('RUNNING', 'pauseCampaign', 'PAUSED'),
    row('PAUSED', 'completeCampaign', 'COMPLETED'),
    row('SCHEDULED', 'cancelCampaign', 'CANCELLED'),
    // the amendment of 2026-12-01 (decision D-3)
    row('PAUSED', 'resumeCampaign', 'RUNNING'),
    row('RUNNING', 'completeCampaign', 'COMPLETED'),
  ]);

export const RECIPIENT_TRANSITIONS: readonly Transition<RecipientState, RecipientOperation>[] =
  Object.freeze([
    // the chain of specification section 5
    row('CANDIDATE', 'markEligible', 'ELIGIBLE'),
    row('ELIGIBLE', 'requestSend', 'SEND_REQUESTED'),
    row('SEND_REQUESTED', 'recordSent', 'SENT'),
    row('SENT', 'recordConversion', 'CONVERTED'),
    // the amendment of 2026-12-01 (decision D-5): the drawn branch, read from CANDIDATE ...
    row('CANDIDATE', 'suppressRecipient', 'SUPPRESSED'),
    row('CANDIDATE', 'markIneligible', 'INELIGIBLE'),
    // ... the recheck immediately before a send (invariant 2), and where FAILED comes from
    row('ELIGIBLE', 'suppressRecipient', 'SUPPRESSED'),
    row('SEND_REQUESTED', 'recordSendFailure', 'FAILED'),
  ]);

export interface MachineDefinition<State extends string, Operation extends string> {
  readonly aggregate: string;
  readonly states: readonly State[];
  /** The state a new row starts in (the insert's default); no row enters it. */
  readonly initial: State;
  /** States no row leaves. Declared, not derived, so a new state must be placed on purpose. */
  readonly terminal: readonly State[];
  readonly transitions: readonly Transition<State, Operation>[];
}

export const CAMPAIGN_MACHINE: MachineDefinition<CampaignState, CampaignOperation> = Object.freeze({
  aggregate: 'Campaign',
  states: CAMPAIGN_STATES,
  initial: 'DRAFT',
  terminal: Object.freeze(['COMPLETED', 'CANCELLED'] as const),
  transitions: CAMPAIGN_TRANSITIONS,
});

export const RECIPIENT_MACHINE: MachineDefinition<RecipientState, RecipientOperation> =
  Object.freeze({
    aggregate: 'CampaignRecipient',
    states: RECIPIENT_STATES,
    initial: 'CANDIDATE',
    terminal: Object.freeze(['CONVERTED', 'SUPPRESSED', 'INELIGIBLE', 'FAILED'] as const),
    transitions: RECIPIENT_TRANSITIONS,
  });

export const MACHINES = Object.freeze([CAMPAIGN_MACHINE, RECIPIENT_MACHINE] as const);

/** The one campaign state in which a send may be requested (decision D-7). */
export const SENDING_CAMPAIGN_STATE = 'RUNNING' satisfies CampaignState;

/** The one target of a (state, operation) pair, or `undefined` when the table has no such row. */
export function targetOf<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State | undefined {
  return machine.transitions.find((t) => t.from === from && t.operation === operation)?.to;
}

/** True when some operation moves `from` to `to` directly. */
export function isLegalMove<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  to: State,
): boolean {
  return machine.transitions.some((t) => t.from === from && t.to === to);
}
