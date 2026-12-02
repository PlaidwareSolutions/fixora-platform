import { randomUUID } from 'node:crypto';

import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import { describe, expect, test } from 'vitest';

import { OPERATIONS_PUBLISHED_EVENTS } from '../../contracts/events.js';
import type { OpsCase } from '../../domain/aggregates/model.js';
import {
  caseAssignedEvent,
  caseClosedEvent,
  caseCreatedEvent,
  caseEscalatedEvent,
  caseResolvedEvent,
} from './case-events.js';

/**
 * FIX-OPS-004 Part A1, plan D-8: each case event built from a case validates against its registered
 * contract through the real outbox (a recording transaction: no database), carries identifiers,
 * codes, the state and the version only, and names the actor it was given.
 */
const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('no repository root');
const contracts = loadEventContracts({ repositoryRoot: root });
const outbox = createOutbox({ contracts });
const at = new Date('2026-11-30T12:00:00.000Z');
const NEEDLE = 'NEEDLE-note-text-ops004';

const kase = (state: OpsCase['state'], version: number): OpsCase =>
  Object.freeze({
    id: randomUUID(),
    caseKind: 'DISPATCH',
    subjectType: 'SERVICE_REQUEST',
    subjectId: randomUUID(),
    opsQueueId: randomUUID(),
    state,
    stateChangedAt: at,
    openedAt: at,
    version,
    createdAt: at,
    updatedAt: at,
  });
const staff = { type: 'user' as const, userId: randomUUID() };
const system = { type: 'system' as const, actorId: '55516068-116c-4b6b-a4ec-e2bdf4039abe' };

const append = (input: Parameters<typeof outbox.append>[1]) => {
  const { tx } = createRecordingTransaction({ rowCount: 1 });
  return runWithContext({ correlation_id: randomUUID() }, () => outbox.append(tx, input));
};

describe('FIX-OPS-004 D-8: the five case events', () => {
  test('the eight published events (five case, three manual-action) are registered in the contracts', () => {
    expect(OPERATIONS_PUBLISHED_EVENTS).toHaveLength(8);
    for (const e of OPERATIONS_PUBLISHED_EVENTS) {
      expect(
        contracts.registry.events.find((r) => r.eventType === e.eventType),
        e.eventType,
      ).toMatchObject({ status: 'registered', owner: 'operations', version: 1 });
    }
  });

  test('created: by the intake (system) and by staff, with the subject by reference', async () => {
    const c = kase('OPEN', 1);
    const bySystem = await append(caseCreatedEvent(c, system));
    expect(bySystem).toMatchObject({
      event_type: 'fixora.operations.ops_case_created',
      aggregate_type: 'OpsCase',
      aggregate_id: c.id,
      actor_type: 'system',
      actor_id: system.actorId,
      market_id: null,
    });
    expect(bySystem.payload).toEqual({
      case_id: c.id,
      case_kind: 'DISPATCH',
      subject_type: 'SERVICE_REQUEST',
      subject_id: c.subjectId,
      ops_queue_id: c.opsQueueId,
      state: 'OPEN',
      case_version: 1,
    });
    const byStaff = await append(caseCreatedEvent(c, staff));
    expect(byStaff).toMatchObject({ actor_type: 'user', actor_id: staff.userId });
  });

  test('assigned, escalated, resolved, closed validate and carry no subject', async () => {
    const assignment = { assignmentId: randomUUID(), assigneeUserId: randomUUID() };
    const events = [
      caseAssignedEvent(kase('ASSIGNED', 3), staff, at, {
        ...assignment,
        previousAssignmentId: null,
      }),
      caseAssignedEvent(kase('IN_PROGRESS', 4), staff, at, {
        ...assignment,
        previousAssignmentId: randomUUID(),
      }),
      caseEscalatedEvent(kase('ESCALATED', 4), staff, at, {
        escalationId: randomUUID(),
        reasonCode: 'SOME_REASON',
      }),
      caseResolvedEvent(kase('RESOLVED', 5), staff, at),
      caseClosedEvent(kase('CLOSED', 6), staff, at),
    ];
    for (const input of events) {
      const stored = await append(input);
      expect(stored.payload).not.toHaveProperty('subject_id');
      expect(JSON.stringify(stored)).not.toContain(NEEDLE);
    }
  });

  test('a payload the contract refuses is refused before any statement (no free text slips in)', async () => {
    const c = kase('RESOLVED', 5);
    const input = caseResolvedEvent(c, staff, at);
    const { tx, calls } = createRecordingTransaction();
    await expect(
      runWithContext({ correlation_id: randomUUID() }, () =>
        outbox.append(tx, { ...input, payload: { ...input.payload, note: NEEDLE } }),
      ),
    ).rejects.toMatchObject({ code: 'EVENT_CONTRACT_VIOLATION' });
    expect(calls).toHaveLength(0);
  });
});
