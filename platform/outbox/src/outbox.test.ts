import { type AppError, isAppError } from '@fixora/platform-errors';
import { ACTOR_CASES, createFixtureEventContracts } from '@fixora/platform-events/testing';
import { runWithContext } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { type OutboxEventInput, createOutbox } from './outbox.js';
import { INSERT_OUTBOX_EVENT_SQL } from './sql.js';
import { createRecordingTransaction, jsonParamText } from './testing.js';

/** Conspicuous fixture identifiers; none is personal data or a credential. */
const IDS = Object.freeze({
  event: '0f6a9a3e-6c2b-4f0e-9b1a-00000000e001',
  user: '4d2c1b1a-0c9e-4a7f-8e2b-00000000e010',
  actor: '4d2c1b1a-0c9e-4a7f-8e2b-00000000e020',
  market: '9b8a7c6d-5e4f-4a3b-8c2d-00000000e200',
  correlation: '7c1d3e5f-2a4b-4c6d-8e0f-00000000e100',
  causation: '7c1d3e5f-2a4b-4c6d-8e0f-00000000e102',
});

const PAYLOAD_SCHEMA: object = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  required: ['user_id', 'consent_type'],
  properties: {
    user_id: { type: 'string', format: 'uuid' },
    consent_type: { type: 'string', pattern: '^[a-z][a-z0-9_]*$' },
  },
};

const example = {
  event_id: IDS.event,
  event_type: 'fixora.customer_identity.consent_granted',
  event_version: 1,
  aggregate_type: 'User',
  aggregate_id: IDS.user,
  occurred_at: '2026-10-31T09:15:00.000Z',
  recorded_at: '2026-10-31T09:15:00.250Z',
  actor_type: 'user',
  actor_id: IDS.actor,
  market_id: null,
  correlation_id: IDS.correlation,
  causation_id: null,
  payload: { user_id: IDS.user, consent_type: 'marketing_email' },
  metadata: {
    producer: 'customer-identity',
    schema: 'fixora.customer_identity.consent_granted.v1',
  },
};

const contracts = createFixtureEventContracts({
  events: [
    {
      constant: 'CONSENT_GRANTED',
      owner: 'customer-identity',
      payloadSchema: PAYLOAD_SCHEMA,
      examples: [example],
    },
    { constant: 'PAYMENT_CAPTURED', owner: 'commerce' },
  ],
});

const input = (): OutboxEventInput => ({
  event_type: 'fixora.customer_identity.consent_granted',
  event_version: 1,
  producer: 'customer-identity',
  aggregate_type: 'User',
  aggregate_id: IDS.user,
  occurred_at: new Date('2026-10-31T09:15:00Z'),
  actor_type: 'user',
  actor_id: IDS.actor,
  market_id: null,
  causation_id: null,
  payload: { user_id: IDS.user, consent_type: 'marketing_email' },
});

const RECORDED = new Date('2026-10-31T09:15:00.250Z');
const outbox = createOutbox({ contracts, now: () => RECORDED, generateId: () => IDS.event });
const inJourney = <T>(fn: () => Promise<T>) =>
  runWithContext({ correlation_id: IDS.correlation }, fn);

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('createOutbox', () => {
  test('refuses a misconfiguration before anything else', () => {
    expect(() => createOutbox({ contracts: {} as never })).toThrow(TypeError);
    expect(() => createOutbox({ contracts, now: 'later' as never })).toThrow(TypeError);
    expect(() => createOutbox({ contracts, generateId: 7 as never })).toThrow(TypeError);
    expect(Object.isFrozen(outbox)).toBe(true);
  });
});

describe('append', () => {
  test('sends exactly one parameterised insert with the validated envelope, and returns it frozen', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    const event = await inJourney(() => outbox.append(tx, input()));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toBe(INSERT_OUTBOX_EVENT_SQL);
    const params = calls[0]?.params ?? [];
    expect(params).toHaveLength(14);
    expect(params.slice(0, 5)).toEqual([
      IDS.event,
      'fixora.customer_identity.consent_granted',
      1,
      'User',
      IDS.user,
    ]);
    expect(JSON.parse(jsonParamText(params[5]) ?? '')).toEqual(example.payload);
    expect(JSON.parse(jsonParamText(params[6]) ?? '')).toEqual(example.metadata);
    expect(params.slice(7)).toEqual([
      '2026-10-31T09:15:00.000Z',
      '2026-10-31T09:15:00.250Z',
      IDS.correlation,
      null,
      null,
      'user',
      IDS.actor,
    ]);
    expect(event).toEqual(example);
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.payload)).toBe(true);
  });

  test('takes the correlation from the unit of work and refuses to run outside one', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    const error = await rejection(outbox.append(tx, input()));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toContain('runWithContext');
    expect(calls).toHaveLength(0);
  });

  test('lower-cases identifiers so the stored row equals the returned envelope', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    const upper = createOutbox({
      contracts,
      now: () => RECORDED,
      generateId: () => IDS.event.toUpperCase(),
    });
    const event = await runWithContext({ correlation_id: IDS.correlation.toUpperCase() }, () =>
      upper.append(tx, {
        ...input(),
        aggregate_id: IDS.user.toUpperCase(),
        market_id: IDS.market.toUpperCase(),
      }),
    );
    expect(event.event_id).toBe(IDS.event);
    expect(event.aggregate_id).toBe(IDS.user);
    expect(event.market_id).toBe(IDS.market);
    expect(event.correlation_id).toBe(IDS.correlation);
    expect(calls[0]?.params?.[0]).toBe(IDS.event);
  });

  test('refuses a programming error before any statement: bad transaction, wrong keys, invalid date, bad clock', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    await inJourney(async () => {
      expect(await rejection(outbox.append({} as never, input()))).toBeInstanceOf(TypeError);
      const missing: Record<string, unknown> = { ...input() };
      delete missing.producer;
      expect(await rejection(outbox.append(tx, missing as never))).toBeInstanceOf(TypeError);
      expect(
        await rejection(outbox.append(tx, { ...input(), metadata: {} } as never)),
      ).toBeInstanceOf(TypeError);
      expect(
        await rejection(outbox.append(tx, { ...input(), event_id: IDS.event } as never)),
      ).toBeInstanceOf(TypeError);
      expect(
        await rejection(outbox.append(tx, { ...input(), occurred_at: 'yesterday' as never })),
      ).toBeInstanceOf(TypeError);
      expect(
        await rejection(outbox.append(tx, { ...input(), occurred_at: new Date('nope') })),
      ).toBeInstanceOf(TypeError);
      const badClock = createOutbox({ contracts, now: () => new Date('nope') });
      expect(await rejection(badClock.append(tx, input()))).toBeInstanceOf(TypeError);
      expect(
        await rejection(outbox.append(tx, { ...input(), event_type: Symbol('t') as never })),
      ).toBeInstanceOf(TypeError);
      expect(
        await rejection(outbox.append(tx, { ...input(), event_version: '1' as never })),
      ).toBeInstanceOf(TypeError);
      const badIds = createOutbox({ contracts, generateId: () => 'not-a-uuid' });
      expect(await rejection(badIds.append(tx, input()))).toBeInstanceOf(TypeError);
    });
    expect(calls).toHaveLength(0);
  });

  test('refuses an event the contracts refuse with EVENT_CONTRACT_VIOLATION and sends nothing', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    const cases: [string, OutboxEventInput][] = [
      [
        'a pending type',
        { ...input(), event_type: 'fixora.commerce.payment_captured', producer: 'commerce' },
      ],
      [
        'an unregistered type',
        { ...input(), event_type: 'fixora.commerce.refund_issued', producer: 'commerce' },
      ],
      ['an unsupported version', { ...input(), event_version: 2 }],
      ['the wrong producer', { ...input(), producer: 'commerce' }],
      [
        'an invalid payload',
        { ...input(), payload: { user_id: IDS.user, consent_type: 'Marketing' } },
      ],
      ['a non-uuid aggregate', { ...input(), aggregate_id: 'user-1' }],
    ];
    for (const [name, candidate] of cases) {
      const error = await inJourney(() => rejection(outbox.append(tx, candidate)));
      expect(isAppError(error), name).toBe(true);
      expect((error as AppError).code, name).toBe('EVENT_CONTRACT_VIOLATION');
      expect(JSON.stringify(error), name).not.toContain('Marketing');
    }
    expect(calls).toHaveLength(0);
  });

  test('AC-07: every case of the shared ADR-0012 table is refused before any statement, or appended', async () => {
    for (const actorCase of ACTOR_CASES) {
      const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
      const candidate = {
        ...input(),
        actor_type: actorCase.type as OutboxEventInput['actor_type'],
        actor_id: actorCase.id,
      };
      if (actorCase.violation === undefined) {
        const event = await inJourney(() => outbox.append(tx, candidate));
        expect(event.actor_type, actorCase.name).toBe(actorCase.type);
        expect(event.actor_id, actorCase.name).toBe(actorCase.id.toLowerCase());
        expect(calls, actorCase.name).toHaveLength(1);
        continue;
      }
      const error = await inJourney(() => rejection(outbox.append(tx, candidate)));
      expect(isAppError(error), actorCase.name).toBe(true);
      expect((error as AppError).code, actorCase.name).toBe('EVENT_CONTRACT_VIOLATION');
      const issues = (error as AppError).details?.issues as readonly { code: string }[];
      // R2 and the uuid form are the envelope schema's; R3 to R5 are the registry rule's
      expect(
        issues.map((issue) => issue.code),
        actorCase.name,
      ).toEqual([
        ['ACTOR_TYPE_UNKNOWN', 'ACTOR_ID_INVALID'].includes(actorCase.violation)
          ? 'EVENT_ENVELOPE_INVALID'
          : 'EVENT_ACTOR_INVALID',
      ]);
      expect(calls, actorCase.name).toHaveLength(0);
    }
  });

  test('a unit of work whose correlation is not a uuid cannot append: contract violation, nothing sent', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    const error = await runWithContext({ correlation_id: 'fixture-correlation-1' }, () =>
      rejection(outbox.append(tx, input())),
    );
    expect(isAppError(error) && error.code).toBe('EVENT_CONTRACT_VIOLATION');
    expect(calls).toHaveLength(0);
  });

  test('propagates a database failure unchanged and treats an unexpected row count as a defect', async () => {
    const failure = new Error('fixture: statement failed');
    const failing = createRecordingTransaction({ failure });
    expect(await inJourney(() => rejection(outbox.append(failing.tx, input())))).toBe(failure);
    const zero = createRecordingTransaction({ rowCount: 0 });
    const error = await inJourney(() => rejection(outbox.append(zero.tx, input())));
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('affected 0 rows');
  });

  test('a payload holding a non-JSON value is a programming error before validation and any statement', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    const cases: Record<string, unknown>[] = [
      { ...input().payload, note: undefined },
      { ...input().payload, at: new Date('2026-10-31T09:15:00Z') },
      { ...input().payload, count: 1n },
    ];
    for (const payload of cases) {
      const error = await inJourney(() => rejection(outbox.append(tx, { ...input(), payload })));
      expect(error).toBeInstanceOf(TypeError);
      expect((error as TypeError).message).toContain('jsonParam');
      expect((error as TypeError).message).not.toContain('marketing_email');
    }
    expect(calls).toHaveLength(0);
  });

  test('reads each input field once and stores UTC instants whatever the Date subclass prints', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    let reads = 0;
    const shifting = {
      ...input(),
      get occurred_at() {
        reads += 1;
        return reads === 1 ? new Date('2026-10-31T09:15:00Z') : new Date('2000-01-01T00:00:00Z');
      },
    };
    const first = await inJourney(() => outbox.append(tx, shifting));
    expect(reads).toBe(1);
    expect(first.occurred_at).toBe('2026-10-31T09:15:00.000Z');
    const offsetPrinting = new Date('2026-10-31T09:15:00Z');
    offsetPrinting.toISOString = () => '2026-10-31T11:15:00.000+02:00';
    const second = await inJourney(() =>
      outbox.append(tx, { ...input(), occurred_at: offsetPrinting }),
    );
    expect(second.occurred_at).toBe('2026-10-31T09:15:00.000Z');
    expect(calls[1]?.params?.[7]).toBe('2026-10-31T09:15:00.000Z');
  });

  test('a null causation takes the causation of the unit of work; a different one is refused before any statement', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    const inWorker = <T>(fn: () => Promise<T>) =>
      runWithContext({ correlation_id: IDS.correlation, causation_id: IDS.causation }, fn);
    const inherited = await inWorker(() => outbox.append(tx, input()));
    expect(inherited.causation_id).toBe(IDS.causation);
    const same = await inWorker(() =>
      outbox.append(tx, { ...input(), causation_id: IDS.causation.toUpperCase() }),
    );
    expect(same.causation_id).toBe(IDS.causation);
    expect(calls).toHaveLength(2);
    const error = await inWorker(() =>
      rejection(outbox.append(tx, { ...input(), causation_id: IDS.event })),
    );
    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toContain('causation');
    expect(calls).toHaveLength(2);
    // Without a causation in the unit of work the input is the only source.
    const explicit = await inJourney(() =>
      outbox.append(tx, { ...input(), causation_id: IDS.causation }),
    );
    expect(explicit.causation_id).toBe(IDS.causation);
    const unknown = await inJourney(() => outbox.append(tx, input()));
    expect(unknown.causation_id).toBeNull();
  });
});
