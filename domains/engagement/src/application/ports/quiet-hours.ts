import type { QuietHoursConfiguration } from '../../domain/state-machines/delivery-rules.js';
import type { DeliveryChannel } from '../../domain/value-objects/vocabulary.js';

/**
 * The quiet-hours configuration input (FIX-ENG-002 plan D-8; FIX-ENG-003 D-9 hand-off; OD-W7-10).
 * Read at decision time and passed to the recheck. No shape is decided (whose time zone, which
 * window, which channels are OD-W7-10's), so the only answer is `null`, which refuses every external
 * send; `IN_APP` is never held. The requirement that decides OD-W7-10 implements this port over a
 * governed configuration (ADR-0010) and widens `QuietHoursConfiguration`.
 */
export interface QuietHoursConfigurationPort {
  current(channel: DeliveryChannel): Promise<QuietHoursConfiguration | null>;
}

/** The only implementation while OD-W7-10 is open: no configuration exists. */
export const NO_QUIET_HOURS_CONFIGURATION: QuietHoursConfigurationPort = Object.freeze({
  current: () => Promise.resolve(null),
});
