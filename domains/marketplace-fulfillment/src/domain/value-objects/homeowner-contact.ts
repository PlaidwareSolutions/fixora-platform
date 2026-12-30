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

/** The outcome code of the attempt row. */
export function contactCode(channel: ContactChannel, outcome: ContactOutcome): string {
  return `HOMEOWNER_${channel}_${outcome}`;
}

/**
 * The contacts since the request last came to a person, oldest first. `attempts` in their own order.
 * An earlier try belongs to an earlier round: a technician was found in between.
 */
export function contactsOf(
  attempts: readonly {
    readonly outcomeCode: string;
    readonly actorUserId: string | null;
    readonly attemptedAt: Date;
  }[],
): readonly HomeownerContact[] {
  const start = attempts.findLastIndex((a) => a.outcomeCode.startsWith(ESCALATED));
  const contacts: HomeownerContact[] = [];
  for (const attempt of attempts.slice(start + 1)) {
    const known = CONTACT_OF_CODE.get(attempt.outcomeCode);
    if (known === undefined || attempt.actorUserId === null) continue;
    const [channel, outcome] = known;
    contacts.push(
      Object.freeze({ channel, outcome, userId: attempt.actorUserId, at: attempt.attemptedAt }),
    );
  }
  return Object.freeze(contacts);
}

export interface ContactStanding {
  /** The last time the homeowner was reached, they asked for the job to be closed. */
  readonly askedToClose: boolean;
  /** The tries without an answer since the homeowner was last reached. */
  readonly unanswered: readonly HomeownerContact[];
}

export function contactStanding(contacts: readonly HomeownerContact[]): ContactStanding {
  const reached = contacts.findLastIndex((c) => c.outcome !== 'NOT_REACHED');
  return Object.freeze({
    askedToClose: contacts[reached]?.outcome === 'ASKED_TO_CLOSE',
    unanswered: Object.freeze(contacts.slice(reached + 1)),
  });
}
