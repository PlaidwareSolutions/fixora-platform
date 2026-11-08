import { type SectionValues, defineSection, field } from '@fixora/platform-config';

const OWNER = 'FIX-SUP-004';

/**
 * The `supply_expiry` configuration category (FIX-SUP-004 D-6): the one governed setting of the Supply
 * expiration scans, how long before `expires_at` a verified credential moves to `EXPIRING`. It is
 * optional with **no default and no value in code**: the founder decided the window on 2026-11-08 (OD-SUP-004-01:
 * 30 days) and the value is set per environment after merge, never in code; unset means the scans mark nothing early (a credential past its expiry still
 * moves through `EXPIRING` to `EXPIRED`). The scans' cadence is an engineering constant below, not a
 * variable, so this requirement changes no deployment.
 */
export const supplyExpirySection = defineSection('supply_expiry', {
  SUPPLY_EXPIRY_WARNING_WINDOW_DAYS: field
    .integer({
      min: 1,
      max: 3650,
      description:
        'How many days before expiry a verified credential moves to EXPIRING (OD-SUP-004-01); optional, no default; unset marks nothing early',
      owner: OWNER,
    })
    .optional(),
});

export type SupplyExpiryConfig = SectionValues<typeof supplyExpirySection.fields>;

const DAY_MS = 86_400_000;

/**
 * The cadence of the Supply jobs: engineering constants, as the redispatch sweep's (no worker
 * variable, no deployment change). The scans run hourly with a ten-minute bound; the recalculation
 * answers its requests every five minutes with a four-minute bound.
 */
export const SUPPLY_JOB_SETTINGS = Object.freeze({
  expiration: Object.freeze({ intervalMs: 3_600_000, runBoundMs: 600_000 }),
  recalculation: Object.freeze({ intervalMs: 300_000, runBoundMs: 240_000 }),
});

/** The warning window in milliseconds, or `null` while the founder's value is unset. */
export function supplyWarningWindowMsFrom(config: SupplyExpiryConfig): number | null {
  const days = config.SUPPLY_EXPIRY_WARNING_WINDOW_DAYS;
  return days === undefined ? null : days * DAY_MS;
}
