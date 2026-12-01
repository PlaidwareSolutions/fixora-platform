'use client';

import type { EligibilityBlockResponse, OverrideHistoryEntry } from '@fixora/api-client';

import {
  CLEAR_REASON_CODES,
  MAX_REASON_LENGTH,
  isClearReason,
  reasonTextValid,
} from '../../lib/credentials/bodies';
import { overrideBlock } from '../../lib/credentials/credential-api';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { useAction } from '../../lib/review/use-action';
import { useDraft } from '../../lib/review/use-draft';
import { ActionPanel } from '../review/action-panel';
import { shortRef, when } from '../review/labels';
import { DECISION_REPORTS, type DecisionContext, useRefusalHandler } from './decision-forms';
import { BLOCK_REASON, BLOCK_STATUS, CLEAR_REASON, OVERRIDE_KIND } from './labels';

/**
 * The eligibility blocks of a technician or its company and their override history (FIX-OPSW-007
 * D-9; FIX-RISK-014 D-1, D-6). An active block offers the clear (`overrideEligibilityBlock`, a staff
 * power action: a sign-in within 15 minutes, D-10). Which clear reason fits which block, and whether
 * the person is independent of the company, are the server's rules; its refusal is shown. The reason
 * text is held in the in-memory draft store and is never shown back by the server.
 */

export const CLEAR_STATEMENT =
  'This clears the block with the clear reason you chose and records your reason with your account, the policy concerned and the state before and after; the record is audited, and your reason is never shown back. It needs a sign-in from the last 15 minutes, and the server refuses it if you belong to the company concerned or are the technician. Clearing does not make the technician eligible by itself: every other requirement still applies. It cannot be undone.';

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
      <label htmlFor={`clear-reason-${id}`}>Clear reason</label>
      <select
        id={`clear-reason-${id}`}
        value={chosen ?? ''}
        onChange={(event) => {
          setClearReason(event.target.value);
        }}
      >
        <option value="">Choose a clear reason</option>
        {CLEAR_REASON_CODES.map((code) => (
          <option key={code} value={code}>
            {CLEAR_REASON[code]}
          </option>
        ))}
      </select>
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
        licence or policy number or anyone’s contact details.
      </p>
    </ActionPanel>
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
    return <p data-testid={`blocks-${subject}-none`}>No block names {label}.</p>;
  }
  return (
    <ul className="blocks" data-testid={`blocks-${subject}`}>
      {blocks.map((block) => (
        <li key={block.eligibility_block_id} data-block={block.eligibility_block_id}>
          <p>
            Block {shortRef(block.eligibility_block_id)}: {BLOCK_REASON[block.reason_code]};{' '}
            {BLOCK_STATUS[block.status]}
            {block.clear_reason_code === null ? '' : ` (${CLEAR_REASON[block.clear_reason_code]})`};
            placed {when(block.created_at)}
            {block.cleared_at === null ? '' : `; cleared ${when(block.cleared_at)}`}.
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
    return <p data-testid={`history-${subject}-none`}>No override is recorded.</p>;
  }
  return (
    <table data-testid={`history-${subject}`}>
      <caption>Overrides, newest first</caption>
      <thead>
        <tr>
          <th scope="col">When</th>
          <th scope="col">What</th>
          <th scope="col">Block</th>
          <th scope="col">Clear reason</th>
          <th scope="col">Policy</th>
          <th scope="col">By</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr key={entry.manual_override_id}>
            <td>{when(entry.created_at)}</td>
            <td>{OVERRIDE_KIND[entry.kind]}</td>
            <td>
              {entry.eligibility_block_id === null ? 'None' : shortRef(entry.eligibility_block_id)}
            </td>
            <td>
              {entry.clear_reason_code === null ? 'None' : CLEAR_REASON[entry.clear_reason_code]}
            </td>
            <td>
              {entry.policy_name}
              {entry.policy_version === null ? '' : ` ${entry.policy_version}`}
            </td>
            <td>{entry.actor_id === userId ? 'You' : 'Another staff member'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
