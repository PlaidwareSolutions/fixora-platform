import { defineCounter } from '@fixora/platform-observability';

/**
 * The transition counters (FIX-SUP-003 decision D-14, requirement "Observability"). Closed labels
 * only: the operation name, the two statuses (`none` when a refused transition has no target) and
 * the result. No id, name or number is ever a label.
 */
export const TECHNICIAN_TRANSITION = defineCounter({
  name: 'supply.technician_transition',
  unit: '1',
  description:
    'Technician transitions by operation, from state, to state and result (applied, replayed or refused)',
  labels: ['operation', 'from', 'to', 'result'],
});

export const CREDENTIAL_TRANSITION = defineCounter({
  name: 'supply.credential_transition',
  unit: '1',
  description:
    'Credential transitions by operation, from state, to state and result (applied, replayed or refused)',
  labels: ['operation', 'from', 'to', 'result'],
});

export const TRANSITION_RESULTS = Object.freeze(['applied', 'replayed', 'refused'] as const);
export type TransitionResult = (typeof TRANSITION_RESULTS)[number];
