import type { TechnicianAvailabilityResponse } from '@fixora/api-client';

import type { TechnicianStatus } from './offer';

/**
 * The staff fallback for a technician's availability (FIX-OPSW-007 AC-1; `overrideTechnicianAvailability`,
 * FIX-SUP-006; OD-W4-11 A). The server replaces the complete list, so what the person changed is kept
 * as changes against the list the server last returned, as for the skills: when the technician changed
 * the list meanwhile, the new list is read, the same changes are laid over it, and nothing of theirs
 * is taken back unseen. A time the server returned is sent back exactly as it came.
 */
export type Window = TechnicianAvailabilityResponse['windows'][number];

/** The contract's bound on the list (`OverrideAvailabilityRequest.windows.maxItems`). */
export const MAX_WINDOWS = 200;

/** Not after the end of onboarding: a rejected or inactive technician gets no work. */
export const availabilityOffered = (status: TechnicianStatus): boolean =>
  status !== 'REJECTED' && status !== 'INACTIVE';

const INPUT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** A `datetime-local` value read as UTC, as an instant; `undefined` when it is no real minute. */
export function utcMinute(value: string): string | undefined {
  if (!INPUT.test(value)) return undefined;
  const at = new Date(`${value}:00Z`);
  // a date that does not exist (30 February) rolls over to another text
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value)
    ? at.toISOString()
    : undefined;
}

/** The typed time, or `undefined` while one end is missing or it does not end after it starts. */
export function windowOf(start: string, end: string): Window | undefined {
  const from = utcMinute(start);
  const to = utcMinute(end);
  return from === undefined || to === undefined || Date.parse(to) <= Date.parse(from)
    ? undefined
    : { starts_at: from, ends_at: to };
}

/** Whether a time is over, or only its start is past; the server refuses neither, so it is only said. */
export function pastOf(window: Window, now: Date): 'over' | 'started' | undefined {
  if (Date.parse(window.ends_at) <= now.getTime()) return 'over';
  return Date.parse(window.starts_at) < now.getTime() ? 'started' : undefined;
}

const keyOf = (window: Window): string =>
  `${String(Date.parse(window.starts_at))}/${String(Date.parse(window.ends_at))}`;

export const sameWindow = (a: Window, b: Window): boolean => keyOf(a) === keyOf(b);

export interface AvailabilityChanges {
  readonly add: readonly Window[];
  readonly remove: readonly Window[];
}

/** The kept text: `+start/end` and `-start/end`, separated by spaces. */
export function readWindowChanges(text: string): AvailabilityChanges {
  const add: Window[] = [];
  const remove: Window[] = [];
  for (const entry of text.split(' ')) {
    const [start = '', end = '', ...more] = entry.slice(1).split('/');
    if (more.length > 0 || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) {
      continue;
    }
    if (entry.startsWith('+')) add.push({ starts_at: start, ends_at: end });
    else if (entry.startsWith('-')) remove.push({ starts_at: start, ends_at: end });
  }
  return { add, remove };
}

const textOf = ({ add, remove }: AvailabilityChanges): string =>
  [
    ...add.map((w) => `+${w.starts_at}/${w.ends_at}`),
    ...remove.map((w) => `-${w.starts_at}/${w.ends_at}`),
  ].join(' ');

/** The changes with one time put in the list or taken out of it. */
export function switchWindow(
  changes: AvailabilityChanges,
  held: readonly Window[],
  window: Window,
  on: boolean,
): string {
  const other = (w: Window): boolean => !sameWindow(w, window);
  const isHeld = !held.every(other);
  const add = changes.add.filter(other);
  const remove = changes.remove.filter(other);
  if (on && !isHeld) add.push(window);
  if (!on && isHeld) remove.push(window);
  return textOf({ add, remove });
}

export interface AvailabilityPlan {
  /** The complete list to send, by start. */
  readonly next: readonly Window[];
  readonly added: readonly Window[];
  readonly removed: readonly Window[];
}

/** The complete list after the changes; a change the list already shows is dropped. */
export function planWindows(
  held: readonly Window[],
  changes: AvailabilityChanges,
): AvailabilityPlan {
  const added = changes.add.filter((w) => !held.some((h) => sameWindow(h, w)));
  const removed = held.filter((h) => changes.remove.some((w) => sameWindow(h, w)));
  const next = [...held.filter((h) => !removed.includes(h)), ...added].sort(
    (a, b) =>
      Date.parse(a.starts_at) - Date.parse(b.starts_at) ||
      Date.parse(a.ends_at) - Date.parse(b.ends_at),
  );
  return { next, added, removed };
}
