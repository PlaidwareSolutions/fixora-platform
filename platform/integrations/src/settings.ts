/**
 * The named engineering settings of FIX-ECO-006 (plan D-11, D-12; OD-W10-09 A). They are limits of a
 * system-to-system delivery, set by the plan and recorded under their own names; they are not a
 * governed policy and not a founder value (a delivery to a partner is not a contact with a person;
 * precedent: the FIX-ENG-004 in-app delivery settings).
 */
export interface OutboundDeliverySettings {
  /** One deadline for connect, send and answer of one attempt. */
  readonly timeoutMs: number;
  /** Attempts of one delivery, the first included. */
  readonly maxAttempts: number;
  /** The wait before attempt n + 1 is `backoffMs[n - 1]`; one entry per retry. */
  readonly backoffMs: readonly number[];
  /** The largest body Fixora signs and sends. */
  readonly maxRequestBytes: number;
  /** The most of a partner's answer the transport reads before it stops. */
  readonly maxResponseBytes: number;
}

export const OUTBOUND_DELIVERY_SETTINGS: OutboundDeliverySettings = Object.freeze({
  timeoutMs: 10_000,
  maxAttempts: 6,
  backoffMs: Object.freeze([60_000, 300_000, 1_800_000, 7_200_000, 21_600_000]),
  maxRequestBytes: 262_144,
  maxResponseBytes: 65_536,
});

/** How far a signed delivery's timestamp may be from the receiver's clock, either way. */
export const INBOUND_TIMESTAMP_TOLERANCE_SECONDS = 300;

/**
 * How long the older of two secrets of one purpose stays valid after the newer one became active
 * (D-11). Longer than the outbound retry horizon, so a delivery signed before a rotation and retried
 * still verifies at a receiver that holds only the old secret.
 */
export const INTEGRATION_SECRET_ROTATION_OVERLAP_MS = 7 * 24 * 60 * 60 * 1000;

/** The shortest secret accepted, in bytes. */
export const MIN_SECRET_BYTES = 32;

/** The total time over which one delivery may be retried: the sum of the backoff schedule. */
export function retryHorizonMs(settings: OutboundDeliverySettings): number {
  return settings.backoffMs.reduce((sum, wait) => sum + wait, 0);
}

/** Refuses settings that are not whole, positive and consistent (a programming error). */
export function assertDeliverySettings(settings: OutboundDeliverySettings): void {
  const whole = (n: unknown): boolean => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
  const raw: unknown = settings;
  if (
    typeof raw !== 'object' ||
    raw === null ||
    !whole(settings.timeoutMs) ||
    !whole(settings.maxAttempts) ||
    !whole(settings.maxRequestBytes) ||
    !whole(settings.maxResponseBytes) ||
    !Array.isArray(settings.backoffMs) ||
    settings.backoffMs.length !== settings.maxAttempts - 1 ||
    !settings.backoffMs.every(whole)
  ) {
    throw new TypeError(
      'outbound delivery settings must be positive whole numbers with one backoff entry per retry',
    );
  }
}
