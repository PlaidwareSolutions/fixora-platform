import { isUuid } from './checks.js';

/**
 * The delivery failure drill (FIX-VS-010 plan section 12): the setting that lets one named person's
 * notice be made to fail on purpose. It is for made-up customers of a test environment only.
 *
 * The environments are a list of what is allowed, so Production and any environment added later are
 * refused. Two places ask it, and either is enough alone: `deliveryDrillFrom` refuses the start of a
 * deployable that holds the setting elsewhere, and the command asks again on every call, whatever
 * its composition handed it.
 */
export interface DeliveryDrillSettings {
  readonly environment: string;
  /** The one made-up customer whose notice may be made to fail. */
  readonly recipientUserId: string;
}

const DRILL_ENVIRONMENTS: readonly string[] = Object.freeze(['development', 'staging']);

export function deliveryDrillAllowedIn(environment: unknown): boolean {
  return typeof environment === 'string' && DRILL_ENVIRONMENTS.includes(environment);
}

/**
 * The drill of a deployable from `ENGAGEMENT_DELIVERY_DRILL_RECIPIENT`: `undefined` (off) while the
 * value is absent or empty. Any other value must be one lower-case uuid, in a test environment; a
 * refusal names the key, never the value.
 */
export function deliveryDrillFrom(
  value: string | undefined,
  environment: string,
): DeliveryDrillSettings | undefined {
  if (value === undefined || value === '') return undefined;
  if (!deliveryDrillAllowedIn(environment)) {
    throw new TypeError(
      'ENGAGEMENT_DELIVERY_DRILL_RECIPIENT must be empty in this environment: the drill exists for Development and Staging only (FIX-VS-010)',
    );
  }
  if (!isUuid(value)) {
    throw new TypeError('ENGAGEMENT_DELIVERY_DRILL_RECIPIENT must be one user id (a uuid)');
  }
  return Object.freeze({ environment, recipientUserId: value });
}
