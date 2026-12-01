import {
  INTEGRATION_STATES,
  WEBHOOK_DELIVERY_STATES,
  type IntegrationState,
  type WebhookDeliveryState,
} from '../value-objects/vocabulary.js';

/**
 * The transition tables of FIX-ECO-003 (plan section 3). They are the only place a state move is
 * listed: every operation looks its target up here, and tests hold each table EQUAL to the arrows
 * of Ecosystem specification section 5 plus its dated amendment of 2026-12-01 (ambiguities A-1 and
 * A-2, decisions D-3 and D-4), to the plan, and to every state pair. A pair the tables do not list is
 * refused with `ECOSYSTEM_INVALID_STATE_TRANSITION`.
 *
 * Nothing leaves `ACKNOWLEDGED` or `FAILED_FINAL`: `FAILED_FINAL` is terminal for automation and a
 * person acts on it outside the machine (OD-W10-14 A). `ACKNOWLEDGED` is entered only from `SENT`
 * and only on a confirmed partner answer (D-5). An integration is never terminal: a disabled one
 * comes back only through `CONFIGURED` and a new test (D-3).
 */

export interface Transition<State extends string, Operation extends string> {
  readonly from: State;
  readonly operation: Operation;
  readonly to: State;
}

export const INTEGRATION_OPERATIONS = Object.freeze([
  'configureIntegration',
  'startIntegrationTest',
  'activateIntegration',
  'failIntegrationTest',
  'degradeIntegration',
  'recoverIntegration',
  'disableIntegration',
] as const);
export type IntegrationOperation = (typeof INTEGRATION_OPERATIONS)[number];

export const DELIVERY_OPERATIONS = Object.freeze([
  'dispatchDelivery',
  'acknowledgeDelivery',
  'scheduleDeliveryRetry',
  'failDelivery',
  'resendDelivery',
  'abandonDelivery',
  'refuseDeliveryBeforeSend',
] as const);
export type DeliveryOperation = (typeof DELIVERY_OPERATIONS)[number];

const row = <State extends string, Operation extends string>(
  from: State,
  operation: Operation,
  to: State,
): Transition<State, Operation> => Object.freeze({ from, operation, to });

export const INTEGRATION_TRANSITIONS: readonly Transition<
  IntegrationState,
  IntegrationOperation
>[] = Object.freeze([
  // the unambiguous arrows of specification section 5
  row('DRAFT', 'configureIntegration', 'CONFIGURED'),
  row('CONFIGURED', 'startIntegrationTest', 'TESTING'),
  row('TESTING', 'activateIntegration', 'ACTIVE'),
  row('ACTIVE', 'degradeIntegration', 'DEGRADED'),
  row('DEGRADED', 'recoverIntegration', 'ACTIVE'),
  row('ACTIVE', 'disableIntegration', 'DISABLED'),
  // the amendment of 2026-12-01 (A-1; decision D-3): the FAILED branch leaves TESTING only
  row('TESTING', 'failIntegrationTest', 'FAILED'),
  row('FAILED', 'configureIntegration', 'CONFIGURED'),
  row('FAILED', 'startIntegrationTest', 'TESTING'),
  row('DEGRADED', 'disableIntegration', 'DISABLED'),
  row('DISABLED', 'configureIntegration', 'CONFIGURED'),
]);

export const DELIVERY_TRANSITIONS: readonly Transition<WebhookDeliveryState, DeliveryOperation>[] =
  Object.freeze([
    // the arrows of specification section 5
    row('PENDING', 'dispatchDelivery', 'SENT'),
    row('SENT', 'acknowledgeDelivery', 'ACKNOWLEDGED'),
    row('SENT', 'scheduleDeliveryRetry', 'RETRYING'),
    row('RETRYING', 'abandonDelivery', 'FAILED_FINAL'),
    // the amendment of 2026-12-01 (A-2; decision D-4)
    row('RETRYING', 'resendDelivery', 'SENT'),
    row('SENT', 'failDelivery', 'FAILED_FINAL'),
    row('PENDING', 'refuseDeliveryBeforeSend', 'FAILED_FINAL'),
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

export const INTEGRATION_MACHINE: MachineDefinition<IntegrationState, IntegrationOperation> =
  Object.freeze({
    aggregate: 'Integration',
    states: INTEGRATION_STATES,
    initial: 'DRAFT',
    terminal: Object.freeze([] as const),
    transitions: INTEGRATION_TRANSITIONS,
  });

export const DELIVERY_MACHINE: MachineDefinition<WebhookDeliveryState, DeliveryOperation> =
  Object.freeze({
    aggregate: 'WebhookDelivery',
    states: WEBHOOK_DELIVERY_STATES,
    initial: 'PENDING',
    terminal: Object.freeze(['ACKNOWLEDGED', 'FAILED_FINAL'] as const),
    transitions: DELIVERY_TRANSITIONS,
  });

export const MACHINES = Object.freeze([INTEGRATION_MACHINE, DELIVERY_MACHINE] as const);

/**
 * The integration states that deliver and accept inbound events (decision D-7): a `DISABLED`
 * integration does neither, nor does one that was never activated.
 */
export const OPERATING_INTEGRATION_STATES = Object.freeze([
  'ACTIVE',
  'DEGRADED',
] as const satisfies readonly IntegrationState[]);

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
