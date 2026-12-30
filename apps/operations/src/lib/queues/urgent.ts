import type { OpsCaseSummary } from '@fixora/api-client';

import { whenText } from '@fixora/staff-shell';
import type { OpsQueue } from './use-queue-data';

/**
 * The open incident on the staff screens (G-OPS-004-10 D-1, D-5, D-8, D-10, D-11). A case is urgent when it
 * is about an incident and is neither resolved nor closed: the rule the server sorts by. No severity.
 */

/** Not "safety": an incident may also be a theft or damage (D-11). */
export const URGENT_INCIDENT = 'Urgent: incident';

/** The queue an incident's case opens in, so the one whose stream the home listens to. */
export const INCIDENT_QUEUE_KEY = 'SAFETY';

export const isUrgent = (c: Pick<OpsCaseSummary, 'subject_type' | 'state'>): boolean =>
  c.subject_type === 'INCIDENT' && c.state !== 'RESOLVED' && c.state !== 'CLOSED';

/** The server's count, or `undefined` from an API that does not count yet: unknown is not zero (D-10). */
const countIn = (queue: Partial<OpsQueue>): number | undefined => queue.untaken_incident_count;

/** The queue holding an incident case nobody has taken, as the server counted it. */
export const incidentQueue = (queues: readonly OpsQueue[]): OpsQueue | undefined =>
  queues.find((queue) => (countIn(queue) ?? 0) > 0);

/** Whether the answer says, for every queue, how many incidents nobody has taken. */
export const incidentsCounted = (queues: readonly OpsQueue[]): boolean =>
  queues.every((queue) => countIn(queue) !== undefined);

/** What the last answer said, and what a screen reader is told about it. */
export interface Heard {
  readonly count: number;
  readonly newest: string | null;
  readonly spoken: string;
}
export const NOTHING_HEARD: Heard = Object.freeze({ count: 0, newest: null, spoken: '' });

/**
 * The next thing to say, after an answer: a sentence only when an incident appeared (the count rose, or
 * the newest one is newer, as when one is taken while another arrives). The same answer returns the
 * same object, so nothing is said again; an incident that was taken clears the sentence silently.
 */
export const hear = (before: Heard, queue: OpsQueue | undefined): Heard =>
  hearNew(
    before,
    queue?.untaken_incident_count ?? 0,
    queue?.newest_untaken_incident_opened_at ?? null,
    (count, at) => `${URGENT_INCIDENT}. ${waitingText(count)} The newest was opened ${at}.`,
  );

/** The same rule for anything that waits: `sentence` words what appeared. */
export function hearNew(
  before: Heard,
  count: number,
  newest: string | null,
  sentence: (count: number, newestAt: string) => string,
): Heard {
  if (count === before.count && newest === before.newest) return before;
  const appeared =
    count > before.count ||
    (newest !== null && before.newest !== null && Date.parse(newest) > Date.parse(before.newest));
  // to the second, so two incidents in one minute are two different sentences
  const spoken =
    appeared && newest !== null ? sentence(count, whenText(newest, { seconds: true })) : '';
  return Object.freeze({ count, newest, spoken });
}

export const waitingText = (count: number): string =>
  count === 1
    ? '1 incident is open and nobody has taken it. It may involve an injury, so look at it first.'
    : `${String(count)} incidents are open and nobody has taken them. They may involve an injury, so look at them first.`;

/** A yes to a safety question that no reviewer has taken yet (G-HO-004-1). No hazard and no severity. */
export const URGENT_ANSWER = 'Urgent: safety answer';

export function answersWaitingText(count: number, notReady: number): string {
  const has =
    count === 1
      ? '1 case has a yes to a safety question and no reviewer has taken it.'
      : `${String(count)} cases have a yes to a safety question and no reviewer has taken them.`;
  if (notReady === 0) return `${has} Look at ${count === 1 ? 'it' : 'them'} first.`;
  // a case that was just sent is in the list, but there is nothing to open yet: no order to do so
  const still = 'Fixora is still taking';
  const wait = 'Tell an engineer if that does not change within minutes.';
  if (notReady < count) {
    return `${has} Look at them first. ${String(notReady)} cannot be opened yet: ${still} ${notReady === 1 ? 'it' : 'them'} in. ${wait}`;
  }
  const it = count === 1 ? 'it' : 'them';
  return `${has} You cannot open ${it} yet: ${still} ${it} in. ${wait}`;
}
