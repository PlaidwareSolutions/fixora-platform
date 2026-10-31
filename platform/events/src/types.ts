import type { RegistryDocument, RegistryEntry } from './registry.js';
import type { SchemaIssue } from './schema.js';

/**
 * A compiled schema as this package exposes it: the issues a value has, empty when it validates.
 * Pointers and keywords only, never the value. The evaluator behind it is an implementation detail
 * (owner decision D2), so nothing of its API is public.
 */
export type SchemaValidator = (value: unknown) => readonly SchemaIssue[];

/** A registered event: its registry entry, compiled payload schema and canonical examples. */
export interface RegisteredContract {
  readonly entry: RegistryEntry;
  readonly validatePayload: SchemaValidator;
  readonly examples: readonly unknown[];
}

/** What identifies an event type across its versions. */
export interface EventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly owner: string;
}

/**
 * One event type: its identity and the registered contracts by version. Registration is a property
 * of a version, not of the type: a type with an empty `versions` map is pending.
 */
export interface EventTypeContracts {
  readonly identity: EventIdentity;
  readonly versions: ReadonlyMap<number, RegisteredContract>;
}

/**
 * Everything `validateEvent` needs, loaded once and frozen: the registry, the compiled envelope
 * schema and, per event type, the registered contracts by version.
 */
export interface EventContracts {
  readonly registry: RegistryDocument;
  readonly validateEnvelope: SchemaValidator;
  readonly byType: ReadonlyMap<string, EventTypeContracts>;
  /** How many (type, version) contracts are registered. */
  readonly registeredCount: number;
}
