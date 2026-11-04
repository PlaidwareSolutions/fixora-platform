import { defineCounter } from '@fixora/platform-observability';

/**
 * The transition counter (FIX-DIAG-003 decision D-14, requirement "Observability"). Closed labels
 * only: the operation name, the two case statuses (`none` when a refused transition has no target)
 * and the result. No case id, user id or text is ever a label.
 */
export const CASE_TRANSITION = defineCounter({
  name: 'diagnosis.case_transition',
  unit: '1',
  description:
    'Diagnostic case transitions by operation, from state, to state and result (applied, replayed or refused)',
  labels: ['operation', 'from', 'to', 'result'],
});

export const TRANSITION_RESULTS = Object.freeze(['applied', 'replayed', 'refused'] as const);
export type TransitionResult = (typeof TRANSITION_RESULTS)[number];
