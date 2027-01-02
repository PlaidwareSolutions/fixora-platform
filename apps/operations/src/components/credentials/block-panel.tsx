'use client';

import type { EligibilityBlockResponse, OverrideHistoryEntry } from '@fixora/api-client';

import {
  CLEAR_REASON_CODES,
  MAX_REASON_LENGTH,
  isClearReason,
  reasonTextValid,
} from '../../lib/credentials/bodies';
import { overrideBlock, placeBlock } from '../../lib/credentials/credential-api';
import { BLOCK_CREATE_PERMISSION } from '../../lib/credentials/permissions';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { useAction } from '../../lib/review/use-action';
import { useDraft } from '../../lib/review/use-draft';
import { useShell } from '../../lib/shell-context';
import { CheckedField } from '../checked-field';
import { ActionPanel } from '../review/action-panel';
import { shortRef } from '../review/labels';
import {
  DECISION_REPORTS,
  Decision,
  type DecisionContext,
  useRefusalHandler,
} from './decision-forms';
import { BLOCK_REASON, BLOCK_STATUS, CLEAR_REASON, OVERRIDE_KIND } from './labels';
import { Cell, Records, When } from '../blocks';

/**
 * The eligibility blocks of a technician or its company and their override history (FIX-OPSW-007
 * D-9; FIX-RISK-014 D-1, D-6). An active block offers the clear (`overrideEligibilityBlock`, a staff
 * power action: a sign-in within 15 minutes, D-10). Which clear reason fits which block, and whether
 * the person is independent of the company, are the server's rules; its refusal is shown. The reason
 * text is held in the in-memory draft store and is never shown back by the server.
 */

export const CLEAR_STATEMENT =
  'This clears the block with the reason for clearing you chose and records your reason with your account, the policy concerned and the state before and after; the record is audited, and your reason is never shown back. It needs a sign-in from the last 15 minutes, and Fixora refuses it if you belong to the company concerned or are the technician. Clearing does not make the technician eligible by itself: every other requirement still applies. It cannot be undone.';

function ClearBlock({
  context,
  block,
}: {
  readonly context: DecisionContext;
  readonly block: EligibilityBlockResponse;
}) {
  const { deps, scope } = context;
  const id = block.eligibility_block_id;
  const [clearReason, setClearReason] = useDraft(`${scope}:clear-reason:${id}`);
  const [reason, setReason] = useDraft(`${scope}:clear-text:${id}`);
  const action = useAction<CredentialRefusal>(DECISION_REPORTS);
  const onRefusal = useRefusalHandler(context);
  const chosen = isClearReason(clearReason) ? clearReason : undefined;
  const textValid = reasonTextValid(reason);
  return (
    <ActionPanel
      id={`clear-${id}`}
      title={`Clear block ${shortRef(id)}`}
      statement={CLEAR_STATEMENT}
      valid={chosen !== undefined && textValid}
      action={action}
      onConfirm={() => {
        if (chosen === undefined) return;
        context.onNotice(undefined);
        void action.run('clear_block', () => overrideBlock(deps, scope, id, chosen, reason), {
          onOk: (_data, replayed) => {
            context.onDone(
              `Block ${shortRef(id)} is cleared.${replayed ? ' This request had already been applied; nothing was applied twice.' : ''}`,
            );
          },
          onRefusal,
        });
      }}
    >
      <div className="field">
        <label htmlFor={`clear-reason-${id}`}>Reason for clearing</label>
        <select
          id={`clear-reason-${id}`}
          value={chosen ?? ''}
          onChange={(event) => {
            setClearReason(event.target.value);
          }}
        >
          <option value="">Choose a reason for clearing</option>
          {CLEAR_REASON_CODES.map((code) => (
            <option key={code} value={code}>
              {CLEAR_REASON[code]}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`clear-text-${id}`}>Your reason (one line, up to 1,000 characters)</label>
        <input
          id={`clear-text-${id}`}
          value={reason}
          maxLength={MAX_REASON_LENGTH}
          autoComplete="off"
          aria-invalid={reason !== '' && !textValid}
          aria-describedby={`clear-text-${id}-hint`}
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
        <p id={`clear-text-${id}-hint`} className="hint">
          Recorded and audited, never shown back. Write why the block can be cleared; do not paste a
          license or policy number or anyone’s contact details.
        </p>
      </div>
    </ActionPanel>
  );
}

export const PLACE_STATEMENT = {
  technician:
    'This places a staff block on the technician now. While it is active the technician is not eligible and is offered no work. Your reason is recorded with your account and audited, and is never shown back. It needs a sign-in from the last 15 minutes. It ends only when a staff member independent of the company clears it.',
  company:
    'This places a staff block on the company now. While it is active none of its technicians is eligible and none is offered work. Your reason is recorded with your account and audited, and is never shown back. It needs a sign-in from the last 15 minutes. It ends only when a staff member independent of the company clears it.',
} as const;

/**
 * Places a staff block (`createEligibilityBlock`, FIX-RISK-014; Part 2, P2-5). The server keeps one
 * active staff block per subject and refuses a second; the control is shown only with its key.
 */
export function PlaceBlock({
  context,
  subject,
  subjectId,
}: {
  readonly context: DecisionContext;
  readonly subject: 'technician' | 'company';
  readonly subjectId: string;
}) {
  const { deps, scope } = context;
  const { permissions = [] } = useShell();
  const id = `place-block-${subject}`;
  const [reason, setReason] = useDraft(`${scope}:${id}-text`);
  if (!permissions.includes(BLOCK_CREATE_PERMISSION)) return null;
  const textValid = reasonTextValid(reason);
  return (
    <Decision
      context={context}
      id={id}
      reportAs="place_block"
      readBack
      title={`Place a staff block on the ${subject}`}
      statement={PLACE_STATEMENT[subject]}
      valid={textValid}
      send={() =>
        placeBlock(
          deps,
          scope,
          subject === 'technician' ? 'technician' : 'contractor',
          subjectId,
          reason,
        )
      }
      done={(block) => {
        setReason('');
        return `Block ${shortRef(block.eligibility_block_id)} is placed on the ${subject}.`;
      }}
    >
      <CheckedField
        id={`${id}-reason`}
        label={`Your reason for blocking the ${subject} (one line, up to 1,000 characters)`}
        value={reason}
        invalid={reason !== '' && !textValid}
        error="Use one line of at most 1,000 characters, not only spaces."
        hint="Recorded and audited, never shown back. Do not paste a license or policy number or anyone’s contact details."
        onChange={setReason}
      />
    </Decision>
  );
}

export function BlockList({
  subject,
  blocks,
  context,
  actionsOff,
}: {
  readonly subject: 'technician' | 'company';
  readonly blocks: readonly EligibilityBlockResponse[];
  readonly context: DecisionContext;
  /** No clear is offered (the record is a read-only view). */
  readonly actionsOff?: boolean;
}) {
  const label = subject === 'technician' ? 'the technician' : 'the company';
  if (blocks.length === 0) {
    return (
      <p className="nothing-yet" data-testid={`blocks-${subject}-none`}>
        No block names {label}.
      </p>
    );
  }
  return (
    <ul className="plain-rows" data-testid={`blocks-${subject}`}>
      {blocks.map((block) => (
        <li key={block.eligibility_block_id} data-block={block.eligibility_block_id}>
          <p className="title-line">
            <strong>
              Block {shortRef(block.eligibility_block_id)}: {BLOCK_REASON[block.reason_code]}
            </strong>
            <span className="chip" data-tone={block.status === 'ACTIVE' ? 'stop' : undefined}>
              {BLOCK_STATUS[block.status]}
            </span>
          </p>
          <p className="row-note">
            {block.clear_reason_code === null ? null : `${CLEAR_REASON[block.clear_reason_code]}; `}
            placed <When iso={block.created_at} />
            {block.cleared_at === null ? null : (
              <>
                ; cleared <When iso={block.cleared_at} />
              </>
            )}
          </p>
          {block.status === 'ACTIVE' && actionsOff !== true ? (
            <ClearBlock
              key={`${block.eligibility_block_id}:${String(block.version)}`}
              context={context}
              block={block}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function OverrideHistory({
  subject,
  entries,
  userId,
}: {
  readonly subject: 'technician' | 'company';
  readonly entries: readonly OverrideHistoryEntry[];
  readonly userId: string | undefined;
}) {
  if (entries.length === 0) {
    return (
      <p className="nothing-yet" data-testid={`history-${subject}-none`}>
        No override is recorded.
      </p>
    );
  }
  return (
    <Records
      testId={`history-${subject}`}
      label="Override history"
      caption="Overrides, newest first"
      columns={['When', 'What', 'Block', 'Reason for clearing', 'Policy', 'By']}
    >
      {entries.map((entry) => (
        <tr role="row" key={entry.manual_override_id}>
          <Cell label="When">
            <When iso={entry.created_at} />
          </Cell>
          <Cell label="What">{OVERRIDE_KIND[entry.kind]}</Cell>
          <Cell label="Block">
            {entry.eligibility_block_id === null ? 'None' : shortRef(entry.eligibility_block_id)}
          </Cell>
          <Cell label="Reason for clearing">
            {entry.clear_reason_code === null ? 'None' : CLEAR_REASON[entry.clear_reason_code]}
          </Cell>
          <Cell label="Policy">
            {entry.policy_name}
            {entry.policy_version === null ? '' : ` ${entry.policy_version}`}
          </Cell>
          <Cell label="By">{entry.actor_id === userId ? 'You' : 'Another staff member'}</Cell>
        </tr>
      ))}
    </Records>
  );
}
