import { beforeAll, describe, expect, test } from 'vitest';

import { isAppError } from '@fixora/platform-errors';

import { EVENT_CONTRACT_VIOLATION } from './errors.js';
import { createSchemaEvaluator } from './schema.js';
import {
  CONTRACTS_ROOT,
  FIXTURE_PAYLOAD_SCHEMA,
  UUID_A,
  fixtureEnvelope,
  fixtureEvents,
} from './test-support/fixtures.js';
import { createFixtureEventContracts } from './testing.js';
import {
  EVENT_ISSUE_CODES,
  type EventContracts,
  type EventValidator,
  assertValidEvent,
  createEventValidator,
  sealEventContracts,
} from './validate.js';

let contracts: EventContracts;
let validator: EventValidator;
beforeAll(async () => {
  contracts = await createFixtureEventContracts({
    contractsRoot: CONTRACTS_ROOT,
    events: [
      ...fixtureEvents(),
      // A registered type with a second version, to prove versions are never interchanged.
      {
        owner: 'fixture',
        constant: 'THING_HAPPENED',
        version: 3,
        payloadSchema: {
          ...FIXTURE_PAYLOAD_SCHEMA,
          required: ['thing_id', 'noted_at'],
        },
        examples: [
          fixtureEnvelope({
            event_version: 3,
            payload: { thing_id: UUID_A, noted_at: '2026-03-01T12:00:00Z' },
            metadata: { producer: 'fixture', schema: 'fixora.fixture.thing_happened.v3' },
          }),
        ],
      },
    ],
  });
  validator = createEventValidator(contracts);
});

const issuesOf = (candidate: unknown): string[] => {
  const result = validator.validateEvent(candidate);
  return result.ok
    ? []
    : result.issues.map((issue) => `${issue.code} ${issue.path} ${issue.keyword}`);
};

describe('validateEvent', () => {
  test('a valid event returns a frozen deep copy typed EventEnvelope', () => {
    const candidate = fixtureEnvelope();
    const result = validator.validateEvent(candidate);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.event).toEqual(candidate);
    expect(result.event).not.toBe(candidate);
    expect(result.event.payload).not.toBe(candidate.payload);
    expect(Object.isFrozen(result.event)).toBe(true);
    expect(Object.isFrozen(result.event.payload)).toBe(true);
    expect(Object.isFrozen(result.event.metadata)).toBe(true);
  });

  test('the issue codes are the documented set, in evaluation order', () => {
    expect([...EVENT_ISSUE_CODES]).toEqual([
      'EVENT_ENVELOPE_INVALID',
      'EVENT_TYPE_UNREGISTERED',
      'EVENT_TYPE_PENDING',
      'EVENT_VERSION_UNSUPPORTED',
      'EVENT_METADATA_MISMATCH',
      'EVENT_PAYLOAD_INVALID',
    ]);
  });

  test('1. the envelope is checked first: an invalid envelope stops before any registry lookup', () => {
    expect(
      issuesOf(fixtureEnvelope({ event_type: 'fixora.fixture.unknown', event_id: 'x' })),
    ).toEqual(['EVENT_ENVELOPE_INVALID /event_id format']);
  });

  test('2. an event type in neither level is EVENT_TYPE_UNREGISTERED', () => {
    expect(issuesOf(fixtureEnvelope({ event_type: 'fixora.fixture.never_cataloged' }))).toEqual([
      'EVENT_TYPE_UNREGISTERED /event_type registry',
    ]);
  });

  test('2. a cataloged type without a payload contract is EVENT_TYPE_PENDING, not publishable', () => {
    expect(
      issuesOf(
        fixtureEnvelope({
          event_type: 'fixora.fixture.thing_pending',
          metadata: { producer: 'fixture', schema: 'fixora.fixture.thing_pending.v1' },
        }),
      ),
    ).toEqual(['EVENT_TYPE_PENDING /event_type registry']);
    expect(contracts.statusOf('fixora.fixture.thing_pending', 1)).toBe('PENDING');
    expect(contracts.statusOf('fixora.fixture.thing_happened', 1)).toBe('REGISTERED');
    expect(contracts.statusOf('fixora.fixture.thing_happened', 2)).toBe('UNREGISTERED');
    expect(contracts.statusOf('fixora.fixture.never_cataloged', 1)).toBe('UNREGISTERED');
  });

  test('3. an unregistered version of a registered type is EVENT_VERSION_UNSUPPORTED, never another version', () => {
    expect(
      issuesOf(
        fixtureEnvelope({
          event_version: 2,
          metadata: { producer: 'fixture', schema: 'fixora.fixture.thing_happened.v2' },
        }),
      ),
    ).toEqual(['EVENT_VERSION_UNSUPPORTED /event_version registry']);
    // A v1 payload sent as v3 is checked against v3 (which requires noted_at), not v1.
    expect(
      issuesOf(
        fixtureEnvelope({
          event_version: 3,
          metadata: { producer: 'fixture', schema: 'fixora.fixture.thing_happened.v3' },
        }),
      ),
    ).toEqual(['EVENT_PAYLOAD_INVALID /payload/noted_at required']);
  });

  test('4. metadata must name the registry owner and <event_type>.v<version>', () => {
    expect(
      issuesOf(
        fixtureEnvelope({
          metadata: { producer: 'commerce', schema: 'fixora.fixture.thing_happened.v3' },
        }),
      ),
    ).toEqual([
      'EVENT_METADATA_MISMATCH /metadata/producer const',
      'EVENT_METADATA_MISMATCH /metadata/schema const',
    ]);
  });

  test('5. the payload is checked against the registered payload schema', () => {
    expect(issuesOf(fixtureEnvelope({ payload: {} }))).toEqual([
      'EVENT_PAYLOAD_INVALID /payload/thing_id required',
    ]);
    expect(issuesOf(fixtureEnvelope({ payload: { thing_id: UUID_A, extra: 1 } }))).toEqual([
      'EVENT_PAYLOAD_INVALID /payload additionalProperties',
    ]);
    expect(issuesOf(fixtureEnvelope({ payload: { thing_id: UUID_A, noted_at: 'later' } }))).toEqual(
      ['EVENT_PAYLOAD_INVALID /payload/noted_at format'],
    );
  });

  test('4 and 5 are reported together', () => {
    expect(
      issuesOf(
        fixtureEnvelope({
          payload: {},
          metadata: { producer: 'commerce', schema: 'fixora.fixture.thing_happened.v1' },
        }),
      ),
    ).toEqual([
      'EVENT_METADATA_MISMATCH /metadata/producer const',
      'EVENT_PAYLOAD_INVALID /payload/thing_id required',
    ]);
  });
});

describe('hostile and non-JSON inputs return issues and never throw', () => {
  test.each([
    ['undefined', undefined, ''],
    ['a string', 'event', ''],
    ['a number', 7, ''],
    ['an array', [], ''],
  ])('%s is not an envelope', (_label, candidate, path) => {
    const result = validator.validateEvent(candidate);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]?.path).toBe(path);
  });

  test('functions, symbols, undefined values, non-finite numbers, class instances and cycles', () => {
    const cyclic = fixtureEnvelope();
    (cyclic.payload as Record<string, unknown>).self = cyclic;
    const candidates: [unknown, string][] = [
      [fixtureEnvelope({ payload: { thing_id: UUID_A, f: () => 1 } }), '/payload/f'],
      [fixtureEnvelope({ payload: { thing_id: UUID_A, s: Symbol('s') } }), '/payload/s'],
      [fixtureEnvelope({ causation_id: undefined }), '/causation_id'],
      [fixtureEnvelope({ event_version: Number.NaN }), '/event_version'],
      [fixtureEnvelope({ event_version: Infinity }), '/event_version'],
      [fixtureEnvelope({ occurred_at: new Date() }), '/occurred_at'],
      [fixtureEnvelope({ payload: new Map() }), '/payload'],
      [cyclic, '/payload/self'],
    ];
    for (const [candidate, path] of candidates) {
      expect(issuesOf(candidate)).toEqual([`EVENT_ENVELOPE_INVALID ${path} json`]);
    }
  });

  test('a getter is never invoked and an accessor property is rejected', () => {
    let invoked = false;
    const candidate = fixtureEnvelope();
    Object.defineProperty(candidate, 'event_id', {
      enumerable: true,
      get() {
        invoked = true;
        return UUID_A;
      },
    });
    expect(issuesOf(candidate)).toEqual(['EVENT_ENVELOPE_INVALID /event_id json']);
    expect(invoked).toBe(false);
  });

  test('a proxy whose traps throw is an issue, not an exception', () => {
    const hostile = new Proxy(fixtureEnvelope(), {
      ownKeys() {
        throw new Error('trap');
      },
    });
    expect(() => validator.validateEvent(hostile)).not.toThrow();
    expect(validator.validateEvent(hostile).ok).toBe(false);
  });

  test('a __proto__ key is an unknown own key, not a prototype', () => {
    const candidate = JSON.parse(
      JSON.stringify(fixtureEnvelope()).replace('{', '{"__proto__":{"polluted":true},'),
    ) as unknown;
    expect(issuesOf(candidate)).toEqual(['EVENT_ENVELOPE_INVALID  additionalProperties']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test('excessive depth is rejected', () => {
    let deep: Record<string, unknown> = {};
    const root = deep;
    for (let index = 0; index < 100; index += 1) {
      const next = {};
      deep.d = next;
      deep = next;
    }
    expect(issuesOf(fixtureEnvelope({ payload: { thing_id: UUID_A, root } }))[0]).toMatch(
      /^EVENT_ENVELOPE_INVALID \/payload\/root(\/d)+ json$/,
    );
  });

  test('serialised issues never contain a value from the event', () => {
    const marker = 'SECRET-MARKER-7d1e';
    const candidates = [
      fixtureEnvelope({ event_id: marker }),
      fixtureEnvelope({ correlation_id: `${marker}-correlation` }),
      fixtureEnvelope({ payload: { thing_id: marker } }),
      fixtureEnvelope({ payload: { thing_id: UUID_A, noted_at: marker } }),
      fixtureEnvelope({ metadata: { producer: 'commerce', schema: marker } }),
      fixtureEnvelope({
        event_type: `fixora.fixture.${marker.toLowerCase().replaceAll('-', '_')}`,
      }),
    ];
    for (const candidate of candidates) {
      const result = validator.validateEvent(candidate);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(marker);
      expect(JSON.stringify(result).toLowerCase()).not.toContain(marker.toLowerCase());
    }
  });
});

describe('assertValidEvent', () => {
  test('returns the validated event', () => {
    expect(assertValidEvent(validator, fixtureEnvelope())).toEqual(fixtureEnvelope());
  });

  test('fails closed with EVENT_CONTRACT_VIOLATION carrying issue codes and paths only', () => {
    const marker = 'SECRET-MARKER-3b8a';
    let caught: unknown;
    try {
      assertValidEvent(validator, fixtureEnvelope({ payload: { thing_id: marker } }));
    } catch (error) {
      caught = error;
    }
    expect(isAppError(caught)).toBe(true);
    if (!isAppError(caught)) return;
    expect(caught.definition).toBe(EVENT_CONTRACT_VIOLATION);
    expect(caught.cause).toEqual({
      issues: [{ code: 'EVENT_PAYLOAD_INVALID', path: '/payload/thing_id', keyword: 'format' }],
    });
    expect(JSON.stringify(caught)).not.toContain(marker);
    expect(JSON.stringify(caught.cause)).not.toContain(marker);
    expect(caught.message).not.toContain(marker);
  });

  test('createEventValidator refuses objects that are not loaded contracts', () => {
    const copy: EventContracts = { ...contracts };
    expect(() => createEventValidator(copy)).toThrow(TypeError);
  });
});

describe('sealEventContracts refuses asynchronous validators', () => {
  test('an async envelope or payload validator cannot be sealed', () => {
    const ajv = createSchemaEvaluator();
    const asyncValidate = ajv.compile({ $async: true, type: 'object' });
    const syncValidate = ajv.compile({ type: 'object' });
    const entry = contracts.registered[0];
    if (entry === undefined) throw new Error('fixture has no registered entry');
    expect(() =>
      sealEventContracts({ catalog: [], registered: [], envelope: asyncValidate }),
    ).toThrow(TypeError);
    expect(() =>
      sealEventContracts({
        catalog: contracts.catalog,
        registered: [{ entry, payload: asyncValidate }],
        envelope: syncValidate,
      }),
    ).toThrow(TypeError);
  });
});
