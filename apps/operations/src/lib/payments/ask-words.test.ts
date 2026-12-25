import { describe, expect, it } from 'vitest';

import { askInWords } from './ask-words';
import { intent } from './fixtures';

/**
 * Held to the server by its own tests: "a retry the provider did not take is sent again only by a staff
 * READ" (`capture-retry.integration`), and by `claimPaymentCall` for every other answer.
 */
describe('what asking about an open request does', () => {
  it.each([
    ['CapturePayment', 'NOT_APPLIED', true, 'the customer’s card can be charged $300.00'],
    ['RefundPayment', 'NOT_APPLIED', true, 'the customer can get $300.00 back'],
    ['AdjustAuthorization', 'NOT_APPLIED', true, 'the hold on the card can be raised to $300.00'],
    ['AuthorizePayment', 'NOT_APPLIED', false, 'Fixora keeps no card details'],
    ['CapturePayment', 'IN_PROGRESS', true, 'not to have taken it, it is sent once more'],
    ['AuthorizePayment', 'IN_PROGRESS', false, 'Nothing is sent again'],
    ['CapturePayment', 'UNKNOWN', false, 'It is a question only: nothing is sent again.'],
    ['RefundPayment', 'UNKNOWN', false, 'It is a question only: nothing is sent again.'],
    ['AuthorizePayment', 'UNKNOWN', false, 'It is a question only: nothing is sent again.'],
    ['CapturePayment', 'PENDING', false, 'the provider is not asked again'],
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
  });

  it.each(['CapturePayment', 'RefundPayment', 'AdjustAuthorization'] as const)(
    '%s sent again: promises no protection after 24 hours, and says to look at the provider first',
    (command) => {
      const { statement } = askInWords(
        intent({
          command,
          provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
        }),
        () => 'yesterday',
      );
      expect(statement).not.toContain('so it is not carried out twice');
      expect(statement).toContain('for 24 hours after the first try');
      expect(statement).toContain('Fixora does not stop a later one');
      expect(statement).toContain('look at the provider first');
    },
  );
});
