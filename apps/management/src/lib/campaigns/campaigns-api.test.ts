import { describe, expect, it } from 'vitest';

import { keyOf, ok, problem, setup } from '../test-api';
import {
  createCampaign,
  createCampaignVersion,
  createSegment,
  readCampaign,
  readCampaignPage,
  readCampaigns,
  runCampaign,
  scheduleCampaign,
  validateCampaign,
} from './campaigns-api';

const CAMPAIGN = '10000000-0000-4000-8000-000000000001';
const VERSION = '20000000-0000-4000-8000-000000000001';
const AUDIENCE = '30000000-0000-4000-8000-000000000001';
const RUN = '40000000-0000-4000-8000-000000000001';
const BASE = '/api/v1/manage/growth';
const PAGE = { campaigns: [], next_after: null };
const AUDIENCES = { audiences: [], next_after: null };
const campaign = { id: CAMPAIGN, version: 7 };
const pathOf = (url: string): string => {
  const { pathname, search } = new URL(url);
  return `${pathname}${search}`;
};

describe('the campaign calls (FIX-MGMT-010 D-3)', () => {
  it('reads the campaigns and the audiences together, without a key; either failing fails the read', async () => {
    const { deps, seen } = await setup([ok(PAGE), ok(AUDIENCES)]);
    const read = await readCampaigns(deps);
    expect(read).toMatchObject({ ok: true, data: { campaigns: PAGE, audiences: AUDIENCES } });
    expect(seen.map((s) => `${s.method} ${pathOf(s.url)}`)).toEqual([
      `GET ${BASE}/campaigns`,
      `GET ${BASE}/audiences`,
    ]);
    expect(seen.map(keyOf)).toEqual([undefined, undefined]);
    const failing = await setup([ok(PAGE), problem(403, 'AUTH_FORBIDDEN')]);
    expect((await readCampaigns(failing.deps)).ok).toBe(false);
  });

  it('an older page is asked for by the cursor the server gave', async () => {
    const { deps, seen } = await setup([ok(PAGE)]);
    await readCampaignPage(deps, CAMPAIGN);
    expect(pathOf(seen[0]?.url ?? '')).toBe(`${BASE}/campaigns?after=${CAMPAIGN}`);
  });

  it('one campaign is read with the status of each run and the audiences; no person is read (D-11)', async () => {
    const { deps, seen } = await setup([
      ok({ id: CAMPAIGN, runs: [{ id: RUN }] }),
      ok({ id: RUN, recipient_counts: { SENT: 2 } }),
      ok(AUDIENCES),
    ]);
    const read = await readCampaign(deps, CAMPAIGN);
    expect(read).toMatchObject({ ok: true, data: { runs: [{ id: RUN }] } });
    const paths = seen.map((s) => `${s.method} ${pathOf(s.url)}`);
    expect(paths).toEqual([
      `GET ${BASE}/campaigns/${CAMPAIGN}`,
      `GET ${BASE}/campaign-runs/${RUN}`,
      `GET ${BASE}/audiences`,
    ]);
    for (const path of paths) expect(path).not.toMatch(/recipient|attribution|lifecycle/);
    const failing = await setup([
      ok({ id: CAMPAIGN, runs: [{ id: RUN }] }),
      problem(404, 'GROWTH_CAMPAIGN_RUN_NOT_FOUND'),
    ]);
    expect(await readCampaign(failing.deps, CAMPAIGN)).toMatchObject({
      ok: false,
      refusal: { id: 'run_not_found' },
    });
  });

  it('a draft is always of the one decided type (D-4)', async () => {
    const { deps, seen } = await setup([ok({}, 201)]);
    await createCampaign(deps, 'Spring check', 'the spring reminder');
    expect(`${seen[0]?.method ?? ''} ${pathOf(seen[0]?.url ?? '')}`).toBe(`POST ${BASE}/campaigns`);
    expect(seen[0]?.body).toEqual({
      campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
      display_name: 'Spring check',
      reason: 'the spring reminder',
    });
    expect(keyOf(seen[0] as never)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('a criterion names exactly one audience, existing or new, and a value only when it has one', async () => {
    const { deps, seen } = await setup([ok({}, 201), ok({}, 201)]);
    await createSegment(
      deps,
      { kind: 'new', displayName: 'Open regions' },
      { attribute: 'MARKETING_CONSENT', value: undefined },
      'consent first',
    );
    await createSegment(
      deps,
      { kind: 'existing', audienceDefinitionId: AUDIENCE },
      { attribute: 'COMMUNICATION_PREFERENCE', value: 'IN_APP' },
      'in app only',
    );
    expect(seen.map((s) => pathOf(s.url))).toEqual([`${BASE}/segments`, `${BASE}/segments`]);
    expect(seen[0]?.body).toEqual({
      audience_display_name: 'Open regions',
      attribute: 'MARKETING_CONSENT',
      reason: 'consent first',
    });
    expect(seen[1]?.body).toEqual({
      audience_definition_id: AUDIENCE,
      attribute: 'COMMUNICATION_PREFERENCE',
      attribute_value: 'IN_APP',
      reason: 'in app only',
    });
  });

  it('a version whose answer was lost is sent again as it was, also after the campaign was read again', async () => {
    const { deps, seen } = await setup([problem(500, 'INTERNAL_ERROR'), ok({}, 201), ok({}, 201)]);
    expect((await createCampaignVersion(deps, campaign, AUDIENCE, 'v')).ok).toBe(false);
    const moved = { id: CAMPAIGN, version: 8 };
    expect((await createCampaignVersion(deps, moved, AUDIENCE, 'v')).ok).toBe(true);
    expect(seen).toHaveLength(2);
    expect(keyOf(seen[1])).toBe(keyOf(seen[0]));
    expect(seen[1]?.body).toEqual(seen[0]?.body);
    expect(seen[0]?.body).toMatchObject({ expected_version: 7 });
    // it was answered, so a further press is a new request at the version read
    await createCampaignVersion(deps, moved, AUDIENCE, 'v');
    expect(keyOf(seen.at(-1))).not.toBe(keyOf(seen[0]));
    expect(seen.at(-1)?.body).toMatchObject({ expected_version: 8 });
  });

  it('every command on a campaign names the version of the campaign read (B3)', async () => {
    const { deps, seen } = await setup([ok({}, 201), ok({}), ok({}), ok({}), ok({}), ok({})]);
    await createCampaignVersion(deps, campaign, AUDIENCE, 'v');
    await validateCampaign(deps, campaign, VERSION, 'ready');
    await scheduleCampaign(deps, campaign, VERSION, '2027-03-01T09:00:00.000Z', 'checked');
    await runCampaign(deps, 'start', campaign, 'go');
    await runCampaign(deps, 'pause', campaign, 'hold');
    await runCampaign(deps, 'complete', campaign, 'done');
    expect(seen.map((s) => `${s.method} ${pathOf(s.url)}`)).toEqual([
      `POST ${BASE}/campaigns/${CAMPAIGN}/versions`,
      `POST ${BASE}/campaigns/${CAMPAIGN}/validation`,
      `POST ${BASE}/campaigns/${CAMPAIGN}/schedule`,
      `POST ${BASE}/campaigns/${CAMPAIGN}/run`,
      `POST ${BASE}/campaigns/${CAMPAIGN}/pause`,
      `POST ${BASE}/campaigns/${CAMPAIGN}/completion`,
    ]);
    expect(seen.map((s) => s.body)).toEqual([
      { audience_definition_id: AUDIENCE, expected_version: 7, reason: 'v' },
      { campaign_version_id: VERSION, expected_version: 7, reason: 'ready' },
      {
        campaign_version_id: VERSION,
        scheduled_for: '2027-03-01T09:00:00.000Z',
        expected_version: 7,
        reason: 'checked',
      },
      { expected_version: 7, reason: 'go' },
      { expected_version: 7, reason: 'hold' },
      { expected_version: 7, reason: 'done' },
    ]);
    const keys = seen.map(keyOf);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('a refusal is mapped, with no server prose', async () => {
    const { deps } = await setup([problem(422, 'GROWTH_APPROVER_IS_DRAFTER')]);
    const result = await scheduleCampaign(deps, campaign, VERSION, '2027-03-01T09:00:00.000Z', 'x');
    expect(result).toMatchObject({
      ok: false,
      refusal: { id: 'approver_is_drafter', effect: 'keep' },
    });
    expect(JSON.stringify(result)).not.toContain('SERVER PROSE');
  });
});
