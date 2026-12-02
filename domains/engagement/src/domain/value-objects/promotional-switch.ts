import type { PromotionalDeliveryMode } from '../state-machines/delivery-rules.js';

/**
 * The promotional switch-on record (FIX-ENG-007 plan D-12; OD-W9-03 option C, founder round 27).
 * Promotional notices reach real people only after counsel answers OD-W9-22 (required content, the
 * unsubscribe link, opt-out timing) and an email provider and marketing stream are picked (OD-W7-15,
 * OD-W9-23), and the founder says go. That moment is recorded HERE, by a reviewed change, never by
 * configuration: `null` until then (the `EMAIL_SWITCH_ON` pattern).
 *
 * The configuration `ENGAGEMENT_PROMOTIONAL_DELIVERY` picks the mode: `off` (the default everywhere)
 * refuses every promotional notice at the recheck; `test` is refused at start in production;
 * `live` is refused at start while this record is `null`.
 */
export interface PromotionalSwitchOn {
  /** ISO-8601 instant from which promotional notices may reach real people. */
  readonly switchedOnAt: string;
  /** Where counsel's answers and the founder's go are recorded. */
  readonly decisionRecord: string;
}

export const PROMOTIONAL_SWITCH_ON: PromotionalSwitchOn | null = null;

/**
 * The fixed footer line of a promotional email, placed before its unsubscribe link (plan section 6
 * step 3). Its wording is counsel's (OD-W9-22) and is recorded HERE with the switch-on, by the same
 * reviewed change: `null` until then, so in `LIVE` no promotional email is handed off
 * (`UNSUBSCRIBE_LINK_UNCONFIGURED`). Outside `LIVE` the interim line below is used; it says what it
 * is, and reaches only simulator addresses (FIX-ENG-006 D-13).
 */
export const UNSUBSCRIBE_FOOTER_WORDING: string | null = null;
export const INTERIM_UNSUBSCRIBE_FOOTER =
  'Interim wording, not for production (OD-W9-22). To stop marketing messages, open this link:';

/** The footer line for the mode, or `null` when none may be used. */
export function unsubscribeFooterFor(
  mode: PromotionalDeliveryMode,
  wording: string | null = UNSUBSCRIBE_FOOTER_WORDING,
): string | null {
  if (mode === 'TEST') return INTERIM_UNSUBSCRIBE_FOOTER;
  if (mode !== 'LIVE' || typeof wording !== 'string' || wording.trim() === '') return null;
  return wording;
}

/** The configuration values of `ENGAGEMENT_PROMOTIONAL_DELIVERY` and the mode each selects. */
const MODES: Readonly<Record<string, PromotionalDeliveryMode>> = Object.freeze({
  off: 'OFF',
  test: 'TEST',
  live: 'LIVE',
});

/**
 * D-12: the mode a deployable runs under, or a `TypeError` that refuses its start. Absent is `off`.
 * `test` is refused in production; `live` is refused while the switch-on record is `null` (or
 * unreadable). Any other value is refused.
 */
export function promotionalDeliveryModeFrom(
  value: string | undefined,
  context: {
    readonly production: boolean;
    readonly switchOn: PromotionalSwitchOn | null;
  },
): PromotionalDeliveryMode {
  const key = value === undefined || value === '' ? 'off' : value;
  const mode = Object.hasOwn(MODES, key) ? MODES[key] : undefined;
  if (mode === undefined) {
    throw new TypeError('ENGAGEMENT_PROMOTIONAL_DELIVERY must be off, test or live');
  }
  if (mode === 'TEST' && context.production) {
    throw new TypeError(
      'ENGAGEMENT_PROMOTIONAL_DELIVERY=test is refused in production (FIX-ENG-007 D-12)',
    );
  }
  if (mode === 'LIVE') {
    const at = context.switchOn === null ? Number.NaN : Date.parse(context.switchOn.switchedOnAt);
    if (!Number.isFinite(at)) {
      throw new TypeError(
        'ENGAGEMENT_PROMOTIONAL_DELIVERY=live is refused while PROMOTIONAL_SWITCH_ON is null (FIX-ENG-007 D-12)',
      );
    }
  }
  return mode;
}
