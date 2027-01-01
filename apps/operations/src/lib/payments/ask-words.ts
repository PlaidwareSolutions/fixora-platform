import { COMMAND_LABEL } from './labels';
import { amountText } from './money';
import { type ProviderRequest, kindOf } from './offer';

/**
 * What asking about a request that is still open does (FIX-OPSW-008; `ReconcilePayment`). A question
 * (`READ`) never sends anything (FIX-COM-005 box 2). What follows depends on what the provider answered:
 *
 * - `NOT_APPLIED`: SENT AGAIN under its own operation id, after the server's checks, by an action of its
 *   own (`SEND_AGAIN`). A first or a new hold is not sent again: the customer asks once more;
 * - `UNKNOWN`: the provider is asked what became of it, and nothing is sent;
 * - `PENDING`: the provider is asked what its record shows now (G-COM-002-16, G-COM-005-44);
 * - `CONFIRMED`, `DECLINED`: Fixora goes by the answer it has, and nobody is asked;
 * - `IN_PROGRESS`: the provider is being asked now, and nothing is sent.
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
    case 'ReleaseReplacedHold':
      return `the earlier hold of ${shown} on the card is freed. The newer hold stays, and nothing is charged`;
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
  command === 'ReleaseAuthorization' || command === 'ReleaseReplacedHold' ? '' : ` ${REPEATED}`;
const CONFIRMED_NEXT = 'If the provider settles it, a person confirms the answer next.';

/** What the provider is asked about a request that it answered with "pending", and what can follow. */
function pendingQuestionOf({ command, replaces_hold }: ProviderRequest): string {
  if (command === 'AuthorizePayment' || replaces_hold === true) {
    return 'This asks the provider what became of the hold. Nothing is sent again. If the hold was made, or if there is none, a person confirms that next.';
  }
  switch (command) {
    case 'RefundPayment':
      return 'This asks the provider what its records show now. Nothing is sent again. If they show the refund as paid or as failed, a person confirms that next.';
    case 'AdjustAuthorization':
      return 'This asks the provider how much the hold keeps now. Nothing is sent again. If the hold keeps the higher amount because of this request, a person confirms that next.';
    case 'CapturePayment':
      return 'This asks the provider whether the card was charged. Nothing is sent again, and the card is not charged a second time. If it shows the charge as made, or the hold as gone, a person confirms that next.';
    default:
      return 'This asks the provider whether the hold is gone. Nothing is sent again. If it is gone, a person confirms that next. If it was charged instead, two people settle that.';
  }
}

export function askInWords(intent: ProviderRequest, at: (instant: string) => string): AskWords {
  const request = `the request of ${at(intent.asked_at)}`;
  const what = `${COMMAND_LABEL[kindOf(intent)]} ${amountText(intent.amount)}`;
  const question = `Ask the provider what happened: ${what}`;
  const only = (statement: string): AskWords => ({
    title: question,
    statement,
    movesMoney: false,
    action: 'READ',
  });
  const firstHold = intent.command === 'AuthorizePayment';
  const newHold = intent.replaces_hold === true;
  switch (intent.provider_answer.status) {
    case 'NOT_ASKED':
      return {
        title: `Send the refund that was not sent yet: ${what}`,
        statement: `${request.charAt(0).toUpperCase()}${request.slice(1)} was not sent yet. This sends it now, once. If the provider takes it, ${effectOf(intent)}. If an earlier refund has to be checked first, the server says so and sends nothing.`,
        movesMoney: true,
        action: 'SEND_AGAIN',
      };
    case 'NOT_APPLIED':
      return newHold
        ? only(
            `The provider did not take ${request}. It cannot be sent again. This records what the provider answered; the customer can then ask for a new hold once more, also with another card.`,
          )
        : firstHold
          ? only(
              `The provider did not take ${request}. It cannot be sent again, because Fixora keeps no card details. This records what the provider answered; the customer can then have to enter a card again.`,
            )
          : {
              title: `Send again what the provider did not take: ${what}`,
              statement: `The provider did not take ${request}. This sends the same request to the provider once more. If the provider takes it this time, ${effectOf(intent)}.${repeatedOf(intent)} ${CHECKED}`,
              movesMoney: true,
              action: 'SEND_AGAIN',
            };
    case 'IN_PROGRESS':
      return only(
        `The provider is being asked now, about ${request}. Nothing is sent again. ${CONFIRMED_NEXT}`,
      );
    case 'PENDING':
      return only(
        `The provider took ${request} and has not finished it. ${pendingQuestionOf(intent)}`,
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
