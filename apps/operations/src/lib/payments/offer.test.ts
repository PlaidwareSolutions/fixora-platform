import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { intent, item, payment, payout, release } from './fixtures';
import {
  ITEM_KIND,
  PAYMENT_STATE,
  PAYOUT_STATE,
  beforeClosing,
  itemKind,
  requestInWords,
} from './labels';
import {
  NEW_HOLD_ITEM,
  NEW_HOLD_SINCE_ITEM,
  REPLACED_HOLD_FREED_ITEM,
  REPLACED_HOLD_ITEM,
  newHoldItem,
} from './new-hold';
import {
  type PaymentState,
  type PayoutState,
  callOffer,
  isUnsentRefund,
  canClose,
  isAboutPayout,
  kindOf,
  paymentOffer,
  payoutOffer,
  releaseOffer,
  undecidedReleases,
  requestsOf,
  stateOf,
  waitsForAsker,
} from './offer';

/**
 * The offers (FIX-OPSW-008 D-4), held to Commerce's own transition tables, read as text: a state or a
 * move added there fails here until the offer changes with it.
 */
const COMMERCE = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'domains',
  'commerce',
  'src',
);
const TABLES = readFileSync(join(COMMERCE, 'domain/state-machines/transitions.ts'), 'utf8');
const from = (operation: string): string[] =>
  [...TABLES.matchAll(/row\('([A-Z_]+)', '([A-Za-z]+)', '[A-Z_]+'\)/g)]
    .filter((m) => m[2] === operation)
    .map((m) => m[1] ?? '')
    .sort();
const PAYMENT_STATES = Object.keys(PAYMENT_STATE) as PaymentState[];
const PAYOUT_STATES = Object.keys(PAYOUT_STATE) as PayoutState[];

describe('what a state offers', () => {
  it('knows every state of both machines', () => {
    const vocabulary = readFileSync(join(COMMERCE, 'domain/value-objects/vocabulary.ts'), 'utf8');
    const states = (name: string): string[] => {
      const start = vocabulary.indexOf(`export const ${name}`);
      return [
        ...vocabulary.slice(start, vocabulary.indexOf(']', start)).matchAll(/'([A-Z_]+)'/g),
      ].map((m) => m[1] ?? '');
    };
    expect([...PAYMENT_STATES].sort()).toEqual(states('PAYMENT_STATES').sort());
    expect([...PAYOUT_STATES].sort()).toEqual(states('PAYOUT_STATES').sort());
  });

  it('charge exactly where a capture may be asked for; refund exactly where one may be prepared', () => {
    const offering = (action: string): string[] =>
      PAYMENT_STATES.filter((s) => paymentOffer(s) === action).sort();
    expect(offering('capture')).toEqual(from('requestCapture'));
    const refundable = /prepareRefund: Object\.freeze\(\[([^\]]+)\]/.exec(TABLES)?.[1] ?? '';
    expect(offering('refund')).toEqual(
      [...refundable.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1] ?? '').sort(),
    );
  });

  it('evaluate, release and retry exactly where the payout table allows them', () => {
    const offering = (action: string): string[] =>
      PAYOUT_STATES.filter((s) => payoutOffer(s) === action).sort();
    expect(offering('evaluate')).toEqual(from('markPayoutEligible'));
    expect(offering('release')).toEqual(from('requestPayoutRelease'));
    expect(offering('retry')).toEqual(from('retryPayoutRelease'));
  });
});

describe('a hold that is being freed (G-COM-004-1 step 3)', () => {
  const request = {
    operation_id: 'freed',
    amount: { amount_minor: 30000, currency: 'USD' as const },
    asked_at: '2026-12-25T12:00:00.000Z',
    resolution: null,
    resolved_at: null,
    reconciliation_item_id: 'item',
    provider_read: null,
    provider_answer: { status: 'UNKNOWN', amount: null, needs_confirmation: false },
  } as const;
  const freeing = payment({
    state: 'AUTHORIZED',
    hold_release: 'PENDING',
    hold_release_request: request,
  });

  it('offers no charge, although the published state still says that money is held', () => {
    expect(stateOf(freeing)).toBe('VOID_PENDING');
    expect(paymentOffer(stateOf(freeing))).toBeUndefined();
    const freed = payment({ state: 'CREATED', hold_release: 'RELEASED' });
    expect(stateOf(freed)).toBe('VOIDED');
    expect(paymentOffer(stateOf(freed))).toBeUndefined();
    expect(stateOf(payment({ state: 'AUTHORIZED' }))).toBe('AUTHORIZED');
  });

  it('shows the request, and an item about it is not closed while it is open', () => {
    expect(requestsOf(freeing).map((r) => [r.operation_id, r.command])).toEqual([
      ['freed', 'ReleaseAuthorization'],
    ]);
    const about = item({ id: 'item', status: 'OPEN' });
    expect(isAboutPayout(freeing, about)).toBe(false);
    expect(canClose(freeing, about)).toBe(false);
  });
});

describe('a new hold in place of an earlier one (ADR-0023 RH-11, RH-12)', () => {
  const answer = { status: 'DECLINED', amount: null, needs_confirmation: false } as const;
  const closed = { resolution: 'RECONCILIATION', provider_answer: answer } as const;
  const release = {
    operation_id: 'earlier',
    amount: { amount_minor: 30000, currency: 'USD' as const },
    asked_at: '2026-12-29T12:00:00.000Z',
    resolved_at: null,
    reconciliation_item_id: 'about-earlier',
    provider_read: null,
    freed: false,
    ...closed,
  };
  const of = payment({
    replaced_hold_releases: [release],
    intents: [
      intent({
        command: 'AdjustAuthorization',
        replaces_hold: true,
        reconciliation_item_id: 'about-new',
        ...closed,
      }),
      intent({
        operation_id: 'raise',
        command: 'AdjustAuthorization',
        reconciliation_item_id: 'about-raise',
        ...closed,
      }),
    ],
  });
  const about = (id: string, kind = 'PROVIDER_DECLINED') => newHoldItem(of, item({ id, kind }));

  it('each request has a name of its own, and the state of the payment is still its hold', () => {
    expect(requestsOf(of).map(kindOf)).toEqual([
      'NewHold',
      'AdjustAuthorization',
      'ReleaseReplacedHold',
    ]);
    expect(stateOf(of)).toBe('AUTHORIZED');
    // an API older than this screen leaves the field out
    const older = Object.fromEntries(
      Object.entries(of).filter(([field]) => field !== 'replaced_hold_releases'),
    ) as typeof of;
    expect(requestsOf(older)).toHaveLength(2);
  });

  it('the item says what is not covered; one whose outcome is not known keeps its own words', () => {
    expect(about('about-new')).toBe(NEW_HOLD_ITEM);
    expect(about('about-earlier')).toBe(REPLACED_HOLD_ITEM);
    expect(about('about-raise')).toBeUndefined();
    expect(about('about-new', 'PROVIDER_OUTCOME_UNKNOWN')).toBeUndefined();
    expect(NEW_HOLD_ITEM.before).toMatch(/not covered.*nothing was charged.*another card/);
  });

  it('once it is over, the item says that nothing is left to do', () => {
    const hold = (authorized_at: string) => ({
      id: 'hold',
      sequence_number: 2,
      scope_version_id: 'scope',
      amount: { amount_minor: 30000, currency: 'USD' as const },
      authorized_at,
    });
    const asked = of.intents[0]?.asked_at ?? '';
    const at = (ms: number) => new Date(Date.parse(asked) + ms).toISOString();
    const newItem = item({ id: 'about-new', kind: 'PROVIDER_DECLINED' });
    const earlier = { ...of, authorizations: [hold(at(-60_000))] };
    expect(newHoldItem(earlier, newItem)).toBe(NEW_HOLD_ITEM);
    const since = { ...of, authorizations: [hold(at(-60_000)), hold(at(60_000))] };
    expect(newHoldItem(since, newItem)).toBe(NEW_HOLD_SINCE_ITEM);
    const freed = { ...of, replaced_hold_releases: [{ ...release, freed: true }] };
    const freeItem = item({ id: 'about-earlier', kind: 'PROVIDER_DECLINED' });
    expect(newHoldItem(freed, freeItem)).toBe(REPLACED_HOLD_FREED_ITEM);
    for (const text of [NEW_HOLD_SINCE_ITEM, REPLACED_HOLD_FREED_ITEM]) {
      expect(text.before).toContain('close this item');
      expect(text.before).not.toMatch(/cannot be charged|not covered/);
    }
  });
});

describe('an open request to the provider', () => {
  const answer = (
    status: Parameters<typeof callOffer>[1]['status'],
    needs_confirmation = false,
  ) => ({
    status,
    amount: null,
    needs_confirmation,
  });

  it('is confirmed only when a person must confirm an answer that says what happened', () => {
    expect(callOffer(null, answer('CONFIRMED', true))).toBe('confirm');
    expect(callOffer(null, answer('DECLINED', true))).toBe('confirm');
    for (const status of ['UNKNOWN', 'PENDING', 'NOT_APPLIED', 'IN_PROGRESS'] as const) {
      // even if the server ever set the mark on an answer that says nothing
      expect(callOffer(null, answer(status, true)), status).toBe('ask');
      expect(callOffer(null, answer(status)), status).toBe('ask');
    }
    expect(callOffer(null, answer('CONFIRMED'))).toBe('ask');
  });

  it('offers nothing when it is settled, or when the provider was never asked', () => {
    expect(callOffer('APPLIED', answer('CONFIRMED', true))).toBeUndefined();
    expect(callOffer('RECONCILIATION', answer('UNKNOWN'))).toBeUndefined();
    expect(callOffer(null, answer('NOT_ASKED'))).toBeUndefined();
  });
});

describe('a refund that was not sent yet', () => {
  const held = {
    ...intent({ command: 'RefundPayment', resolution: null, reconciliation_item_id: 'item' }),
    provider_answer: { status: 'NOT_ASKED' as const, amount: null, needs_confirmation: false },
  };

  it('can be ordered to be sent, once a person has an item about it', () => {
    expect(isUnsentRefund(held)).toBe(true);
    expect(isUnsentRefund({ ...held, reconciliation_item_id: null })).toBe(false);
    expect(isUnsentRefund({ ...held, resolution: 'RECONCILIATION' })).toBe(false);
    expect(isUnsentRefund({ ...held, command: 'CapturePayment' })).toBe(false);
    expect(
      isUnsentRefund({ ...held, provider_answer: { ...held.provider_answer, status: 'UNKNOWN' } }),
    ).toBe(false);
  });
});

describe('a payout’s request', () => {
  const PENDING = { status: 'PENDING', amount: null, needs_confirmation: false } as const;
  const read = (found: 'PAID' | 'FAILED' | 'NOTHING') => ({
    id: 'r',
    found,
    read_at: '2026-12-20T13:00:00.000Z',
    read_by_user_id: null,
  });

  it('RELEASED and not reported: ask, and confirm what a read found', () => {
    const released = (overrides: Parameters<typeof release>[0]) =>
      releaseOffer(
        payout({
          state: 'RELEASED',
          release_requests: [release({ resolution: 'APPLIED', ...overrides })],
        }),
      );
    expect(released({ provider_answer: PENDING })).toEqual({ ask: true, confirm: undefined });
    expect(released({ provider_answer: PENDING, provider_read: read('NOTHING') })).toEqual({
      ask: true,
      confirm: undefined,
    });
    for (const found of ['PAID', 'FAILED'] as const) {
      expect(released({ provider_answer: PENDING, provider_read: read(found) })).toEqual({
        ask: true,
        confirm: 'read',
      });
    }
  });

  it('RELEASE_PENDING: ask, confirm a late answer, or a read once it was handed to a person', () => {
    const pending = (overrides: Parameters<typeof release>[0]) =>
      releaseOffer(payout({ state: 'RELEASE_PENDING', release_requests: [release(overrides)] }));
    expect(pending({})).toEqual({ ask: false, confirm: undefined });
    expect(pending({ provider_answer: PENDING })).toEqual({ ask: true, confirm: undefined });
    expect(
      pending({ provider_answer: { status: 'DECLINED', amount: null, needs_confirmation: true } }),
    ).toEqual({ ask: false, confirm: 'answer' });
    expect(
      pending({
        provider_answer: PENDING,
        provider_read: read('PAID'),
        reconciliation_item_id: 'i',
      }),
    ).toEqual({ ask: true, confirm: 'read' });
    expect(pending({ resolution: 'RECONCILIATION', provider_answer: PENDING })).toEqual({
      ask: false,
      confirm: undefined,
    });
  });

  it('contradicting reports: each such request is named, and the newest one loses its other offer', () => {
    const first = release({ resolution: 'RECONCILIATION', outcome_step: 'ASK_PROVIDER' });
    const last = release({ resolution: 'APPLIED', provider_answer: PENDING });
    const both = (newest: typeof last) =>
      payout({ state: 'RELEASED', release_requests: [first, newest] });
    expect(undecidedReleases(both(last))).toEqual([first]);
    expect(releaseOffer(both(last))).toEqual({ ask: true, confirm: undefined });
    const contradicted = {
      ...last,
      provider_read: read('PAID'),
      outcome_step: 'CONFIRM_FOUND' as const,
    };
    expect(undecidedReleases(both(contradicted))).toEqual([first, contradicted]);
    expect(releaseOffer(both(contradicted))).toEqual({ ask: false, confirm: undefined });
    // an API older than this screen leaves the field out
    const older = { ...last, outcome_step: undefined } as unknown as typeof last;
    expect(undecidedReleases(both(older))).toEqual([first]);
  });

  it('a stuck payout is asked about or confirmed exactly as the server says', () => {
    const stuck = (
      stuck_step: ReturnType<typeof payout>['stuck_step'],
      found: 'PAID' | 'FAILED' | 'NOTHING' = 'PAID',
      state: PayoutState = 'RELEASE_PENDING',
    ) =>
      releaseOffer(
        payout({
          state,
          stuck_step,
          release_requests: [release({ resolution: 'RECONCILIATION', provider_read: read(found) })],
        }),
      );
    const none = { ask: false, confirm: undefined };
    expect(stuck('ASK_PROVIDER')).toEqual({ ask: true, confirm: undefined });
    expect(stuck('CONFIRM_FOUND')).toEqual({ ask: true, confirm: 'read' });
    expect(stuck('CONFIRM_FOUND', 'FAILED')).toEqual({ ask: true, confirm: 'read' });
    // an answer that says nothing is never confirmed, whatever the server hints
    expect(stuck('CONFIRM_FOUND', 'NOTHING')).toEqual({ ask: true, confirm: undefined });
    expect(stuck('START_NEW')).toEqual(none);
    // a finding alone offers nothing: the server did not say that it still stands
    expect(stuck(null)).toEqual(none);
    expect(stuck('CONFIRM_FOUND', 'PAID', 'FAILED')).toEqual(none);
  });

  it('only the newest request counts, and no other state offers one', () => {
    const old = release({ resolution: 'RECONCILIATION' });
    const open = release({ provider_answer: PENDING });
    expect(
      releaseOffer(payout({ state: 'RELEASE_PENDING', release_requests: [open, old] })).ask,
    ).toBe(false);
    for (const state of ['NOT_ELIGIBLE', 'ELIGIBLE', 'HOLD', 'PAID', 'FAILED'] as const) {
      expect(releaseOffer(payout({ state, release_requests: [open] })), state).toEqual({
        ask: false,
        confirm: undefined,
      });
    }
  });

  it('waits for the person who asked only while it is pending, open and never sent', () => {
    const waits = (state: PayoutState, overrides: Parameters<typeof release>[0] = {}) =>
      waitsForAsker(payout({ state, release_requests: [release(overrides)] }));
    expect(waits('RELEASE_PENDING')).toBe(true);
    expect(waits('RELEASE_PENDING', { provider_answer: PENDING })).toBe(false);
    expect(waits('RELEASE_PENDING', { resolution: 'RECONCILIATION' })).toBe(false);
    expect(waits('HOLD')).toBe(false);
  });
});

describe('an item', () => {
  it('closes only while it is open and no request of the payment behind it is', () => {
    const open = item();
    expect(canClose(payment({ reconciliation_items: [open] }), open)).toBe(true);
    expect(canClose(payment(), item({ status: 'RESOLVED' }))).toBe(false);
    const linked = intent({ reconciliation_item_id: open.id });
    expect(canClose(payment({ intents: [linked] }), open)).toBe(false);
    expect(canClose(payment({ intents: [{ ...linked, resolution: 'APPLIED' }] }), open)).toBe(true);
  });

  it('every kind Commerce opens has its words; a later one is named and treated as a dispute', () => {
    const advance = readFileSync(join(COMMERCE, 'application/commands/advance.ts'), 'utf8');
    const start = advance.indexOf('export const RECONCILIATION_KINDS');
    const code = advance
      .slice(start, advance.indexOf('] as const', start))
      .replace(/\/\/.*$/gm, '');
    const kinds = [...code.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1] ?? '');
    expect(kinds.length).toBeGreaterThan(10);
    expect(Object.keys(ITEM_KIND).sort()).toEqual([...kinds].sort());
    expect(itemKind('UNMATCHED_SOMETHING').label).toContain('UNMATCHED_SOMETHING');
    expect(itemKind('UNMATCHED_SOMETHING').dispute).toBe(true);
  });

  it('pay that waits for a rule: says so, that nothing failed, and to pay nothing outside Fixora', () => {
    for (const code of [
      'PAY_WAITS_CHARGE_DIFFERS',
      'PAY_WAITS_UNFINISHED_JOB',
      'PAY_WAITS_DISPUTE_LOST',
      'PAY_WAITS_REFUND_PAID',
    ]) {
      const { label, before } = itemKind(code);
      expect(label).toContain('Fixora does not know how much the company gets');
      expect(before).toContain('Nothing went wrong technically');
      expect(before).toContain('Tell the commerce lead');
      expect(before).toContain('Never pay the company outside Fixora');
      expect(before).toContain('once the reason is gone, a person closes it');
    }
    // the reports may not agree, or the dispute is still open: only the inquiry is no fault
    const { label, before } = itemKind('PAY_WAITS_DISPUTE_UNSETTLED');
    expect(label).toContain('Fixora does not know how much the company gets');
    expect(before).toContain(
      'If an inquiry ended without a decision, nothing went wrong technically',
    );
    expect(before.match(/went wrong technically/g)).toHaveLength(1);
    expect(before).toContain('once the reason is gone, a person closes it');
    expect(before).toContain('Never pay the company outside Fixora');
    expect(itemKind('PAY_WAITS_DISPUTE_UNSETTLED').before).toMatch(
      /^This does not say that the customer won/,
    );
  });

  it('pay that waits for an unclear refund: says what to press first, and claims no missing rule', () => {
    const { label, before } = itemKind('PAY_WAITS_REFUND_UNCLEAR');
    expect(label).toContain('not certain whether a refund was paid');
    expect(before).toContain('First press “Check with the provider” at that refund');
    expect(before).toContain('tell the commerce lead');
    expect(before).toContain('Never pay the company outside Fixora');
    expect(before).not.toContain('a rule of the owners is missing');
  });

  it('G-COM-006-1: a hold that ends or ended: says what Fixora does not do by itself, and never asks for a card', () => {
    const soon = itemKind('HOLD_ENDS_SOON');
    const over = itemKind('HOLD_LAPSED');
    expect(soon.label).toContain('ends soon');
    expect(over.label).toContain('nothing was charged');
    expect(soon.before).toContain('Fixora does not hold the amount again by itself');
    expect(over.before).toContain('Fixora does not charge the customer again by itself');
    for (const { before } of [soon, over])
      expect(before.toLowerCase()).toContain('never ask for a card number');
  });

  it('the five kinds of the dispute runbook are treated as about a dispute', () => {
    expect(
      Object.entries(ITEM_KIND)
        .filter(([, text]) => text.dispute)
        .map(([kind]) => kind)
        .sort(),
    ).toEqual([
      'DISPUTE_CLOSED',
      'DISPUTE_NOT_RECORDED',
      'DISPUTE_OPENED',
      'PROVIDER_FACT_REFUSED',
      'UNMATCHED_DISPUTE',
    ]);
  });

  it('a payout not set up: no promise without the exception, and none at all beside a difference', () => {
    const zero = beforeClosing(item({ kind: 'PAYOUT_NOT_CREATED' }));
    expect(zero).toMatch(/^Never pay the company outside Fixora/);
    expect(zero).toContain('Leave it open until this page shows a payout');
    expect(zero).toContain('usually could not read the card fee yet, and then it keeps trying');
    expect(zero).toContain('exactly as large as the company’s share, it has stopped');
    for (const amount_minor of [1, -1]) {
      const shown = beforeClosing(
        item({ kind: 'PAYOUT_NOT_CREATED', difference: { amount_minor, currency: 'USD' } }),
      );
      expect(shown).toContain('Fixora does not try again');
      expect(shown).not.toContain('keeps trying');
    }
    // a difference the page cannot read promises nothing either
    expect(beforeClosing({ kind: 'PAYOUT_NOT_CREATED', difference: null })).not.toContain(
      'keeps trying',
    );
    expect(beforeClosing(item())).toBe(itemKind('DISPUTE_OPENED').before);
  });
});

describe('a request in words', () => {
  const said = (status: Parameters<typeof requestInWords>[1]['status'], needs = false) => ({
    status,
    amount: null,
    needs_confirmation: needs,
  });
  it('an answer that says "not finished" or "not known" never stands beside a settled request', () => {
    for (const status of ['PENDING', 'IN_PROGRESS', 'NOT_ASKED', 'UNKNOWN'] as const) {
      expect(requestInWords('APPLIED', said(status))).toBe(
        'The request was answered, and the answer was applied.',
      );
    }
    expect(requestInWords('RECONCILIATION', said('PENDING'))).toBe(
      'The request was not applied: it was handed to a person.',
    );
  });
  it('an open request says its answer, and that it is not settled', () => {
    expect(requestInWords(null, said('PENDING'))).toBe(
      'The provider took the request and has not finished it. Not settled.',
    );
    expect(requestInWords(null, said('CONFIRMED', true))).toContain('a person must confirm it');
    expect(requestInWords('RECONCILIATION', said('DECLINED'))).toContain('declined it.');
  });
});

it('FIX-COM-004: a step that failed about a payout never says that nothing was sent', () => {
  const about = itemKind('SWEEP_ADVANCE_FAILED', true);
  expect(about.label).toBe('Fixora could not finish something about a payout');
  expect(about.before).toMatch(/names this item, the money may already have left/);
  expect(about.before).toContain('If none names it, look at the check of the disputes');
  expect(about.before).toContain('Otherwise Fixora could not check');
  expect(about.before).toContain('Never pay the company outside Fixora');
  expect(beforeClosing(item({ kind: 'SWEEP_ADVANCE_FAILED' }), true)).toBe(about.before);
  expect(itemKind('SWEEP_ADVANCE_FAILED').before).not.toBe(about.before);
  // no other kind changes its words
  expect(itemKind('PROVIDER_DECLINED', true)).toBe(itemKind('PROVIDER_DECLINED'));
  // the server says what the item is about
  expect(isAboutPayout(payment(), item({ about: 'PAYOUT' }))).toBe(true);
  expect(isAboutPayout(payment(), item({ about: 'PAYMENT' }))).toBe(false);
  // an older API does not: an item no request of the payment names is taken for one about a payout
  const older: Partial<ReturnType<typeof item>> = item({ kind: 'SWEEP_ADVANCE_FAILED' });
  Reflect.deleteProperty(older, 'about');
  const failed = older as ReturnType<typeof item>;
  const other = intent({ reconciliation_item_id: null });
  expect(isAboutPayout(payment({ intents: [other] }), failed)).toBe(true);
  const own = intent({ reconciliation_item_id: failed.id });
  expect(isAboutPayout(payment({ intents: [own] }), failed)).toBe(false);
});

it('closing an item about two answers says that the payout can then be sent again', () => {
  expect(itemKind('PROVIDER_ANSWER_CONFLICT').before).toMatch(
    /may already have been sent.*lets staff send it again/,
  );
});
