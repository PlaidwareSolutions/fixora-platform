import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { assertValidEvent, findRepositoryRoot, validateEvent } from '@fixora/platform-events';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import { POLICY_VERSION_ACTIVATED, POLICY_VERSION_RETIRED } from '../../contracts/events.js';
import type { PolicyVersionAggregate } from '../../domain/aggregates/policy-version.js';
import {
  APPROVER,
  AT,
  MARKET_SCOPE,
  US_SCOPE,
  day,
  versionIn,
} from '../../domain/state-machines/lifecycle-fixtures.test-support.js';
import {
  type PolicyVersionTransition,
  activate,
  retire,
} from '../../domain/state-machines/policy-version-transitions.js';
import { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import { repositoryEventContracts } from './operations.test-support.js';
import { policyVersionActivatedEvent, policyVersionRetiredEvent } from './policy-version-events.js';

/*
 * FIX-RISK-004 AC-01 (decisions D1 to D5): the registered contracts of `POLICY_VERSION_ACTIVATED`
 * and `POLICY_VERSION_RETIRED` v1. The examples validate, an example missing a required field does
 * not, and the producer builds each payload from a real aggregate and a real transition record
 * whose whole envelope validates against the loaded contracts (the outbox validates the same way
 * before any statement). Runs under `pnpm test:contract` and `pnpm test`.
 */

const contracts = repositoryEventContracts();
const root = findRepositoryRoot(process.cwd()) ?? '';
const JOB_ACTOR_ID = 'caff172f-6edf-4e5a-a69b-8e718057795f';
const JOB_ACTOR = { type: 'system' as const, id: JOB_ACTOR_ID };

function examples(file: string): Record<string, unknown>[] {
  return JSON.parse(
    readFileSync(join(root, 'contracts/events/trust-risk', file), 'utf8'),
  ) as Record<string, unknown>[];
}

/** The envelope the outbox stores for an input: what `append` adds is minted here. */
function envelopeOf(input: OutboxEventInput): Record<string, unknown> {
  return {
    event_id: randomUUID(),
    event_type: input.event_type,
    event_version: input.event_version,
    aggregate_type: input.aggregate_type,
    aggregate_id: input.aggregate_id,
    occurred_at: input.occurred_at.toISOString(),
    recorded_at: new Date().toISOString(),
    actor_type: input.actor_type,
    actor_id: input.actor_id,
    market_id: input.market_id,
    correlation_id: randomUUID(),
    causation_id: input.causation_id,
    payload: input.payload,
    metadata: {
      producer: input.producer,
      schema: `${input.event_type}.v${String(input.event_version)}`,
    },
  };
}

/** The version a transition leaves: its last change applied to the aggregate. */
function applied(
  version: PolicyVersionAggregate,
  transition: PolicyVersionTransition,
): PolicyVersionAggregate {
  const change = transition.changes.at(-1);
  if (change === undefined) throw new Error('no change');
  return Object.freeze({
    ...version,
    state: change.state,
    effectiveFrom: change.effectiveFrom,
    effectiveTo: change.effectiveTo,
    version: version.version + 1,
  });
}

function activation(scope: PolicyScope, effectiveTo: Date | null = null) {
  const version = versionIn('APPROVED', { scope });
  const transition = activate(version, {
    environment: 'development' as const,
    actor: APPROVER,
    at: AT,
    reason: 'Reviewed',
    effectiveTo,
    active: [],
  });
  return { version: applied(version, transition), record: transition.record };
}

function retirement(scope: PolicyScope, actor: unknown = APPROVER) {
  const version = versionIn('ACTIVE', { scope, effectiveTo: day(-1) });
  const transition = retire(
    version,
    { actor, at: AT, reason: 'EFFECTIVE_WINDOW_CLOSED', active: [version] },
    { retireSystemActors: [JOB_ACTOR_ID] },
  );
  return { version: applied(version, transition), record: transition.record };
}

describe('FIX-RISK-004 AC-01: the registered Trust & Risk event contracts', () => {
  test.each([
    ['policy_version_activated.v1.examples.json', POLICY_VERSION_ACTIVATED.eventType],
    ['policy_version_retired.v1.examples.json', POLICY_VERSION_RETIRED.eventType],
  ])('every example of %s validates', (file, eventType) => {
    const list = examples(file);
    expect(list.length).toBeGreaterThanOrEqual(2);
    for (const example of list) {
      expect(assertValidEvent(contracts, example).event_type).toBe(eventType);
    }
  });

  test.each([
    ['policy_version_activated.v1.examples.json', 'effective_from'],
    ['policy_version_activated.v1.examples.json', 'closed_predecessor'],
    ['policy_version_activated.v1.examples.json', 'scope'],
    ['policy_version_retired.v1.examples.json', 'retired_by'],
    ['policy_version_retired.v1.examples.json', 'effective_to'],
  ])('an example of %s without payload.%s fails validation', (file, field) => {
    const [example] = examples(file);
    if (example === undefined) throw new Error('no example');
    const payload = { ...(example.payload as Record<string, unknown>) };
    Reflect.deleteProperty(payload, field);
    const result = validateEvent(contracts, { ...example, payload });
    expect(result.ok).toBe(false);
  });

  test('an extra payload field, a parameter value, fails validation (no values in events)', () => {
    const [example] = examples('policy_version_activated.v1.examples.json');
    if (example === undefined) throw new Error('no example');
    const payload = { ...(example.payload as Record<string, unknown>), values: { limit: 3 } };
    expect(validateEvent(contracts, { ...example, payload }).ok).toBe(false);
  });

  test('a retirement path outside the closed set fails validation', () => {
    const [example] = examples('policy_version_retired.v1.examples.json');
    if (example === undefined) throw new Error('no example');
    const payload = { ...(example.payload as Record<string, unknown>), retired_by: 'abandoned' };
    expect(validateEvent(contracts, { ...example, payload }).ok).toBe(false);
  });
});

describe('FIX-RISK-004 AC-01: the producer builds valid events from real aggregates', () => {
  test('an activation at a market scope with a closing window', () => {
    const { version, record } = activation(MARKET_SCOPE, day(30));
    const input = policyVersionActivatedEvent(version, record);
    const stored = assertValidEvent(contracts, envelopeOf(input));
    expect(stored.market_id).toBe(MARKET_SCOPE.geography.market);
    expect(stored.actor_type).toBe('user');
    expect(stored.payload).toMatchObject({
      policy_version_id: version.id,
      policy_version: 'v1',
      scope: { country: 'US', state: 'US-TX', market: MARKET_SCOPE.geography.market },
      effective_from: AT.toISOString(),
      effective_to: day(30).toISOString(),
      closed_predecessor: null,
    });
  });

  test('a global open-ended activation has every scope level null and no market', () => {
    const global = PolicyScope.create({});
    const { version, record } = activation(global);
    const stored = assertValidEvent(
      contracts,
      envelopeOf(policyVersionActivatedEvent(version, record)),
    );
    expect(stored.market_id).toBeNull();
    expect(stored.payload).toMatchObject({
      scope: { country: null, state: null, market: null, service_region: null },
      effective_to: null,
    });
  });

  test('C-10: a version for one trade says so, and one for every trade has no such key', () => {
    const trade = '7a1f0c52-9a0b-4c3d-8e2f-000000000001';
    const { version, record } = activation(PolicyScope.create({ trade }));
    const stored = assertValidEvent(
      contracts,
      envelopeOf(policyVersionActivatedEvent(version, record)),
    );
    expect(stored.payload).toMatchObject({ scope: { country: null, trade } });
    const every = activation(PolicyScope.create({}));
    expect(
      policyVersionActivatedEvent(every.version, every.record).payload.scope,
    ).not.toHaveProperty('trade');
  });

  test('an activation that closed its predecessor names it', () => {
    const predecessor = versionIn('ACTIVE', { scope: US_SCOPE, effectiveFrom: day(-30) });
    const version = versionIn('APPROVED', { scope: US_SCOPE, versionNumber: 2 });
    const transition = activate(version, {
      environment: 'development' as const,
      actor: APPROVER,
      at: AT,
      reason: 'Reviewed',
      active: [predecessor],
    });
    const stored = assertValidEvent(
      contracts,
      envelopeOf(policyVersionActivatedEvent(applied(version, transition), transition.record)),
    );
    expect(stored.payload).toMatchObject({
      policy_version: 'v2',
      closed_predecessor: {
        policy_version_id: predecessor.id,
        policy_version: 'v1',
        effective_to: AT.toISOString(),
      },
    });
  });

  test('a retirement by command and one by the effective-date job', () => {
    const byCommand = retirement(US_SCOPE);
    const command = assertValidEvent(
      contracts,
      envelopeOf(policyVersionRetiredEvent(byCommand.version, byCommand.record, 'command')),
    );
    expect(command.payload).toMatchObject({
      retired_by: 'command',
      effective_to: day(-1).toISOString(),
    });
    expect(command.actor_type).toBe('user');

    const byJob = retirement(MARKET_SCOPE, JOB_ACTOR);
    const job = assertValidEvent(
      contracts,
      envelopeOf(policyVersionRetiredEvent(byJob.version, byJob.record, 'effective_window_closed')),
    );
    expect(job).toMatchObject({ actor_type: 'system', actor_id: JOB_ACTOR_ID });
    expect(job.payload).toMatchObject({ retired_by: 'effective_window_closed' });
  });

  test('a builder refuses a transition that is not its own, and an abandonment has no event (D3)', () => {
    const { version, record } = activation(US_SCOPE);
    expect(() => policyVersionRetiredEvent(version, record, 'command')).toThrow(TypeError);
    const retired = retirement(US_SCOPE);
    expect(() => policyVersionActivatedEvent(retired.version, retired.record)).toThrow(TypeError);
    expect(() =>
      policyVersionRetiredEvent(retired.version, retired.record, 'abandoned' as never),
    ).toThrow(TypeError);
    const abandonedRecord = {
      ...retired.record,
      operation: 'abandon' as const,
      before: 'APPROVED' as const,
    };
    expect(() => policyVersionRetiredEvent(retired.version, abandonedRecord, 'command')).toThrow(
      TypeError,
    );
    const other = versionIn('RETIRED');
    expect(() => policyVersionRetiredEvent(other, retired.record, 'command')).toThrow(TypeError);
  });

  test('no payload carries a parameter value, a reason or the actor', () => {
    const { version, record } = activation(US_SCOPE);
    const input = policyVersionActivatedEvent(version, record);
    const text = JSON.stringify(input.payload);
    expect(text).not.toContain('Reviewed');
    expect(text).not.toContain(APPROVER.id);
    for (const name of Object.keys(version.conditions)) expect(text).not.toContain(`"${name}"`);
  });
});
