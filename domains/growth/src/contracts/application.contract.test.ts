import { describe, expect, test } from 'vitest';

import * as application from './application.js';

/**
 * FIX-GROW-002 composition-root entry (`./application`, importable only from `apps/`): the runtime
 * exports, the four permissions (OD-W9-06: `platform_admin` only, migration 0118) and the refusal
 * of an incomplete port set before anything is composed (plan D-10).
 */
describe('FIX-GROW-002 application entry', () => {
  test('the runtime exports', () => {
    expect(Object.keys(application).sort()).toEqual([
      'CAMPAIGN_APPROVE',
      'CAMPAIGN_DRAFT',
      'CAMPAIGN_READ',
      'CAMPAIGN_RUN',
      'FREQUENCY_POLICY_NAME',
      'GROWTH_APPLICATION_ERRORS',
      'GROWTH_ERRORS',
      'GROWTH_PERMISSIONS',
      'GROWTH_RULE_ERRORS',
      'composeGrowthApplication',
    ]);
  });

  test('the permissions are the four campaign keys, owned by growth, on no resource', () => {
    expect(application.GROWTH_PERMISSIONS.map((p) => p.permission.key)).toEqual([
      'campaign.read',
      'campaign.draft',
      'campaign.approve',
      'campaign.run',
    ]);
    for (const p of application.GROWTH_PERMISSIONS) {
      expect(p.resourceType).toBeNull();
      expect(p.permission.owner).toBe('growth');
    }
  });

  test('every application error code is distinct from the domain and rule codes', () => {
    const codes = [
      ...application.GROWTH_APPLICATION_ERRORS,
      ...application.GROWTH_ERRORS,
      ...application.GROWTH_RULE_ERRORS,
    ].map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  test('an incomplete port set is refused at composition', () => {
    const logger = { child: () => logger } as never;
    expect(() =>
      application.composeGrowthApplication({
        database: {} as never,
        logger,
        ports: { contact: { readMarketingContact: () => Promise.resolve() } } as never,
      }),
    ).toThrow(/ports must hold contact, region, frequency and staffGrants/);
  });
});
