import { describe, expect, test } from 'vitest';

import * as application from './application.js';

/**
 * FIX-GROW-002 composition-root entry (`./application`, importable only from `apps/`): the runtime
 * exports, the four permissions (OD-W9-06: `platform_admin` only, migration 0127) and the refusal
 * of an incomplete port set before anything is composed (plan D-10).
 */
describe('FIX-GROW-002 application entry', () => {
  test('the runtime exports', () => {
    expect(Object.keys(application).sort()).toEqual([
      // FIX-GROW-004: the consumers, jobs, erasure pass, key expiry and the moved port adapters (D-13)
      'ACCOUNT_SOURCE_DOMAIN',
      'CAMPAIGN_APPROVE',
      'CAMPAIGN_DRAFT',
      'CAMPAIGN_READ',
      'CAMPAIGN_RUN',
      'CONTACT_CONSUMERS',
      'DEFAULT_GROWTH_JOB_SETTINGS',
      'ERASURE_CONSUMERS',
      'ERASURE_HARD_DELETE_ACTOR',
      'EVALUATE_AUDIENCE_JOB',
      'EVALUATE_AUDIENCE_JOB_NAME',
      'FACT_CONSUMERS',
      'FREQUENCY_POLICY_NAME',
      'GROWTH_AGGREGATE_OPERATION_CLASS_ID',
      'GROWTH_AGGREGATE_OPERATION_RETENTION',
      'GROWTH_APPLICATION_ERRORS',
      'GROWTH_ERRORS',
      'GROWTH_EVENT_ERRORS',
      'GROWTH_PERMISSIONS',
      'GROWTH_RULE_ERRORS',
      'PROCESS_RECIPIENTS_JOB',
      'PROCESS_RECIPIENTS_JOB_NAME',
      'RUN_FAILED_ACTION',
      'RUN_FAILURE_CODES',
      'SEND_OUTCOME_CONSUMERS',
      'composeGrowthApplication',
      'composeGrowthPorts',
      'createCampaignStaffGrantsAdapter',
      'createFrequencyPolicyAdapter',
      'createGrowthAggregateOperationRetention',
      'createGrowthWorker',
      'createMarketingContactAdapter',
      'createPropertyRegionAdapter',
      'createServiceRequestPropertyAdapter',
      'derivedOperationId',
      'resweepHorizonMs',
      'validateGrowthJobSettings',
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
        outbox: { append: () => Promise.resolve() } as never,
      }),
    ).toThrow(/ports must hold contact, region, frequency and staffGrants/);
  });

  test('a composition without the outbox is refused (FIX-GROW-004 D-3)', () => {
    const logger = { child: () => logger } as never;
    const fn = () => Promise.resolve(true);
    const ports = {
      contact: { readMarketingContact: fn },
      region: { readPropertyRegion: fn },
      frequency: { evaluateFrequency: fn },
      staffGrants: { lockApproverGrant: fn, proposerStillEligible: fn },
    } as never;
    expect(() =>
      application.composeGrowthApplication({
        database: {} as never,
        logger,
        ports,
        outbox: undefined as never,
      }),
    ).toThrow(/outbox is required \(FIX-GROW-004 D-3\)/);
  });
});
