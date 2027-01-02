import { describe, expect, it } from 'vitest';

import { changes, outcomeOf, readRequest } from './request-view';
import { createIntentBook } from '../onboarding-property/intent-book';
import { isDefinitiveRefusal, openRequestIdsOf, refusalOf, settleIntent } from './refusal';

const ID = '33333333-3333-4333-8333-333333333333';

describe('the state table (FIX-HO-008 D7)', () => {
  it.each([
    ['CREATED', 'matching'],
    ['MATCHING', 'matching'],
    ['OFFERING', 'matching'],
    ['MANUAL_DISPATCH', 'manual'],
    ['UNFULFILLED', 'none'],
    ['CANCELLED', 'cancelled'],
    ['ASSIGNED', 'assigned'],
    ['SCHEDULED', 'scheduled'],
  ])('%s is %s', (state, outcome) => {
    expect(outcomeOf(state)).toBe(outcome);
  });

  it('a state the client does not know is neutral, never a guess', () => {
    for (const unknown of [
      'SOMETHING_NEW',
      '',
      'matching',
      'toString',
      '__proto__',
      4,
      null,
      undefined,
    ]) {
      expect(outcomeOf(unknown)).toBe('neutral');
    }
  });

  it('only a request that can still change refreshes by itself', () => {
    for (const o of ['matching', 'manual', 'assigned', 'scheduled'] as const) {
      expect(changes(o)).toBe(true);
    }
    for (const o of ['none', 'cancelled', 'neutral'] as const) {
      expect(changes(o)).toBe(false);
    }
  });

  it('reads the id, the state and the trade, and none of the rest', () => {
    const view = readRequest({
      id: ID,
      state: 'MATCHING',
      state_changed_at: 'x',
      trade_code: 'T',
      postal_code: '77406',
      version: 1,
      price: '$1',
    });
    expect(view).toEqual({
      id: ID,
      state: 'MATCHING',
      outcome: 'matching',
      tradeCode: 'T',
      currentAppointmentId: undefined,
      noAppointment: false,
      timesPassed: false,
      cancelReasons: [],
    });
    for (const trade of [undefined, 4, '', '<b>x</b>', '1A', '_A', 'A'.repeat(65)])
      expect(
        readRequest({ id: ID, state: 'MATCHING', trade_code: trade })?.tradeCode,
      ).toBeUndefined();
    expect(readRequest({ id: 'x', state: 'MATCHING' })).toBeUndefined();
    expect(readRequest(null)).toBeUndefined();
  });

  it('the times are over only when the server says exactly that', () => {
    const read = (over: object) =>
      readRequest({ id: ID, state: 'ASSIGNED', current_appointment_id: null, ...over })
        ?.timesPassed;
    expect(read({ times_passed: true })).toBe(true);
    for (const other of [
      {},
      { times_passed: false },
      { times_passed: 'true' },
      { times_passed: 1 },
    ])
      expect(read(other), JSON.stringify(other)).toBe(false);
  });

  it('takes the home and the case only as ids', () => {
    const read = (value: unknown) => {
      const view = readRequest({
        id: ID,
        state: 'SCHEDULED',
        property_id: value,
        diagnostic_case_id: value,
      });
      return [view?.propertyId, view?.caseId];
    };
    expect(read(ID)).toEqual([ID, ID]);
    for (const bad of [undefined, null, 7, 'x', '../me'])
      expect(read(bad), JSON.stringify(bad)).toEqual([undefined, undefined]);
  });

  it('FIX-FUL-007 D-6: reads the current appointment id the server names, only as a well-formed id', () => {
    const APPT = '44444444-4444-4444-8444-444444444444';
    expect(
      readRequest({ id: ID, state: 'SCHEDULED', current_appointment_id: APPT })
        ?.currentAppointmentId,
    ).toBe(APPT);
    for (const bad of [null, '', 'nonsense', 42, { id: APPT }, `${APPT} `]) {
      expect(
        readRequest({ id: ID, state: 'SCHEDULED', current_appointment_id: bad })
          ?.currentAppointmentId,
        JSON.stringify(bad),
      ).toBeUndefined();
    }
    // only an explicit null says that there is no visit; a missing or malformed id says nothing
    const none = (over: object) =>
      readRequest({ id: ID, state: 'ASSIGNED', ...over })?.noAppointment;
    expect(none({ current_appointment_id: null })).toBe(true);
    expect(none({})).toBe(false);
    for (const other of [APPT, undefined, '', 'nonsense', 42, { id: APPT }])
      expect(none({ current_appointment_id: other }), JSON.stringify(other)).toBe(false);
    // an inherited key is not the server's answer
    const inherited = Object.create({ current_appointment_id: APPT }) as Record<string, unknown>;
    inherited.id = ID;
    inherited.state = 'SCHEDULED';
    expect(readRequest(inherited)?.currentAppointmentId).toBeUndefined();
  });
  it('reads that Fixora closed the request, with a reason it knows or none', () => {
    const closed = (over: object) =>
      readRequest({ id: ID, state: 'CANCELLED', ...over })?.closedByFixora;
    expect(closed({})).toBeUndefined();
    expect(closed({ closed_by_staff: null })).toBeUndefined();
    for (const known of ['HOMEOWNER_NOT_REACHED', 'HOMEOWNER_ASKED'])
      expect(closed({ closed_by_staff: { reason_code: known } })).toBe(known);
    for (const other of [null, 'SAFETY_CONCERN', 'toString', 7])
      expect(closed({ closed_by_staff: { reason_code: other } })).toBeNull();
  });
  it('reads the id of the question from Fixora, and nothing else of it (G-ID-009-4)', () => {
    const asked = (over: object) =>
      readRequest({ id: ID, state: 'MANUAL_DISPATCH', ...over })?.questionId;
    expect(asked({ question: { question_id: ID, asked_at: '2030-01-01T00:00:00Z' } })).toBe(ID);
    expect(asked({})).toBeUndefined();
    for (const bad of [null, 'x', 7, [], {}, { question_id: 'x' }, { question_id: null }])
      expect(asked({ question: bad }), JSON.stringify(bad)).toBeUndefined();
  });
  it('offers a cancellation only with the reasons the server lists (G-FUL-002-1 step 1b)', () => {
    const reasons = (over: object) =>
      readRequest({ id: ID, state: 'MANUAL_DISPATCH', ...over })?.cancelReasons;
    expect(
      reasons({ allowed_actions: { cancel: { reason_codes: ['NO_LONGER_NEEDED', 7, 'OTHER'] } } }),
    ).toEqual(['NO_LONGER_NEEDED', 'OTHER']);
    for (const bad of [
      undefined,
      null,
      'x',
      {},
      { cancel: null },
      { cancel: { reason_codes: 'OTHER' } },
    ])
      expect(reasons({ allowed_actions: bad }), JSON.stringify(bad)).toEqual([]);
    expect(reasons({})).toEqual([]);
  });
});

describe('the refusal table (FIX-HO-008 D6)', () => {
  const api = (code: string) =>
    ({
      kind: 'api',
      status: 422,
      code,
      message: 'IGNORED',
      retryable: false,
      details: {},
      correlationId: 'c',
    }) as const;
  it('reads the code, never the message', () => {
    expect(refusalOf(api('FULFILLMENT_WINDOWS_INVALID'))).toEqual({
      kind: 'windows',
      alternative: 'choose_again',
    });
    expect(refusalOf(api('FULFILLMENT_TRADE_NOT_BOOKABLE'))?.kind).toBe('trade');
    expect(refusalOf(api('FULFILLMENT_URGENCY_NOT_SUPPORTED'))?.kind).toBe('urgency');
    expect(refusalOf(api('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE'))?.alternative).toBe('retry');
    // FIX-FUL-006 review M1: a failing zone source is a retryable unavailability, nothing created
    expect(refusalOf(api('FULFILLMENT_PORT_UNAVAILABLE'))).toEqual({
      kind: 'unavailable',
      alternative: 'retry',
    });
    // the waitlist is offered only as a conditional option, never as a claim about the area
    expect(refusalOf(api('FULFILLMENT_PRECONDITION_NOT_MET'))).toEqual({
      kind: 'precondition',
      alternative: 'waitlist',
    });
    expect(refusalOf(api('SOMETHING_ELSE'))).toBeUndefined();
    expect(refusalOf({ kind: 'network', correlationId: 'c' })).toBeUndefined();
    expect(refusalOf(api('toString'))).toBeUndefined();
  });
});

describe('the open requests a refused booking names', () => {
  const ID = '33333333-3333-4333-8333-333333333333';
  const refused = (code: string, details: Record<string, unknown>) =>
    ({
      kind: 'api',
      status: 409,
      code,
      message: '',
      retryable: false,
      details,
      correlationId: 'c',
    }) as const;
  it('reads only ids, and only of that refusal', () => {
    const code = 'FULFILLMENT_OPEN_REQUEST_EXISTS';
    expect(openRequestIdsOf(refused(code, { open_request_ids: [ID, 'x', 3] }))).toEqual([ID]);
    expect(openRequestIdsOf(refused(code, {}))).toEqual([]);
    expect(openRequestIdsOf(refused('VERSION_CONFLICT', { open_request_ids: [ID] }))).toEqual([]);
    expect(openRequestIdsOf({ kind: 'network', correlationId: 'c' })).toEqual([]);
  });
  it('is a definitive refusal: nothing was made, so the next send has its own key', () => {
    expect(isDefinitiveRefusal(refused('FULFILLMENT_OPEN_REQUEST_EXISTS', {}))).toBe(true);
  });
});

describe('the intent after a refusal (m4)', () => {
  const failure = (status: number) =>
    ({
      kind: 'api',
      status,
      code: 'X',
      message: 'm',
      retryable: false,
      details: {},
      correlationId: 'c',
    }) as const;
  const intent = { idempotencyKey: 'k1', correlationId: 'c1' };
  it('a definitive 4xx refusal is not definitive for timeout, early or rate-limit statuses', () => {
    expect(isDefinitiveRefusal(failure(422))).toBe(true);
    expect(isDefinitiveRefusal(failure(404))).toBe(true);
    for (const s of [408, 425, 429, 500, 503]) expect(isDefinitiveRefusal(failure(s))).toBe(false);
    expect(isDefinitiveRefusal({ kind: 'network', correlationId: 'c' })).toBe(false);
  });
  it('keeps the key after a transient failure and drops it after a definitive refusal', () => {
    const book = createIntentBook();
    settleIntent(book, 'create', 'sig', { ok: false, failure: failure(503), intent } as never);
    expect(book.intentFor('create', 'sig')).toEqual(intent);
    settleIntent(book, 'create', 'sig', { ok: false, failure: failure(422), intent } as never);
    expect(book.intentFor('create', 'sig')).toBeUndefined();
  });
});
