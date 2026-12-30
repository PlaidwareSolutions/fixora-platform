import { describe, expect, test } from 'vitest';

import { STEP_POLICY_NAMES } from '../ports/step-gate.js';
import { parseZones } from './contractor-commands.js';
import { type SupplyRuntime, deciderFor, obtainGate, readBody, readUuidList } from './runtime.js';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ACTOR = { type: 'user', userId: '33333333-3333-4333-8333-333333333333' } as const;

const runtimeWith = (parts: Partial<SupplyRuntime>): SupplyRuntime => parts as SupplyRuntime;

const input = {
  step: 'confirmIdentity',
  technicianId: ID,
  contractorId: OTHER,
  actor: ACTOR,
  operationId: ID,
} as const;

describe('FIX-SUP-002 command helpers', () => {
  test('a gate is the policy for its step, or it is undetermined (decision D5)', async () => {
    const policyName = STEP_POLICY_NAMES.confirmIdentity;
    const answer = (extra: object) =>
      runtimeWith({
        stepGate: {
          evaluate: () =>
            Promise.resolve({
              policyName,
              policyVersion: 2,
              outcome: 'allow',
              reasonCodes: [],
              ...extra,
            }),
        },
      });
    expect((await obtainGate(answer({}), input)).decision).toBe('SATISFIED');
    expect(
      (await obtainGate(answer({ outcome: 'deny', reasonCodes: ['X'] }), input)).decision,
    ).toBe('NOT_SATISFIED');
    for (const bad of [
      { outcome: 'review' },
      { policyName: 'supply.onboarding.documents.staff-attestation' },
      { policyVersion: 0 },
      { policyVersion: 1.5 },
      { reasonCodes: 'x' },
    ]) {
      expect((await obtainGate(answer(bad), input)).decision, JSON.stringify(bad)).toBe(
        'UNDETERMINED',
      );
    }
    const rejecting = runtimeWith({
      stepGate: { evaluate: () => Promise.reject(new Error('down')) },
    });
    const gate = await obtainGate(rejecting, input);
    expect([gate.decision, gate.step, gate.technicianId]).toEqual([
      'UNDETERMINED',
      'confirmIdentity',
      ID,
    ]);
  });

  test('a decider scope that cannot be read, or is not a list of ids, is unknown (null)', async () => {
    const scope = (read: () => Promise<readonly string[]>) =>
      runtimeWith({ deciderScope: { contractorIdsOf: read } });
    expect(
      (
        await deciderFor(
          scope(() => Promise.resolve([ID])),
          ACTOR,
        )
      ).contractorIds,
    ).toEqual([ID]);
    expect(
      (
        await deciderFor(
          scope(() => Promise.resolve([])),
          ACTOR,
        )
      ).contractorIds,
    ).toEqual([]);
    expect(
      (
        await deciderFor(
          scope(() => Promise.reject(new Error('x'))),
          ACTOR,
        )
      ).contractorIds,
    ).toBeNull();
    expect(
      (
        await deciderFor(
          scope(() => Promise.resolve(['nope'])),
          ACTOR,
        )
      ).contractorIds,
    ).toBeNull();
    expect(
      (
        await deciderFor(
          scope(() => Promise.resolve(null as unknown as string[])),
          ACTOR,
        )
      ).contractorIds,
    ).toBeNull();
  });

  test('G-OPS-006-4: the scope of whoever proposed or approved the decision is read too, once each', async () => {
    const asked: string[] = [];
    const runtime = runtimeWith({
      deciderScope: {
        contractorIdsOf: (userId: string) => {
          asked.push(userId);
          return userId === ACTOR.userId ? Promise.resolve([]) : Promise.resolve([ID]);
        },
      },
    });
    const other = '0b9d2c5e-6f51-4a0e-9d55-0c2f6f0f7a11';
    expect(await deciderFor(runtime, ACTOR, [other, ACTOR.userId, other])).toEqual({
      userId: ACTOR.userId,
      contractorIds: [],
      alsoDecidedBy: [{ userId: other, contractorIds: [ID] }],
    });
    expect(asked).toEqual([ACTOR.userId, other]);
  });

  test('a body is closed: an unknown key, an array or a scalar is refused', () => {
    expect(() => readBody({ a: 1 }, ['a'])).not.toThrow();
    expect(() => readBody(undefined, [])).not.toThrow();
    for (const bad of [{ b: 1 }, [], 'x', 3, null]) {
      expect(() => readBody(bad, ['a'])).toThrow();
    }
  });

  test('uuid lists are bounded, distinct and hole-free', () => {
    expect(readUuidList([ID, ID, OTHER], 'f')).toEqual([ID, OTHER]);
    expect(() => readUuidList(new Array(1), 'f')).toThrow();
    expect(() => readUuidList('x', 'f')).toThrow();
    expect(() => readUuidList(new Array(201).fill(ID), 'f')).toThrow();
    expect(() => readUuidList([ID, 'nope'], 'f')).toThrow();
  });

  test('zones: a region or a ZIP is needed, shapes are closed, duplicates are refused', () => {
    expect(
      parseZones([{ service_region_id: ID }, { postal_code: '77001', trade_id: OTHER }]),
    ).toHaveLength(2);
    for (const bad of [
      [{}],
      [{ trade_id: ID }],
      [{ postal_code: '7700' }],
      [{ service_region_id: 'x' }],
      [{ service_region_id: ID, extra: 1 }],
      [{ service_region_id: ID }, { service_region_id: ID }],
      'zones',
      new Array(201).fill({ service_region_id: ID }),
    ]) {
      expect(() => parseZones(bad), JSON.stringify(bad)).toThrow();
    }
  });
});
