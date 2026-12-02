import { describe, expect, test } from 'vitest';

import { STAFF_SESSION_RULES } from '../http/staff-access.js';
import { stubEcosystemRoutes } from '../test-support/domains.js';
import { ecosystemRoutes } from './ecosystem.js';

/**
 * FIX-ECO-002 plan section 6 and D-3, D-7: every route's permission key, written out by hand from
 * the plan's table rather than read back from the route file; every route under `/manage` with the
 * staff session rules; every POST a power action (a recent sign-in), idempotent, and versioned
 * except the creations and the catalogue sync (D-7: the sync moves no integration version).
 */
const READ = 'ecosystem.partner.read';
const INTEGRATION_READ = 'ecosystem.integration.read';
const CONFIGURE = 'ecosystem.integration.configure';
const STATE = 'ecosystem.integration.state.change';

/** [operationId, permission key, versioned] for each route, in route-table order. */
const PLAN: readonly (readonly [string, string, boolean])[] = [
  ['createPartner', 'ecosystem.partner.create', false],
  ['listPartners', READ, false],
  ['getPartner', READ, false],
  ['getPartnerEntitlements', READ, false],
  ['grantPartnerEntitlement', 'ecosystem.entitlement.change', false],
  ['revokePartnerEntitlement', 'ecosystem.entitlement.change', true],
  // FIX-MGMT-009 Part 2 (P2-D2): the successors publishing WEBHOOK_TEST, under the same keys
  ['getPartnerEntitlementsV2', READ, false],
  ['grantPartnerEntitlementV2', 'ecosystem.entitlement.change', false],
  ['revokePartnerEntitlementV2', 'ecosystem.entitlement.change', true],
  ['mapExternalIdentifier', 'ecosystem.external-identifier.map', false],
  ['resolveExternalIdentifier', READ, false],
  ['getCatalogReference', READ, false],
  ['listIntegrations', INTEGRATION_READ, false],
  ['createIntegration', CONFIGURE, false],
  ['getIntegrationStatus', INTEGRATION_READ, false],
  ['configureIntegration', CONFIGURE, true],
  ['testIntegration', CONFIGURE, true],
  ['activateIntegration', STATE, true],
  ['degradeIntegration', STATE, true],
  ['recoverIntegration', STATE, true],
  ['disableIntegration', STATE, true],
  ['registerWebhookEndpoint', CONFIGURE, true],
  ['retireWebhookEndpoint', CONFIGURE, true],
  ['rotateIntegrationCredential', CONFIGURE, true],
  ['syncExternalCatalog', CONFIGURE, false],
  // FIX-MGMT-009 Part 2 (FIX-ECO-004 D-5): the test delivery moves no integration version
  ['sendTestDelivery', CONFIGURE, false],
  ['getWebhookDelivery', INTEGRATION_READ, false],
  ['getWebhookDeliveryV2', INTEGRATION_READ, false],
  // FIX-ECO-005 plan section 4 (OD-W10-14 A): the attention list and the resolution
  ['listAttentionItems', 'ecosystem.attention-item.read', false],
  ['resolveAttentionItem', 'ecosystem.attention-item.resolve', false],
];

describe('the Ecosystem route table (plan section 6)', () => {
  const routes = ecosystemRoutes(stubEcosystemRoutes());

  test('each of the 30 routes authorises exactly the key plan section 6 names', () => {
    expect(routes.map((r) => [r.operationId, r.access?.permission.key])).toEqual(
      PLAN.map(([operationId, key]) => [operationId, key]),
    );
  });

  test('every route is a staff route; every POST is a power action, idempotent and versioned as planned; no GET is', () => {
    const versioned = new Map(
      PLAN.map(([operationId, , isVersioned]) => [operationId, isVersioned]),
    );
    for (const route of routes) {
      const write = route.method === 'POST';
      expect(route.path.startsWith('/api/v1/manage/'), route.operationId).toBe(true);
      expect(route.access?.requiredFactors, route.operationId).toBe(
        STAFF_SESSION_RULES.requiredFactors,
      );
      expect(route.access?.recentAuthentication ?? false, route.operationId).toBe(write);
      expect(route.idempotency, route.operationId).toBe(write ? 'required' : 'none');
      expect(route.concurrency === 'expected-version', route.operationId).toBe(
        versioned.get(route.operationId),
      );
    }
  });
});
