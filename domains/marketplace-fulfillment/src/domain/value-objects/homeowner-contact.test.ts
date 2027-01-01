import { describe, expect, test } from 'vitest';

import { unreachedHomeownerPolicy } from '../../policies/unreached-homeowner.js';
import {
  CONTACT_CHANNELS,
  CONTACT_OUTCOMES,
  type ContactOutcome,
  QUESTION_ASKED,
  QUESTION_KEEP_LOOKING,
  contactCode,
  contactStanding,
  contactsOf,
  questionsOf,
} from './homeowner-contact.js';

/** G-FUL-002-1, Q7a: which recorded tries count, and the rule they are held against. */
const AT = new Date('2026-12-28T10:00:00Z');
const row = (outcomeCode: string, actorUserId: string | null = 'staff') => ({
  outcomeCode,
  actorUserId,
  attemptedAt: AT,
});
const phone = (outcome: ContactOutcome) => row(contactCode('PHONE', outcome));

describe('the tries that count', () => {
  test('every code fits the attempt row and is read back as what was recorded', () => {
    for (const channel of CONTACT_CHANNELS) {
      for (const outcome of CONTACT_OUTCOMES) {
        const code = contactCode(channel, outcome);
        expect(code).toMatch(/^[A-Z][A-Z0-9_]{0,63}$/);
        expect(contactsOf([row(code)])).toEqual([{ channel, outcome, userId: 'staff', at: AT }]);
      }
    }
  });

  test('only since the request last came to a person; other attempts are no try', () => {
    const contacts = contactsOf([
      row('ESCALATED_NO_ELIGIBLE_TECHNICIAN'),
      phone('NOT_REACHED'),
      row('ASSIGNED_MANUALLY'),
      row('ESCALATED_STAFF_TAKEOVER'),
      phone('NOT_REACHED'),
      row('INDEPENDENCE_NOT_CHECKED'),
      row('HOMEOWNER_PIGEON_NOT_REACHED'),
      row(contactCode('EMAIL', 'NOT_REACHED'), null),
      row(contactCode('EMAIL', 'NOT_REACHED')),
    ]);
    expect(contacts.map((c) => c.channel)).toEqual(['PHONE', 'EMAIL']);
  });

  const standing = (...said: (ContactOutcome | 'ASKED_IN_APP' | 'YES_IN_APP')[]) => {
    const { wish, unanswered } = contactStanding(
      said.map((one) =>
        one === 'ASKED_IN_APP'
          ? row(QUESTION_ASKED)
          : one === 'YES_IN_APP'
            ? row(QUESTION_KEEP_LOOKING, 'homeowner')
            : phone(one),
      ),
    );
    return [wish, unanswered.length];
  };
  test('a talk with the homeowner ends the tries before it, and the last talk says what they want', () => {
    expect(standing()).toEqual(['NOT_SAID', 0]);
    expect(standing('NOT_REACHED', 'NOT_REACHED')).toEqual(['NOT_SAID', 2]);
    expect(standing('NOT_REACHED', 'WANTS_TO_GO_ON', 'NOT_REACHED')).toEqual(['WANTS_TO_GO_ON', 1]);
    expect(standing('ASKED_TO_CLOSE')).toEqual(['ASKED_TO_CLOSE', 0]);
    expect(standing('ASKED_TO_CLOSE', 'NOT_REACHED')).toEqual(['ASKED_TO_CLOSE', 1]);
    expect(standing('ASKED_TO_CLOSE', 'WANTS_TO_GO_ON')).toEqual(['WANTS_TO_GO_ON', 0]);
    expect(standing('WANTS_TO_GO_ON', 'ASKED_TO_CLOSE')).toEqual(['ASKED_TO_CLOSE', 0]);
  });
  test('G-ID-009-4: a yes in the app counts as a talk, an open question counts as nothing', () => {
    expect(standing('ASKED_IN_APP')).toEqual(['NOT_SAID', 0]);
    expect(standing('NOT_REACHED', 'ASKED_IN_APP', 'NOT_REACHED')).toEqual(['NOT_SAID', 2]);
    expect(standing('ASKED_TO_CLOSE', 'ASKED_IN_APP')).toEqual(['ASKED_TO_CLOSE', 0]);
    expect(standing('ASKED_TO_CLOSE', 'NOT_REACHED', 'ASKED_IN_APP', 'YES_IN_APP')).toEqual([
      'WANTS_TO_GO_ON',
      0,
    ]);
    expect(standing('ASKED_IN_APP', 'YES_IN_APP', 'ASKED_TO_CLOSE')).toEqual(['ASKED_TO_CLOSE', 0]);
  });
});

describe('G-ID-009-4: the question and its answer', () => {
  const HOUR = 3_600_000;
  /** Attempts an hour apart; the id is the place in the list. */
  const read = (...codes: string[]) =>
    questionsOf(
      codes.map((outcomeCode, i) => ({
        id: String(i),
        outcomeCode,
        actorUserId: 'someone',
        attemptedAt: new Date(AT.getTime() + i * HOUR),
      })),
    ).map((q) => [
      q.id,
      q.answeredAt === null ? null : (q.answeredAt.getTime() - AT.getTime()) / HOUR,
      q.open,
      q.current,
    ]);
  const ROUND = 'ESCALATED_STAFF_TAKEOVER';
  const TALK = contactCode('PHONE', 'ASKED_TO_CLOSE');

  test('the codes start no round and are no try', () => {
    for (const code of [QUESTION_ASKED, QUESTION_KEEP_LOOKING]) {
      expect(code).toMatch(/^[A-Z][A-Z0-9_]{0,63}$/);
      expect(code.startsWith('ESCALATED_')).toBe(false);
      expect(contactsOf([row(code)])).toEqual([]);
    }
  });

  test('open until it is answered, a talk is recorded or a new round starts; a try without an answer leaves it open', () => {
    const NOBODY = contactCode('EMAIL', 'NOT_REACHED');
    expect(read(ROUND, QUESTION_ASKED, NOBODY)).toEqual([['1', null, true, true]]);
    expect(read(ROUND, QUESTION_ASKED, QUESTION_KEEP_LOOKING)).toEqual([['1', 2, false, true]]);
    expect(read(ROUND, QUESTION_ASKED, TALK)).toEqual([['1', null, false, true]]);
    expect(read(ROUND, QUESTION_ASKED, 'ASSIGNED_MANUALLY', ROUND)).toEqual([
      ['1', null, false, false],
    ]);
  });

  test('a question that a talk ended never takes the answer of the next one', () => {
    expect(read(QUESTION_ASKED, TALK, QUESTION_ASKED, QUESTION_KEEP_LOOKING)).toEqual([
      ['0', null, false, true],
      ['2', 3, false, true],
    ]);
    expect(read(QUESTION_ASKED, TALK, QUESTION_KEEP_LOOKING)).toEqual([['0', null, false, true]]);
    expect(read(QUESTION_KEEP_LOOKING)).toEqual([]);
  });
});

describe('the rule', () => {
  const values = {
    minimumAttempts: 3,
    minimumMinutesBetween: 30,
    minimumHoursSinceFirst: 24,
    placeholder: false,
  };
  /** `count` tries, half an hour apart. */
  const tries = (count: number) => Array.from({ length: count }, (_, i) => i * 1800);
  const ask = (
    attempts: unknown,
    hours: unknown,
    changed: Partial<Record<keyof typeof values, unknown>> = {},
    accepted: unknown = false,
  ) => {
    const { outcome, reasons } = unreachedHomeownerPolicy.evaluate(
      {
        attempt_seconds: typeof attempts === 'number' ? tries(attempts) : attempts,
        hours_since_first: hours,
        placeholder_accepted: accepted,
      } as never,
      { ...values, ...changed } as never,
    );
    return [outcome, ...reasons];
  };
  test('as many tries and as many hours as the version says, and not one less', () => {
    expect(ask(3, 24)).toEqual(['allow', 'ATTEMPTS_ENOUGH']);
    expect(ask(2, 500)).toEqual(['deny', 'ATTEMPTS_TOO_FEW']);
    expect(ask(9, 23)).toEqual(['deny', 'FIRST_ATTEMPT_TOO_RECENT']);
    expect(ask(3, 0, { minimumHoursSinceFirst: 0 })).toEqual(['allow', 'ATTEMPTS_ENOUGH']);
  });
  test('tries at the same moment, or too close to the last one that counted, are one try', () => {
    const few = ['deny', 'ATTEMPTS_TOO_FEW'];
    expect(ask([0, 0, 0], 24)).toEqual(few);
    expect(ask([0, 1800, 3599], 24)).toEqual(few);
    // the pause is counted from the last try that counted, so a chain of quick calls adds nothing
    expect(ask([0, 900, 1799, 1800, 2700], 24)).toEqual(few);
    expect(ask([0, 0, 1800, 1801, 3600], 24)).toEqual(['allow', 'ATTEMPTS_ENOUGH']);
  });
  test('a placeholder closes nothing where none is accepted', () => {
    expect(ask(3, 24, { placeholder: true }, true)).toEqual(['allow', 'ATTEMPTS_ENOUGH']);
    for (const accepted of [false, undefined, 'true', 1]) {
      expect(ask(3, 24, { placeholder: true }, accepted)).toEqual([
        'deny',
        'PLACEHOLDER_NOT_FOR_RELEASE',
      ]);
    }
  });
  test('values no version may carry, and a broken context, allow nothing', () => {
    for (const wrong of [
      { minimumAttempts: 0 },
      { minimumAttempts: 1.5 },
      { minimumMinutesBetween: 0 },
      { minimumMinutesBetween: undefined },
      { minimumHoursSinceFirst: -1 },
      { placeholder: 'no' },
    ]) {
      expect(ask(99, 999, wrong)).toEqual(['deny', 'VALUES_INVALID']);
    }
    expect(ask('3', 24)).toEqual(['deny', 'VALUES_INVALID']);
    expect(ask([0, '1800', 3600], 24)).toEqual(['deny', 'VALUES_INVALID']);
    expect(ask(3, undefined)).toEqual(['deny', 'VALUES_INVALID']);
  });
});
