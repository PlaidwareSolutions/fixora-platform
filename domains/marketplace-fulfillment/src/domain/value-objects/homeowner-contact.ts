/**
 * What staff record when they try to reach the homeowner of a request that waits for a person
 * (G-FUL-002-1, Q7a). Each try is one append-only dispatch attempt with a closed code: who, when, by
 * which way and what came of it. Never a number, an address, a name or what was said.
 */
export const CONTACT_CHANNELS = Object.freeze(['PHONE', 'TEXT_MESSAGE', 'EMAIL'] as const);
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];

export const CONTACT_OUTCOMES = Object.freeze([
  'NOT_REACHED',
  /** Reached: the homeowner asks Fixora to close the job for them. */
  'ASKED_TO_CLOSE',
  /** Reached: the homeowner still wants the work. Earlier tries no longer count. */
  'WANTS_TO_GO_ON',
] as const);
export type ContactOutcome = (typeof CONTACT_OUTCOMES)[number];

export interface HomeownerContact {
  readonly channel: ContactChannel;
  readonly outcome: ContactOutcome;
  readonly userId: string;
  readonly at: Date;
}

/** Every way into `MANUAL_DISPATCH` leaves one attempt with this prefix. */
const ESCALATED = 'ESCALATED_';

const CONTACT_OF_CODE: ReadonlyMap<string, readonly [ContactChannel, ContactOutcome]> = new Map(
  CONTACT_CHANNELS.flatMap((channel) =>
    CONTACT_OUTCOMES.map(
      (outcome) => [contactCode(channel, outcome), [channel, outcome] as const] as const,
    ),
  ),
);

/**
 * G-ID-009-4: the one question staff can ask the homeowner in the app, and the one stored answer. A "no" is
 * the homeowner's own cancellation. Neither starts with `ESCALATED_` (that would start a new round) and
 * neither is the code of a try.
 */
export const QUESTION_ASKED = 'APP_QUESTION_ASKED';
export const QUESTION_KEEP_LOOKING = 'APP_QUESTION_KEEP_LOOKING';

export interface RecordedAttempt {
  readonly outcomeCode: string;
  readonly actorUserId: string | null;
  readonly attemptedAt: Date;
}

/** The outcome code of the attempt row. */
export function contactCode(channel: ContactChannel, outcome: ContactOutcome): string {
  return `HOMEOWNER_${channel}_${outcome}`;
}

/**
 * The contacts since the request last came to a person, oldest first. `attempts` in their own order.
 * An earlier try belongs to an earlier round: a technician was found in between.
 */
export function contactsOf(attempts: readonly RecordedAttempt[]): readonly HomeownerContact[] {
  return Object.freeze(thisRound(attempts).flatMap((attempt) => contactOf(attempt) ?? []));
}

function thisRound<T extends RecordedAttempt>(attempts: readonly T[]): readonly T[] {
  return attempts.slice(attempts.findLastIndex((a) => a.outcomeCode.startsWith(ESCALATED)) + 1);
}

function contactOf(attempt: RecordedAttempt): HomeownerContact | undefined {
  const known = CONTACT_OF_CODE.get(attempt.outcomeCode);
  if (known === undefined || attempt.actorUserId === null) return undefined;
  const [channel, outcome] = known;
  return Object.freeze({
    channel,
    outcome,
    userId: attempt.actorUserId,
    at: attempt.attemptedAt,
  });
}

/** The last thing the homeowner is known to want. The values are fixed in the API contract. */
export const HOMEOWNER_WISHES = Object.freeze([
  'NOT_SAID',
  'ASKED_TO_CLOSE',
  'WANTS_TO_GO_ON',
] as const);
export type HomeownerWish = (typeof HOMEOWNER_WISHES)[number];

export interface ContactStanding {
  /** What they said last: to staff in a recorded talk, or themselves in the app. */
  readonly wish: HomeownerWish;
  /** The tries without an answer since the homeowner was last heard. An open question is no try. */
  readonly unanswered: readonly HomeownerContact[];
}

/** One reading of the round for the rule, the close and the staff page (G-ID-009-4, choice A-7). */
export function contactStanding(attempts: readonly RecordedAttempt[]): ContactStanding {
  let wish: HomeownerWish = 'NOT_SAID';
  let unanswered: HomeownerContact[] = [];
  for (const attempt of thisRound(attempts)) {
    const contact = contactOf(attempt);
    if (contact?.outcome === 'NOT_REACHED') {
      unanswered.push(contact);
      continue;
    }
    const said =
      attempt.outcomeCode === QUESTION_KEEP_LOOKING ? 'WANTS_TO_GO_ON' : contact?.outcome;
    if (said === undefined) continue;
    wish = said;
    unanswered = [];
  }
  return Object.freeze({ wish, unanswered: Object.freeze(unanswered) });
}

export interface HomeownerQuestion {
  readonly id: string;
  readonly askedAt: Date;
  readonly answeredAt: Date | null;
  /** Not answered, no talk recorded since, and the request did not come to a person anew since. */
  readonly open: boolean;
  /** Of the round the request is in now. */
  readonly current: boolean;
}

/**
 * Every question of a request, oldest first. No row links an answer to its question: the answer of a
 * question is the first one after it in the same round, before any later question and before a talk that
 * ended it (choice A-9). `attempts` in their own order.
 */
export function questionsOf(
  attempts: readonly (RecordedAttempt & { readonly id: string })[],
): readonly HomeownerQuestion[] {
  const questions: HomeownerQuestion[] = [];
  const last = (change: (one: HomeownerQuestion) => Partial<HomeownerQuestion>): void => {
    const one = questions.at(-1);
    if (one !== undefined)
      questions[questions.length - 1] = Object.freeze({ ...one, ...change(one) });
  };
  for (const attempt of attempts) {
    if (attempt.outcomeCode === QUESTION_ASKED) {
      last(() => ({ open: false }));
      questions.push(
        Object.freeze({
          id: attempt.id,
          askedAt: attempt.attemptedAt,
          answeredAt: null,
          open: true,
          current: true,
        }),
      );
    } else if (attempt.outcomeCode === QUESTION_KEEP_LOOKING) {
      last((one) => (one.open ? { answeredAt: attempt.attemptedAt, open: false } : {}));
    } else if (attempt.outcomeCode.startsWith(ESCALATED)) {
      last(() => ({ open: false, current: false }));
    } else if ((contactOf(attempt)?.outcome ?? 'NOT_REACHED') !== 'NOT_REACHED') {
      last(() => ({ open: false }));
    }
  }
  return Object.freeze(questions);
}
