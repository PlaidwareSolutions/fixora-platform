import { describe, expect, test } from 'vitest';

import { stubBusinessSettings } from '../test-support/domains.js';
import { businessSettingRoutes } from './business-settings.js';

/** FIX-MGMT-008 Part 2: who may call each business setting route, pinned per operation. */
const routes = businessSettingRoutes(stubBusinessSettings());

describe('FIX-MGMT-008 the business setting routes', () => {
  test('each staff route requires its own permission; approving and activating a recent sign-in', () => {
    expect(
      routes.map((route) => [
        route.operationId,
        route.auth,
        route.access?.permission.key,
        route.access?.recentAuthentication === true,
      ]),
    ).toEqual([
      ['getSupportContact', 'anonymous', undefined, false],
      ['listBusinessSettings', 'authenticated', 'business-setting.read', false],
      ['draftBusinessSettingChange', 'authenticated', 'business-setting.draft', false],
      ['validateBusinessSettingChange', 'authenticated', 'business-setting.draft', false],
      ['approveBusinessSettingChange', 'authenticated', 'business-setting.decide', true],
      ['activateBusinessSettingChange', 'authenticated', 'business-setting.decide', true],
      ['declineBusinessSettingChange', 'authenticated', 'business-setting.decide', false],
    ]);
  });

  test('every staff route carries the staff session rules', () => {
    for (const route of routes.filter(({ auth }) => auth !== 'anonymous')) {
      expect(route.access, route.operationId).toMatchObject({
        requiredFactors: 'multi',
        sessionAge: 'staff',
      });
    }
  });

  test('the public read answers the four parts and nothing else a stored value may hold', async () => {
    const [read] = businessSettingRoutes({
      ...stubBusinessSettings(),
      supportContact: () =>
        Promise.resolve({
          phone: '+15125550142',
          email: 'support@fixora.example',
          hours: 'Every day',
          placeholder: true,
          drafted_by: 'somebody',
        }),
    });
    const answer = await read?.handle({} as Parameters<NonNullable<typeof read>['handle']>[0]);
    expect(answer).toMatchObject({ status: 200 });
    expect(answer !== undefined && 'data' in answer ? answer.data : undefined).toEqual({
      support_contact: {
        phone: '+15125550142',
        email: 'support@fixora.example',
        hours: 'Every day',
        placeholder: true,
      },
    });
  });
});
