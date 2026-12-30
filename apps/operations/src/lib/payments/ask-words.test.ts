import { describe, expect, it } from 'vitest';

import { askInWords } from './ask-words';
import { intent } from './fixtures';

/**
 * Held to the server by its own tests: "a retry the provider did not take is sent again only by a
 * staff SEND_AGAIN" (`capture-retry.integration`), and by `claimPaymentCall` for every other answer.
 */
describe('what asking about an open request does', () => {
  it.each([
    ['CapturePayment', 'NOT_APPLIED', true, 'the customer’s card can be charged $300.00'],
    ['RefundPayment', 'NOT_APPLIED', true, 'the customer can get $300.00 back'],
    ['AdjustAuthorization', 'NOT_APPLIED', true, 'the hold on the card can be raised to $300.00'],
    ['AuthorizePayment', 'NOT_APPLIED', false, 'Fixora keeps no card details'],
    ['CapturePayment', 'IN_PROGRESS', false, 'Nothing is sent again'],
    ['AuthorizePayment', 'IN_PROGRESS', false, 'Nothing is sent again'],
    ['RefundPayment', 'IN_PROGRESS', false, 'Nothing is sent again'],
    ['CapturePayment', 'UNKNOWN', false, 'It is a question only: nothing is sent again.'],
    ['RefundPayment', 'UNKNOWN', false, 'It is a question only: nothing is sent again.'],
    ['AuthorizePayment', 'UNKNOWN', false, 'It is a question only: nothing is sent again.'],
    ['CapturePayment', 'PENDING', false, 'the provider is not asked again'],
    ['RefundPayment', 'PENDING', false, 'If they show the refund as paid or as failed'],
    ['AdjustAuthorization', 'PENDING', false, 'If the hold keeps the higher amount'],
    ['CapturePayment', 'CONFIRMED', false, 'already has the provider’s answer'],
    ['RefundPayment', 'DECLINED', false, 'already has the provider’s answer'],
  ] as const)('%s that reads %s: may move money = %s', (command, status, moves, words) => {
    const said = askInWords(
      intent({ command, provider_answer: { status, amount: null, needs_confirmation: false } }),
      () => 'yesterday',
    );
    expect(said.movesMoney).toBe(moves);
    expect(said.statement).toContain(words);
    expect(said.statement.includes('once more')).toBe(moves);
    expect(/nothing is sent again|cannot be sent again/i.test(said.statement)).toBe(!moves);
    expect(said.title.startsWith('Send again')).toBe(status === 'NOT_APPLIED' && moves);
    // a question never sends anything (FIX-COM-005 box 2)
    expect(said.action).toBe(moves ? 'SEND_AGAIN' : 'READ');
  });

  it.each(['CapturePayment', 'RefundPayment', 'AdjustAuthorization'] as const)(
    '%s sent again: says for how long, and that nothing is sent after that (G-COM-005-25)',
    (command) => {
      const { statement } = askInWords(
        intent({
          command,
          provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
        }),
        () => 'yesterday',
      );
      expect(statement).not.toContain('so it is not carried out twice');
      expect(statement).toContain('only within 23 hours of the first try');
      expect(statement).toContain('nothing is sent: the request is closed');
    },
  );

  it('a new hold is not sent again: the customer asks once more (ADR-0023 RH-11)', () => {
    const said = askInWords(
      intent({
        command: 'AdjustAuthorization',
        replaces_hold: true,
        provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
      }),
      () => 'yesterday',
    );
    expect(said).toMatchObject({ movesMoney: false, action: 'READ' });
    expect(said.title).toContain('make a new hold on the card of $300.00');
    expect(said.statement).toContain('also with another card');
    expect(said.statement).not.toContain('raised');
  });

  it('freeing an earlier hold sent again: says that the newer one stays (ADR-0023 RH-12)', () => {
    const { statement } = askInWords(
      {
        ...intent({
          provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
        }),
        command: 'ReleaseReplacedHold',
      },
      () => 'yesterday',
    );
    expect(statement).toContain(
      'the earlier hold of $300.00 on the card is freed. The newer hold stays',
    );
    expect(statement).not.toContain('23 hours');
  });

  it('a release of the hold sent again: says that the hold is freed, and names no time limit (G-COM-004-1)', () => {
    const { statement, title } = askInWords(
      {
        ...intent({
          provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
        }),
        command: 'ReleaseAuthorization',
      },
      () => 'yesterday',
    );
    expect(title.startsWith('Send again')).toBe(true);
    expect(statement).toContain(
      'the whole hold of $300.00 on the card is freed and nothing is charged',
    );
    expect(statement).not.toContain('raised');
    expect(statement).not.toContain('23 hours');
  });
});
