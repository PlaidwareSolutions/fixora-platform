'use client';

import { CARRIED_OUT_BEFORE } from '@fixora/staff-shell';
import type { ReactNode } from 'react';

import { useServices } from '../../lib/app-context';
import { PROVIDER_KEY_PATTERN, providerReferenceValid } from '../../lib/credentials/bodies';
import {
  type CredentialDeps,
  type CredentialResult,
  activateTechnician,
  approveTechnician,
  confirmPaymentReadiness,
  confirmStep,
  recordBackgroundCheck,
  rejectCredential,
  rejectTechnician,
  startVerification,
  suspendTechnician,
  verifyCredential,
} from '../../lib/credentials/credential-api';
import type { CredentialAction, TechnicianAction } from '../../lib/credentials/offer';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { type ActionReportNames, useAction } from '../../lib/review/use-action';
import { useDraft } from '../../lib/review/use-draft';
import {
  CREDENTIAL_REJECTION_REASONS,
  PAYMENT_READINESS_REASONS,
  TECHNICIAN_REJECTION_REASONS,
  TECHNICIAN_SUSPENSION_REASONS,
  isListed,
} from '../../lib/reason-codes';
import { ReasonSelect } from '../reason-select';
import { ActionPanel } from '../review/action-panel';
import { CheckedField } from '../checked-field';
import { STEP_LABEL } from './labels';

/**
 * The decision forms of the credential review workbench (FIX-OPSW-007 D-4, D-5, D-7, D-10). Each
 * form is rendered only for what `technicianOffer` or `credentialOffer` derives from the status the
 * server returned; the server decides each command and its refusal is shown. Every statement says
 * what the command changes before it is confirmed (the wording is functional, not final). Typed
 * values are held in the in-memory draft store; no reason, code or id is reported.
 */

/** Section 15 names (OD-W8-26 A): a completed decision, and a refused or failed one. */
export const DECISION_REPORTS: ActionReportNames = Object.freeze({
  ok: 'credential_review_completed',
  failed: 'credential_action',
  route: '/ops/credentials',
});

/** The steps around the review (Part 2) are no credential decision, so they never count as one. */
export const ONBOARDING_REPORTS: ActionReportNames = Object.freeze({
  ok: 'credential_action',
  failed: 'credential_action',
  route: '/ops/credentials',
});

export interface DecisionContext {
  readonly deps: CredentialDeps;
  /** The draft scope of this workbench (`workbenchScope`). */
  readonly scope: string;
  /** A command answered: read everything again and show the message. */
  readonly onDone: (message: string) => void;
  /** Read everything again (the server's answer says the record is not as shown). */
  readonly onRefetch: () => void;
  /** A refusal that replaces the screen (the second factor). */
  readonly onBlock: (refusal: CredentialRefusal) => void;
  /** The server's last refusal, shown once above the decisions; `undefined` clears it. */
  readonly onNotice: (refusal: CredentialRefusal | undefined) => void;
}

const applied = (replayed: boolean): string =>
  replayed ? ' This request had already been applied; nothing was applied twice.' : '';

/** What a refusal does to the screen; the power action's fresh sign-in is D-10. */
export function useRefusalHandler(context: DecisionContext): (refusal: CredentialRefusal) => void {
  const { session, notices } = useServices();
  return (refusal) => {
    context.onNotice(refusal);
    if (refusal.effect === 'second_factor') context.onBlock(refusal);
    else if (refusal.effect === 'refetch') context.onRefetch();
    else if (refusal.effect === 'step_up') {
      // FIX-MGMT-001 D10: the gate shows the sign-in form in place; what was typed stays above it
      notices.raise('recent_sign_in_required');
      session.markExpired('recent_sign_in');
    }
  };
}

/** One confirmed command: the panel, the statement and the fields. */
export function Decision<T>({
  context,
  id,
  reportAs,
  reports = DECISION_REPORTS,
  title,
  statement,
  valid = true,
  onReview,
  send,
  done,
  readBack = false,
  replayed: saidOfReplay = CARRIED_OUT_BEFORE,
  children,
}: {
  readonly context: DecisionContext;
  readonly id: string;
  /** The closed action name reported (D-11); never an id. */
  readonly reportAs: string;
  readonly reports?: ActionReportNames;
  readonly title: string;
  readonly statement: string;
  readonly valid?: boolean;
  /** "Review and confirm" was pressed; the statement is shown next. */
  readonly onReview?: () => void;
  readonly send: () => Promise<CredentialResult<T>>;
  /** What the page says once it is done; the page reads its record again. */
  readonly done: (data: T) => string;
  /**
   * What the command makes can be undone by someone else (`repeatable`): a replay is not told as
   * done, and an answer that did not arrive reads the page again.
   */
  readonly readBack?: boolean;
  /** What a replay is told as, with `readBack`; never what its kept answer says. */
  readonly replayed?: string;
  readonly children?: ReactNode;
}) {
  const action = useAction<CredentialRefusal>(reports);
  const onRefusal = useRefusalHandler(context);
  return (
    <ActionPanel
      id={id}
      title={title}
      statement={statement}
      valid={valid}
      action={action}
      {...(onReview === undefined ? {} : { onReview })}
      onConfirm={() => {
        context.onNotice(undefined);
        void action.run(reportAs, send, {
          onOk: (data, replayed) => {
            const said = done(data);
            context.onDone(replayed && readBack ? saidOfReplay : `${said}${applied(replayed)}`);
          },
          onRefusal: (refusal) => {
            onRefusal(refusal);
            const unread = refusal.effect === 'keep' && refusal.earlierUnknown === true;
            if (readBack && (refusal.effect === 'retry' || unread)) context.onRefetch();
          },
        });
      }}
    >
      {children}
    </ActionPanel>
  );
}

// credentials ----------------------------------------------------------------------------------------

export function CredentialDecision({
  context,
  action,
  credentialId,
  version,
  label,
}: {
  readonly context: DecisionContext;
  readonly action: CredentialAction;
  readonly credentialId: string;
  readonly version: number;
  /** How the screen names the credential (its kind and opaque code). */
  readonly label: string;
}) {
  const { deps, scope } = context;
  const [reason, setReason] = useDraft(`${scope}:reject-reason:${credentialId}`);
  if (action === 'start_verification') {
    return (
      <Decision
        context={context}
        id={`start-verification-${credentialId}`}
        reportAs="start_verification"
        title={`Start verifying ${label}`}
        statement="This marks the credential as being verified, so it can then be verified or rejected. It does not decide anything yet."
        send={() => startVerification(deps, scope, credentialId, version)}
        done={() => `Verification of ${label} started.`}
      />
    );
  }
  if (action === 'verify') {
    return (
      <Decision
        context={context}
        id={`verify-${credentialId}`}
        reportAs="verify_credential"
        title={`Verify ${label}`}
        statement="This records the credential as verified by you, with your account as the decider. Fixora refuses it if you belong to the company, if no confirmed document is attached or if the expiry date is missing or past."
        send={() => verifyCredential(deps, scope, credentialId, version)}
        done={() => `${label} is verified.`}
      />
    );
  }
  return (
    <Decision
      context={context}
      id={`reject-credential-${credentialId}`}
      reportAs="reject_credential"
      title={`Reject ${label}`}
      statement="This records the credential as rejected with the reason you chose. A rejected credential is final: the company must submit a new one."
      valid={isListed(CREDENTIAL_REJECTION_REASONS, reason)}
      send={() => rejectCredential(deps, scope, credentialId, version, reason)}
      done={() => `${label} is rejected.`}
    >
      <ReasonSelect
        id={`reject-reason-${credentialId}`}
        value={reason}
        options={CREDENTIAL_REJECTION_REASONS}
        onChange={setReason}
      />
    </Decision>
  );
}

// the technician -------------------------------------------------------------------------------------

const STEP_STATEMENT = {
  identity:
    'This confirms the technician’s identity step, which moves the technician to the documents step. Fixora checks the step’s requirements and your independence from the company.',
  documents:
    'This confirms the documents step, which moves the technician to payment readiness. Fixora checks the step’s requirements and your independence from the company.',
  training:
    'This confirms the training step, which moves the technician to the sandbox test. Fixora checks the step’s requirements and your independence from the company.',
  sandbox:
    'This confirms the sandbox test, which moves the technician to approval. Fixora checks the step’s requirements and your independence from the company.',
} as const;

export function TechnicianDecision({
  context,
  action,
  technicianId,
  version,
}: {
  readonly context: DecisionContext;
  readonly action: TechnicianAction;
  readonly technicianId: string;
  readonly version: number;
}) {
  const { deps, scope } = context;
  const [reason, setReason] = useDraft(`${scope}:${action.kind}-reason`);
  switch (action.kind) {
    case 'step':
      return (
        <Decision
          context={context}
          id={`step-${action.step}`}
          reportAs="confirm_step"
          title={`Confirm the ${STEP_LABEL[action.step]} step`}
          statement={STEP_STATEMENT[action.step]}
          send={() => confirmStep(deps, scope, technicianId, action.step, version)}
          done={(data) =>
            `The ${STEP_LABEL[action.step]} step is confirmed (status ${data.status}).`
          }
        />
      );
    case 'payment_readiness':
      return (
        <Decision
          context={context}
          id="payment-readiness"
          reportAs="payment_readiness"
          title="Confirm payment readiness"
          statement="This records that the technician is ready to be paid, with the reason you chose, and moves the technician to training. It moves no money."
          valid={isListed(PAYMENT_READINESS_REASONS, reason)}
          send={() => confirmPaymentReadiness(deps, scope, technicianId, version, reason)}
          done={(data) => `Payment readiness is confirmed (status ${data.status}).`}
        >
          <ReasonSelect
            id="payment-readiness-reason"
            value={reason}
            options={PAYMENT_READINESS_REASONS}
            onChange={setReason}
          />
        </Decision>
      );
    case 'approve':
      return (
        <Decision
          context={context}
          id="approve"
          reportAs="approve"
          title="Approve the technician"
          statement="This approves the technician with your account as the decider. An approved technician takes no work until activated. Fixora refuses it if you belong to the company or are the technician."
          send={() => approveTechnician(deps, scope, technicianId, version)}
          done={(data) => `The technician is approved (status ${data.status}).`}
        />
      );
    case 'reject':
      return (
        <Decision
          context={context}
          id="reject-technician"
          reportAs="reject_technician"
          title="Reject the technician"
          statement="This rejects the technician with the reason you chose. A rejection is final: the technician cannot be approved afterwards."
          valid={isListed(TECHNICIAN_REJECTION_REASONS, reason)}
          send={() => rejectTechnician(deps, scope, technicianId, version, reason)}
          done={(data) => `The technician is rejected (status ${data.status}).`}
        >
          <ReasonSelect
            id="reject-technician-reason"
            value={reason}
            options={TECHNICIAN_REJECTION_REASONS}
            onChange={setReason}
          />
        </Decision>
      );
    case 'activate':
      return (
        <Decision
          context={context}
          id="activate"
          reportAs="activate"
          title="Activate the technician"
          statement="This activates the technician, who can then be offered work. Fixora checks eligibility now (credentials, blocks, the service profile) and refuses it if the technician is not eligible."
          send={() => activateTechnician(deps, scope, technicianId, version)}
          done={(data) => `The technician is active (status ${data.status}).`}
        />
      );
    case 'suspend':
      return (
        <Decision
          context={context}
          id="suspend"
          reportAs="suspend"
          title="Suspend the technician"
          statement="This suspends the technician with the reason you chose; a suspended technician is no longer active. No operation on this screen reinstates a technician."
          valid={isListed(TECHNICIAN_SUSPENSION_REASONS, reason)}
          send={() => suspendTechnician(deps, scope, technicianId, version, reason)}
          done={(data) => `The technician is suspended (status ${data.status}).`}
        >
          <ReasonSelect
            id="suspend-reason"
            value={reason}
            options={TECHNICIAN_SUSPENSION_REASONS}
            onChange={setReason}
          />
        </Decision>
      );
  }
}

/**
 * A check whose key was kept after a lost answer replays the first outcome, and a newer check may
 * exist. No read returns the outcome of a check, so none is named: the page read again says what holds.
 */
const CHECK_RECORDED_BEFORE =
  'This background check was already recorded, and nothing was recorded twice. A newer check may have been recorded since, so no outcome is shown here. Once the page has been read again, go by what it shows.';

export function BackgroundCheckDecision({
  context,
  technicianId,
}: {
  readonly context: DecisionContext;
  readonly technicianId: string;
}) {
  const { deps, scope } = context;
  const [providerKey, setProviderKey] = useDraft(`${scope}:background-provider`);
  const [reference, setReference] = useDraft(`${scope}:background-reference`);
  return (
    <Decision
      context={context}
      id="background-check"
      reportAs="background_check"
      title="Record a background check"
      statement="This asks the background-check provider you named for the outcome of the check with the reference you typed, and records the outcome code it returns. No provider is chosen yet (OD-W3-04), so Fixora refuses it today."
      valid={PROVIDER_KEY_PATTERN.test(providerKey) && providerReferenceValid(reference)}
      send={() => recordBackgroundCheck(deps, scope, technicianId, providerKey, reference)}
      done={(data) => `The background check is recorded (outcome ${data.outcome_code}).`}
      readBack
      replayed={CHECK_RECORDED_BEFORE}
    >
      <CheckedField
        id="background-provider"
        label="Provider key (lower-case letters, digits, dot, dash)"
        value={providerKey}
        invalid={providerKey !== '' && !PROVIDER_KEY_PATTERN.test(providerKey)}
        error="Start with a lower-case letter, then lower-case letters, digits, dot, dash or underscore."
        onChange={setProviderKey}
      />
      <CheckedField
        id="background-reference"
        label="The provider’s reference of the check"
        value={reference}
        invalid={reference !== '' && !providerReferenceValid(reference)}
        error="Use at most 256 characters, with no line break or other control character."
        onChange={setReference}
      />
    </Decision>
  );
}
