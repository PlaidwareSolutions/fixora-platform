import { type ApiResult, type Intent, isOutcomeUnknown } from '@fixora/api-client';

import type { DraftStore } from './drafts.js';

/**
 * One press of a command that the server refuses while what it made is in force (a staff block, a
 * role, an assignment, an open proposal). A key kept after a lost answer replays the first success on
 * the next press, even when what it made was undone since, so the screen would say that something is
 * in force which is not. The key is therefore not kept once any try of a press had no clear answer:
 * the next press is a new request, and the server refuses it if the first one is still in force.
 *
 * The tries of one press share its key, and nothing is sent by itself after a replay: that would undo
 * a newer change someone else made. A command that would make a second record is not one of these.
 */
export async function repeatable<T, R>(
  drafts: Pick<DraftStore, 'forgetIntent'>,
  scope: string,
  send: (intent: Intent) => Promise<ApiResult<T>>,
  press: (send: (intent: Intent) => Promise<ApiResult<T>>) => Promise<R>,
): Promise<R> {
  const tries = { lost: false };
  const result = await press(async (intent) => {
    const answer = await send(intent);
    if (!answer.ok && isOutcomeUnknown(answer.failure)) tries.lost = true;
    return answer;
  });
  if (tries.lost) drafts.forgetIntent(scope);
  return result;
}

/** What a screen says of such a command when its answer is a replay: what holds now is read, not said. */
export const CARRIED_OUT_BEFORE =
  'This request had already been carried out, and nothing was done twice. The page is read again: go by what it shows now.';
