/**
 * @fixora/platform-events/testing (FIX-EVT-001).
 *
 * In-memory contracts for producer tests of later requirements, on their own entry point so they
 * are never part of the root export surface. Test-only by contract; `@fixora/eslint-config` refuses
 * the import outside test files. The same assembler and compiler as the real tree, so a fixture
 * that would not load from disk does not load here either.
 */
import { type ActorViolation, SYSTEM_ACTORS, systemActorId } from './actors.js';
import { assembleEventContracts } from './assemble.js';
import { expectedEventType } from './registry.js';
import type { EventContracts } from './types.js';

export interface FixtureEvent {
  /** `UPPER_SNAKE` constant; the type is derived as in the registry. */
  readonly constant: string;
  /** Owning domain directory, for example `customer-identity`. */
  readonly owner: string;
  readonly version?: number;
  /** The payload JSON Schema; omit to leave the event `pending`. */
  readonly payloadSchema?: object;
  /** Canonical examples; required with `payloadSchema`, at least one. */
  readonly examples?: readonly unknown[];
  /** Catalog section 24 metadata of a registered fixture (FIX-HOME-004 D9); defaults below. */
  readonly piiClassification?: string;
  readonly retentionClass?: string;
}

export interface FixtureEventContractsOptions {
  readonly events: readonly FixtureEvent[];
  /** The envelope schema; the repository's `envelope.v1.schema.json` by default. */
  readonly envelopeSchema?: object;
  /** The registry schema; the repository's `registry.schema.json` by default. */
  readonly registrySchema?: object;
}

/** A minimal copy of `contracts/events/envelope.v1.schema.json`, kept in step by the contract suite. */
export const FIXTURE_ENVELOPE_SCHEMA: object = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:fixora:events:envelope:v1:fixture',
  type: 'object',
  additionalProperties: false,
  required: [
    'event_id',
    'event_type',
    'event_version',
    'aggregate_type',
    'aggregate_id',
    'occurred_at',
    'recorded_at',
    'actor_type',
    'actor_id',
    'market_id',
    'correlation_id',
    'causation_id',
    'payload',
    'metadata',
  ],
  properties: {
    event_id: { type: 'string', format: 'uuid' },
    event_type: {
      type: 'string',
      pattern: '^fixora\\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*\\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*$',
    },
    event_version: { type: 'integer', minimum: 1 },
    aggregate_type: { type: 'string', pattern: '\\S' },
    aggregate_id: { type: 'string', format: 'uuid' },
    occurred_at: { type: 'string', format: 'date-time' },
    recorded_at: { type: 'string', format: 'date-time' },
    actor_type: { type: 'string', enum: ['user', 'system', 'anonymous'] },
    actor_id: { type: 'string', format: 'uuid' },
    market_id: { type: ['string', 'null'], format: 'uuid' },
    correlation_id: { type: 'string', format: 'uuid' },
    causation_id: { type: ['string', 'null'], format: 'uuid' },
    payload: { type: 'object' },
    metadata: {
      type: 'object',
      additionalProperties: false,
      required: ['producer', 'schema'],
      properties: {
        producer: { type: 'string', pattern: '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$' },
        schema: {
          type: 'string',
          pattern:
            '^fixora\\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*\\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*\\.v[1-9][0-9]*$',
        },
      },
    },
  },
};

/** A minimal copy of `contracts/events/registry.schema.json`, kept in step by the contract suite. */
export const FIXTURE_REGISTRY_SCHEMA: object = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:fixora:events:registry:fixture',
  type: 'object',
  additionalProperties: false,
  required: ['version', 'envelope', 'events'],
  properties: {
    version: { const: 1 },
    envelope: {
      type: 'object',
      additionalProperties: false,
      required: ['version', 'schema'],
      properties: { version: { const: 1 }, schema: { const: 'envelope.v1.schema.json' } },
    },
    events: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['constant', 'event_type', 'owner', 'version', 'classification', 'status'],
        properties: {
          constant: { type: 'string', pattern: '^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$' },
          event_type: {
            type: 'string',
            pattern: '^fixora\\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*\\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*$',
          },
          owner: { type: 'string', pattern: '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$' },
          version: { type: 'integer', minimum: 1 },
          classification: { type: 'string', enum: ['business_fact'] },
          status: { type: 'string', enum: ['pending', 'registered'] },
          payload_schema: {
            type: 'string',
            pattern: '^[a-z][a-z0-9-]*/[a-z][a-z0-9_]*\\.v[1-9][0-9]*\\.schema\\.json$',
          },
          examples: {
            type: 'string',
            pattern: '^[a-z][a-z0-9-]*/[a-z][a-z0-9_]*\\.v[1-9][0-9]*\\.examples\\.json$',
          },
          pii_classification: {
            type: 'string',
            enum: ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'],
          },
          retention_class: { type: 'string', pattern: '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$' },
        },
        if: { properties: { status: { const: 'registered' } } },
        then: { required: ['payload_schema', 'examples', 'pii_classification', 'retention_class'] },
        else: {
          not: {
            anyOf: [
              { required: ['payload_schema'] },
              { required: ['examples'] },
              { required: ['pii_classification'] },
              { required: ['retention_class'] },
            ],
          },
        },
      },
    },
  },
};

/**
 * Builds contracts from in-memory fixtures. Each event's type is derived from its owner and
 * constant exactly as the registry requires; a registered fixture names virtual files that the
 * in-memory reader serves. Throws `EventContractsError` like the file loader.
 */
export function createFixtureEventContracts(options: FixtureEventContractsOptions): EventContracts {
  const files = new Map<string, unknown>();
  files.set('envelope.v1.schema.json', options.envelopeSchema ?? FIXTURE_ENVELOPE_SCHEMA);
  const events = options.events.map((event) => {
    const version = event.version ?? 1;
    const base = {
      constant: event.constant,
      event_type: expectedEventType(event.owner, event.constant),
      owner: event.owner,
      version,
      classification: 'business_fact',
    };
    if (event.payloadSchema === undefined) return { ...base, status: 'pending' };
    const stem = `${event.owner}/${event.constant.toLowerCase()}.v${String(version)}`;
    files.set(`${stem}.schema.json`, event.payloadSchema);
    files.set(`${stem}.examples.json`, event.examples ?? []);
    return {
      ...base,
      status: 'registered',
      payload_schema: `${stem}.schema.json`,
      examples: `${stem}.examples.json`,
      // FIX-HOME-004 D9: a registered entry records its Catalog section 24 metadata; a fixture
      // takes the values of an identifier-only payload stored in the outbox unless it says otherwise
      pii_classification: event.piiClassification ?? 'INTERNAL',
      retention_class: event.retentionClass ?? 'delivered-outbox-event',
    };
  });
  return assembleEventContracts({
    registry: { version: 1, envelope: { version: 1, schema: 'envelope.v1.schema.json' }, events },
    registrySchema: options.registrySchema ?? FIXTURE_REGISTRY_SCHEMA,
    read: (path) => {
      if (!files.has(path)) throw new Error(`fixture has no file ${path}`);
      return structuredClone(files.get(path));
    },
  });
}

/**
 * One actor of the shared ADR-0012 case table (FIX-ID-001, AC-07): `violation` is what
 * `actorViolation` reports, `undefined` for a valid actor. Every value is a conspicuous fixture.
 */
export interface ActorCase {
  readonly name: string;
  readonly type: string;
  readonly id: string;
  readonly violation: ActorViolation | undefined;
}

const FIXTURE_USER_ID = '4d2c1b1a-0c9e-4a7f-8e2b-00000000a0c1';
const UNREGISTERED_ID = '4d2c1b1a-0c9e-4a7f-8e2b-00000000a0c2';
const ANONYMOUS_ID = systemActorId('anonymous');
const REGISTERED_SYSTEM = SYSTEM_ACTORS.entries.find((entry) => entry.kind !== 'anonymous');

/**
 * The R2 to R5 cases every actor boundary runs: `actorViolation` here, `recordAuditEvent` in
 * `@fixora/platform-audit` and `outbox.append` in `@fixora/platform-outbox`, so the three cannot
 * disagree. The valid `system` case joins the table once the registry holds a non-anonymous entry
 * (the first is FIX-DATA-007's `retention-expiry`); until then `actors.test.ts` covers it with an
 * injected registry.
 */
export const ACTOR_CASES: readonly ActorCase[] = Object.freeze(
  [
    { name: 'a user with an internal User id', type: 'user', id: FIXTURE_USER_ID },
    { name: 'the anonymous entry', type: 'anonymous', id: ANONYMOUS_ID },
    {
      name: 'the anonymous entry, upper case',
      type: 'anonymous',
      id: ANONYMOUS_ID.toUpperCase(),
    },
    ...(REGISTERED_SYSTEM === undefined
      ? []
      : [{ name: 'a registered system actor', type: 'system', id: REGISTERED_SYSTEM.actor_id }]),
    ...['homeowner', 'operations', 'technician', 'fixture-operator', 'User', ''].map((type) => ({
      name: `the actor type "${type}"`,
      type,
      id: FIXTURE_USER_ID,
      violation: 'ACTOR_TYPE_UNKNOWN' as const,
    })),
    {
      name: 'a user with a provider subject',
      type: 'user',
      id: 'fixture-provider-subject',
      violation: 'ACTOR_ID_INVALID' as const,
    },
    {
      name: 'a system actor outside the registry',
      type: 'system',
      id: UNREGISTERED_ID,
      violation: 'ACTOR_SYSTEM_UNREGISTERED' as const,
    },
    {
      name: 'a system actor with the anonymous id',
      type: 'system',
      id: ANONYMOUS_ID,
      violation: 'ACTOR_SYSTEM_ANONYMOUS' as const,
    },
    {
      name: 'anonymous with another id',
      type: 'anonymous',
      id: FIXTURE_USER_ID,
      violation: 'ACTOR_ANONYMOUS_MISMATCH' as const,
    },
    {
      name: 'a user with a registry id',
      type: 'user',
      id: ANONYMOUS_ID,
      violation: 'ACTOR_USER_REGISTERED' as const,
    },
    {
      name: 'a user with a registry id, upper case',
      type: 'user',
      id: ANONYMOUS_ID.toUpperCase(),
      violation: 'ACTOR_USER_REGISTERED' as const,
    },
  ].map((actorCase): ActorCase => Object.freeze({ violation: undefined, ...actorCase })),
);
