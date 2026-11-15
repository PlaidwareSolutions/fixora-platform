/**
 * What the request screen shows of a service request (FIX-HO-008 D3, D7): a field allowlist and a
 * total table from the server's state to an outcome. Only the server's state decides; an unknown
 * state is neutral, never a guess. Trade, area and version are not shown.
 */
export type Outcome = 'matching' | 'manual' | 'none' | 'cancelled' | 'moved_on' | 'neutral';

export interface RequestView {
  readonly id: string;
  readonly state: string;
  readonly outcome: Outcome;
}

const OUTCOMES: Readonly<Record<string, Outcome>> = Object.freeze({
  CREATED: 'matching',
  MATCHING: 'matching',
  OFFERING: 'matching',
  MANUAL_DISPATCH: 'manual',
  UNFULFILLED: 'none',
  CANCELLED: 'cancelled',
  // the assignment itself is FIX-HO-009
  ASSIGNED: 'moved_on',
  SCHEDULED: 'moved_on',
});

export function outcomeOf(state: unknown): Outcome {
  if (typeof state !== 'string' || !Object.hasOwn(OUTCOMES, state)) return 'neutral';
  return OUTCOMES[state] ?? 'neutral';
}

/** Whether the state can still change by itself, so the screen refreshes. */
export const changes = (outcome: Outcome): boolean => outcome === 'matching';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function readRequest(raw: unknown): RequestView | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { id, state } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || !UUID.test(id) || typeof state !== 'string') return undefined;
  return Object.freeze({ id, state, outcome: outcomeOf(state) });
}
