import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { EVENT_CONTRACT_VIOLATION } from './errors.js';
import {
  CONSENT_PAYLOAD_SCHEMA,
  FIXTURE_UUIDS,
  consentGrantedEnvelope,
} from './test-support/fixtures.js';
import { ACTOR_CASES, createFixtureEventContracts } from './testing.js';
import { EVENT_ISSUE_CODES, assertValidEvent, validateEvent } from './validate.js';

const contracts = createFixtureEventContracts({
  events: [
    {
      constant: 'CONSENT_GRANTED',
      owner: 'customer-identity',
      payloadSchema: CONSENT_PAYLOAD_SCHEMA,
      examples: [consentGrantedEnvelope()],
    },
    { constant: 'PAYMENT_CAPTURED', owner: 'commerce' },
  ],
});

const codes = (candidate: unknown) => {
  const result = validateEvent(contracts, candidate);
  return result.ok ? [] : result.issues.map((issue) => `${issue.code}@${issue.path}`).sort();
};

describe('validateEvent', () => {
  test("accepts a valid event and returns a frozen deep copy, never the caller's object", () => {
    const candidate = consentGrantedEnvelope();
    const result = validateEvent(contracts, candidate);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.event).toEqual(candidate);
    expect(result.event).not.toBe(candidate);
    expect(Object.isFrozen(result.event)).toBe(true);
    expect(Object.isFrozen(result.event.payload)).toBe(true);
    candidate.payload.consent_type = 'changed_after_validation';
    expect(result.event.payload.consent_type).toBe('marketing_email');
  });

  test('a nullable identifier may be null or a uuid, and offsets other than Z are accepted', () => {
    expect(
      codes(
        consentGrantedEnvelope({
          market_id: FIXTURE_UUIDS.market,
          causation_id: FIXTURE_UUIDS.causation,
        }),
      ),
    ).toEqual([]);
    expect(codes(consentGrantedEnvelope({ occurred_at: '2026-10-31T10:00:00+02:00' }))).toEqual([]);
  });

  test('envelope issues stop the pipeline and name pointers and keywords, never values', () => {
    const noisy = consentGrantedEnvelope({ event_id: 'secret-token-do-not-leak' });
    (noisy as Record<string, unknown>).actor = { type: 'user', id: FIXTURE_UUIDS.actor };
    const result = validateEvent(contracts, noisy);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.every((issue) => issue.code === 'EVENT_ENVELOPE_INVALID')).toBe(true);
    expect(result.issues.map((issue) => issue.path).sort()).toEqual(['', '/event_id']);
    expect(JSON.stringify(result)).not.toContain('secret-token-do-not-leak');
    for (const field of ['event_id', 'correlation_id', 'metadata', 'payload']) {
      const missing = Object.fromEntries(
        Object.entries(consentGrantedEnvelope()).filter(([key]) => key !== field),
      );
      expect(codes(missing)).toEqual(['EVENT_ENVELOPE_INVALID@']);
    }
    expect(codes(consentGrantedEnvelope({ event_version: 0 }))).toEqual([
      'EVENT_ENVELOPE_INVALID@/event_version',
    ]);
    expect(codes(consentGrantedEnvelope({ market_id: 'not-a-uuid' }))).toEqual([
      'EVENT_ENVELOPE_INVALID@/market_id',
    ]);
    expect(
      codes(
        consentGrantedEnvelope({
          metadata: { producer: 'customer-identity', schema: 'x', extra: 1 } as never,
        }),
      ),
    ).toEqual(['EVENT_ENVELOPE_INVALID@/metadata', 'EVENT_ENVELOPE_INVALID@/metadata/schema']);
  });

  test('an unregistered type, a pending type and an unsupported version are distinct issues', () => {
    expect(
      codes(
        consentGrantedEnvelope({
          event_type: 'fixora.commerce.refund_issued',
          metadata: { producer: 'commerce', schema: 'fixora.commerce.refund_issued.v1' },
        }),
      ),
    ).toEqual(['EVENT_TYPE_UNREGISTERED@/event_type']);
    expect(
      codes(
        consentGrantedEnvelope({
          event_type: 'fixora.commerce.payment_captured',
          metadata: { producer: 'commerce', schema: 'fixora.commerce.payment_captured.v1' },
        }),
      ),
    ).toEqual(['EVENT_TYPE_PENDING@/event_type']);
    expect(
      codes(
        consentGrantedEnvelope({
          event_version: 2,
          metadata: {
            producer: 'customer-identity',
            schema: 'fixora.customer_identity.consent_granted.v2',
          },
        }),
      ),
    ).toEqual(['EVENT_VERSION_UNSUPPORTED@/event_version']);
  });

  test('a type with a registered later version reports an unsupported version, not pending', () => {
    const versioned = createFixtureEventContracts({
      events: [
        { constant: 'CONSENT_GRANTED', owner: 'customer-identity' },
        {
          constant: 'CONSENT_GRANTED',
          owner: 'customer-identity',
          version: 2,
          payloadSchema: CONSENT_PAYLOAD_SCHEMA,
          examples: [
            consentGrantedEnvelope({
              event_version: 2,
              metadata: {
                producer: 'customer-identity',
                schema: 'fixora.customer_identity.consent_granted.v2',
              },
            }),
          ],
        },
      ],
    });
    const v1 = validateEvent(versioned, consentGrantedEnvelope());
    expect(v1.ok).toBe(false);
    if (!v1.ok) expect(v1.issues.map((issue) => issue.code)).toEqual(['EVENT_VERSION_UNSUPPORTED']);
    expect(
      validateEvent(
        versioned,
        consentGrantedEnvelope({
          event_version: 2,
          metadata: {
            producer: 'customer-identity',
            schema: 'fixora.customer_identity.consent_granted.v2',
          },
        }),
      ).ok,
    ).toBe(true);
  });

  test('metadata must name the owning domain and the exact schema', () => {
    expect(
      codes(
        consentGrantedEnvelope({
          metadata: { producer: 'commerce', schema: 'fixora.customer_identity.consent_granted.v1' },
        }),
      ),
    ).toEqual(['EVENT_METADATA_MISMATCH@/metadata/producer']);
    expect(
      codes(
        consentGrantedEnvelope({
          metadata: {
            producer: 'customer-identity',
            schema: 'fixora.customer_identity.consent_granted.v2',
          },
        }),
      ),
    ).toEqual(['EVENT_METADATA_MISMATCH@/metadata/schema']);
  });

  test('payload issues carry the payload pointer', () => {
    expect(
      codes(
        consentGrantedEnvelope({
          payload: {
            user_id: FIXTURE_UUIDS.aggregate,
            consent_type: 'Marketing',
            effective_at: '2026-10-31T09:15:00Z',
            extra: 'x',
          },
        }),
      ),
    ).toEqual(['EVENT_PAYLOAD_INVALID@/payload', 'EVENT_PAYLOAD_INVALID@/payload/consent_type']);
    expect(codes(consentGrantedEnvelope({ payload: {} }))).toEqual([
      'EVENT_PAYLOAD_INVALID@/payload',
      'EVENT_PAYLOAD_INVALID@/payload',
      'EVENT_PAYLOAD_INVALID@/payload',
    ]);
  });

  test("reads the caller's object exactly once: an accessor cannot change the value after validation", () => {
    let reads = 0;
    const payload = {
      user_id: FIXTURE_UUIDS.aggregate,
      effective_at: '2026-10-31T09:15:00Z',
    } as Record<string, unknown>;
    Object.defineProperty(payload, 'consent_type', {
      enumerable: true,
      get() {
        reads += 1;
        return reads === 1 ? 'marketing_email' : 'INJECTED Value With Spaces';
      },
    });
    const result = validateEvent(contracts, consentGrantedEnvelope({ payload }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.event.payload.consent_type).toBe('marketing_email');
    expect(reads).toBe(1);
  });

  test('a prototype key on an otherwise valid envelope or payload is an extra property, not ignored', () => {
    const withProto = (json: string): unknown => JSON.parse(json);
    const envelope = JSON.stringify(consentGrantedEnvelope());
    expect(codes(withProto(envelope.replace(/\{/, '{"__proto__":{"polluted":true},')))).toEqual([
      'EVENT_ENVELOPE_INVALID@',
    ]);
    const payloadKey = '"payload":{';
    expect(
      codes(withProto(envelope.replace(payloadKey, `${payloadKey}"__proto__":{"polluted":true},`))),
    ).toEqual(['EVENT_PAYLOAD_INVALID@/payload']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test('never throws: non-objects, prototype keys and a hostile proxy are envelope issues', () => {
    for (const candidate of [null, undefined, 'event', 42, [], () => undefined]) {
      expect(codes(candidate)[0]).toBe('EVENT_ENVELOPE_INVALID@');
    }
    const proto = JSON.parse('{"__proto__": {"polluted": true}, "event_type": "x"}') as unknown;
    expect(codes(proto)[0]).toBe('EVENT_ENVELOPE_INVALID@');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('trap');
        },
        ownKeys() {
          throw new Error('trap');
        },
      },
    );
    expect(codes(hostile)).toEqual(['EVENT_ENVELOPE_INVALID@']);
  });

  test('AC-07: actor_type is the ADR-0012 R2 enum, and the R3 to R5 registry rules follow the envelope', () => {
    for (const actorCase of ACTOR_CASES) {
      const issues = codes(
        consentGrantedEnvelope({ actor_type: actorCase.type as never, actor_id: actorCase.id }),
      );
      if (actorCase.violation === undefined) expect(issues, actorCase.name).toEqual([]);
      else if (actorCase.violation === 'ACTOR_TYPE_UNKNOWN') {
        expect(issues, actorCase.name).toEqual(['EVENT_ENVELOPE_INVALID@/actor_type']);
      } else if (actorCase.violation === 'ACTOR_ID_INVALID') {
        expect(issues, actorCase.name).toEqual(['EVENT_ENVELOPE_INVALID@/actor_id']);
      } else expect(issues, actorCase.name).toEqual(['EVENT_ACTOR_INVALID@/actor_id']);
    }
    // an actor issue stops the pipeline before the registry stages, like any envelope issue
    expect(
      codes(
        consentGrantedEnvelope({
          actor_type: 'system',
          event_type: 'fixora.commerce.refund_issued',
        }),
      ),
    ).toEqual(['EVENT_ACTOR_INVALID@/actor_id']);
  });

  test('issue codes are the documented seven, in pipeline order', () => {
    expect([...EVENT_ISSUE_CODES]).toEqual([
      'EVENT_ENVELOPE_INVALID',
      'EVENT_ACTOR_INVALID',
      'EVENT_TYPE_UNREGISTERED',
      'EVENT_TYPE_PENDING',
      'EVENT_VERSION_UNSUPPORTED',
      'EVENT_METADATA_MISMATCH',
      'EVENT_PAYLOAD_INVALID',
    ]);
  });
});

describe('assertValidEvent', () => {
  test('returns the event or throws EVENT_CONTRACT_VIOLATION with codes and pointers only', () => {
    expect(assertValidEvent(contracts, consentGrantedEnvelope())).toEqual(consentGrantedEnvelope());
    let caught: unknown;
    try {
      assertValidEvent(contracts, consentGrantedEnvelope({ event_id: 'secret-token-do-not-leak' }));
    } catch (error) {
      caught = error;
    }
    expect(isAppError(caught)).toBe(true);
    if (!isAppError(caught)) return;
    expect(caught.definition).toBe(EVENT_CONTRACT_VIOLATION);
    expect(caught.status).toBe(500);
    expect(caught.retryable).toBe(false);
    expect(caught.details).toEqual({
      issues: [{ code: 'EVENT_ENVELOPE_INVALID', path: '/event_id', keyword: 'format' }],
    });
    expect(JSON.stringify(caught)).not.toContain('secret-token-do-not-leak');
  });
});
