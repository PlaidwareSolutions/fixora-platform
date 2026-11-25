import type { CurrentWorkOrder } from './read';
import { workChanges, workStarted } from './work-status';

/**
 * What the request page keeps between reads of the work (FIX-HO-011 review m3, m4). Memory only:
 * nothing is stored on the device, it is cleared at sign-out, and it holds no id of a person or any
 * words, only whether the server last said work had started on a request.
 */
export interface StartedMemory {
  remember(requestId: string, started: boolean): void;
  recall(requestId: string): boolean | undefined;
  clear(): void;
}

export function createStartedMemory(): StartedMemory {
  const known = new Map<string, boolean>();
  return {
    remember: (requestId, started) => {
      known.set(requestId, started);
    },
    recall: (requestId) => known.get(requestId),
    clear: () => {
      known.clear();
    },
  };
}

/** The one memory of this browser tab (a module value: it lives as long as the page does). */
export const STARTED_MEMORY: StartedMemory = createStartedMemory();

/**
 * Review m4: whether the arrived card must give way to the work status. A server answer that states
 * a work-order state (or that no work order exists) decides and is remembered for the request; when
 * there is no such answer (the first load, a failed read, an unreadable or unknown answer) the last
 * answer remembered in this session decides, so a later failure never brings a false "arrived" back
 * after work began. With nothing remembered the Wave 4 view stands (false): the fail-closed
 * placeholder of OD-W5-10.
 */
export function startedFor(
  memory: StartedMemory,
  requestId: string,
  work: CurrentWorkOrder | undefined,
): boolean {
  if (work?.kind === 'none') {
    memory.remember(requestId, false);
    return false;
  }
  if (work?.kind === 'work' && work.outcome !== 'neutral') {
    const started = workStarted(work.outcome);
    memory.remember(requestId, started);
    return started;
  }
  return memory.recall(requestId) ?? false;
}

/**
 * Review m3: whether a poll tick reads the work again. The request stays `SCHEDULED` for ever, so the
 * page keeps ticking; once the last answer was a closed or cancelled work order nothing can move it,
 * and the list is not asked again (a reload or "Try again" still reads it).
 */
export function refreshesWork(work: CurrentWorkOrder | undefined): boolean {
  return !(work?.kind === 'work' && !workChanges(work.outcome));
}
