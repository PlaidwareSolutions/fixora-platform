import type { ApiFailure } from '@fixora/api-client';

/**
 * A refusal of a reschedule or a cancel, by stable code and never by message (FIX-HO-009 D6). Each
 * kind says only what its code proves; nothing was changed. The wording is the view's.
 */
export type ActionRefusalKind = 'limit' | 'time' | 'state' | 'unavailable' | 'other';

const BY_CODE: Readonly<Record<string, ActionRefusalKind>> = Object.freeze({
  FULFILLMENT_RESCHEDULE_LIMIT: 'limit',
  FULFILLMENT_APPOINTMENT_OVERLAP: 'time',
  FULFILLMENT_APPOINTMENT_WINDOW_INVALID: 'time',
  FULFILLMENT_INVALID_STATE_TRANSITION: 'state',
  FULFILLMENT_PRECONDITION_NOT_MET: 'state',
  FULFILLMENT_BOOKING_POLICY_UNAVAILABLE: 'unavailable',
  FULFILLMENT_POLICY_UNAVAILABLE: 'unavailable',
});

/** The action-specific refusal for a failure, or `undefined` when the shared states apply. */
export function actionRefusalOf(failure: ApiFailure): ActionRefusalKind | undefined {
  if (failure.kind !== 'api') return undefined;
  return Object.hasOwn(BY_CODE, failure.code) ? BY_CODE[failure.code] : undefined;
}
