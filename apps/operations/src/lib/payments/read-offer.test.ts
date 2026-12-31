import type { StaffPaymentResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { OPERATION_ID, PERSON_ID, READ_ID, intent, item, payment, usd } from './fixtures';
import type { PaymentIntent } from './offer';
import {
  type ProviderRead,
  isEarlierHold,
  readInWords,
  readOffer,
  replacedReleaseOffers,
  reportedInWords,
} from './read-offer';

/**
 * Which charge or hold the page offers to read and confirm (FIX-OPSW-008), as a table held against the
 * server's rule (`providerReadStanding` in Commerce). The server decides; these are its visible parts.
 */
const read = (found: ProviderRead['found']): ProviderRead => ({
  id: READ_ID,
  found,
  read_at: '2026-12-21T09:30:00.000Z',
});
const answer = (
  status: PaymentIntent['provider_answer']['status'],
  cents: number | null = null,
): PaymentIntent['provider_answer'] => ({
  status,
  amount: cents === null ? null : usd(cents),
  needs_confirmation: false,
});
const closed = { resolution: 'RECONCILIATION' as const, resolved_at: '2026-12-20T11:05:00.000Z' };
const at = (n: number): Partial<PaymentIntent> => ({
  operation_id: `0c1d2e3f-4a5b-4c6d-8e7f-00000080031${String(n)}`,
  asked_at: `2026-12-20T1${String(n)}:00:00.000Z`,
});

const charge = (...intents: Partial<PaymentIntent>[]): StaffPaymentResponse =>
  payment({ state: 'CAPTURE_PENDING', intents: intents.map((i) => intent(i)) });
const hold = (...intents: Partial<PaymentIntent>[]): StaffPaymentResponse =>
  payment({
    state: 'AUTHORIZATION_PENDING',
    authorizations: [],
    intents: intents.map((i) => intent({ command: 'AuthorizePayment', ...i })),
  });
const offered = (data: StaffPaymentResponse): string => {
  const offer = readOffer(data);
  if (offer === undefined) return 'nothing';
  return [
    offer.subject,
    ...(offer.check ? ['check'] : []),
    ...(offer.confirm ? ['confirm'] : []),
  ].join(' ');
};

describe('a charge that may have been made after all (G-COM-005-12)', () => {
  it.each([
    ['declined', charge({ ...closed, provider_answer: answer('DECLINED') }), 'charge check'],
    ['not taken', charge({ ...closed, provider_answer: answer('NOT_APPLIED') }), 'charge check'],
    ['outcome unknown', charge({ ...closed, provider_answer: answer('UNKNOWN') }), 'charge check'],
    ['never sent', charge({ ...closed, provider_answer: answer('NOT_ASKED') }), 'nothing'],
    ['being asked now', charge({ ...closed, provider_answer: answer('IN_PROGRESS') }), 'nothing'],
    [
      'applied',
      charge({ ...closed, resolution: 'APPLIED', provider_answer: answer('CONFIRMED', 30000) }),
      'nothing',
    ],
    // an open request keeps its ordinary question
    ['open, not read', charge({}), 'nothing'],
    ['open, shown as charged', charge({ provider_read: read('SUCCEEDED') }), 'charge confirm'],
    ['open, its hold shown as gone', charge({ provider_read: read('DECLINED') }), 'charge confirm'],
    ['open, nothing shown', charge({ provider_read: read('NOTHING') }), 'nothing'],
    [
      'open with an answer on record',
      charge({ provider_answer: answer('CONFIRMED', 30000), provider_read: read('SUCCEEDED') }),
      'nothing',
    ],
  ])('%s', (_name, data, expected) => {
    expect(offered(data)).toBe(expected);
  });

  it.each([
    ['SUCCEEDED', 'charge check confirm'],
    // the hold is gone, so nothing can be charged any more (G-COM-005-14)
    ['DECLINED', 'charge check confirm'],
    ['NOTHING', 'charge check'],
  ] as const)('a read that shows %s', (found, expected) => {
    expect(
      offered(
        charge({ ...closed, provider_answer: answer('DECLINED'), provider_read: read(found) }),
      ),
    ).toBe(expected);
  });

  it('only the last request that was sent, and none while another is open', () => {
    const first = { ...at(1), ...closed, provider_answer: answer('DECLINED') };
    const second = { ...at(2), ...closed, provider_answer: answer('UNKNOWN') };
    const unsent = { ...at(3), ...closed, provider_answer: answer('NOT_ASKED') };
    for (const order of [
      [first, second, unsent],
      [unsent, second, first],
    ]) {
      expect(readOffer(charge(...order))?.request.operation_id).toBe(at(2).operation_id);
    }
    const open = { ...at(3), provider_answer: answer('NOT_ASKED') };
    expect(offered(charge(first, second, open))).toBe('nothing');
  });

  it('nothing once the payment no longer waits for its charge', () => {
    const request = {
      ...closed,
      provider_answer: answer('DECLINED'),
      provider_read: read('SUCCEEDED'),
    };
    for (const state of ['AUTHORIZED', 'CAPTURED', 'REFUNDED', 'DISPUTED'] as const) {
      expect(offered({ ...charge(request), state })).toBe('nothing');
    }
  });
});

describe('a hold of another amount than asked (G-COM-005-15)', () => {
  it('beside another hold that was told of: asked about again, never confirmed by the one that is gone', () => {
    const gone = {
      id: 'read-1',
      found: 'DECLINED' as const,
      read_at: '2026-12-21T12:00:00.000Z',
    };
    const of = (every_hold: boolean) =>
      readOffer(
        payment({
          state: 'AUTHORIZATION_PENDING',
          intents: [
            intent({
              command: 'AuthorizePayment',
              resolution: 'RECONCILIATION',
              provider_answer: { status: 'DECLINED', amount: null, needs_confirmation: false },
              provider_read: gone,
              not_taken: { possible_from: '2026-12-21T10:00:00.000Z', every_hold, read: null },
            }),
          ],
        }),
      );
    expect(of(false)?.confirm).toEqual(gone);
    expect(of(true)).toMatchObject({ check: true, confirm: undefined });
  });

  it.each([
    [
      'another amount',
      hold({ ...closed, provider_answer: answer('CONFIRMED', 28000) }),
      'hold check',
    ],
    [
      'the amount asked',
      hold({ ...closed, provider_answer: answer('CONFIRMED', 30000) }),
      'nothing',
    ],
    ['own answer lost', hold({ ...closed, provider_answer: answer('UNKNOWN') }), 'hold check'],
    ['never sent', hold({ ...closed, provider_answer: answer('NOT_ASKED') }), 'nothing'],
    ['open, not read', hold({}), 'nothing'],
    ['open, shown as gone', hold({ provider_read: read('DECLINED') }), 'hold confirm'],
  ])('%s', (_name, data, expected) => {
    expect(offered(data)).toBe(expected);
  });

  it('only a read that shows it gone can be confirmed', () => {
    const shown = (found: ProviderRead['found']) =>
      offered(
        hold({
          ...closed,
          provider_answer: answer('CONFIRMED', 28000),
          provider_read: read(found),
        }),
      );
    expect(shown('DECLINED')).toBe('hold check confirm');
    expect(shown('SUCCEEDED')).toBe('hold check');
    expect(shown('NOTHING')).toBe('hold check');
  });

  it('nothing once the payment has its hold or has ended', () => {
    const data = hold({ ...closed, provider_answer: answer('CONFIRMED', 28000) });
    for (const state of ['AUTHORIZED', 'AUTH_FAILED'] as const) {
      expect(offered({ ...data, state })).toBe('nothing');
    }
  });
});

describe('a higher hold that was answered with "pending", or whose answer was lost (G-COM-002-16)', () => {
  const raise = (...intents: Partial<PaymentIntent>[]): StaffPaymentResponse =>
    payment({
      state: 'AUTHORIZED',
      intents: intents.map((i) => intent({ command: 'AdjustAuthorization', ...i })),
    });

  it.each([
    ['not read', 'PENDING', null, 'nothing'],
    ['nothing shown', 'PENDING', 'NOTHING', 'nothing'],
    ['shown as raised', 'PENDING', 'SUCCEEDED', 'raise confirm'],
    ['its answer lost, shown as raised', 'UNKNOWN', 'SUCCEEDED', 'raise confirm'],
    // the recorded answer goes the ordinary way
    ['answered', 'CONFIRMED', 'SUCCEEDED', 'nothing'],
    ['being asked now', 'IN_PROGRESS', 'SUCCEEDED', 'nothing'],
  ] as const)('%s', (_name, status, found, expected) => {
    const data = raise({
      provider_answer: answer(status),
      provider_read: found === null ? null : read(found),
    });
    expect(offered(data)).toBe(expected);
  });

  it('settled already: nothing is confirmed twice', () => {
    const done = { provider_answer: answer('PENDING'), provider_read: read('SUCCEEDED') };
    expect(offered(raise({ ...done, ...closed, resolution: 'APPLIED' }))).toBe('nothing');
    expect(offered(raise({ ...done, ...closed }))).toBe('nothing');
  });
});

describe('a hold, a charge or a release that was answered with "pending" (G-COM-005-44)', () => {
  type Shown = NonNullable<ProviderRead['hold_shown']>;
  const seen = (found: ProviderRead['found'], shown?: Shown): Partial<PaymentIntent> => ({
    provider_answer: answer('PENDING'),
    provider_read: { ...read(found), ...(shown === undefined ? {} : { hold_shown: shown }) },
  });
  const newHold = (over: Partial<PaymentIntent>): StaffPaymentResponse =>
    payment({
      state: 'AUTHORIZED',
      intents: [intent({ command: 'AdjustAuthorization', replaces_hold: true, ...over })],
    });
  const HOLDS = [
    ['a first hold', hold, { command: 'AuthorizePayment' }],
    ['a new hold', newHold, { command: 'AdjustAuthorization', replaces_hold: true }],
  ] as const;

  it.each(
    HOLDS.flatMap(([name, make, of]) =>
      (
        [
          ['made', seen('NOTHING', 'MADE'), 'hold confirm', 'on the card, with exactly'],
          ['cancelled', seen('DECLINED', 'CANCELED'), 'hold confirm', 'as cancelled'],
          ['never completed', seen('DECLINED', 'UNFINISHED'), 'hold confirm', 'never completed'],
          ['nothing clear', seen('NOTHING'), 'nothing', 'Ask again later'],
          [
            'not asked',
            { provider_answer: answer('PENDING'), provider_read: null },
            'nothing',
            undefined,
          ],
        ] as const
      ).map(
        ([what, over, expected, words]) =>
          [name, what, make, { ...of, ...over }, expected, words] as const,
      ),
    ),
  )('%s, %s', (_name, _what, make, over, expected, words) => {
    expect(offered(make(over))).toBe(expected);
    const said = readInWords(intent(over));
    if (words === undefined) expect(said).toBeUndefined();
    else expect(said).toContain(words);
    // settled: nothing is confirmed twice
    expect(offered(make({ ...over, ...closed, resolution: 'APPLIED' }))).toBe('nothing');
  });

  it('that a hold was made settles only the request of a hold', () => {
    expect(offered(charge(seen('NOTHING', 'MADE')))).toBe('nothing');
  });

  it('a charge: made or its hold gone is confirmed, and the question is the ordinary one', () => {
    expect(offered(charge(seen('SUCCEEDED')))).toBe('charge confirm');
    expect(offered(charge(seen('DECLINED')))).toBe('charge confirm');
    expect(offered(charge(seen('NOTHING')))).toBe('nothing');
  });

  const release = (over: Partial<PaymentIntent>) => {
    const { operation_id, amount, asked_at, reconciliation_item_id, provider_answer } =
      intent(over);
    return {
      operation_id,
      amount,
      asked_at,
      resolution: over.resolution ?? null,
      resolved_at: null,
      reconciliation_item_id,
      provider_read: over.provider_read ?? null,
      provider_answer,
    };
  };

  it('a release: gone is confirmed, and one that was charged goes to two people', () => {
    const freeing = (over: Partial<PaymentIntent>, reported: object = {}) =>
      payment({
        state: 'AUTHORIZED',
        intents: [],
        hold_release: 'PENDING',
        hold_release_request: release(over),
        ...reported,
      });
    expect(offered(freeing(seen('DECLINED')))).toBe('release confirm');
    expect(offered(freeing(seen('NOTHING')))).toBe('nothing');
    expect(
      offered(
        freeing(seen('SUCCEEDED'), {
          reported_charge: {
            operation_id: OPERATION_ID,
            shown: 'CHARGED',
            read_by_user_id: PERSON_ID,
            charged_amount: usd(30_000),
          },
        }),
      ),
    ).toBe('reported confirm');
  });

  it('the release of an earlier hold is settled beside whatever the payment offers', () => {
    const freeing = (over: Partial<PaymentIntent>) =>
      payment({ state: 'CAPTURED', replaced_hold_releases: [{ ...release(over), freed: false }] });
    expect(replacedReleaseOffers(freeing(seen('DECLINED')))).toMatchObject([
      { subject: 'release', check: false, request: { command: 'ReleaseReplacedHold' } },
    ]);
    expect(replacedReleaseOffers(freeing(seen('NOTHING')))).toEqual([]);
    expect(replacedReleaseOffers(freeing(seen('SUCCEEDED')))).toEqual([]);
    expect(replacedReleaseOffers(freeing({ ...seen('DECLINED'), resolution: 'APPLIED' }))).toEqual(
      [],
    );
  });
});

describe('the hold of an ended job that the provider refused to free (G-COM-004-1)', () => {
  const freeing = (overrides: Partial<PaymentIntent>): StaffPaymentResponse => {
    const whole = intent({ ...closed, provider_answer: answer('NOT_APPLIED'), ...overrides });
    const request = {
      operation_id: whole.operation_id,
      amount: whole.amount,
      asked_at: whole.asked_at,
      resolution: whole.resolution,
      resolved_at: whole.resolved_at,
      reconciliation_item_id: whole.reconciliation_item_id,
      provider_read: whole.provider_read,
      provider_answer: whole.provider_answer,
    };
    return payment({
      state: 'AUTHORIZED',
      intents: [],
      hold_release: 'PENDING',
      hold_release_request: request,
    });
  };
  it.each([
    ['refused, not read', freeing({}), 'release check'],
    ['shown as gone', freeing({ provider_read: read('DECLINED') }), 'release check confirm'],
    ['nothing shown', freeing({ provider_read: read('NOTHING') }), 'release check'],
    ['still open', freeing({ resolution: null, resolved_at: null }), 'nothing'],
    ['never sent', freeing({ provider_answer: answer('NOT_ASKED') }), 'nothing'],
    // FIX-COM-005: the provider answered that the hold was charged, so staff ask what became of it
    ['answered as charged', freeing({ provider_answer: answer('DECLINED') }), 'release check'],
    [
      'answered as charged, and shown so',
      freeing({ provider_answer: answer('DECLINED'), provider_read: read('SUCCEEDED') }),
      'release check confirm',
    ],
    ['shown as charged', freeing({ provider_read: read('SUCCEEDED') }), 'release check confirm'],
    [
      'answered as charged, and shown as gone: nobody can say which is true',
      freeing({ provider_answer: answer('DECLINED'), provider_read: read('DECLINED') }),
      'release check',
    ],
    [
      'freed',
      { ...freeing({ provider_read: read('DECLINED') }), hold_release: 'RELEASED' as const },
      'nothing',
    ],
  ])('%s', (_name, data, expected) => {
    expect(offered(data)).toBe(expected);
  });

  it('what does not fit together goes to a second person, by the same request', () => {
    const doubt = (shown: 'GONE' | 'CHARGED') => ({
      ...freeing({
        provider_answer: answer('DECLINED'),
        provider_read: read(shown === 'GONE' ? 'DECLINED' : 'NOTHING'),
      }),
      reported_charge: {
        operation_id: OPERATION_ID,
        read_by_user_id: PERSON_ID,
        shown,
        charged_amount: shown === 'CHARGED' ? usd(700) : null,
      },
    });
    expect(offered(doubt('GONE'))).toBe('reported check confirm');
    expect(offered(doubt('CHARGED'))).toBe('reported check confirm');
    expect(readOffer(doubt('CHARGED'))?.request.command).toBe('ReleaseAuthorization');
  });
});

it.each([
  ['a charge', 'CAPTURE_PENDING', 'CapturePayment'],
  ['a hold of another amount', 'AUTHORIZATION_PENDING', 'AuthorizePayment'],
] as const)(
  '%s that waits, reported as charged and shown as gone, goes to a second person by its own request',
  (_name, state, command) => {
    const data = payment({
      state,
      intents: [
        intent({
          ...closed,
          command,
          provider_answer: answer('DECLINED'),
          provider_read: read('DECLINED'),
        }),
      ],
      reported_charge: {
        operation_id: OPERATION_ID,
        read_by_user_id: PERSON_ID,
        shown: 'GONE',
        charged_amount: null,
      },
    });
    expect(offered(data)).toBe('reported check confirm');
    expect(readOffer(data)?.request.command).toBe(command);
  },
);

describe('a charge that was reported after the payment had ended (FIX-COM-005)', () => {
  const ended = (
    found: ProviderRead['found'] | null,
    reported: StaffPaymentResponse['reported_charge'],
  ): StaffPaymentResponse =>
    payment({
      state: 'AUTH_FAILED',
      reported_charge: reported,
      intents: [
        intent({
          command: 'AuthorizePayment',
          resolution: 'APPLIED',
          provider_answer: answer('CONFIRMED', 30000),
          provider_read: found === null ? null : read(found),
        }),
      ],
    });
  const seen = {
    operation_id: OPERATION_ID,
    read_by_user_id: PERSON_ID,
    shown: 'GONE',
    charged_amount: null,
  } as const;
  const unseen = { ...seen, read_by_user_id: null, shown: null };
  it.each([
    ['nothing reported', ended('DECLINED', null), 'nothing'],
    ['not asked yet', ended(null, unseen), 'reported check'],
    ['nobody can ask', ended(null, { ...unseen, operation_id: null }), 'nothing'],
    // a read from before the report is not an answer to it
    ['an older read', ended('DECLINED', unseen), 'reported check'],
    [
      'a kept hold, read as gone before its charge was disputed',
      { ...ended('DECLINED', unseen), state: 'AUTHORIZED' as const },
      'reported check',
    ],
    [
      'a kept hold, read as still there before its charge was disputed',
      { ...ended('NOTHING', unseen), state: 'AUTHORIZED' as const },
      'reported check',
    ],
    ['shown as gone', ended('DECLINED', seen), 'reported check confirm'],
    ['shown as charged', ended('SUCCEEDED', unseen), 'reported check'],
    ['nothing shown', ended('NOTHING', unseen), 'reported check'],
  ])('%s', (_name, data, expected) => {
    expect(offered(data)).toBe(expected);
  });

  it('the kept hold of an ended job: still there, or charged, is confirmed too, before a charge is checked', () => {
    for (const state of ['AUTHORIZED', 'CAPTURE_PENDING'] as const) {
      const kept = (reported: Partial<typeof seen> | { readonly shown: 'HELD' | 'CHARGED' }) => ({
        ...ended('NOTHING', { ...seen, ...reported }),
        state,
      });
      expect(offered(kept({ shown: 'HELD' }))).toBe('reported check confirm');
      const charged = kept({ shown: 'CHARGED', charged_amount: usd(700) } as never);
      expect(offered(charged)).toBe('reported check confirm');
      const [request] = charged.intents;
      if (request === undefined) throw new Error('no request');
      expect(reportedInWords(charged, request)).toContain('was charged: $7.00');
      expect(reportedInWords(kept({ shown: 'HELD' }), request)).toContain('still on the card');
    }
  });
});

describe('one of two holds of a payment (ADR-0023 RH-14)', () => {
  const newHold = (overrides: Partial<PaymentIntent> = {}): PaymentIntent =>
    intent({ command: 'AdjustAuthorization', replaces_hold: true, ...at(2), ...overrides });
  const wrong = newHold({
    ...closed,
    reconciliation_item_id: 'refused',
    provider_answer: answer('CONFIRMED', 28000),
  });
  const refused = item({ id: 'refused', kind: 'PROVIDER_FACT_REFUSED' });
  const first = intent({ command: 'AuthorizePayment', resolution: 'APPLIED', ...at(1) });

  it('a new hold of another amount is read and confirmed while its item is open', () => {
    const data = payment({ intents: [first, wrong], reconciliation_items: [refused] });
    expect(offered(data)).toBe('hold check');
    expect(
      offered({ ...data, intents: [first, { ...wrong, provider_read: read('DECLINED') }] }),
    ).toBe('hold check confirm');
    // its own answer was lost, and only a report named the amount
    expect(offered({ ...data, intents: [{ ...wrong, provider_answer: answer('UNKNOWN') }] })).toBe(
      'hold check',
    );
    // settled, or a new hold that was only declined
    const settled = [item({ id: 'refused', kind: refused.kind, status: 'RESOLVED' })];
    expect(offered({ ...data, reconciliation_items: settled })).toBe('nothing');
    expect(
      offered({
        ...data,
        intents: [newHold({ ...closed, provider_answer: answer('DECLINED') })],
        reconciliation_items: [item({ kind: 'PROVIDER_DECLINED' })],
      }),
    ).toBe('nothing');
  });

  it('knows the earlier hold by a newer one that was made', () => {
    const made = newHold({ resolution: 'APPLIED' });
    expect(isEarlierHold(payment({ intents: [first, made] }), first)).toBe(true);
    expect(isEarlierHold(payment({ intents: [first, made] }), made)).toBe(false);
    expect(isEarlierHold(payment({ intents: [first, wrong] }), first)).toBe(false);
  });

  it('a second charge is shown and never offered to be recorded', () => {
    const request = { ...first, provider_read: read('NOTHING') };
    const twice = payment({
      state: 'CAPTURED',
      capture: { id: 'capture', amount: usd(30000), captured_at: '2026-12-21T09:00:00.000Z' },
      intents: [request],
      reported_charge: {
        operation_id: request.operation_id,
        read_by_user_id: null,
        shown: 'CHARGED',
        charged_amount: usd(28000),
      },
    });
    expect(offered(twice)).toBe('reported check');
    expect(reportedInWords(twice, request)).toMatch(/charged as well: \$280\.00.*commerce lead/);
  });
});

it('the same finding means the opposite for a charge and a hold, and a refund has its own words', () => {
  const words = (command: PaymentIntent['command'], found: ProviderRead['found']) =>
    readInWords(intent({ command, provider_read: read(found) }));
  expect(words('CapturePayment', 'DECLINED')).toContain('the card was not charged');
  expect(words('AuthorizePayment', 'DECLINED')).toContain('the hold is gone');
  expect(words('CapturePayment', 'NOTHING')).toContain('no proof');
  expect(words('RefundPayment', 'SUCCEEDED')).toBeUndefined();
  expect(readInWords(intent())).toBeUndefined();
});

describe('a hold about which the provider’s words do not fit together (G-COM-005-29)', () => {
  const asked = { ...closed, provider_answer: answer('CONFIRMED', 30000), amount: usd(30000) };
  const withItem = (kind: string): StaffPaymentResponse => ({
    ...hold(asked),
    reconciliation_items: [item({ kind })],
  });

  it.each([
    ['its answer and its report disagree', 'PROVIDER_ANSWER_CONFLICT', 'hold check'],
    ['its number had carried another request', 'PROVIDER_CALL_MISMATCH', 'hold check'],
    ['anything else about a hold as asked', 'PROVIDER_OUTCOME_UNKNOWN', 'nothing'],
  ])('%s', (_case, kind, expected) => {
    expect(offered(withItem(kind))).toBe(expected);
  });

  it.each(['PROVIDER_ANSWER_CONFLICT', 'PROVIDER_CALL_MISMATCH'])(
    'an item about the customer record (%s) says nothing about the hold',
    (kind) => {
      const about = 'CUSTOMER_RECORD' as const;
      expect(offered({ ...hold(asked), reconciliation_items: [item({ kind, about })] })).toBe(
        'nothing',
      );
    },
  );
});
