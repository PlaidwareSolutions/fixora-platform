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
 * a newer change someone else made. A command that would make a second record, or that does something
 * else when it runs again, is not one of these.
 *
 * Until the command succeeds, the refusal of a later press carries `earlierUnknown`: "nothing was
 * changed" is true of that press only, and what the earlier one made may stand.
 */
export async function repeatable<T, R extends Answered>(
  drafts: Pick<DraftStore, 'forgetIntent' | 'get' | 'set' | 'delete'>,
  scope: string,
  send: (intent: Intent) => Promise<ApiResult<T>>,
  press: (send: (intent: Intent) => Promise<ApiResult<T>>) => Promise<R>,
): Promise<R> {
  const unanswered = `${scope}:unanswered`;
  const earlierUnknown = drafts.get(unanswered) !== undefined;
  const tries = { lost: false };
  const result = await press(async (intent) => {
    const answer = await send(intent);
    if (!answer.ok && isOutcomeUnknown(answer.failure)) tries.lost = true;
    return answer;
  });
  if (tries.lost) drafts.forgetIntent(scope);
  if (result.ok) {
    drafts.delete(unanswered);
    return result;
  }
  if (tries.lost) drafts.set(unanswered, 'yes');
  return earlierUnknown
    ? { ...result, refusal: { ...result.refusal, earlierUnknown: true } }
    : result;
}

interface Answered {
  readonly ok: boolean;
  readonly refusal?: { readonly earlierUnknown?: true };
}

/** What a refusal says instead of "nothing was changed" while an earlier press has no clear answer. */
export const EARLIER_UNKNOWN =
  'An earlier try of this had no clear answer and may have been carried out. The page is read again: go by what it shows now.';

/** What a screen says of such a command when its answer is a replay: what holds now is read, not said. */
export const CARRIED_OUT_BEFORE =
  'This request had already been carried out, and nothing was done twice. The page is read again: go by what it shows now.';
