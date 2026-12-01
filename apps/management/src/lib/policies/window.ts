/**
 * The optional effective window of a new version (FIX-MGMT-004 D-5): a start and an end typed in the
 * browser's local time (`datetime-local`) and sent as UTC instants. An end needs a start and may not
 * be before it (the route's rule). A start in the past is not refused here: a draft is not in force,
 * and activation refuses a back-dated window (ADR-0010 PE-16, FIX-MGMT-005).
 */

export interface WindowText {
  readonly from: string;
  readonly to: string;
}

export const EMPTY_WINDOW: WindowText = Object.freeze({ from: '', to: '' });

export type WindowParsed =
  | {
      readonly ok: true;
      readonly from: string | null;
      readonly to: string | null;
    }
  | {
      readonly ok: false;
      readonly field: 'effective_from' | 'effective_to';
      readonly problem: string;
    };

/** A `datetime-local` value as an instant, or `undefined` when it is not one. */
function instantOf(local: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(local)) return undefined;
  const at = new Date(local);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

export function windowOf(window: WindowText): WindowParsed {
  const from = window.from === '' ? null : instantOf(window.from);
  if (from === undefined) {
    return { ok: false, field: 'effective_from', problem: 'Enter a date and time.' };
  }
  const to = window.to === '' ? null : instantOf(window.to);
  if (to === undefined)
    return { ok: false, field: 'effective_to', problem: 'Enter a date and time.' };
  if (to !== null && from === null) {
    return { ok: false, field: 'effective_to', problem: 'An end needs a start.' };
  }
  if (to !== null && from !== null && Date.parse(to) < Date.parse(from)) {
    return { ok: false, field: 'effective_to', problem: 'The end is before the start.' };
  }
  return { ok: true, from, to };
}

/** An instant as the screen shows it: UTC, to the minute. */
export const instantText = (at: string | null, none = 'not set'): string =>
  at === null ? none : `${at.slice(0, 16).replace('T', ' ')} UTC`;
