import {
  PROMOTIONAL_SWITCH_ON,
  type PromotionalDeliveryMode,
  type PromotionalSwitchOn,
  promotionalDeliveryModeFrom,
} from '@fixora/domain-engagement/application';
import {
  type AppEnvironment,
  ConfigError,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

const OWNER = 'FIX-ENG-007';
const SECTION = 'engagement_promotional';

/**
 * The `engagement_promotional` configuration category (FIX-ENG-007 plan D-12; OD-W9-03 option C):
 * the mode under which this worker rechecks a promotional notice. `off` (the default everywhere,
 * absent from every manifest) refuses every promotional notice at the recheck, so Growth reads
 * `REFUSED`; `test` runs the full recheck and is refused at start in production; `live` is refused at
 * start while `PROMOTIONAL_SWITCH_ON` is `null` (a reviewed change, never a copied variable). It is a
 * switch of this deployment, not a business value: whom a campaign may contact is consent, the
 * preference and the promotional policy, rechecked at delivery.
 */
export const engagementPromotionalSection = defineSection('engagement_promotional', {
  ENGAGEMENT_PROMOTIONAL_DELIVERY: field
    .enum(['off', 'test', 'live'] as const, {
      description:
        'How the worker rechecks promotional notices: off (the default: every one is refused), test (refused in production) or live (refused until the switch-on is recorded)',
      owner: OWNER,
    })
    .withDefault('off'),
});

export type EngagementPromotionalConfig = SectionValues<typeof engagementPromotionalSection.fields>;

/** The mode, or a `ConfigError` before anything opens (D-12). */
export function engagementPromotionalModeFrom(
  config: EngagementPromotionalConfig,
  environment: AppEnvironment,
  switchOn: PromotionalSwitchOn | null = PROMOTIONAL_SWITCH_ON,
): PromotionalDeliveryMode {
  try {
    return promotionalDeliveryModeFrom(config.ENGAGEMENT_PROMOTIONAL_DELIVERY, {
      production: environment === 'production',
      switchOn,
    });
  } catch (error) {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: SECTION,
        key: 'ENGAGEMENT_PROMOTIONAL_DELIVERY',
        message: error instanceof Error ? error.message : 'refused',
        owner: OWNER,
      },
    ]);
  }
}
