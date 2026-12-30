import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  assertValidEvent,
  findRepositoryRoot,
  loadEventContracts,
  validateEvent,
} from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import { describe, expect, test } from 'vitest';

import { CUSTOMER_IDENTITY_EVENTS } from '../../contracts/events.js';
import { CONSENT_TYPES, isConsentScope } from '../../domain/aggregates/consent-ledger.js';
import {
  MAX_VERSION_IDENTIFIER_LENGTH,
  isSnakeKey,
  isVersionIdentifier,
} from '../../domain/value-objects/identifiers.js';
import type { IdentityEventFacts } from './command-support.js';
import { type EventActor, identityEvent } from './identity-events.js';

/*
 * FIX-ID-004 AC-01, AC-03 and AC-04 (decisions D1 to D5): the eighteen Customer & Identity
 * contracts load with the repository's tree and carry both registry fields; every example
 * validates and one missing a field or carrying an unknown one does not; every producer's output
 * passes the real outbox validation as a full envelope; no payload schema admits a free-form string
 * beyond the client-supplied version identifier; and `consent_granted` v1 accepts exactly the five
 * FIX-ID-001 consent types. Runs under `pnpm test:contract` and `pnpm test`.
 */

const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('the repository root was not found');
const contracts = loadEventContracts({ repositoryRoot: root });
const contractsDir = join(root, 'contracts/events');
interface RegistryEntry {
  constant: string;
  owner: string;
  version: number;
  status: string;
  payload_schema?: string;
  examples?: string;
  pii_classification?: string;
  retention_class?: string;
}
const registry = JSON.parse(readFileSync(join(contractsDir, 'registry.json'), 'utf8')) as {
  events: RegistryEntry[];
};
const entries = registry.events.filter((entry) => entry.owner === 'customer-identity');
const readJson = (file: string): unknown =>
  JSON.parse(readFileSync(join(contractsDir, file), 'utf8'));
type Schema = Record<string, unknown> & { properties: Record<string, Record<string, unknown>> };
const schemaOf = (constant: string): Schema => {
  const entry = entries.find((candidate) => candidate.constant === constant);
  if (entry?.payload_schema === undefined) throw new Error(`${constant} has no schema`);
  return readJson(entry.payload_schema) as Schema;
};

const U = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const U2 = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';
const H = '2c5f39cb-3fb2-42e3-994f-0127e4ddb538';
const M = '3d6f4adc-4fc3-43f4-aa5f-0238f5eec649';
const P = '4e7f5bed-5fd4-44f5-bb6f-0349f6ffd75a';
const R = '5f8f6cfe-6fe5-45f6-8c7f-045af7ffe86b';
const USER: EventActor = { type: 'user', id: U };
const PROPERTY_CREATED_CONSUMER: EventActor = {
  type: 'system',
  id: '1b7f3c9e-2d4a-4e8b-9f61-7a0c5d3e2b14',
};
const WORKFLOW: EventActor = { type: 'system', id: '9e4b2d71-6c3a-4f85-8b0e-3d1a7c5f9e26' };
const facts = (
  eventType: string,
  aggregateType: string,
  aggregateId: string,
  body: IdentityEventFacts['facts'],
): IdentityEventFacts => ({ eventType, aggregateType, aggregateId, facts: body });

/** The facts each command returns, exactly as the command modules build them (D1, D3). */
const PRODUCED: readonly (readonly [IdentityEventFacts, EventActor])[] = [
  [
    facts('USER_REGISTERED', 'user', U, { user_id: U, account_status: 'PENDING_VERIFICATION' }),
    USER,
  ],
  [facts('USER_VERIFIED', 'user', U, { user_id: U, account_status: 'ACTIVE', version: 2 }), USER],
  [
    facts('USER_SUSPENDED', 'user', U, { user_id: U, account_status: 'SUSPENDED', version: 3 }),
    USER,
  ],
  [facts('USER_REINSTATED', 'user', U, { user_id: U, account_status: 'ACTIVE', version: 4 }), USER],
  [
    facts('USER_CLOSED', 'user', U, {
      user_id: U,
      account_status: 'CLOSED',
      version: 5,
      ended_memberships: [{ household_id: H, household_member_id: M }],
      promotions: [{ household_id: H, household_member_id: M, user_id: U2 }],
    }),
    USER,
  ],
  [
    facts('HOUSEHOLD_CREATED', 'household', H, {
      household_id: H,
      created_by_user_id: U,
      household_member_id: M,
      household_role: 'owner',
    }),
    USER,
  ],
  [
    facts('HOUSEHOLD_OWNER_PROMOTED', 'household', H, {
      household_id: H,
      household_member_id: M,
      user_id: U2,
      household_role: 'owner',
      closed_user_id: U,
    }),
    USER,
  ],
  [
    facts('PROPERTY_ACCESS_GRANTED', 'property_access_grant', R, {
      property_access_grant_id: R,
      property_id: P,
      grantee_type: 'household',
      grantee_id: H,
    }),
    PROPERTY_CREATED_CONSUMER,
  ],
  [
    facts('PROPERTY_ACCESS_REVOKED', 'property_access_grant', R, {
      property_access_grant_id: R,
      property_id: P,
      grantee_type: 'household',
      grantee_id: H,
    }),
    USER,
  ],
  ...(['GRANTED', 'WITHDRAWN'] as const).map(
    (status) =>
      [
        facts(status === 'GRANTED' ? 'CONSENT_GRANTED' : 'CONSENT_WITHDRAWN', 'consent', R, {
          consent_id: R,
          user_id: U,
          consent_type: 'waitlist',
          scope: 'homeowner_account',
          household_id: null,
          status,
          policy_or_terms_version: status === 'GRANTED' ? 'Privacy notice v2 (Nov)' : null,
          effective_at: '2026-11-05T09:15:00.000Z',
          recorded_at: '2026-11-05T09:15:00.000Z',
          disabled_preferences: [],
        }),
        USER,
      ] as const,
  ),
  [
    facts('TERMS_ACCEPTED', 'terms_acceptance', R, {
      terms_acceptance_id: R,
      document_type: 'terms_of_service',
      version: '2026.11',
      accepted_at: '2026-11-05T09:15:00.000Z',
      user_id: U,
    }),
    USER,
  ],
  [
    facts('COMMUNICATION_PREFERENCE_CHANGED', 'communication_preference', R, {
      channel: 'email',
      topic: 'marketing',
      enabled: false,
      user_id: U,
    }),
    USER,
  ],
  ...(['ROLE_ASSIGNED', 'ROLE_REVOKED'] as const).map(
    (eventType) =>
      [
        facts(eventType, 'role_assignment', R, {
          role_assignment_id: R,
          user_id: U,
          role_key: 'homeowner',
          scope_type: 'platform',
          scope_id: null,
        }),
        USER,
      ] as const,
  ),
  [
    facts('USER_DELETION_DUE', 'user', U, {
      user_id: U,
      effective_at: '2026-12-05T00:00:00.000Z',
    }),
    WORKFLOW,
  ],
  [
    facts('ACCOUNT_DELETION_REQUESTED', 'deletion_request', R, {
      deletion_request_id: R,
      user_id: U,
      origin: 'REQUEST',
      requested_at: '2026-11-12T09:15:00.000Z',
    }),
    USER,
  ],
  [
    facts('PRIVACY_EXPORT_REQUESTED', 'export_request', R, {
      export_id: R,
      user_id: U,
      requested_at: '2026-11-14T09:15:00.000Z',
    }),
    USER,
  ],
  [
    facts('ACCOUNT_DELETION_CANCELLED', 'deletion_request', R, {
      deletion_request_id: R,
      user_id: U,
      cancelled_at: '2026-11-12T10:15:00.000Z',
    }),
    USER,
  ],
];

describe('the registered contracts (AC-01)', () => {
  test('all twenty-seven events are registered with a schema, examples and both registry fields (D5)', () => {
    // FIX-ENG-008 Part B: USER_REGISTERED is published at version 2; version 1 stays registered
    // (rows written before the change are still dispatched) and has no producer
    const superseded = (entry: { constant: string; version: number }) =>
      entry.constant === 'USER_REGISTERED' && entry.version === 1;
    expect(
      entries.filter((entry) => !superseded(entry)).map((e) => [e.constant, e.version]),
    ).toEqual(CUSTOMER_IDENTITY_EVENTS.map((event) => [event.constant, event.version]));
    expect(entries.filter(superseded)).toHaveLength(1);
    const confidential = ['CONSENT_GRANTED', 'CONSENT_WITHDRAWN', 'TERMS_ACCEPTED'];
    for (const entry of entries) {
      expect(entry.status).toBe('registered');
      expect(entry.retention_class).toBe('delivered-outbox-event');
      // version 2 of the registration carries the sign-up's referral reference
      expect(entry.pii_classification).toBe(
        confidential.includes(entry.constant) ||
          (entry.constant === 'USER_REGISTERED' && entry.version === 2)
          ? 'CONFIDENTIAL'
          : 'INTERNAL',
      );
      expect(
        contracts.byType.get(`fixora.customer_identity.${entry.constant.toLowerCase()}`),
      ).toBeDefined();
    }
  });

  test('every example validates; one missing a required payload field or carrying an unknown one does not', () => {
    for (const entry of entries) {
      const examples = readJson(entry.examples ?? '') as Record<string, unknown>[];
      expect(examples.length).toBeGreaterThan(0);
      for (const example of examples) {
        expect(validateEvent(contracts, example).ok).toBe(true);
        const payload = example.payload as Record<string, unknown>;
        const [first] = Object.keys(payload);
        const missing = Object.fromEntries(
          Object.entries(payload).filter(([name]) => name !== first),
        );
        expect(validateEvent(contracts, { ...example, payload: missing }).ok).toBe(false);
        expect(
          validateEvent(contracts, { ...example, payload: { ...payload, display_name: 'x' } }).ok,
        ).toBe(false);
      }
    }
  });
});

describe('producers (AC-01 producer contract, AC-02)', () => {
  test('every event the commands produce passes the real outbox validation as a full envelope', async () => {
    expect(new Set(PRODUCED.map(([candidate]) => candidate.eventType)).size).toBe(19);
    const outbox = createOutbox({ contracts });
    for (const [candidate, actor] of PRODUCED) {
      const input = identityEvent(candidate, actor, new Date('2026-11-05T09:15:00.000Z'));
      const { tx } = createRecordingTransaction({ rowCount: 1 });
      const envelope = await runWithContext({ correlation_id: randomUUID() }, () =>
        outbox.append(tx, input),
      );
      expect(assertValidEvent(contracts, envelope).event_type).toBe(input.event_type);
      expect(envelope.market_id).toBeNull();
    }
  });

  test('facts of an unknown event type, an unknown aggregate or a missing field are refused', () => {
    const [[registered]] = PRODUCED as [[IdentityEventFacts, EventActor]];
    expect(() =>
      identityEvent({ ...registered, eventType: 'USER_DELETED' }, USER, new Date()),
    ).toThrow(TypeError);
    expect(() =>
      identityEvent({ ...registered, aggregateType: 'person' }, USER, new Date()),
    ).toThrow(TypeError);
    expect(() => identityEvent({ ...registered, facts: { user_id: U } }, USER, new Date())).toThrow(
      TypeError,
    );
  });
});

const FORBIDDEN = [
  'name',
  'display_name',
  'email',
  'phone',
  'subject',
  'provider',
  'reason',
  'address',
  'invitee_email',
];

function strings(
  schema: Record<string, unknown>,
  path: string,
  out: [string, Record<string, unknown>][],
) {
  const type = schema.type;
  const isString = type === 'string' || (Array.isArray(type) && type.includes('string'));
  if (isString) out.push([path, schema]);
  if (schema.properties !== undefined) {
    for (const [key, value] of Object.entries(
      schema.properties as Record<string, Record<string, unknown>>,
    )) {
      strings(value, `${path}.${key}`, out);
    }
  }
  if (schema.items !== undefined)
    strings(schema.items as Record<string, unknown>, `${path}[]`, out);
}

describe('identifiers only (AC-03)', () => {
  test('every string is a uuid, a date-time, a closed enum, a snake key, a consent scope or the version identifier', () => {
    const allowedPatterns = new Set([
      '^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$',
      '^[a-z][a-z0-9_]*(?::[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$',
      '^(?=[\\s\\S]*\\S)\\P{Cc}+$',
    ]);
    for (const entry of entries) {
      const found: [string, Record<string, unknown>][] = [];
      strings(schemaOf(entry.constant), entry.constant, found);
      for (const [path, schema] of found) {
        const ok =
          schema.format === 'uuid' ||
          schema.format === 'date-time' ||
          Array.isArray(schema.enum) ||
          (typeof schema.pattern === 'string' && allowedPatterns.has(schema.pattern));
        expect(ok, path).toBe(true);
        expect(
          FORBIDDEN.some((name) => path.endsWith(`.${name}`)),
          path,
        ).toBe(false);
      }
      expect(schemaOf(entry.constant).additionalProperties, entry.constant).toBe(false);
    }
  });

  test('every example, as a whole, carries no e-mail address, phone number or personal name (AC-03)', () => {
    const SHAPES = [
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
    ];
    const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
    const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
    const PHONE = /\+?\d[\d\s().-]{6,}\d/;
    const NAME = /^\p{Lu}\p{Ll}+(?:[ '-]\p{Lu}\p{Ll}+)+$/u;
    const checked: string[] = [];
    const walk = (value: unknown, path: string): void => {
      if (typeof value === 'string') {
        if (SHAPES.some((shape) => shape.test(value))) return;
        checked.push(path);
        expect(EMAIL.test(value), `${path} looks like an e-mail address`).toBe(false);
        // a scope embeds a uuid (`type:<uuid>`), whose digit runs are not a number
        const bare = value.replace(UUID_IN_TEXT, '');
        expect(PHONE.test(bare), `${path} looks like a phone number`).toBe(false);
        expect(NAME.test(value), `${path} looks like a personal name`).toBe(false);
      } else if (Array.isArray(value)) {
        value.forEach((item, index) => {
          walk(item, `${path}[${String(index)}]`);
        });
      } else if (typeof value === 'object' && value !== null) {
        for (const [key, item] of Object.entries(value)) {
          expect(FORBIDDEN.includes(key), `${path}.${key} is a personal field`).toBe(false);
          walk(item, `${path}.${key}`);
        }
      }
    };
    let examples = 0;
    for (const entry of entries) {
      if (entry.examples === undefined) throw new Error(`${entry.constant} has no examples`);
      for (const example of readJson(entry.examples) as unknown[]) {
        examples += 1;
        walk(example, entry.constant);
      }
    }
    expect(examples).toBeGreaterThanOrEqual(entries.length);
    expect(checked.length).toBeGreaterThan(0);
    // the patterns do catch what they are for
    expect(EMAIL.test('a@b.co') && PHONE.test('+1 713 555 0100') && NAME.test('Ada Lovelace')).toBe(
      true,
    );
  });

  test('the free-form version identifier appears only in the three CONFIDENTIAL events (D5)', () => {
    const withVersion = entries
      .filter((entry) => JSON.stringify(schemaOf(entry.constant)).includes('\\\\P{Cc}'))
      .map((entry) => entry.constant);
    expect(withVersion.sort()).toEqual(['CONSENT_GRANTED', 'CONSENT_WITHDRAWN', 'TERMS_ACCEPTED']);
  });
});

describe('the schema bounds equal the domain rules (D3, D4; AC-04)', () => {
  const consentSchema = schemaOf('CONSENT_GRANTED');
  test('consent_type is exactly the keys of the domain, in both events; a retired spelling is refused', () => {
    expect(consentSchema.properties.consent_type?.enum).toEqual([...CONSENT_TYPES]);
    expect(schemaOf('CONSENT_WITHDRAWN').properties.consent_type?.enum).toEqual([...CONSENT_TYPES]);
    const [example] = readJson('customer-identity/consent_granted.v1.examples.json') as Record<
      string,
      unknown
    >[];
    const payload = (example as { payload: Record<string, unknown> }).payload;
    expect(
      validateEvent(contracts, {
        ...example,
        payload: { ...payload, consent_type: 'marketing_email' },
      }).ok,
    ).toBe(false);
  });

  const accepts = (schema: Record<string, unknown>, value: string): boolean =>
    value.length <= Number(schema.maxLength) && new RegExp(String(schema.pattern), 'u').test(value);

  test('every scope, key and version the domain accepts, the schema accepts', () => {
    const scope = consentSchema.properties.scope ?? {};
    const version = consentSchema.properties.policy_or_terms_version ?? {};
    const key = schemaOf('ROLE_ASSIGNED').properties.role_key ?? {};
    expect(version.maxLength).toBe(MAX_VERSION_IDENTIFIER_LENGTH);
    for (const value of ['homeowner_account', `property:${P}`, 'a', 'x_1']) {
      expect(isConsentScope(value)).toBe(true);
      expect(accepts(scope, value)).toBe(true);
    }
    for (const value of ['2026.11', 'Privacy notice v2 (Nov)', 'ü-1', 'a'.repeat(64)]) {
      expect(isVersionIdentifier(value)).toBe(true);
      expect(accepts(version, value)).toBe(true);
    }
    for (const value of ['', '   ', 'tab\there', 'a'.repeat(65)]) {
      expect(isVersionIdentifier(value)).toBe(false);
      expect(accepts(version, value)).toBe(false);
    }
    for (const value of ['homeowner', 'platform_admin', 'a1_b2']) {
      expect(isSnakeKey(value)).toBe(true);
      expect(accepts(key, value)).toBe(true);
    }
  });
});
