import {
  type AppEnvironment,
  ConfigError,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

const OWNER = 'FIX-PROD-005';
const SECTION = 'account_erasure';

/**
 * The `account_erasure` configuration category (FIX-PROD-005; `docs/runbooks/account-erasure.md`,
 * "Switching it on", step 2): whether this worker composes Trust & Risk's half of an account
 * erasure, that is the consumer that decides on `ACCOUNT_ERASURE_REQUESTED` and the sweep that
 * clears, vetoes or re-opens. Off unless set to `true`: neither is composed.
 *
 * **It switches on no erasure.** On, it still needs an ACTIVE veto-window version to decide
 * anything, a request is due only once the deletion delay has a value, and no erasure pass is
 * scheduled by this build (they wait for OD-ENG-004-02 and go in together).
 *
 * **Production refuses `true`** at start-up while the passes are not scheduled: an answer "cleared"
 * that nothing acts on would leave a growing time in which a new hold can no longer stop the
 * erasure. The change that schedules the passes lifts the refusal.
 */
export const accountErasureSection = defineSection('account_erasure', {
  ACCOUNT_ERASURE_DECISIONS_ENABLED: field
    .boolean({
      description:
        'Whether the worker decides on account erasure requests, hold check and veto window (true), or composes neither the consumer nor the sweep (false, the default); it erases nothing; refused as true in production',
      owner: OWNER,
    })
    .withDefault(false),
});

export type AccountErasureConfig = SectionValues<typeof accountErasureSection.fields>;

/** Whether the decisions are composed; `true` in production is refused before anything opens. */
export function accountErasureDecisionsFrom(
  config: AccountErasureConfig,
  environment: AppEnvironment,
): boolean {
  const enabled = config.ACCOUNT_ERASURE_DECISIONS_ENABLED;
  if (enabled && environment === 'production') {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: SECTION,
        key: 'ACCOUNT_ERASURE_DECISIONS_ENABLED',
        message:
          'account erasure decisions are not switched on in production while no erasure pass is scheduled (FIX-PROD-005, OD-ENG-004-02); leave it unset or false',
        owner: OWNER,
      },
    ]);
  }
  return enabled;
}
