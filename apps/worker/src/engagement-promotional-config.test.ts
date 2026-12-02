import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  engagementPromotionalModeFrom,
  engagementPromotionalSection,
} from './engagement-promotional-config.js';

const BASE = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
};
const load = (source: Record<string, string>) =>
  loadServerConfig({ source: { ...BASE, ...source }, sections: [engagementPromotionalSection] })
    .config.engagement_promotional;

const SWITCHED_ON = { switchedOnAt: '2027-01-01T00:00:00.000Z', decisionRecord: 'test' };

describe('FIX-ENG-007 D-12: ENGAGEMENT_PROMOTIONAL_DELIVERY', () => {
  test('absent is off in every environment', () => {
    for (const env of ['development', 'staging', 'production'] as const) {
      expect(engagementPromotionalModeFrom(load({}), env)).toBe('OFF');
    }
  });

  test('test runs outside production and is refused in production', () => {
    expect(
      engagementPromotionalModeFrom(load({ ENGAGEMENT_PROMOTIONAL_DELIVERY: 'test' }), 'staging'),
    ).toBe('TEST');
    expect(() =>
      engagementPromotionalModeFrom(
        load({ ENGAGEMENT_PROMOTIONAL_DELIVERY: 'test' }),
        'production',
      ),
    ).toThrow(ConfigError);
  });

  test('live is refused while the switch-on record is null (main), accepted once recorded', () => {
    const live = load({ ENGAGEMENT_PROMOTIONAL_DELIVERY: 'live' });
    expect(() => engagementPromotionalModeFrom(live, 'staging')).toThrow(ConfigError);
    expect(() => engagementPromotionalModeFrom(live, 'production')).toThrow(ConfigError);
    expect(engagementPromotionalModeFrom(live, 'production', SWITCHED_ON)).toBe('LIVE');
  });

  test('any other value is refused at load', () => {
    expect(() => load({ ENGAGEMENT_PROMOTIONAL_DELIVERY: 'on' })).toThrow();
  });
});
