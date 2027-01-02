'use client';

import type { KeptHoldOptionsResponse, StaffPaymentResponse } from '@fixora/api-client';
import { useMemo } from 'react';

import {
  CHARGED_FOR,
  type ChargedFor,
  decisionInWords,
  evidenceInWords,
  recordInWords,
} from '../../lib/payments/kept-hold';
import { amountText, formatAmount, readTypedAmount } from '../../lib/payments/money';
import {
  type PaymentDeps,
  confirmKeptHoldCharge,
  freeKeptHold,
  paymentScope,
  proposeKeptHoldCharge,
  readKeptHold,
  withdrawKeptHoldCharge,
} from '../../lib/payments/payment-api';
import { type PaymentRefusal, refusalInWords } from '../../lib/payments/refusals';
import { useDraft } from '../../lib/review/use-draft';
import { ShellContext, useShell } from '../../lib/shell-context';
import { useRead } from '../../lib/use-read';
import { Loading } from '../blocks';
import { CheckedField } from '../checked-field';
import { shortRef, when } from '../review/labels';
import {
  ASKED,
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  NeedsAnotherPerson,
  NOT_FOR_PARTIES,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  useExceptionReport,
  useReason,
} from './payment-forms';

/**
 * The decision about a kept hold (FIX-COM-005; test money only): free it, or charge a part of it for work done
 * and materials used, which a second person confirms. No amount is suggested, and every rule is the server's:
 * the panel shows what it answered, and why something is not possible now.
 */
interface FormProps {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
  readonly options: KeptHoldOptionsResponse;
}

const REPORT = Object.freeze({ name: 'payment_load_failed', route: '/ops/payments' });

function FreeForm({ context, payment, options }: FormProps) {
  const id = 'kept-hold-free';
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const settled = useExceptionReport();
  const held = options.held === null ? 'the hold' : `the hold of ${amountText(options.held)}`;
  const gone = payment.state === 'AUTH_FAILED';
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="free_kept_hold"
      title={gone ? 'Decide that nothing is charged' : 'Charge nothing and free the whole hold'}
      statement={`${
        gone
          ? 'The hold on the card has already ended. This records that nothing is charged on this payment, and closes the open item. Another payment of the job does not change.'
          : `This asks the provider to free ${held}. The customer pays nothing for this job, and nothing can be charged on this payment any more.`
      } The company sees that nothing was charged, unless the job was paid with another payment. It cannot be undone. ${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() => freeKeptHold(context.deps, payment.id, payment.version, reason.toSend)}
      onOk={(data) => {
        reason.set('');
        if (data.request !== undefined) return ASKED;
        settled();
        return 'Recorded: nothing is charged on this payment. Nothing was sent to the provider.';
      }}
    >
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

function ProposeForm({ context, payment, options }: FormProps) {
  const id = 'kept-hold-propose';
  const scope = `${paymentScope(payment.id)}:${id}`;
  const reason = useReason(scope);
  const [typed, setTyped] = useDraft(`${scope}:amount`);
  const [purpose, setPurpose] = useDraft(`${scope}:charged-for`);
  const [record, setRecord] = useDraft(`${scope}:record`);
  const amount = readTypedAmount(typed, payment.currency);
  const evidence = options.records.find((r) => `${r.kind}:${r.id}` === record);
  const chargedFor = Object.hasOwn(CHARGED_FOR, purpose) ? (purpose as ChargedFor) : undefined;
  const complete =
    amount === undefined || evidence === undefined || chargedFor === undefined
      ? undefined
      : { amount, evidence: { kind: evidence.kind, id: evidence.id }, chargedFor };
  const shown = amount === undefined ? 'nothing' : formatAmount(amount);
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="propose_kept_hold_charge"
      title="Propose to charge a part of the hold"
      statement={`This proposes to charge the customer’s card ${shown} for ${chargedFor === undefined ? 'nothing' : CHARGED_FOR[chargedFor]}. ${MOVES_NO_MONEY} Another staff member must confirm it before anything is sent. Once it is charged the rest of the hold is freed, the customer sees the amount, what it is for and how to object, and the company sees it too. ${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`}
      valid={complete !== undefined && reason.valid}
      send={() =>
        complete === undefined
          ? Promise.resolve({
              ok: false as const,
              refusal: { id: 'invalid', effect: 'keep' as const, reference: '', settled: true },
            })
          : proposeKeptHoldCharge(context.deps, payment.id, payment.version, {
              ...complete,
              reason: reason.toSend,
            })
      }
      onOk={() => {
        reason.set('');
        setTyped('');
        setPurpose('');
        setRecord('');
        return 'Proposed. Nothing was sent: another staff member must confirm it on this page.';
      }}
    >
      <CheckedField
        id={`${id}-amount`}
        label={`Amount to charge (${payment.currency})`}
        value={typed}
        invalid={typed !== '' && amount === undefined}
        error="Write an amount above zero with digits and one point, for example 50.00. No comma and no currency sign. To charge nothing, free the hold instead."
        hint={
          amount === undefined
            ? `At most ${amountText(options.limit)}.`
            : `You are proposing ${shown}. At most ${amountText(options.limit)}.`
        }
        onChange={setTyped}
      />
      <div className="field">
        <label htmlFor={`${id}-purpose`}>What the charge is for</label>
        <select
          id={`${id}-purpose`}
          value={chargedFor ?? ''}
          onChange={(event) => {
            setPurpose(event.target.value);
          }}
        >
          <option value="">Choose what it is for</option>
          {Object.entries(CHARGED_FOR).map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-record`}>The record that shows it</label>
        <select
          id={`${id}-record`}
          value={evidence === undefined ? '' : record}
          aria-describedby={`${id}-record-hint`}
          onChange={(event) => {
            setRecord(event.target.value);
          }}
        >
          <option value="">Choose a record of this job</option>
          {options.records.map((r) => (
            <option key={r.id} value={`${r.kind}:${r.id}`}>
              {recordInWords(r, when)}
            </option>
          ))}
        </select>
        <p id={`${id}-record-hint`} className="hint">
          {options.records.length === 0
            ? 'This job has no photo, material or visit on record, so nothing can be charged for it.'
            : 'The photos, materials and visits recorded for this job.'}
        </p>
      </div>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

type Proposal = NonNullable<KeptHoldOptionsResponse['proposal']>;

/** Everything the second person needs to judge: amount, limit, what for, evidence and the reason. */
function ProposalFacts({
  options,
  proposal: { decision, reason, proposed_by_you: mine },
}: {
  readonly options: KeptHoldOptionsResponse;
  readonly proposal: Proposal;
}) {
  const { charge } = decision;
  if (charge === null) return null;
  return (
    <dl data-testid="kept-hold-proposal">
      <dt>Proposed charge</dt>
      <dd>
        {amountText(charge.amount)} for {CHARGED_FOR[charge.charged_for]}
      </dd>
      <dt>Held on the card</dt>
      <dd>{amountText(charge.held)}</dd>
      <dt>Most that could be charged</dt>
      <dd>{amountText(charge.limit)}</dd>
      <dt>The record that shows it</dt>
      <dd>{evidenceInWords(options.records, charge.evidence, when)}</dd>
      <dt>Reason given</dt>
      <dd>{reason ?? 'The reason cannot be shown'}</dd>
      <dt>Proposed by</dt>
      <dd>
        {mine ? 'you' : `staff member ${shortRef(decision.proposed_by_user_id)}`},{' '}
        {when(decision.proposed_at)}
      </dd>
    </dl>
  );
}

function ConfirmForm({
  context,
  payment,
  decisionId,
  charge,
  refusesYou,
}: Omit<FormProps, 'options'> & {
  readonly decisionId: string;
  /** The server says that it would refuse this person. Outside Production one person may be allowed to do both. */
  readonly refusesYou: boolean;
  readonly charge: NonNullable<Proposal['decision']['charge']>;
}) {
  const id = 'kept-hold-confirm';
  const reason = useReason(`${paymentScope(payment.id)}:${id}:${decisionId}`);
  const shown = amountText(charge.amount);
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="confirm_kept_hold_charge"
      title={`Charge ${shown} for unfinished work`}
      statement={`This asks the provider to charge the customer’s card ${shown} for ${CHARGED_FOR[charge.charged_for]}, once, and to free the rest of the hold. Confirm it only when you have looked at the record and agree with the reason. The customer sees the amount, what it is for and how to object. If the work was completed meanwhile, the server refuses it and the ordinary charge applies. ${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() =>
        confirmKeptHoldCharge(context.deps, payment.id, payment.version, decisionId, reason.toSend)
      }
      onOk={() => {
        reason.set('');
        return ASKED;
      }}
    >
      {refusesYou ? <NeedsAnotherPerson who="Whoever proposed this charge" /> : null}
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

function WithdrawForm({
  context,
  payment,
  decisionId,
}: Omit<FormProps, 'options'> & { readonly decisionId: string }) {
  const id = 'kept-hold-withdraw';
  const reason = useReason(`${paymentScope(payment.id)}:${id}:${decisionId}`);
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="withdraw_kept_hold_charge"
      title="Take the proposed charge back"
      statement={`This takes the proposal back. ${MOVES_NO_MONEY} The hold stays on the card, and somebody must still decide. ${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() =>
        withdrawKeptHoldCharge(context.deps, payment.id, payment.version, decisionId, reason.toSend)
      }
      onOk={() => {
        reason.set('');
        return 'The proposal is taken back. Nothing was sent to the provider.';
      }}
    >
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/** Why one of the outcomes is not possible now, in the server's own reason. */
function NotNow({
  what,
  word,
  testId,
}: {
  readonly what: string;
  readonly word: string;
  readonly testId: string;
}) {
  const { title, body } = refusalInWords(word);
  return (
    <p className="hint" data-testid={testId}>
      {what} {title}. {body}
    </p>
  );
}

export function KeptHoldForms(props: FormProps) {
  const { context, payment, options } = props;
  const { proposal } = options;
  const charge = proposal?.decision.charge ?? null;
  if (proposal !== null && charge !== null) {
    const decisionId = proposal.decision.id;
    return (
      <>
        <ProposalFacts options={options} proposal={proposal} />
        {/* keyed by the proposal: a confirmation belongs to the proposal it was opened for */}
        {/* who may confirm is no reason to hide the step (D-9): the server refuses whoever proposed it */}
        {proposal.confirm_refusal === null ||
        proposal.confirm_refusal === 'SECOND_PERSON_NEEDED' ? (
          <ConfirmForm
            key={`confirm:${decisionId}`}
            context={context}
            payment={payment}
            decisionId={decisionId}
            charge={charge}
            refusesYou={proposal.confirm_refusal !== null}
          />
        ) : (
          <NotNow
            what="You cannot confirm this now."
            word={proposal.confirm_refusal}
            testId="kept-hold-no-confirm"
          />
        )}
        <WithdrawForm
          key={`withdraw:${decisionId}`}
          context={context}
          payment={payment}
          decisionId={decisionId}
        />
      </>
    );
  }
  return (
    <>
      {options.release_refusal === null ? (
        <FreeForm {...props} />
      ) : (
        <NotNow
          what="The hold cannot be freed from here now."
          word={options.release_refusal}
          testId="kept-hold-no-free"
        />
      )}
      {options.charge_refusal === null ? (
        <ProposeForm {...props} />
      ) : (
        <NotNow
          what="Nothing can be charged for unfinished work now."
          word={options.charge_refusal}
          testId="kept-hold-no-charge"
        />
      )}
    </>
  );
}

/**
 * Reads what may be decided each time the payment was read, and offers it. The buttons are off until that
 * read has answered too: an earlier answer may no longer be what can be decided.
 */
export function KeptHold({ context, payment }: Omit<FormProps, 'options'>) {
  const read = useMemo(() => (deps: PaymentDeps) => readKeptHold(deps, payment.id), [payment]);
  const shell = useShell();
  // read together with the payment: no triggers of its own
  const { state, busy } = useRead<KeptHoldOptionsResponse, PaymentRefusal>(
    context.deps,
    read,
    REPORT,
    undefined,
    false,
    0,
  );
  const unread =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const readFailed = unread !== undefined;
  return (
    <div data-testid="kept-hold" aria-busy={busy}>
      <p>
        <strong>The job ended and its card hold is kept.</strong> Fixora does not free or charge it
        by itself: a person decides.
      </p>
      {state.phase === 'loading' ? <Loading>Reading what can be decided.</Loading> : null}
      {readFailed ? (
        <p data-testid="kept-hold-unreadable">
          What can be decided could not be read. Press Refresh. If it keeps happening, tell the
          commerce lead with the reference {unread.reference}.
        </p>
      ) : null}
      {state.phase === 'ready' ? (
        <ShellContext.Provider
          value={{
            ...shell,
            staleLists: shell.staleLists === true || readFailed,
            readFailed: shell.readFailed === true || readFailed,
            readingAgain: shell.readingAgain === true || busy,
          }}
        >
          <KeptHoldForms context={context} payment={payment} options={state.data} />
        </ShellContext.Provider>
      ) : null}
    </div>
  );
}

/** What staff decided about the hold, oldest first. */
export function KeptHoldDecisions({ payment }: { readonly payment: StaffPaymentResponse }) {
  if (payment.kept_hold_decisions.length === 0) return null;
  return (
    <section className="card" aria-labelledby="decisions-title" data-section="kept-hold-decisions">
      <h2 id="decisions-title">Decisions about the hold of unfinished work</h2>
      <ul className="plain-rows">
        {payment.kept_hold_decisions.map((decision) => (
          <li key={decision.id} data-decision={decision.id} data-status={decision.status}>
            {decisionInWords(decision)} {when(decision.decided_at ?? decision.proposed_at)}
          </li>
        ))}
      </ul>
    </section>
  );
}
