import { type ApiFailure, type ApiResult, type Intent, isOutcomeUnknown } from '@fixora/api-client';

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
 * A refusal of a later press about the same thing carries `earlierUnknown`: "nothing was changed" is
 * true of that press only, and what the earlier one made may stand, also when its reason was reworded.
 * That ends when the outcome is known: the command succeeds, or its refusal says what is in force
 * (`settled`). That refusal carries `earlierSettled`: what is in force may be what the earlier press
 * made.
 */
export async function repeatable<T, R extends Answered>(
  drafts: Pick<DraftStore, 'forgetIntent' | 'get' | 'set' | 'delete'>,
  command: Repeatable,
  send: (intent: Intent) => Promise<ApiResult<T>>,
  press: (send: (intent: Intent) => Promise<ApiResult<T>>) => Promise<R>,
): Promise<R> {
  const unanswered = `${command.scope}:unanswered:${JSON.stringify(command.about)}`;
  const earlierUnknown = drafts.get(unanswered) !== undefined;
  const tries = { lost: false, settled: false };
  const result = await press(async (intent) => {
    const answer = await send(intent);
    if (!answer.ok && isOutcomeUnknown(answer.failure)) tries.lost = true;
    tries.settled = !answer.ok && command.settled?.(answer.failure) === true;
    return answer;
  });
  if (tries.lost) drafts.forgetIntent(command.scope);
  if (result.ok || tries.settled) {
    drafts.delete(unanswered);
    return result.ok || !earlierUnknown
      ? result
      : { ...result, refusal: { ...result.refusal, earlierSettled: true } };
  }
  if (tries.lost) drafts.set(unanswered, 'yes');
  return earlierUnknown
    ? { ...result, refusal: { ...result.refusal, earlierUnknown: true } }
    : result;
}

export interface Repeatable {
  readonly scope: string;
  /**
   * What it acts on and the state it asks for, as far as `scope` does not name it: an unclear try is
   * remembered for this only. Never the reason typed or the version it was based on: with another of
   * those it is still a try about the same thing.
   */
  readonly about: unknown;
  /** The refusal that says what the command makes is in force, so an earlier try is unclear no more. */
  readonly settled?: (failure: ApiFailure) => boolean;
}

/** The refusal with this code of the server. */
export const refusedWith =
  (code: string) =>
  (failure: ApiFailure): boolean =>
    failure.kind === 'api' && failure.code === code;

/** `case`: the screen shows nothing of what the command made, so it does not say that it is read. */
export type EarlierUnknown = true | 'case';

interface Answered {
  readonly ok: boolean;
  readonly refusal?: { readonly earlierUnknown?: EarlierUnknown; readonly earlierSettled?: true };
}

const EARLIER_UNKNOWN =
  'This answer is about this try only: an earlier try had no clear answer and may have been carried out.';

/** What a refusal says: its own text and, while an earlier press has no clear answer, that. */
export function withEarlier(body: string, earlier: EarlierUnknown | undefined): string {
  if (earlier === undefined) return body;
  const next =
    earlier === 'case'
      ? 'Trying again shows the working case if there is one, and opens no second one.'
      : 'Once the page has been read again, go by what it shows.';
  return `${body} ${EARLIER_UNKNOWN} ${next}`;
}

/** What a screen says of such a command when its answer is a replay: what holds now is read, not said. */
export const CARRIED_OUT_BEFORE =
  'This request had already been carried out, and nothing was done twice. Once the page has been read again, go by what it shows.';

/** The read that follows an answer: it answered, is still running, failed, or is not spoken of. */
export type ReadSince = 'landed' | 'running' | 'failed' | 'unsaid';

const READ_AGAIN = /\b(the [\p{L}’ ]+?|what is shown) (was|were) read again\b/iu;
/** What to do with the record as read again: said only once it was. */
const GO_BY_IT =
  /[;:.] (?:check (?:what you see|its state|it as it is|the list as it is|both)\b[^.]*|choose from the roles shown now|propose again from what runs now|decide or withdraw the waiting one first)\./giu;

/**
 * A refusal after which a screen reads its record again says so, and says to go by it. That is true
 * only of a read newer than the answer. Until it is there the same sentence says that the read is
 * running, and when it failed that it failed and that the next step is to refresh.
 */
export function withReadAgain(body: string, read: ReadSince): string {
  if (read === 'landed' || !READ_AGAIN.test(body)) return body;
  if (read === 'failed')
    return body
      .replace(GO_BY_IT, '. Refresh before you act.')
      .replace(READ_AGAIN, '$1 could not be read again just now');
  const rest = body.replace(GO_BY_IT, '.');
  if (read === 'running')
    return rest.replace(
      READ_AGAIN,
      (_, what: string, verb: string) =>
        `${what} ${verb === 'was' ? 'is' : 'are'} being read again`,
    );
  const said = rest
    .split(/(?<=\.) /u)
    .map((sentence) => sentence.replace(/ and the [\p{L}’ ]+? (?:was|were) read again\b/iu, ''))
    .filter((sentence) => !READ_AGAIN.test(sentence))
    .join(' ');
  return said === '' ? 'Choose Refresh to read it again.' : said;
}
