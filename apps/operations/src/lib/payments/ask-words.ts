import { COMMAND_LABEL } from './labels';
import { amountText } from './money';
import type { ProviderRequest } from './offer';

/**
 * What asking about a request that is still open does (FIX-OPSW-008; `ReconcilePayment READ`). On the
 * server the question runs the request once more (`advanceInContext`, `claimPaymentCall`), so what
 * follows depends on what the provider answered:
 *
 * - `NOT_APPLIED`: a raise, a charge or a refund is SENT AGAIN under its own operation id, after the
 *   server's checks. A refund has an action of its own for that (`SEND_AGAIN`), because a question about
 *   one never sends it. A first hold is not sent again: Fixora keeps no payment method;
 * - `UNKNOWN`: the provider is asked what became of it, and nothing is sent;
 * - `PENDING`, `CONFIRMED`, `DECLINED`: Fixora goes by the answer it has, and nobody is asked;
 * - `IN_PROGRESS`: as the answer turns out by then, so a raise or a charge may be sent again.
 *
 * A request never asked for (`NOT_ASKED`) has no such button (`callOffer`), but for a refund that was held
 * back before it was sent (`isUnsentRefund`): that one can be ordered to be sent.
 */
export interface AskWords {
  readonly title: string;
  readonly statement: string;
  /** Pressing it may move money. */
  readonly movesMoney: boolean;
  /** What the server is asked for. */
  readonly action: 'READ' | 'SEND_AGAIN';
}

function effectOf({ command, amount }: ProviderRequest): string {
  const shown = amountText(amount);
  switch (command) {
    case 'CapturePayment':
      return `the customer’s card can be charged ${shown}`;
    case 'RefundPayment':
      return `the customer can get ${shown} back`;
    case 'ReleaseAuthorization':
      return `the whole hold of ${shown} on the card is freed and nothing is charged`;
    default:
      return `the hold on the card can be raised to ${shown}`;
  }
}

const CHECKED =
  'The server checks first, and sends nothing when the request may not be made any more.';
/** The server sends such a request again for 23 hours after its first try (G-COM-005-25). */
const REPEATED =
  'It is sent again only within 23 hours of the first try, because after 24 hours the provider may no longer recognise it. Later than that nothing is sent: the request is closed, and Fixora asks the provider what became of a charge or a refund.';
/** Freeing a hold has no such limit: a second time changes nothing (G-COM-004-1). */
const repeatedOf = ({ command }: ProviderRequest): string =>
  command === 'ReleaseAuthorization' ? '' : ` ${REPEATED}`;
const CONFIRMED_NEXT = 'If the provider settles it, a person confirms the answer next.';

export function askInWords(intent: ProviderRequest, at: (instant: string) => string): AskWords {
  const request = `the request of ${at(intent.asked_at)}`;
  const what = `${COMMAND_LABEL[intent.command]} ${amountText(intent.amount)}`;
  const question = `Ask the provider what happened: ${what}`;
  const only = (statement: string): AskWords => ({
    title: question,
    statement,
    movesMoney: false,
    action: 'READ',
  });
  const firstHold = intent.command === 'AuthorizePayment';
  const refund = intent.command === 'RefundPayment';
  switch (intent.provider_answer.status) {
    case 'NOT_ASKED':
      return {
        title: `Send the refund that was held back: ${what}`,
        statement: `Fixora held back ${request} before it was sent, because an earlier refund had to be checked first. This sends it now, once. If the provider takes it, ${effectOf(intent)}. If the earlier refund still has to be checked, the server says so and sends nothing.`,
        movesMoney: true,
        action: 'SEND_AGAIN',
      };
    case 'NOT_APPLIED':
      return firstHold
        ? only(
            `The provider did not take ${request}. It cannot be sent again, because Fixora keeps no card details. This records what the provider answered; the customer can then have to enter a card again.`,
          )
        : {
            title: `Send again what the provider did not take: ${what}`,
            statement: `The provider did not take ${request}. This sends the same request to the provider once more. If the provider takes it this time, ${effectOf(intent)}.${repeatedOf(intent)} ${CHECKED}`,
            movesMoney: true,
            action: refund ? 'SEND_AGAIN' : 'READ',
          };
    case 'IN_PROGRESS':
      return firstHold || refund
        ? only(
            `The provider is being asked now, about ${request}. Nothing is sent again. ${CONFIRMED_NEXT}`,
          )
        : {
            title: question,
            statement: `The provider is being asked now, about ${request}. Wait for its answer if you can. If the provider turns out not to have taken it, it is sent once more, and then ${effectOf(intent)}. ${CHECKED}`,
            movesMoney: true,
            action: 'READ',
          };
    case 'PENDING':
      return only(
        `The provider took ${request} and has not finished it. Nothing is sent again, and the provider is not asked again: Fixora waits for its report.`,
      );
    case 'CONFIRMED':
    case 'DECLINED':
      return only(
        `Fixora already has the provider’s answer to ${request}. This lets Fixora record it. Nothing is sent again.`,
      );
    default:
      return only(
        `This asks the provider what happened to ${request}. It is a question only: nothing is sent again. ${CONFIRMED_NEXT}`,
      );
  }
}
