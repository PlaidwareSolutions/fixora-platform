import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { MARKET_ID } from './fixtures.test-support.js';
import {
  PERSONAL_DATA_TOKENS,
  POLICY_CONTEXT_VIOLATIONS,
  type PolicyContextViolation,
  checkPolicyContext,
  isPersonalDataName,
  isPolicyContextSchema,
  policyContextSchemaFaults,
  readPolicyContextSchema,
} from './policy-context-schema.js';

/*
 * FIX-RISK-002 D14 (ADR-0010 PE-25; AC-16 unit part): the closed policy-context schema subset and
 * the context check. The contract test over `contracts/schemas/policy-context/` reuses
 * `policyContextSchemaFaults`.
 */

/** A schema with one property of every allowed kind. */
const EVERY_KIND = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://fixora.example/schemas/policy-context/fixture.every-kind.schema.json',
  title: 'fixture.every-kind',
  description: 'One property of every allowed kind.',
  type: 'object',
  additionalProperties: false,
  required: ['propertyId', 'tier', 'jobCount', 'verified', 'requestedOn'],
  properties: {
    propertyId: { type: 'string', format: 'uuid', description: 'an identifier' },
    tier: { type: 'string', enum: ['standard', 'priority'] },
    channel: { type: 'string', const: 'web' },
    jobCount: { type: 'integer', minimum: 0, maximum: 1000 },
    ratio: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 },
    verified: { type: 'boolean' },
    requestedOn: { type: 'string', format: 'date' },
    requestedAt: { type: 'string', format: 'date-time' },
    tradeCodes: {
      type: 'array',
      items: { type: 'string', enum: ['plumbing', 'roofing'] },
      minItems: 1,
      maxItems: 3,
      uniqueItems: true,
    },
    history: {
      type: 'object',
      additionalProperties: false,
      required: ['openClaims'],
      properties: { openClaims: { type: 'integer', minimum: 0 } },
    },
  },
} as const;

const VALID_CONTEXT = {
  propertyId: MARKET_ID,
  tier: 'standard',
  channel: 'web',
  jobCount: 3,
  ratio: 0.5,
  verified: true,
  requestedOn: '2026-11-02',
  requestedAt: '2026-11-02T10:15:00.123Z',
  tradeCodes: ['plumbing'],
  history: { openClaims: 0 },
};

function withProperty(name: string, schema: unknown) {
  return {
    type: 'object',
    additionalProperties: false,
    required: [],
    properties: { [name]: schema },
  };
}

describe('D14: the allowed policy-context schema shape', () => {
  test('identifiers, enumerations, numbers, booleans, dates, lists and nested objects pass', () => {
    expect(policyContextSchemaFaults(EVERY_KIND)).toEqual([]);
    const schema = readPolicyContextSchema(EVERY_KIND);
    expect(isPolicyContextSchema(schema)).toBe(true);
    expect(schema.json).toEqual(EVERY_KIND);
    expect(Object.isFrozen(schema.json)).toBe(true);
    expect(isPolicyContextSchema({ json: EVERY_KIND })).toBe(false);
  });

  test('the personal-data tokens are exactly PE-25 list', () => {
    expect(PERSONAL_DATA_TOKENS).toEqual(['name', 'email', 'phone', 'address']);
  });

  test.each([
    ['email', true],
    ['firstName', true],
    ['homeAddress', true],
    ['phoneNumber', true],
    ['contact_email', true],
    ['EMAIL', true],
    ['billing-address', true],
    ['displayNAME', true],
    ['username', false],
    ['addressCount', true],
    ['phoneticCode', false],
    ['propertyId', false],
  ])('%s holds a personal-data token: %s', (name, expected) => {
    expect(isPersonalDataName(name)).toBe(expected);
  });

  test.each([
    ['a free-text string', withProperty('note', { type: 'string' }), 'free text is refused'],
    [
      'a string with a length bound',
      withProperty('code', { type: 'string', maxLength: 8 }),
      'free text is refused',
    ],
    [
      'a string pattern',
      withProperty('code', { type: 'string', pattern: '^[A-Z]+$', format: 'uuid' }),
      'keyword "pattern"',
    ],
    [
      'an email property',
      withProperty('email', { type: 'string', format: 'uuid' }),
      'personal-data token',
    ],
    ['a firstName property', withProperty('firstName', { type: 'boolean' }), 'personal-data token'],
    [
      'a homeAddress property',
      withProperty('homeAddress', { type: 'string', enum: ['a'] }),
      'personal-data token',
    ],
    [
      'a phoneNumber property',
      withProperty('phoneNumber', { type: 'integer' }),
      'personal-data token',
    ],
    [
      'an email format',
      withProperty('contact', { type: 'string', format: 'email' }),
      'format must be uuid, date or date-time',
    ],
    ['a null type', withProperty('flag', { type: 'null' }), 'type must be one of'],
    ['a oneOf', withProperty('flag', { oneOf: [{ type: 'boolean' }] }), 'type must be one of'],
    [
      'a keyword on a boolean',
      withProperty('flag', { type: 'boolean', default: true }),
      'keyword "default"',
    ],
    ['an empty enum', withProperty('tier', { type: 'string', enum: [] }), 'enumeration must list'],
    [
      'a numeric enum',
      withProperty('tier', { type: 'string', enum: [1, 2] }),
      'enumeration must list',
    ],
    [
      'enum and const together',
      withProperty('tier', { type: 'string', enum: ['a'], const: 'a' }),
      'not both',
    ],
    [
      'a non-finite bound',
      withProperty('count', { type: 'number', minimum: 'zero' }),
      'minimum must be a finite number',
    ],
    [
      'a list of lists',
      withProperty('grid', { type: 'array', items: { type: 'array', items: { type: 'boolean' } } }),
      'items may not be a list',
    ],
    [
      'a list of free text',
      withProperty('notes', { type: 'array', items: { type: 'string' } }),
      'free text is refused',
    ],
    [
      'a negative maxItems',
      withProperty('codes', { type: 'array', items: { type: 'boolean' }, maxItems: -1 }),
      'maxItems must be a non-negative integer',
    ],
    [
      'a nested object open to more properties',
      withProperty('history', { type: 'object', properties: {}, required: [] }),
      'additionalProperties: false',
    ],
    [
      'a nested personal-data property',
      withProperty('history', {
        type: 'object',
        additionalProperties: false,
        required: [],
        properties: { ownerName: { type: 'boolean' } },
      }),
      'personal-data token',
    ],
    [
      'a root that is not an object schema',
      { type: 'array', items: { type: 'boolean' } },
      'must be an object schema',
    ],
    [
      'a root open to more properties',
      { type: 'object', properties: {}, required: [] },
      'additionalProperties: false',
    ],
    [
      'a root without required',
      { type: 'object', additionalProperties: false, properties: {} },
      'required list',
    ],
    [
      'a required name with no property',
      { type: 'object', additionalProperties: false, properties: {}, required: ['ghost'] },
      'which is no property',
    ],
    [
      'a root keyword outside the subset',
      { type: 'object', additionalProperties: false, properties: {}, required: [], $defs: {} },
      'keyword "$defs"',
    ],
    ['$id below the root', withProperty('flag', { type: 'boolean', $id: 'x' }), 'keyword "$id"'],
    [
      'a property name outside the grammar',
      withProperty('9lives', { type: 'boolean' }),
      'property name must be',
    ],
  ])('refuses %s', (_name, schema, rule) => {
    const faults = policyContextSchemaFaults(schema);
    expect(faults.join('\n')).toContain(rule);
    expect(() => readPolicyContextSchema(schema)).toThrow(TypeError);
    expect(() => readPolicyContextSchema(schema)).toThrow(rule);
  });

  test('faults name the JSON pointer of the property', () => {
    expect(policyContextSchemaFaults(withProperty('email', { type: 'boolean' }))).toEqual([
      '/properties/email: a property name may not hold a personal-data token (ADR-0010 PE-25)',
    ]);
  });

  test('a schema nested too deep is refused', () => {
    let schema: Record<string, unknown> = withProperty('leaf', { type: 'boolean' });
    for (let depth = 0; depth < 8; depth += 1) schema = withProperty('inner', schema);
    expect(policyContextSchemaFaults(schema).join('\n')).toContain('nests deeper than 6 objects');
  });
});

describe('D14: checkPolicyContext', () => {
  const schema = readPolicyContextSchema(EVERY_KIND);

  test('a matching context passes, optional properties may be absent', () => {
    expect(() => {
      checkPolicyContext(schema, VALID_CONTEXT);
    }).not.toThrow();
    const required = {
      propertyId: VALID_CONTEXT.propertyId,
      tier: VALID_CONTEXT.tier,
      jobCount: VALID_CONTEXT.jobCount,
      verified: VALID_CONTEXT.verified,
      requestedOn: VALID_CONTEXT.requestedOn,
    };
    expect(() => {
      checkPolicyContext(schema, required);
    }).not.toThrow();
  });

  test('the violation set is closed and fixed', () => {
    expect(POLICY_CONTEXT_VIOLATIONS).toEqual([
      'not-object',
      'unknown-property',
      'missing-property',
      'wrong-type',
      'not-in-enum',
      'malformed-identifier',
      'malformed-date',
      'out-of-bounds',
    ]);
  });

  const cases: readonly (readonly [string, unknown, PolicyContextViolation])[] = [
    ['not an object', 'context', 'not-object'],
    ['a list', [VALID_CONTEXT], 'not-object'],
    ['null', null, 'not-object'],
    ['an unknown property', { ...VALID_CONTEXT, homeownerEmail: 'someone' }, 'unknown-property'],
    ['a missing required property', { ...VALID_CONTEXT, tier: undefined }, 'missing-property'],
    ['a text identifier', { ...VALID_CONTEXT, propertyId: 'not-a-uuid' }, 'malformed-identifier'],
    ['a numeric identifier', { ...VALID_CONTEXT, propertyId: 7 }, 'wrong-type'],
    ['a value outside the enum', { ...VALID_CONTEXT, tier: 'gold' }, 'not-in-enum'],
    ['a value other than the const', { ...VALID_CONTEXT, channel: 'phone' }, 'not-in-enum'],
    ['a fractional integer', { ...VALID_CONTEXT, jobCount: 1.5 }, 'wrong-type'],
    ['a number as text', { ...VALID_CONTEXT, jobCount: '3' }, 'wrong-type'],
    ['a number above its maximum', { ...VALID_CONTEXT, jobCount: 1001 }, 'out-of-bounds'],
    ['a number below its minimum', { ...VALID_CONTEXT, jobCount: -1 }, 'out-of-bounds'],
    ['a number at its exclusive bound', { ...VALID_CONTEXT, ratio: 1 }, 'out-of-bounds'],
    ['a boolean as text', { ...VALID_CONTEXT, verified: 'true' }, 'wrong-type'],
    ['an impossible date', { ...VALID_CONTEXT, requestedOn: '2026-02-30' }, 'malformed-date'],
    [
      'a date with a time',
      { ...VALID_CONTEXT, requestedOn: '2026-11-02T00:00:00Z' },
      'malformed-date',
    ],
    [
      'a date-time without a zone',
      { ...VALID_CONTEXT, requestedAt: '2026-11-02T10:15:00' },
      'malformed-date',
    ],
    [
      'a date-time at hour 24',
      { ...VALID_CONTEXT, requestedAt: '2026-11-02T24:00:00Z' },
      'malformed-date',
    ],
    [
      'a list item outside the enum',
      { ...VALID_CONTEXT, tradeCodes: ['electrical'] },
      'not-in-enum',
    ],
    ['an empty list below minItems', { ...VALID_CONTEXT, tradeCodes: [] }, 'out-of-bounds'],
    [
      'a list with a repeated item',
      { ...VALID_CONTEXT, tradeCodes: ['plumbing', 'plumbing'] },
      'out-of-bounds',
    ],
    ['a list given as text', { ...VALID_CONTEXT, tradeCodes: 'plumbing' }, 'wrong-type'],
    ['a nested object given as a list', { ...VALID_CONTEXT, history: [] }, 'wrong-type'],
    [
      'a nested unknown property',
      { ...VALID_CONTEXT, history: { openClaims: 0, notes: 'x' } },
      'unknown-property',
    ],
    ['a nested missing property', { ...VALID_CONTEXT, history: {} }, 'missing-property'],
  ];

  test.each(cases)(
    '%s: POLICY_CONTEXT_INVALID with the closed violation only',
    (_name, context, expected) => {
      let thrown: unknown;
      try {
        checkPolicyContext(schema, context);
      } catch (error) {
        thrown = error;
      }
      expect(isAppError(thrown)).toBe(true);
      if (!isAppError(thrown)) return;
      expect(thrown.code).toBe('POLICY_CONTEXT_INVALID');
      expect(thrown.status).toBe(422);
      expect(thrown.details).toEqual({ violation: expected });
      expect(JSON.stringify(thrown)).not.toMatch(
        /someone|gold|not-a-uuid|electrical|homeownerEmail|propertyId/,
      );
    },
  );

  test('an unknown property is reported before a malformed one, in a fixed order', () => {
    expect(() => {
      checkPolicyContext(schema, { ...VALID_CONTEXT, propertyId: 'x', extra: 1 });
    }).toThrow(expect.objectContaining({ details: { violation: 'unknown-property' } }) as Error);
  });

  test("presence is the context's own property, never one inherited from Object.prototype", () => {
    // Review finding: `name in value` followed the prototype chain, so an optional property named
    // after an Object.prototype member counted as present and a required one never went missing.
    const inherited = readPolicyContextSchema({
      ...EVERY_KIND,
      required: ['propertyId', 'toString'],
      properties: {
        propertyId: { type: 'string', format: 'uuid' },
        constructor: { type: 'boolean' },
        toString: { type: 'string', enum: ['x'] },
        hasOwnProperty: { type: 'integer' },
      },
    });
    const context = JSON.parse(`{"propertyId":"${MARKET_ID}","toString":"x"}`) as unknown;
    expect(() => {
      checkPolicyContext(inherited, context);
    }).not.toThrow();
    expect(() => {
      checkPolicyContext(inherited, JSON.parse(`{"propertyId":"${MARKET_ID}"}`) as unknown);
    }).toThrow(expect.objectContaining({ details: { violation: 'missing-property' } }) as Error);
    expect(() => {
      checkPolicyContext(
        inherited,
        JSON.parse(`{"propertyId":"${MARKET_ID}","toString":"x","constructor":1}`) as unknown,
      );
    }).toThrow(expect.objectContaining({ details: { violation: 'wrong-type' } }) as Error);
  });

  test('a schema not read by readPolicyContextSchema is a TypeError', () => {
    expect(() => {
      checkPolicyContext({ json: EVERY_KIND }, VALID_CONTEXT);
    }).toThrow(TypeError);
  });
});
