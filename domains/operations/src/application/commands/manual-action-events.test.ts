import { randomUUID } from 'node:crypto';

import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import { describe, expect, test } from 'vitest';

import {
  ACTION_ID,
  CASE_ID,
  OPERATION_ID,
  TARGET_ID,
  action,
} from '../../domain/state-machines/fixtures.test-support.js';
import { manualActionFinishedEvent, manualActionProposedEvent } from './manual-action-events.js';

/**
 * FIX-OPS-004 Part C, plan D-26 to D-28: each manual-action event built from an action validates
 * against its registered contract through the real outbox (a recording transaction: no database),
 * carries identifiers, codes, the state and the versions only, and never the recorded input.
 */
const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('no repository root');
const contracts = loadEventContracts({ repositoryRoot: root });
const outbox = createOutbox({ contracts });
const staff = { type: 'user' as const, userId: randomUUID() };
const INPUT_ID = randomUUID();

const append = (input: Parameters<typeof outbox.append>[1]) => {
  const { tx } = createRecordingTransaction({ rowCount: 1 });
  return runWithContext({ correlation_id: randomUUID() }, () => outbox.append(tx, input));
};

describe('FIX-OPS-004 Part C: the three manual-action events', () => {
  test('proposed: the kind, target, reason, the action and case versions; never the recorded input', async () => {
    const a = action('PROPOSED', { version: 1, recordedInput: { technician_id: INPUT_ID } });
    const stored = await append(manualActionProposedEvent(a, staff, 6));
    expect(stored).toMatchObject({
      event_type: 'fixora.operations.manual_action_proposed',
      aggregate_type: 'ManualAction',
      aggregate_id: ACTION_ID,
      actor_type: 'user',
      actor_id: staff.userId,
      market_id: null,
    });
    expect(stored.payload).toEqual({
      manual_action_id: ACTION_ID,
      ops_case_id: CASE_ID,
      action_kind: 'TEST_STANDARD',
      target_type: 'TEST_RECORD',
      target_id: TARGET_ID,
      reason_code: 'TEST_REASON',
      state: 'PROPOSED',
      action_version: 1,
      case_version: 6,
    });
    expect(JSON.stringify(stored)).not.toContain(INPUT_ID);
  });

  test('D-27: SUCCEEDED is executed; FAILED and REJECTED are failed, with the state named', async () => {
    const executed = await append(manualActionFinishedEvent(action('SUCCEEDED'), staff));
    expect(executed.event_type).toBe('fixora.operations.manual_action_executed');
    expect(executed.payload).toMatchObject({
      state: 'SUCCEEDED',
      execution_operation_id: OPERATION_ID,
      outcome_code: 'TEST_OUTCOME',
      action_version: 3,
    });
    for (const state of ['FAILED', 'REJECTED'] as const) {
      const failed = await append(manualActionFinishedEvent(action(state), staff));
      expect(failed.event_type).toBe('fixora.operations.manual_action_failed');
      expect(failed.payload).toMatchObject({ state, outcome_code: 'TEST_OUTCOME' });
      expect(failed.payload).not.toHaveProperty('reason_code');
    }
  });

  test('an action with no case (the model allows it) still validates, with a null case', async () => {
    const proposed = await append(
      manualActionProposedEvent(action('PROPOSED', { opsCaseId: null }), staff, 1),
    );
    expect(proposed.payload).toMatchObject({ ops_case_id: null });
    const failed = await append(
      manualActionFinishedEvent(action('FAILED', { opsCaseId: null }), staff),
    );
    expect(failed.payload).toMatchObject({ ops_case_id: null, state: 'FAILED' });
  });

  test('an action that has not finished has no finish event', () => {
    for (const state of ['PROPOSED', 'AUTHORIZED', 'EXECUTING'] as const) {
      expect(() => manualActionFinishedEvent(action(state), staff), state).toThrow();
    }
  });

  test('a payload the contract refuses is refused before any statement (no input slips in)', async () => {
    const input = manualActionProposedEvent(action('PROPOSED'), staff, 2);
    const { tx, calls } = createRecordingTransaction();
    await expect(
      runWithContext({ correlation_id: randomUUID() }, () =>
        outbox.append(tx, { ...input, payload: { ...input.payload, technician_id: INPUT_ID } }),
      ),
    ).rejects.toMatchObject({ code: 'EVENT_CONTRACT_VIOLATION' });
    expect(calls).toHaveLength(0);
  });
});
