import {
  FIXTURE_ZIPS,
  api,
  createHouseholdFor,
  createPropertyFor,
  ensureFixtureZone,
  expect,
  getEffectiveConsent,
  mintMember,
  mintPrincipal,
  test,
} from '../harness/index.js';

/**
 * The FIX-HO-002 fixtures prove themselves: the fixture zone opens idempotently through the privileged
 * commands, the service check answers it, a member is refused creation by the real authoriser, and a
 * created property is readable once the outbox is drained.
 */
test.beforeAll(async () => {
  await ensureFixtureZone();
});

test('the fixture zone is open for the two fixture ZIPs and not for the third', async () => {
  await ensureFixtureZone(); // idempotent
  const homeowner = await mintPrincipal('homeowner');
  await createHouseholdFor(homeowner);
  for (const zip of FIXTURE_ZIPS.open) {
    const answer = await api<{ serviceable: boolean }>(
      homeowner,
      'GET',
      `/serviceability?postal_code=${zip}`,
    );
    expect(answer.body.data?.serviceable).toBe(true);
  }
  const outside = await api<{ serviceable: boolean; waitlist_offered: boolean }>(
    homeowner,
    'GET',
    `/serviceability?postal_code=${FIXTURE_ZIPS.uncovered}`,
  );
  expect(outside.body.data).toMatchObject({ serviceable: false, waitlist_offered: true });
});

test('a created property is readable after the drain; a member cannot create; consent reads', async () => {
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  expect((await api(owner, 'GET', `/properties/${propertyId}`)).status).toBe(200);
  const member = await mintMember(householdId);
  const refused = await api(member, 'POST', '/properties', {
    household_id: householdId,
    address: null,
  });
  expect(refused.status).toBe(403);
  expect(Array.isArray(await getEffectiveConsent(owner))).toBe(true);
});
