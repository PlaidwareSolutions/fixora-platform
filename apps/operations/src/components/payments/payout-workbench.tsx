'use client';

import type {
  PayoutCommandResponse,
  StaffPaymentResponse,
  StaffPayoutResponse,
} from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, useCallback } from 'react';

import { PAYMENT_STATE, PAYOUT_STATE, SHOW_MORE, requestInWords } from '../../lib/payments/labels';
import { amountText, formatAmount, readAmount } from '../../lib/payments/money';
import {
  ACTION_KEY,
  type ReleaseRequest,
  isReadable,
  latestRelease,
  payoutOffer,
  releaseOffer,
  undecidedReleases,
  waitsForAsker,
} from '../../lib/payments/offer';
import {
  type Asker,
  askReleaseAgain,
  evaluatePayout,
  isUuid,
  payoutScope,
  reconcilePayout,
  releasePayout,
  sendSameAgain,
} from '../../lib/payments/payment-api';
import { eligibilityReason } from '../../lib/payments/refusals';
import {
  type HeldRelease,
  type ReleaseKind,
  notYetStarted,
  releaseKeys,
  stillOpen,
} from '../../lib/payments/release-keys';
import { type PaymentRead, usePayment, usePayout } from '../../lib/payments/use-payment-data';
import { useShell } from '../../lib/shell-context';
import { shortRef, when } from '../review/labels';
import {
  ANSWER_UNREADABLE,
  ASKED,
  KEPT_UNTIL_SIGN_OUT,
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  NeedsAnotherPerson,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  confirmed,
  useExceptionReport,
  useReason,
} from './payment-forms';
import { RecordPage } from './payment-frame';
import { PaymentNotice } from './payment-notice';
import { ItemList } from './payment-workbench';
import { Bench, Loading } from '../blocks';

/**
 * One payout's workbench (FIX-OPSW-008 D-1, D-4 to D-6, D-9, D-15): its amounts, its requests to the
 * provider, its payment's items, and the one command its state allows. The server decides each release,
 * including who may make it after a dispute; this page only shows its answer.
 */

interface FormProps {
  readonly context: PaymentContext;
  readonly payout: StaffPayoutResponse;
}

function evaluated(data: PayoutCommandResponse): string {
  const { eligibility } = data;
  if (eligibility === undefined)
    return 'Checked. Once this page has been read again, go by what it shows.';
  if (eligibility.eligible) {
    return 'Every condition holds. The payout now waits for a staff member to send it; nothing was sent.';
  }
  return `Not ready to be sent. ${eligibility.reasons.map(eligibilityReason).join(' ')}`;
}

/**
 * G-COM-005-7: the server sends no payout meanwhile. The page says so and keeps the buttons (D-9), because what
 * it read can be old. It comes first in each confirmation that sends the payout.
 */
const DISPUTE_FIRST =
  'A dispute that matches no payment was reported. Until a person has closed its item, the server sends no payout. ';

const warnedStatement = (payout: StaffPayoutResponse, statement: string): string =>
  `${payout.unmatched_dispute_open ? DISPUTE_FIRST : ''}${statement}`;

function UnmatchedDispute() {
  return (
    <div className="notice" role="status" data-testid="unmatched-dispute">
      <p>
        A dispute that matches no payment was reported. It could be about this payout: Fixora cannot
        tell. So no payout is sent until a person has looked at it. Find out at the payment provider
        which job it is about, then close its item: payouts can be sent again after that. If you
        cannot find out which job it is about, ask the commerce lead before you close it.
      </p>
      <p>
        <Link className="in-text" href="/ops/payments">
          Look at the open items
        </Link>
        . The list starts with the oldest: press “{SHOW_MORE}” there until you see it. The item of a
        dispute can take about 15 minutes to appear. If you do not find it there after that, tell
        the commerce lead.
      </p>
    </div>
  );
}

function EvaluateForm({ context, payout }: FormProps) {
  return (
    <PaymentCommand
      context={context}
      id="payout-evaluate"
      reportAs="evaluate"
      title="Check whether this payout can be sent"
      statement={`This asks the server to check every condition of the payout now. If all hold, the payout waits for a staff member to send it. ${MOVES_NO_MONEY} No reason is asked for this check. ${NEEDS_SIGN_IN}`}
      send={() => evaluatePayout(context.deps, payout.id, payout.version)}
      onOk={evaluated}
    />
  );
}

const sent = (data: PayoutCommandResponse): string =>
  data.payout.state === 'PAID' ? 'The payout is reported paid.' : ASKED;

/** What a new request for the payout says before it is sent, and what its reason must hold. */
interface ReleaseWords {
  readonly title: string;
  readonly statement: string;
  readonly hint?: string;
}

function releaseWords(kind: ReleaseKind, shown: string, company: string): ReleaseWords {
  const checks = `The server checks every condition again first and refuses if one does not hold. Money that was sent cannot be taken back from here. ${NEEDS_SIGN_IN}`;
  if (kind === 'start') {
    return {
      title: `Start a new payout request of ${shown}`,
      statement: `This makes a NEW request to send ${shown} to company ${company}. The provider does not recognise it as a repeat of the earlier one, so the server refuses it while an earlier request may have moved money. It also closes the open item of the earlier request under your name. ${checks}`,
      hint: 'Do this only when the cause is fixed. Write in the reason what was fixed. The server refuses it from whoever asked for a check of this payment’s disputes, closed an item about a dispute of this payment or about two answers that disagree, or confirmed that a stuck earlier try of this payout failed.',
    };
  }
  return {
    title: kind === 'release' ? `Send ${shown} to the company` : `Try again to send ${shown}`,
    statement: `This asks the provider to send ${shown} to company ${company}. ${checks}`,
  };
}

function ReleaseForm({
  context,
  payout,
  asker,
  kind,
}: FormProps & { readonly asker: Asker; readonly kind: ReleaseKind }) {
  const id = `payout-${kind}`;
  const reason = useReason(`${payoutScope(payout.id)}:${kind}`);
  const amount = readAmount(payout.amount);
  if (amount === undefined) {
    return (
      <p data-testid="payout-unreadable">
        The amount of this payout cannot be read, so it cannot be sent from this page.
      </p>
    );
  }
  const shown = formatAmount(amount);
  const words = releaseWords(kind, shown, shortRef(payout.payee_organization_id));
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs={kind === 'start' ? 'start_payout_again' : kind}
      title={words.title}
      statement={warnedStatement(payout, words.statement)}
      valid={reason.valid}
      send={() =>
        releasePayout(context.deps, asker, payout.id, kind, payout.version, reason.toSend)
      }
      onOk={(data) => {
        reason.set('');
        return sent(data);
      }}
    >
      {words.hint === undefined ? null : <p>{words.hint}</p>}
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/** What the provider was too busy to take, sent again by a second person (G-COM-005-9). */
function SendSameForm({
  context,
  payout,
  request,
}: FormProps & { readonly request: ReleaseRequest }) {
  const id = 'payout-send-same';
  const reason = useReason(`${payoutScope(payout.id)}:${id}`);
  const shown = amountText(payout.amount);
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="send_same_again"
      title={`Send the same ${shown} again`}
      statement={warnedStatement(
        payout,
        `This sends the same request again: ${shown} to company ${shortRef(payout.payee_organization_id)}. If the provider took the first one after all, it recognises the request and does not pay twice. The server checks every condition again first and refuses if one does not hold. Money that was sent cannot be taken back from here. ${NEEDS_SIGN_IN}`,
      )}
      valid={reason.valid && readAmount(payout.amount) !== undefined}
      send={() =>
        sendSameAgain(context.deps, payout.id, payout.version, request.resolved_at, reason.toSend)
      }
      onOk={(data) => {
        reason.set('');
        return sent(data);
      }}
    >
      <p>
        It needs a second person: the server refuses it from whoever asked for this payout first,
        asked for a check of its disputes, closed an item about its dispute or about two answers
        that disagree, confirmed what the provider shows of a refund of its payment, or confirmed
        that a stuck earlier try of this payout failed. It is possible within 23 hours of the first
        request.
      </p>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/** The same release again, with the code and the reason kept in this tab (D-15). */
function AskAgainForm({
  context,
  payout,
  asker,
  held,
}: FormProps & { readonly asker: Asker; readonly held: HeldRelease }) {
  const shown = amountText(payout.amount);
  return (
    <PaymentCommand
      context={context}
      id="payout-ask-again"
      reportAs="ask_release_again"
      title={`Ask again to send ${shown}`}
      statement={warnedStatement(
        payout,
        `This sends your same request again: ${shown} to company ${shortRef(payout.payee_organization_id)}. The server knows it is the same request, so the payout is never sent twice. ${NEEDS_SIGN_IN}`,
      )}
      valid={readAmount(payout.amount) !== undefined}
      send={() => askReleaseAgain(context.deps, asker, payout.id, held)}
      onOk={sent}
    >
      <p>
        Your request to send this payout has no final answer. This tab kept it, so you can ask
        again.
      </p>
      <p data-testid="kept-warning">{KEPT_UNTIL_SIGN_OUT}</p>
      <p>
        Your reason: <span data-testid="kept-reason">{held.reason}</span>
      </p>
    </PaymentCommand>
  );
}

/** The provider's answer about a release, for the confirmation's statement. */
function releaseInWords(request: ReleaseRequest, from: 'answer' | 'read'): string | undefined {
  if (from === 'read') {
    const { provider_read: read } = request;
    if (read === null) return undefined;
    if (read.found === 'PAID') {
      return `Asked at ${when(read.read_at)}, the provider showed this payout as PAID.`;
    }
    return read.found === 'FAILED'
      ? `Asked at ${when(read.read_at)}, the provider showed this payout as FAILED.`
      : undefined;
  }
  const { provider_answer: answer } = request;
  if (answer.status === 'DECLINED') return 'The provider DECLINED to send this payout.';
  if (answer.status !== 'CONFIRMED') return undefined;
  if (answer.amount !== null && readAmount(answer.amount) === undefined) return undefined;
  const amount = answer.amount === null ? '' : ` of ${amountText(answer.amount)}`;
  return `The provider took the payout${amount}. That is not a report that the money arrived.`;
}

/**
 * What confirming a read of a STUCK payout does besides (G-COM-005-9): the server closes the request's
 * items, and does not let the person who confirmed a failure send the payout again.
 */
const settlesStuck = (request: ReleaseRequest): string =>
  request.provider_read?.found === 'FAILED'
    ? ' The payout then counts as failed, and the open items of this request are closed under your name. Another staff member can then ask to send it again: the server refuses that from you.'
    : ' The payout then counts as paid, and the open items of this request are closed under your name.';

/** Payouts of the company that name no request of Fixora: said before a person confirms (G-COM-005-19). */
function unnamedInWords(request: ReleaseRequest): string | undefined {
  const count = request.provider_read?.unnamed_payouts;
  if (count === undefined) return undefined;
  return count === 1
    ? 'The company’s account at the provider also has 1 payout that names no request of Fixora and did not fail. Somebody may have made it by hand. Look at it in the provider’s dashboard before you confirm: it may be this money, sent in another amount.'
    : `The company’s account at the provider also has ${String(count)} payouts that name no request of Fixora and did not fail. Somebody may have made them by hand. Look at them in the provider’s dashboard before you confirm: one may be this money, sent in another amount.`;
}

/** Why a read settled nothing, and whether asking again helps (G-COM-005-19). */
function unsettledInWords(read: NonNullable<ReleaseRequest['provider_read']>): string {
  const asked = `Asked at ${when(read.read_at)}, the provider’s records did not settle it`;
  if (read.too_early_until !== undefined) {
    return `${asked}, because that was too soon after the last try to send this payout. A try whose answer got lost can still reach the provider. You can ask again from ${when(read.too_early_until)}.`;
  }
  const count = read.unnamed_payouts;
  if (count === undefined) {
    return `${asked}. You can ask again later. If it stays so, tell the commerce lead.`;
  }
  return count === 1
    ? `${asked}. The company’s account there also has 1 payout that names no request of Fixora and did not fail. Look at it in the provider’s dashboard. If it has the same amount as this payout, it may be this money: Fixora cannot tell, and asking again does not help. Then tell the commerce lead. Otherwise you can ask again later.`
    : `${asked}. The company’s account there also has ${String(count)} payouts that name no request of Fixora and did not fail. Look at them in the provider’s dashboard. If one has the same amount as this payout, it may be this money: Fixora cannot tell, and asking again does not help. Then tell the commerce lead. Otherwise you can ask again later.`;
}

const PRESS_REFRESH = ' Press Refresh in a moment.';

/** The same when two people settle a request whose reports contradict each other (G-COM-005-19). */
const settlesUndecided = (request: ReleaseRequest): string =>
  request.provider_read?.found === 'FAILED'
    ? ' If the payout counted as paid by this request, it then counts as failed. The open items of this request are closed under your name. Nothing is sent again by itself: another staff member can ask for that, and the server refuses it from you.'
    : ' The payout then counts as paid, and the open items of this request are closed under your name.';

function SettleForm({
  context,
  payout,
  request,
  confirm,
  undecided = false,
}: FormProps & {
  readonly request: ReleaseRequest;
  /** What is confirmed; undefined asks the provider. */
  readonly confirm: 'answer' | 'read' | undefined;
  /** Its reports contradict each other: another person confirms. */
  readonly undecided?: boolean;
}) {
  const deed = confirm === undefined ? 'payout-ask' : 'payout-confirm';
  const id = request === latestRelease(payout) ? deed : `${deed}-${request.operation_id}`;
  const reason = useReason(`${payoutScope(payout.id)}:${id}`);
  const settled = useExceptionReport();
  const found = confirm === undefined ? undefined : releaseInWords(request, confirm);
  const unnamed = confirm === 'read' ? unnamedInWords(request) : undefined;
  const stuck = undecided || isReadable(payout);
  const settles = undecided ? settlesUndecided : settlesStuck;
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs={confirm === undefined ? 'ask_provider' : 'confirm_answer'}
      title={
        confirm === undefined
          ? 'Ask the provider what happened to this payout'
          : 'Confirm the provider’s answer about this payout'
      }
      statement={
        confirm === undefined
          ? `This asks the provider what happened to the request of ${when(request.asked_at)}. It is a question only: nothing is sent again. ${MOVES_NO_MONEY} If the provider settles it, ${undecided ? 'another person' : 'a person'} confirms the answer next. ${NEEDS_SIGN_IN}`
          : `${found ?? ANSWER_UNREADABLE} Confirming records it on this payout under your name, as the provider stated it.${stuck ? settles(request) : ''} It sends nothing to the provider. ${NEEDS_SIGN_IN}`
      }
      valid={reason.valid && (confirm === undefined || found !== undefined)}
      send={() =>
        reconcilePayout(
          context.deps,
          payout.id,
          payout.version,
          request.operation_id,
          confirm === undefined ? 'READ' : 'CONFIRM',
          reason.toSend,
          confirm === 'read' ? request.provider_read?.id : undefined,
        )
      }
      onOk={(data) => {
        reason.set('');
        if (confirm === undefined) return stuck ? `${ASKED}${PRESS_REFRESH}` : ASKED;
        if (data.result === 'APPLIED') settled();
        return confirmed(data.result);
      }}
    >
      {confirm === undefined ? null : (
        <p data-testid="provider-found">{found ?? ANSWER_UNREADABLE}</p>
      )}
      {unnamed === undefined ? null : <p data-testid="unnamed-payouts">{unnamed}</p>}
      {undecided && confirm !== undefined ? (
        <NeedsAnotherPerson who="Whoever asked the provider" />
      ) : null}
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/** Why a stuck payout is still here, and what helps: said above the button that `stuck_step` offers. */
function StuckNote({
  payout,
  request,
}: {
  readonly payout: StaffPayoutResponse;
  readonly request: ReleaseRequest;
}) {
  if (payout.stuck_step === 'START_NEW') {
    return (
      <p data-testid="start-new">
        {request.provider_answer.status === 'NOT_ASKED'
          ? 'Fixora held back the last request to send this payout, so the provider never got it.'
          : 'The provider refused the last request to send this payout.'}{' '}
        That request moved no money. Once the cause is fixed, a new request can be started below.
      </p>
    );
  }
  const read = request.provider_read;
  return (
    <p data-testid="read-stuck">
      What the provider said about this payout does not fit together, so Fixora applied none of it.
      The company may or may not have the money. Ask the provider what happened; if it shows the
      payout as paid or failed, a person confirms that here.{' '}
      {read === null || payout.stuck_step === 'CONFIRM_FOUND'
        ? ''
        : read.found === 'NOTHING'
          ? `Asked at ${when(read.read_at)}, the provider’s records did not settle it. You can ask again later. If it stays so, tell the commerce lead.`
          : `What it showed at ${when(read.read_at)} can no longer be confirmed, because something was added since. Ask again.`}
    </p>
  );
}

/**
 * A request whose reports contradict each other, or that nobody can explain (G-COM-005-19): what is known,
 * and the step that the server offers. The confirmation is offered to everybody who holds its key; the
 * server refuses whoever asked (D-9).
 */
function Undecided({
  context,
  payout,
  request,
  mayAsk,
  mayConfirm,
}: FormProps & {
  readonly request: ReleaseRequest;
  readonly mayAsk: boolean;
  readonly mayConfirm: boolean;
}) {
  const read = request.provider_read;
  const found = request.outcome_step === 'CONFIRM_FOUND' && read !== null;
  const versioned = `${request.operation_id}:${String(payout.version)}`;
  // never recorded as sent: no report settled it, so none contradicts another one
  const unclear = payout.state === 'RELEASE_PENDING' && request === latestRelease(payout);
  return (
    <div data-testid="outcome-undecided" data-request={request.operation_id}>
      <p>
        {unclear
          ? `Nobody can say yet what became of the request of ${when(request.asked_at)}. The provider did not answer it clearly, and what Fixora holds does not settle it.`
          : `The provider’s reports about the request of ${when(request.asked_at)} contradict each other.`}{' '}
        It is not certain whether the company got this money. Two people settle it: one asks the
        provider, and another one confirms what it shows.{' '}
        {read === null || found
          ? ''
          : read.found === 'NOTHING'
            ? unsettledInWords(read)
            : `What it showed at ${when(read.read_at)} can no longer be confirmed here. Ask again.`}
      </p>
      {found && mayConfirm ? (
        <SettleForm
          key={`confirm:${versioned}:${read.id}`}
          context={context}
          payout={payout}
          request={request}
          confirm="read"
          undecided
        />
      ) : null}
      {mayAsk ? (
        <SettleForm
          key={`ask:${versioned}`}
          context={context}
          payout={payout}
          request={request}
          confirm={undefined}
          undecided
        />
      ) : null}
    </div>
  );
}

const REQUEST_OUTCOME = {
  PAID: ' The company got the money from this request.',
  NOT_PAID: ' The company got no money from this request.',
} as const;
// not certain, or an older server that does not say: never read as "not paid"
const OUTCOME_NOT_KNOWN =
  ' It is not known yet whether the company got the money from this request.';

const READ_FOUND = {
  PAID: 'the provider showed it paid',
  FAILED: 'the provider showed it failed',
  NOTHING: 'the provider showed nothing final',
} as const;

function Record({ payout }: { readonly payout: StaffPayoutResponse }) {
  return (
    <section className="card" aria-labelledby="payout-title" data-section="payout">
      <h2 id="payout-title">The payout</h2>
      <dl>
        <dt>State</dt>
        <dd data-testid="payout-state">{PAYOUT_STATE[payout.state]}</dd>
        <dt>Last changed</dt>
        <dd>{when(payout.state_changed_at)}</dd>
        <dt>Company</dt>
        <dd>
          <code>{shortRef(payout.payee_organization_id)}</code>
        </dd>
        <dt>The company’s part of the charge</dt>
        <dd>{amountText(payout.payee_share)}</dd>
        <dt>Processing fee</dt>
        <dd>{amountText(payout.processing_fee)}</dd>
        <dt>Amount of the payout</dt>
        <dd data-testid="payout-amount">{amountText(payout.amount)}</dd>
        <dt>Payment</dt>
        <dd>
          <Link href={`/ops/payments/${encodeURIComponent(payout.payment_id)}`}>
            Open payment {shortRef(payout.payment_id)}
          </Link>
        </dd>
      </dl>
    </section>
  );
}

function Releases({ payout }: { readonly payout: StaffPayoutResponse }) {
  return (
    <section className="card" aria-labelledby="releases-title" data-section="releases">
      <h2 id="releases-title">Requests to send it</h2>
      {payout.release_requests.length === 0 ? (
        <p>None.</p>
      ) : (
        <ol className="plain-rows">
          {payout.release_requests.map((request) => (
            <li key={request.operation_id} data-request={request.operation_id}>
              {when(request.asked_at)}.{' '}
              {requestInWords(request.resolution, request.provider_answer)}
              {request.provider_read === null
                ? ''
                : ` Asked again ${when(request.provider_read.read_at)}: ${READ_FOUND[request.provider_read.found]}.`}
              {request.outcome === 'PAID' || request.outcome === 'NOT_PAID'
                ? REQUEST_OUTCOME[request.outcome]
                : OUTCOME_NOT_KNOWN}
              {request.reconciliation_item_id === null
                ? ''
                : ` Handed to a person: item ${shortRef(request.reconciliation_item_id)}.`}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function PaymentPart({
  read,
}: {
  readonly read: Pick<PaymentRead<StaffPaymentResponse>, 'state'>;
}) {
  const { state } = read;
  return (
    <section className="card" aria-labelledby="its-payment-title" data-section="its-payment">
      <h2 id="its-payment-title">Its payment</h2>
      {state.phase === 'loading' ? <Loading>Reading the payment.</Loading> : null}
      {state.phase === 'failed' ? <PaymentNotice refusal={state.refusal} reads="unsaid" /> : null}
      {state.phase === 'ready' ? (
        <>
          {state.stale === undefined ? null : (
            <PaymentNotice refusal={state.stale} reads="unsaid" />
          )}
          <p>{PAYMENT_STATE[state.data.state]}.</p>
          <h3>Its items for a person</h3>
          <ItemList payment={state.data} />
          <p className="hint">Items are closed on the payment’s page.</p>
        </>
      ) : null}
    </section>
  );
}

export function PayoutBody({
  payout,
  payment,
  context,
  notice,
  keys = releaseKeys,
}: {
  readonly payout: StaffPayoutResponse;
  readonly payment: Pick<PaymentRead<StaffPaymentResponse>, 'state'>;
  readonly context: PaymentContext;
  readonly notice: ReactNode;
  readonly keys?: Asker['keys'];
}) {
  const { permissions = [], userId } = useShell();
  const holds = (action: keyof typeof ACTION_KEY): boolean =>
    permissions.includes(ACTION_KEY[action]);
  const asker: Asker | undefined = userId === undefined ? undefined : { person: userId, keys };
  const kept = userId === undefined ? undefined : keys.read(userId, payout.id);
  const held = kept !== undefined && stillOpen(kept, payout) ? kept : undefined;
  const undecided = undecidedReleases(payout);
  const offered = payoutOffer(payout.state);
  // the server refuses a new request while it is not certain that no earlier one paid
  const action = offered === 'retry' && undecided.length > 0 ? undefined : offered;
  const { ask, confirm } = releaseOffer(payout);
  const request = latestRelease(payout);
  const waiting = waitsForAsker(payout);
  // an earlier request that may be unanswered comes first: no new one is made beside it (D-15)
  const again =
    held !== undefined &&
    (action === 'release' || action === 'retry' || waiting || notYetStarted(held, payout));
  const handedOver = payout.state === 'RELEASE_PENDING' && request?.resolution === 'RECONCILIATION';
  // the server's hint; who may press is its answer: the page only says so beforehand (D-9)
  const sameAgain = payout.way_out === 'SEND_SAME_AGAIN' && request !== undefined;
  // G-COM-005-23: an older API leaves the field out
  const undatedJudgement = payout.way_out_refused === 'JUDGED_AT_UNKNOWN_TIME';
  const askedFirst = sameAgain && request.asked_by_user_id === userId;
  // a value this page does not know, or an older API that leaves the field out, offers nothing
  const startNew = payout.stuck_step === 'START_NEW' && request !== undefined;
  const stuck = startNew || isReadable(payout);
  const allowed = [
    ...(action === undefined ? [] : [action]),
    ...(again && action === undefined ? (['release'] as const) : []),
    ...(startNew ? (['start'] as const) : []),
    ...(sameAgain ? (['release'] as const) : []),
    ...(ask ? (['ask'] as const) : []),
    ...(confirm === undefined ? [] : (['confirm'] as const)),
    ...(undecided.length > 0 ? (['ask', 'confirm'] as const) : []),
  ];
  // OD-COM-002-06: the server refuses each of these from whoever helped to set up the company's account. The page
  // says so to everybody and keeps the button (D-9)
  const sends = sameAgain || (!again && (action === 'release' || action === 'retry' || startNew));
  const versioned = String(payout.version);
  return (
    <Bench facts={<Record payout={payout} />}>
      {/* read before any money action, at every width: a dispute or a failed read stands here */}
      <Releases payout={payout} />
      <PaymentPart read={payment} />
      <section className="card deeds" aria-labelledby="actions-title" data-section="actions">
        <h2 id="actions-title">Actions</h2>
        {payout.unmatched_dispute_open &&
        (action !== undefined || again || sameAgain || startNew) ? (
          <UnmatchedDispute />
        ) : null}
        {notice}
        {allowed.some((a) => !holds(a)) ? (
          <p className="hint" data-testid="not-your-action">
            Some actions are not shown: your account cannot use them.
          </p>
        ) : null}
        {waiting && !again ? (
          <p data-testid="waiting-for-person">
            This payout waits for a person. Someone asked to send it, and the provider was not
            asked. Only the person who asked can ask again, in the browser tab where they did. If
            that is not possible, tell the commerce lead: nothing on this page moves this payout.
          </p>
        ) : null}
        {sameAgain ? (
          <p data-testid="not-taken">
            The provider was too busy or could not be reached, so this payout was not sent as far as
            Fixora knows.{' '}
            {askedFirst
              ? 'It can be sent again, but somebody else must do this, because you asked for it first: the server refuses it from you. Give another staff member the address of this page.'
              : ''}
          </p>
        ) : null}
        {stuck && !again && request !== undefined ? (
          <StuckNote payout={payout} request={request} />
        ) : null}
        {handedOver && !sameAgain && undatedJudgement && !stuck && undecided.length === 0 ? (
          <p data-testid="cannot-send-again">
            The provider was too busy or could not be reached, and nobody can send this payout again
            here. Whoever sent it also closed an item about it, and Fixora did not keep the time of
            that. Look this payout up in the provider’s own records. If it is there, have the
            provider send its report again: Fixora then follows it. If it is not there, tell the
            commerce lead. Do not pay the company in another way meanwhile, because the first
            request may still pay.
          </p>
        ) : null}
        {handedOver &&
        !sameAgain &&
        !undatedJudgement &&
        !stuck &&
        !again &&
        undecided.length === 0 ? (
          <p data-testid="handed-over">
            The request to send this payout was held back or not applied, and it was handed to a
            person. Nothing on this page moves this payout. Tell the commerce lead.
          </p>
        ) : null}
        {payout.state === 'RELEASED' && undecided.length === 0 ? (
          <p data-testid="not-reported">
            The provider took this payout. It has not reported it paid.
          </p>
        ) : null}
        {allowed.length === 0 && !waiting && !handedOver ? (
          <p data-testid="no-action">There is nothing to do on this payout now.</p>
        ) : null}
        {sends && holds('release') && (payout.set_up_by_user_ids ?? []).length > 0 ? (
          <NeedsAnotherPerson
            who="Whoever helped to set up this company’s bank account with the payment provider"
            act="send money to it"
            more="If nobody else can send payouts, tell the commerce lead: a second person needs that right. The payout is not lost."
          />
        ) : null}
        {again && asker !== undefined && holds('release') ? (
          <AskAgainForm
            key={`again:${versioned}`}
            context={context}
            payout={payout}
            asker={asker}
            held={held}
          />
        ) : null}
        {sameAgain && holds('release') ? (
          <SendSameForm
            key={`same:${versioned}:${request.resolved_at ?? ''}`}
            context={context}
            payout={payout}
            request={request}
          />
        ) : null}
        {undecided.map((one) => (
          <Undecided
            key={one.operation_id}
            context={context}
            payout={payout}
            request={one}
            mayAsk={holds('ask')}
            mayConfirm={holds('confirm')}
          />
        ))}
        {confirm !== undefined && request !== undefined && holds('confirm') ? (
          <SettleForm
            key={`confirm:${versioned}:${request.provider_read?.id ?? ''}`}
            context={context}
            payout={payout}
            request={request}
            confirm={confirm}
          />
        ) : null}
        {ask && request !== undefined && holds('ask') ? (
          <SettleForm
            key={`ask:${versioned}`}
            context={context}
            payout={payout}
            request={request}
            confirm={undefined}
          />
        ) : null}
        {action === 'evaluate' && holds('evaluate') ? (
          <EvaluateForm key={versioned} context={context} payout={payout} />
        ) : null}
        {(action === 'release' || action === 'retry') &&
        !again &&
        asker !== undefined &&
        holds(action) ? (
          <ReleaseForm
            key={`${action}:${versioned}`}
            context={context}
            payout={payout}
            asker={asker}
            kind={action}
          />
        ) : null}
        {startNew && !again && asker !== undefined && holds('start') ? (
          <ReleaseForm
            key={`start:${versioned}`}
            context={context}
            payout={payout}
            asker={asker}
            kind="start"
          />
        ) : null}
      </section>
    </Bench>
  );
}

export function PayoutWorkbench({ payoutId }: { readonly payoutId: string }) {
  const { userId } = useShell();
  const onRead = useCallback(
    (payout: StaffPayoutResponse) => {
      if (userId !== undefined) releaseKeys.reconcile(userId, payout);
    },
    [userId],
  );
  const read = usePayout(isUuid(payoutId) ? payoutId : undefined, onRead);
  const payment = usePayment(read.state.phase === 'ready' ? read.state.data.payment_id : undefined);
  return (
    <RecordPage
      heading={`Payout ${shortRef(payoutId)}`}
      chip={(payout) => PAYOUT_STATE[payout.state]}
      recordId={payoutId}
      noun="payout"
      read={{
        ...read,
        refresh: () => {
          read.refresh();
          payment.refresh();
        },
      }}
    >
      {(payout, context, notice) => (
        <PayoutBody payout={payout} payment={payment} context={context} notice={notice} />
      )}
    </RecordPage>
  );
}
