import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { json, keyOf, ok, problem, setup } from '../test-api';
import {
  activateIntegration,
  configureIntegration,
  createIntegration,
  createPartner,
  grantEntitlement,
  readOverview,
  readPartnerDetail,
  reasonedMove,
  registerEndpoint,
  resolveAttentionItem,
  retireEndpoint,
  revokeEntitlement,
  rotateCredential,
  sendTestDelivery,
  testIntegration,
} from './ecosystem-api';
import { ENTITLEMENT_KEYS } from './entitlements';

/**
 * The partner and integration calls through the real `@fixora/api-client` and the real session
 * controller (FIX-MGMT-009 D-2): the path, method, body and `Idempotency-Key` the server would
 * receive, and what a power-action refusal does.
 */
const PARTNER = '60000000-0000-4000-8000-000000000001';
const INTEGRATION = '70000000-0000-4000-8000-000000000001';
const ENDPOINT = '71000000-0000-4000-8000-000000000001';
const REFERENCE = '72000000-0000-4000-8000-000000000001';
const ENTITLEMENT = '73000000-0000-4000-8000-000000000001';
const ITEM = '74000000-0000-4000-8000-000000000001';
const BASE = 'https://api.example.test/api/v1/manage';
const AT = '2026-12-01T10:00:00.000Z';

const partner = { id: PARTNER, partner_key: 'scripted', display_name: 'Scripted', created_at: AT };
const summary = {
  id: INTEGRATION,
  partner_id: PARTNER,
  adapter_key: 'scripted-webhook',
  state: 'ACTIVE',
  state_changed_at: AT,
  version: 4,
  last_test: { outcome: 'PASSED', tested_at: AT },
  created_at: AT,
  updated_at: AT,
};
const status = { ...summary, endpoints: [], references: [] };
const entitlement = {
  id: ENTITLEMENT,
  partner_id: PARTNER,
  entitlement_key: 'INTEGRATION_ACTIVATED',
  current: true,
  grant_reason_code: 'TEST',
  granted_at: AT,
  revoke_reason_code: null,
  revoked_at: null,
  version: 2,
};
const delivery = {
  id: '75000000-0000-4000-8000-000000000001',
  integration_id: INTEGRATION,
  webhook_endpoint_id: ENDPOINT,
  event_type: 'WEBHOOK_TEST',
  state: 'PENDING',
  state_changed_at: AT,
  version: 1,
  created_at: AT,
};
const item = {
  id: ITEM,
  kind: 'DELIVERY_FAILED_FINAL',
  partner_id: PARTNER,
  integration_id: INTEGRATION,
  subject_id: ENDPOINT,
  reason_code: 'RETRIES_EXHAUSTED',
  raised_at: AT,
  state: 'OPEN',
  resolved_at: null,
  resolution_code: null,
};

describe('the partner and integration reads (FIX-MGMT-009 D-3)', () => {
  it('reads partners, integrations and open items with GETs, no key, following next_after', async () => {
    const { deps, seen } = await setup([
      ok({ items: [partner], next_after: PARTNER }),
      ok({ items: [], next_after: null }),
      ok({ items: [summary], next_after: null }),
      ok({ items: [item], next_after: null }),
    ]);
    const answer = await readOverview(deps, { integrations: true, attention: true });
    expect(answer).toMatchObject({
      ok: true,
      data: { partners: [partner], integrations: [summary], attention: [item] },
    });
    expect(seen.map((s) => [s.method, s.url])).toEqual([
      ['GET', `${BASE}/partners?limit=50`],
      ['GET', `${BASE}/partners?limit=50&after=${PARTNER}`],
      ['GET', `${BASE}/integrations?limit=50`],
      ['GET', `${BASE}/integrations/attention-items?state=OPEN&limit=50`],
    ]);
    for (const s of seen) expect(keyOf(s)).toBeUndefined();
  });

  it('reads only what the person holds the key for', async () => {
    const { deps, seen } = await setup([ok({ items: [partner], next_after: null })]);
    const answer = await readOverview(deps, { integrations: false, attention: false });
    expect(answer).toMatchObject({
      ok: true,
      data: { integrations: undefined, attention: undefined },
    });
    expect(seen).toHaveLength(1);
  });

  it('one partner: its entitlements, then each integration status', async () => {
    const { deps, seen } = await setup([ok({ items: [entitlement] }), ok(status)]);
    const answer = await readPartnerDetail(deps, PARTNER, [INTEGRATION]);
    expect(answer).toMatchObject({
      ok: true,
      data: { entitlements: [entitlement], statuses: [status] },
    });
    expect(seen.map((s) => s.url)).toEqual([
      `${BASE}/partners/${PARTNER}/entitlements/v2`,
      `${BASE}/integrations/${INTEGRATION}`,
    ]);
  });

  it('a refused read stops and answers the refusal', async () => {
    const { deps, seen } = await setup([problem(403, 'AUTH_FORBIDDEN')]);
    const answer = await readOverview(deps, { integrations: true, attention: true });
    expect(answer.ok).toBe(false);
    expect(seen).toHaveLength(1);
  });
});

describe('the partner and integration commands (FIX-MGMT-009 D-2, D-4)', () => {
  it('every command goes to its route with the contract fields only and a key (AC-1)', async () => {
    const answers = [
      ok({ ...partner, organizations: [] }, 201),
      ok(entitlement, 201),
      ok(entitlement),
      ok(status, 201),
      ...Array.from({ length: 9 }, () => ok(status)),
      ok({ outcome: 'PASSED', integration: summary }),
      ok(delivery, 201),
      ok({ ...item, state: 'RESOLVED', resolution_code: 'DONE' }),
    ];
    const { deps, seen } = await setup(answers);
    const integration = { id: INTEGRATION, version: 4 };
    await createPartner(deps, 'scripted', 'Scripted');
    await grantEntitlement(deps, PARTNER, 'INTEGRATION_ACTIVATED', 'TEST');
    await revokeEntitlement(deps, entitlement, 'DONE');
    await createIntegration(deps, PARTNER, 'scripted-webhook');
    await configureIntegration(deps, integration);
    await activateIntegration(deps, integration);
    await reasonedMove(deps, 'degrade', integration, 'SLOW');
    await reasonedMove(deps, 'recover', integration, 'FIXED');
    await reasonedMove(deps, 'disable', integration, 'ENDED');
    await registerEndpoint(deps, integration, 'https://hooks.example/in');
    await retireEndpoint(deps, integration, ENDPOINT);
    await rotateCredential(deps, integration, {
      add: {
        purpose: 'OUTBOUND_SIGNING',
        webhookEndpointId: ENDPOINT,
        variableName: 'INTEGRATION_SECRET_OUT',
      },
      retireReferenceId: REFERENCE,
    });
    await rotateCredential(deps, integration, {
      add: {
        purpose: 'INBOUND_VERIFICATION',
        webhookEndpointId: ENDPOINT,
        variableName: 'INTEGRATION_SECRET_IN',
      },
    });
    await testIntegration(deps, integration);
    await sendTestDelivery(deps, INTEGRATION, ENDPOINT);
    await resolveAttentionItem(deps, ITEM, 'DONE');
    const I = `${BASE}/integrations/${INTEGRATION}`;
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', `${BASE}/partners`, { partner_key: 'scripted', display_name: 'Scripted' }],
      [
        'POST',
        `${BASE}/partners/${PARTNER}/entitlements/v2`,
        { entitlement_key: 'INTEGRATION_ACTIVATED', reason_code: 'TEST' },
      ],
      [
        'POST',
        `${BASE}/partners/${PARTNER}/entitlements/${ENTITLEMENT}/revoke/v2`,
        { expected_version: 2, reason_code: 'DONE' },
      ],
      ['POST', `${BASE}/integrations`, { partner_id: PARTNER, adapter_key: 'scripted-webhook' }],
      ['POST', `${I}/configure`, { expected_version: 4 }],
      ['POST', `${I}/activate`, { expected_version: 4 }],
      ['POST', `${I}/degrade`, { expected_version: 4, reason_code: 'SLOW' }],
      ['POST', `${I}/recover`, { expected_version: 4, reason_code: 'FIXED' }],
      ['POST', `${I}/disable`, { expected_version: 4, reason_code: 'ENDED' }],
      ['POST', `${I}/webhook-endpoints`, { expected_version: 4, url: 'https://hooks.example/in' }],
      ['POST', `${I}/webhook-endpoints/${ENDPOINT}/retire`, { expected_version: 4 }],
      [
        'POST',
        `${I}/credential-rotations`,
        {
          expected_version: 4,
          add: {
            purpose: 'OUTBOUND_SIGNING',
            webhook_endpoint_id: ENDPOINT,
            variable_name: 'INTEGRATION_SECRET_OUT',
          },
          retire_reference_id: REFERENCE,
        },
      ],
      // an inbound reference names no endpoint, whatever the form held
      [
        'POST',
        `${I}/credential-rotations`,
        {
          expected_version: 4,
          add: { purpose: 'INBOUND_VERIFICATION', variable_name: 'INTEGRATION_SECRET_IN' },
        },
      ],
      ['POST', `${I}/test`, { expected_version: 4 }],
      // FIX-MGMT-009 Part 2: the endpoint only, no version (it moves none)
      ['POST', `${I}/test-deliveries`, { webhook_endpoint_id: ENDPOINT }],
      ['POST', `${BASE}/integrations/attention-items/${ITEM}/resolve`, { resolution_code: 'DONE' }],
    ]);
    for (const s of seen) expect(keyOf(s), s.url).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(seen.map(keyOf)).size).toBe(seen.length);
  });

  it('a power action without a recent sign-in is refused once (no renewal, no resend) and the same body keeps its key (AC-3)', async () => {
    const { deps, seen } = await setup([problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED'), ok(status)]);
    const integration = { id: INTEGRATION, version: 4 };
    expect(await reasonedMove(deps, 'disable', integration, 'ENDED')).toMatchObject({
      ok: false,
      refusal: { id: 'recent_sign_in', effect: 'step_up' },
    });
    expect(seen).toHaveLength(1);
    expect((await reasonedMove(deps, 'disable', integration, 'ENDED')).ok).toBe(true);
    expect(keyOf(seen[0])).toBe(keyOf(seen[1]));
  });

  it('a refused destination is one request and keeps the key for the same body (AC-4)', async () => {
    const { deps, seen } = await setup([
      problem(422, 'INTEGRATION_ENDPOINT_REFUSED', { reason: 'PRIVATE_ADDRESS' }),
    ]);
    expect(
      await registerEndpoint(deps, { id: INTEGRATION, version: 4 }, 'https://10.0.0.1/x'),
    ).toMatchObject({
      ok: false,
      refusal: { id: 'endpoint_refused', effect: 'keep' },
    });
    expect(seen).toHaveLength(1);
  });

  it('an endpoint whose answer was lost is sent again as it was, although the page was read again', async () => {
    const { deps, seen } = await setup([json(200, {}), ok(status), ok(status)]);
    const add = (version: number) =>
      registerEndpoint(deps, { id: INTEGRATION, version }, 'https://hooks.example/in');
    expect(await add(4)).toMatchObject({ ok: false, refusal: { id: 'unconfirmed' } });
    expect((await add(5)).ok).toBe(true);
    expect([keyOf(seen[1]), seen[1]?.body]).toEqual([keyOf(seen[0]), seen[0]?.body]);
    await add(6);
    expect(keyOf(seen[2])).not.toBe(keyOf(seen[0]));
    expect(seen[2]?.body).toMatchObject({ expected_version: 6 });
  });

  it('an endpoint that never arrived is refused at its old version, then sent afresh', async () => {
    const { deps, seen } = await setup([
      json(200, {}),
      problem(409, 'VERSION_CONFLICT'),
      ok(status),
    ]);
    const add = (version: number) =>
      registerEndpoint(deps, { id: INTEGRATION, version }, 'https://hooks.example/in');
    await add(4);
    expect(await add(5)).toMatchObject({
      ok: false,
      refusal: { id: 'conflict', effect: 'refetch' },
    });
    expect((await add(5)).ok).toBe(true);
    expect(seen.map((s) => (s.body as { expected_version: number }).expected_version)).toEqual([
      4, 4, 5,
    ]);
  });

  it('a version conflict reads again, never resends', async () => {
    const { deps, seen } = await setup([problem(409, 'VERSION_CONFLICT')]);
    expect(await activateIntegration(deps, { id: INTEGRATION, version: 3 })).toMatchObject({
      ok: false,
      refusal: { effect: 'refetch' },
    });
    expect(seen).toHaveLength(1);
  });
});

describe('the closed entitlement list (OD-W10-12 A, D-7)', () => {
  it('is the contract enum of GrantEntitlementV2Request, exactly', () => {
    const root = join(import.meta.dirname, '..', '..', '..', '..', '..');
    const contract = readFileSync(join(root, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const at = contract.indexOf('    GrantEntitlementV2Request:\n');
    const block = contract.slice(
      contract.indexOf('enum:', at),
      contract.indexOf('reason_code:', contract.indexOf('entitlement_key:', at)),
    );
    const listed = [...block.matchAll(/^ +([A-Z_]+),$/gm)].map((m) => m[1]);
    expect(listed.length).toBeGreaterThan(0);
    expect([...ENTITLEMENT_KEYS]).toEqual(listed);
  });
});
