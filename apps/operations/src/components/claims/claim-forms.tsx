'use client';

import { type ReactNode, useEffect } from 'react';

import { useServices } from '../../lib/app-context';
import {
  type ClaimDeps,
  type ClaimResult,
  EVIDENCE_KINDS,
  OUTCOME_PATTERN,
  claimStep,
  decideClaim,
  isUuid,
  recordEvidence,
} from '../../lib/claims/claim-api';
import type { ClaimAction } from '../../lib/claims/offer';
import type { ClaimRefusal } from '../../lib/claims/refusals';
import { type ActionReportNames, useAction } from '../../lib/review/use-action';
import { useDraft } from '../../lib/review/use-draft';
import { ActionPanel } from '../review/action-panel';
import { CheckedField, NOT_AN_IDENTIFIER } from '../checked-field';
import { EVIDENCE_KIND } from './labels';

/**
 * The claim commands (FIX-OPSW-009 D-4 to D-9). Each form is rendered only for what `claimOffer`
 * derives from the state the server returned; the server decides each command and its refusal is
 * shown. Each statement says what the command changes before it is confirmed (functional wording, not
 * for release). Typed values live in the in-memory draft store; no id, code or outcome is reported.
 */

/** Section 15 names (OD-W8-26 A): a completed action, and a refused or failed one. */
export const CLAIM_REPORTS: ActionReportNames = Object.freeze({
  ok: 'claim_action_completed',
  failed: 'claim_action',
  route: '/ops/claims',
});

export interface ClaimContext {
  readonly deps: ClaimDeps;
  /** The draft scope of this workbench (`claimScope`). */
  readonly scope: string;
  /** A command answered: read again and show the message. */
  readonly onDone: (message: string) => void;
  /** Read again (the server's answer says the claim is not as shown). */
  readonly onRefetch: () => void;
  /** A refusal that replaces the screen (the second factor). */
  readonly onBlock: (refusal: ClaimRefusal) => void;
  /** The server's last refusal, shown once above the actions; `undefined` clears it. */
  readonly onNotice: (refusal: ClaimRefusal | undefined) => void;
}

const applied = (replayed: boolean): string =>
  replayed ? ' This request had already been applied; nothing was applied twice.' : '';

/** What a refusal does to the screen; a power action's fresh sign-in is D-9. */
export function useClaimRefusalHandler(
  context: Pick<ClaimContext, 'onNotice' | 'onBlock' | 'onRefetch'>,
): (refusal: ClaimRefusal) => void {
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

/** Being confirmed or sent: what the action's form holds must not change under it. */
export const inUse = (action: { readonly confirming: boolean; readonly busy: boolean }): boolean =>
  action.confirming || action.busy;

/** One confirmed command: the panel, the statement and the fields. */
export function ClaimCommand<T>({
  context,
  id,
  reportAs,
  title,
  statement,
  valid = true,
  send,
  done,
  readBack = false,
  children,
  reports = CLAIM_REPORTS,
  onHeld,
}: {
  readonly context: Pick<ClaimContext, 'onDone' | 'onNotice' | 'onBlock' | 'onRefetch'>;
  readonly id: string;
  /** The closed action name reported (D-11); never an id. */
  readonly reportAs: string;
  readonly title: string;
  readonly statement: string;
  readonly valid?: boolean;
  readonly send: () => Promise<ClaimResult<T>>;
  readonly done: (data: T) => string;
  /** An answer that did not arrive reads the page again (`onRefetch`). */
  readonly readBack?: boolean;
  readonly children?: ReactNode;
  /** The section 15 names reported; the claim names unless a complaint or incident screen says. */
  readonly reports?: ActionReportNames;
  /** Told while the action is being confirmed or sent: the page then leaves its fields alone. */
  readonly onHeld?: (held: boolean) => void;
}) {
  const action = useAction<ClaimRefusal>(reports);
  const held = inUse(action);
  useEffect(() => {
    onHeld?.(held);
  }, [held, onHeld]);
  const onRefusal = useClaimRefusalHandler(context);
  return (
    <ActionPanel
      id={id}
      title={title}
      statement={statement}
      valid={valid}
      action={action}
      onConfirm={() => {
        context.onNotice(undefined);
        void action.run(reportAs, send, {
          onOk: (data, replayed) => {
            context.onDone(`${done(data)}${applied(replayed)}`);
          },
          onRefusal: (refusal) => {
            onRefusal(refusal);
            if (readBack && refusal.effect === 'retry') context.onRefetch();
          },
        });
      }}
    >
      {children}
    </ActionPanel>
  );
}

export const STEP_STATEMENT = {
  review:
    'This submits the claim for review: no more evidence can be recorded and the claim waits for a decision. Nothing else changes.',
  remediation:
    'This records only that the claim moved to its remediation step, which every decided claim passes before it is closed. No rework, refund, credit or insurance action exists on this screen, and nothing is paid or changed elsewhere.',
  close:
    'This closes the decided claim. A closed claim no longer holds the payout of its work order; Commerce applies that, not this screen. It needs a sign-in from the last 15 minutes and cannot be undone.',
  withdraw:
    'This withdraws a claim opened in error: it is closed with no outcome, and it no longer holds the payout of its work order. In Production Fixora refuses it for the person who opened the claim. It needs a sign-in from the last 15 minutes and cannot be undone.',
} as const;

const STEP_TITLE = {
  review: 'Submit for review',
  remediation: 'Move to the remediation step',
  close: 'Close the claim',
  withdraw: 'Withdraw the claim (opened in error)',
} as const;

const STEP_DONE = {
  review: 'The claim is submitted for review.',
  remediation: 'The claim is in its remediation step.',
  close: 'The claim is closed.',
  withdraw: 'The claim is withdrawn and closed with no outcome.',
} as const;

function EvidenceForm({
  context,
  claimId,
}: {
  readonly context: ClaimContext;
  readonly claimId: string;
}) {
  const { deps, scope } = context;
  const [kind, setKind] = useDraft(`${scope}:evidence-kind`);
  const [reference, setReference] = useDraft(`${scope}:evidence-reference`);
  const chosen = EVIDENCE_KINDS.find((k) => k === kind);
  const id = reference.trim().toLowerCase();
  return (
    <ClaimCommand
      context={context}
      id="claim-evidence"
      reportAs="record_evidence"
      title="Record an evidence reference"
      statement="This records a reference to a work order, or to an incident of this claim’s own work order, on the claim; the record itself is not copied. The first reference moves the claim to gathering evidence. The same reference cannot be recorded twice."
      valid={chosen !== undefined && isUuid(id)}
      send={() =>
        chosen === undefined
          ? Promise.resolve({
              ok: false as const,
              refusal: { id: 'invalid' as const, effect: 'keep' as const, reference: '' },
            })
          : recordEvidence(deps, scope, claimId, chosen, id)
      }
      done={() => {
        setKind('');
        setReference('');
        return 'The evidence reference is recorded.';
      }}
    >
      <div className="field">
        <label htmlFor="claim-evidence-kind">Kind of record</label>
        <select
          id="claim-evidence-kind"
          value={kind}
          onChange={(event) => {
            setKind(event.target.value);
          }}
        >
          <option value="">Choose</option>
          {EVIDENCE_KINDS.map((k) => (
            <option key={k} value={k}>
              {EVIDENCE_KIND[k]}
            </option>
          ))}
        </select>
      </div>
      <CheckedField
        id="claim-evidence-reference"
        label="Reference of that record"
        value={reference}
        invalid={reference !== '' && !isUuid(id)}
        error={NOT_AN_IDENTIFIER}
        onChange={setReference}
      />
    </ClaimCommand>
  );
}

function DecideForm({
  context,
  claimId,
  version,
}: {
  readonly context: ClaimContext;
  readonly claimId: string;
  readonly version: number;
}) {
  const { deps, scope } = context;
  const [outcome, setOutcome] = useDraft(`${scope}:outcome`);
  const code = outcome.trim();
  return (
    <ClaimCommand
      context={context}
      id="claim-decide"
      reportAs="decide_claim"
      title="Decide the claim"
      statement="This records your decision with the outcome code you typed, which must be on the approved list of claim outcomes in force; Fixora refuses any other code and, in Production, the person who opened the claim. It moves nothing else: no remediation, refund or payout follows from this screen. It needs a sign-in from the last 15 minutes and cannot be undone."
      valid={OUTCOME_PATTERN.test(code)}
      send={() => decideClaim(deps, scope, claimId, version, code)}
      done={(data) => `The claim is decided (outcome ${data.outcome_code ?? 'none'}).`}
    >
      <div className="field">
        <label htmlFor="claim-outcome">Outcome code (from the approved list)</label>
        <input
          id="claim-outcome"
          value={outcome}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={outcome !== '' && !OUTCOME_PATTERN.test(code)}
          aria-describedby="claim-outcome-hint"
          onChange={(event) => {
            setOutcome(event.target.value);
          }}
        />
        <p id="claim-outcome-hint" className="hint">
          Capital letters, digits and underscores, as on the approved list. The list cannot be shown
          here yet.
        </p>
      </div>
    </ClaimCommand>
  );
}

export function ClaimActionForm({
  context,
  action,
  claimId,
  version,
}: {
  readonly context: ClaimContext;
  readonly action: ClaimAction;
  readonly claimId: string;
  readonly version: number;
}) {
  if (action === 'evidence') return <EvidenceForm context={context} claimId={claimId} />;
  if (action === 'decide') {
    return <DecideForm context={context} claimId={claimId} version={version} />;
  }
  const { deps, scope } = context;
  return (
    <ClaimCommand
      context={context}
      id={`claim-${action}`}
      reportAs={`claim_${action}`}
      title={STEP_TITLE[action]}
      statement={STEP_STATEMENT[action]}
      send={() => claimStep(deps, scope, claimId, action, version)}
      done={() => STEP_DONE[action]}
    />
  );
}
