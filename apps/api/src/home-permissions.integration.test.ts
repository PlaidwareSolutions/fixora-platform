import { DIAGNOSIS_PERMISSIONS } from '@fixora/domain-diagnosis-ai/application';
import { IDENTITY_PERMISSIONS } from '@fixora/domain-customer-identity/application';
import { FULFILLMENT_PERMISSIONS } from '@fixora/domain-marketplace-fulfillment/application';
import { SUPPLY_PERMISSIONS } from '@fixora/domain-marketplace-supply/application';
import { SERVICE_PERMISSIONS } from '@fixora/domain-service-execution/application';
import { ENGAGEMENT_PERMISSIONS } from '@fixora/domain-engagement/application';
import { COMMERCE_PERMISSIONS } from '@fixora/domain-commerce/application';
import { ECOSYSTEM_PERMISSIONS } from '@fixora/domain-ecosystem/application';
import { OPERATIONS_PERMISSIONS } from '@fixora/domain-operations/application';
import { INTELLIGENCE_PERMISSIONS } from '@fixora/domain-intelligence/application';
import { GROWTH_PERMISSIONS } from '@fixora/domain-growth/application';
import { TRUST_RISK_PERMISSIONS } from '@fixora/domain-trust-risk/application';
import {
  HOME_GEOGRAPHY_PERMISSIONS,
  HOME_PERMISSIONS,
} from '@fixora/domain-home-intelligence/application';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { BUSINESS_SETTING_PERMISSIONS } from './routes/business-settings.js';
import { FEATURE_FLAG_PERMISSIONS } from './routes/feature-flags.js';
import {
  AUDIT_EVENT_READ,
  AUDIT_EVENT_REVEAL,
  JOB_FAILURE_READ,
} from './routes/platform-records.js';
import { EVENT_REDELIVER } from './routes/event-redeliveries.js';

/**
 * AC-13 (FIX-HOME-002 decision D3; ADR-0012 R11, R17): every permission a Home Intelligence route
 * authorises has its `identity.permissions` row with its resource type and no recovery mark, landed
 * by the Customer & Identity migration `identity-home-permissions`, and `platform_admin` is linked to
 * each of them and to nothing else of that migration. The household-role grants for `owner` and
 * `member` wait for the storage FIX-ID-005 defines (input I-1). This suite lives in `apps/api`,
 * which may read both domains' declarations; neither domain reads the other's.
 */
describe('FIX-HOME-002 permission rows (AC-13)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const byCodePoint = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
  const homeKeys = (): string[] =>
    HOME_PERMISSIONS.map((declared) => declared.permission.key).sort(byCodePoint);
  const geographyKeys = (): string[] =>
    HOME_GEOGRAPHY_PERMISSIONS.map((declared) => declared.permission.key).sort(byCodePoint);

  beforeAll(async () => {
    api = await startIdentityApi();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('each declared Home permission has its row: key, resource type, no recovery mark', async () => {
    const rows = await a().admin.rows<{
      key: string;
      resource_type: string | null;
      recovery_allowed: boolean;
    }>(
      'SELECT key, resource_type, recovery_allowed FROM identity.permissions WHERE key = ANY($1::text[]) ORDER BY key COLLATE "C"',
      [homeKeys()],
    );
    expect(rows.map((row) => [row.key, row.resource_type, row.recovery_allowed])).toEqual(
      HOME_PERMISSIONS.map((declared) => [
        declared.permission.key,
        declared.resourceType,
        false,
      ]).sort(([x], [y]) => byCodePoint(String(x), String(y))),
    );
    expect(rows).toHaveLength(8);
    expect(new Set(HOME_PERMISSIONS.map((declared) => declared.permission.owner))).toEqual(
      new Set(['home-intelligence']),
    );
  });

  test('the Home keys and the Customer & Identity keys are disjoint, and with the Trust & Risk keys (FIX-RISK-005) are every permission row', async () => {
    const identityKeys = IDENTITY_PERMISSIONS.map((declared) => declared.permission.key);
    expect(identityKeys.filter((key) => homeKeys().includes(key))).toEqual([]);
    const all = await a().admin.rows<{ key: string }>(
      'SELECT key FROM identity.permissions ORDER BY key COLLATE "C"',
    );
    expect(all.map((row) => row.key)).toEqual(
      [
        ...identityKeys,
        ...homeKeys(),
        ...geographyKeys(),
        ...TRUST_RISK_PERMISSIONS.map((permission) => permission.key),
        ...DIAGNOSIS_PERMISSIONS.map((declared) => declared.permission.key),
        ...SUPPLY_PERMISSIONS.map((declared) => declared.permission.key),
        ...FULFILLMENT_PERMISSIONS.map((declared) => declared.permission.key),
        ...SERVICE_PERMISSIONS.map((declared) => declared.permission.key),
        // FIX-ENG-002: the five Engagement keys
        ...ENGAGEMENT_PERMISSIONS.map((declared) => declared.permission.key),
        // FIX-COM-002: the seven Commerce keys
        ...COMMERCE_PERMISSIONS.map((declared) => declared.permission.key),
        // FIX-PLAT-009: the two platform record reads
        AUDIT_EVENT_READ.key,
        JOB_FAILURE_READ.key,
        // FIX-MGMT-013: the per-row audit reveal
        AUDIT_EVENT_REVEAL.key,
        // G-PLAT-EVT-REDELIVER-1: the operator's event redelivery
        EVENT_REDELIVER.key,
        // FIX-OPS-002 Part 1: the eight Operations case and queue keys
        ...OPERATIONS_PERMISSIONS.map((declared) => declared.permission.key),
        // FIX-ECO-002: the seven Ecosystem keys
        ...ECOSYSTEM_PERMISSIONS.map((declared) => declared.permission.key),
        // FIX-PLAT-010: the three feature-flag rollout keys
        ...FEATURE_FLAG_PERMISSIONS.map((declared) => declared.permission.key),
        // FIX-MGMT-008 Part 2: the three business setting keys
        ...BUSINESS_SETTING_PERMISSIONS.map((declared) => declared.permission.key),
        // FIX-INT-002: the four Intelligence analytics keys
        ...INTELLIGENCE_PERMISSIONS.map((declared) => declared.permission.key),
        // FIX-GROW-002: the four campaign keys
        ...GROWTH_PERMISSIONS.map((declared) => declared.permission.key),
      ].sort(byCodePoint),
    );
  });

  test('platform_admin is linked to every Home key (R17 (b)); since FIX-ID-005 (I-1) homeowner holds property.list and no other role any', async () => {
    const links = await a().admin.rows<{ role: string; key: string }>(
      `SELECT r.key AS role, p.key AS key FROM identity.role_permissions l
         JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id
       WHERE p.key = ANY($1::text[]) ORDER BY r.key COLLATE "C", p.key COLLATE "C"`,
      [homeKeys()],
    );
    expect(links).toEqual([
      { role: 'homeowner', key: 'property.list' },
      ...homeKeys().map((key) => ({ role: 'platform_admin', key })),
    ]);
  });
});

/**
 * AC-19 (FIX-HOME-006 decisions D4 and D13; ADR-0012 R11, R12, R17): every permission a FIX-HOME-006
 * route authorises has its row with no resource type and no recovery mark, landed by the Customer &
 * Identity migration `identity-home-geography-permissions`; `homeowner` holds the serviceability
 * check and the three waitlist keys, `platform_admin` holds all seven, and no other role holds any.
 */
describe('FIX-HOME-006 permission rows (AC-19)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const byCodePoint = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
  const keys = (): string[] =>
    HOME_GEOGRAPHY_PERMISSIONS.map((declared) => declared.permission.key).sort(byCodePoint);
  const HOMEOWNER = ['serviceability.check', 'waitlist.join', 'waitlist.leave', 'waitlist.read'];

  beforeAll(async () => {
    api = await startIdentityApi();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('seven rows, each with no resource type and no recovery mark, owned by home-intelligence', async () => {
    const rows = await a().admin.rows<{
      key: string;
      resource_type: string | null;
      recovery_allowed: boolean;
    }>(
      'SELECT key, resource_type, recovery_allowed FROM identity.permissions WHERE key = ANY($1::text[]) ORDER BY key COLLATE "C"',
      [keys()],
    );
    expect(rows).toEqual(
      keys().map((key) => ({ key, resource_type: null, recovery_allowed: false })),
    );
    expect(HOME_GEOGRAPHY_PERMISSIONS.every((declared) => declared.resourceType === null)).toBe(
      true,
    );
    expect(
      new Set(HOME_GEOGRAPHY_PERMISSIONS.map((declared) => declared.permission.owner)),
    ).toEqual(new Set(['home-intelligence']));
  });

  test('homeowner holds the check and its own waitlist keys; platform_admin holds all seven; nothing else', async () => {
    const links = await a().admin.rows<{ role: string; key: string }>(
      `SELECT r.key AS role, p.key AS key FROM identity.role_permissions l
         JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id
       WHERE p.key = ANY($1::text[]) ORDER BY r.key COLLATE "C", p.key COLLATE "C"`,
      [keys()],
    );
    expect(links).toEqual([
      ...HOMEOWNER.map((key) => ({ role: 'homeowner', key })),
      ...keys().map((key) => ({ role: 'platform_admin', key })),
    ]);
  });
});
