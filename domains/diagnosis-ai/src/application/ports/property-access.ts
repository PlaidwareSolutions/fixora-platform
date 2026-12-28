import { isUuid } from '../../domain/value-objects/checks.js';

/**
 * The property-access port (ADR-0011 S2, S6, P1): what the commands of a review need to decide whether
 * a reviewer is independent of the case, in Diagnosis & AI's own vocabulary. The properties a user may
 * access now, as an owner or member of the household that holds them; the fact Service Execution reads
 * for the same rule (OD-SVC-003-04). The composition root implements it over Customer & Identity's
 * `GetPropertyAccess` on the decision pool (`apps/api/src/composition/diagnosis.ts`) and the manifest
 * declares it under `ports`. Read at decision time, never cached. A rejection, of any kind, means
 * "unknown": the command refuses and writes nothing.
 */
export interface PropertyAccessPort {
  propertyIdsOfUser(userId: string): Promise<readonly string[]>;
}

export function isPropertyAccessPort(value: unknown): value is PropertyAccessPort {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { propertyIdsOfUser?: unknown }).propertyIdsOfUser === 'function'
  );
}

/** The consumer's fake. */
export interface StaticPropertyAccess extends PropertyAccessPort {
  /** The user may access this property from now on. */
  give(userId: string, propertyId: string): void;
  /** Every later read rejects with `error`, or answers again when `undefined`. */
  fail(error: Error | undefined): void;
}

export function createStaticPropertyAccess(): StaticPropertyAccess {
  const held = new Map<string, string[]>();
  let failure: Error | undefined;
  return {
    propertyIdsOfUser(userId: string): Promise<readonly string[]> {
      if (failure !== undefined) return Promise.reject(failure);
      if (!isUuid(userId)) {
        return Promise.reject(new TypeError('propertyIdsOfUser: userId must be a uuid'));
      }
      return Promise.resolve([...(held.get(userId) ?? [])]);
    },
    give(userId, propertyId) {
      held.set(userId, [...(held.get(userId) ?? []), propertyId]);
    },
    fail(error) {
      failure = error;
    },
  };
}
