import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * G-TECH-020-3 over the real pipeline, PostgreSQL, `Authorizer` and Home Intelligence: the time zone
 * a technician is told on their availability (`getMyAvailability`) and on each appointment of their
 * list (`listMyAppointments`). The markets are rows of Home Intelligence, read through its own query.
 */
describe('G-TECH-020-3: the time zone a technician is told', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  const chicago = { region: randomUUID(), zip: '60601' };
  const denver = { region: randomUUID(), zip: '80202' };

  beforeAll(async () => {
    api = await startIdentityApi({});
    world = new SupplyWorld(a());
    await world.start();
    for (const [place, name, state, zone] of [
      [chicago, 'Fixture Lakes', 'US-IL', 'America/Chicago'],
      [denver, 'Fixture Peaks', 'US-CO', 'America/Denver'],
    ] as const) {
      const market = randomUUID();
      await world.sql(
        `INSERT INTO home.markets (id, display_name, country_code, jurisdiction_code, time_zone, status)
         VALUES ($1, $2, 'US', $3, $4, 'ACTIVE')`,
        [market, name, state, zone],
      );
      await world.sql(
        `INSERT INTO home.service_regions (id, market_id, display_name, status)
         VALUES ($1, $2, $3, 'OPEN')`,
        [place.region, market, name],
      );
      await world.sql(
        'INSERT INTO home.service_region_postal_codes (postal_code, service_region_id) VALUES ($1, $2)',
        [place.zip, place.region],
      );
    }
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    world.reset();
  });

  interface Me {
    readonly company: Company;
    readonly person: Person;
    readonly technicianId: string;
  }
  async function technician(): Promise<Me> {
    const company = await world.company();
    const person = await world.member(company.id, 'technician');
    const made = await world.technicianAt(company, 'PROFILE_STARTED', { person });
    return { company, person, technicianId: made.id };
  }

  type Zone = Readonly<Record<string, string>>;
  /** The company's administrator sets the company's zones, or one technician's. */
  async function setZones(me: Me, zones: readonly Zone[], technicianId?: string): Promise<void> {
    for (const zone of zones) {
      if (zone.service_region_id !== undefined) {
        a().supply.control.regions.add(zone.service_region_id);
      }
    }
    const [operation, path] =
      technicianId === undefined
        ? (['ContractorServiceZones', `/contractors/${me.company.id}/service-zones`] as const)
        : (['TechnicianServiceZones', `/technicians/${technicianId}/service-zones`] as const);
    const held = await world.get(me.company.admin, `get${operation}`, path);
    const set = await world.post(me.company.admin, `set${operation}`, path, {
      expected_version: held.data.version,
      zones,
    });
    expect([operation, set.status]).toEqual([operation, 200]);
  }

  const readMine = (me: Me) =>
    world.get(me.person, 'getMyAvailability', `/technicians/${me.technicianId}/my-availability`);
  const zonesOf = async (me: Me) => {
    const read = await readMine(me);
    return [read.status, read.data.time_zone, read.data.service_area_time_zones];
  };

  test('no service zone: null; the zone follows the market of the service area, by region and by ZIP code', async () => {
    const me = await technician();
    expect(await zonesOf(me)).toEqual([200, null, []]);
    await setZones(me, [{ service_region_id: chicago.region }]);
    expect(await zonesOf(me)).toEqual([200, 'America/Chicago', ['America/Chicago']]);
    await setZones(me, [{ postal_code: denver.zip }]);
    expect(await zonesOf(me)).toEqual([200, 'America/Denver', ['America/Denver']]);
  });

  test("two zones: the company's market and the technician's own differ, so none is chosen; a colleague is not affected", async () => {
    const me = await technician();
    const colleague = await world.member(me.company.id, 'technician');
    const other = await world.technicianAt(me.company, 'PROFILE_STARTED', { person: colleague });
    await setZones(me, [{ service_region_id: chicago.region }]);
    await setZones(me, [{ service_region_id: denver.region }], me.technicianId);
    expect(await zonesOf(me)).toEqual([200, null, ['America/Chicago', 'America/Denver']]);
    expect(await zonesOf({ ...me, person: colleague, technicianId: other.id })).toEqual([
      200,
      'America/Chicago',
      ['America/Chicago'],
    ]);
  });

  test('unknown is null: a place no market covers, and a failed read of the markets, which never fails the availability', async () => {
    const me = await technician();
    await setZones(me, [{ service_region_id: chicago.region }, { postal_code: '00501' }]);
    expect(await zonesOf(me)).toEqual([200, null, ['America/Chicago']]);
    await setZones(me, [{ service_region_id: chicago.region }]);
    a().supply.control.timeZonesFail = true;
    expect(await zonesOf(me)).toEqual([200, null, []]);
    a().supply.control.timeZonesFail = false;
    expect(await zonesOf(me)).toEqual([200, 'America/Chicago', ['America/Chicago']]);
  });

  test('a clock change: the stored instants are unchanged and the one zone name gives the right local time on both sides, and in the repeated hour', async () => {
    const me = await technician();
    await setZones(me, [{ service_region_id: chicago.region }]);
    const windows = [
      // 9 AM on the day before and on the day of the change of 14 March 2027 (CST, then CDT)
      ['2027-03-13T15:00:00.000Z', '2027-03-13T20:00:00.000Z', '9:00 AM CST'],
      ['2027-03-14T14:00:00.000Z', '2027-03-14T19:00:00.000Z', '9:00 AM CDT'],
      // the two instants that both read 1:30 AM on 7 November 2027
      ['2027-11-07T06:30:00.000Z', '2027-11-07T07:00:00.000Z', '1:30 AM CDT'],
      ['2027-11-07T07:30:00.000Z', '2027-11-07T09:00:00.000Z', '1:30 AM CST'],
    ] as const;
    const body = windows.map(([starts_at, ends_at]) => ({ starts_at, ends_at }));
    const before = await readMine(me);
    const saved = await world.post(
      me.person,
      'setMyAvailability',
      `/technicians/${me.technicianId}/my-availability`,
      { expected_version: before.data.version, windows: body },
    );
    expect(saved.status).toBe(200);
    const read = await readMine(me);
    expect(read.data.windows).toEqual(body);
    const clock = new Intl.DateTimeFormat('en-US', {
      timeZone: String(read.data.time_zone),
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
    expect(
      (read.data.windows as { starts_at: string }[]).map((w) =>
        clock.format(new Date(w.starts_at)).replace(/\s/g, ' '),
      ),
    ).toEqual(windows.map(([, , local]) => local));
  });

  test('nothing more is told, to nobody else: no place in the answer, the refusals and the administrator read as before', async () => {
    const me = await technician();
    const stranger = await technician();
    await setZones(me, [{ service_region_id: chicago.region, postal_code: chicago.zip }]);
    const read = await readMine(me);
    expect(Object.keys(read.data).sort()).toEqual([
      'service_area_time_zones',
      'technician_id',
      'time_zone',
      'version',
      'windows',
    ]);
    expect(JSON.stringify(read.body)).not.toContain(chicago.region);
    expect(JSON.stringify(read.body)).not.toContain(chicago.zip);
    const refused = await readMine({ ...me, person: stranger.person });
    expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(JSON.stringify(refused.body)).not.toContain('America/');
    const admin = await world.get(
      me.company.admin,
      'getTechnicianAvailability',
      `/technicians/${me.technicianId}/availability`,
    );
    expect(Object.keys(admin.data).sort()).toEqual(['technician_id', 'version', 'windows']);
  });

  test("the appointment list: each appointment states its own market's zone, two in one answer, null without a region", async () => {
    const me = await technician();
    // the list is a working technician's: activation is another suite's subject
    await world.sql("UPDATE supply.technicians SET status = 'ACTIVE' WHERE id = $1", [
      me.technicianId,
    ]);
    const visits = new Map<string, string | null>();
    for (const [index, [region, zone]] of (
      [
        [chicago.region, 'America/Chicago'],
        [denver.region, 'America/Denver'],
        [null, null],
        [randomUUID(), null],
      ] as const
    ).entries()) {
      const [request, candidate, assignment, appointment] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      await world.sql(
        `INSERT INTO fulfillment.service_requests
           (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, service_region_id, state)
         VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '60601', $5, 'SCHEDULED')`,
        [request, randomUUID(), randomUUID(), randomUUID(), region],
      );
      await world.sql(
        `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
         VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
        [candidate, request, me.technicianId],
      );
      await world.sql(
        `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
         VALUES ($1, $2, $3, $4, now())`,
        [assignment, candidate, request, me.technicianId],
      );
      await world.sql(
        `INSERT INTO fulfillment.appointments
           (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at)
         VALUES ($1, $2, $3, $4, 'CONFIRMED', now() + $5::int * interval '1 day', now() + $5::int * interval '1 day' + interval '2 hours')`,
        [appointment, request, assignment, me.technicianId, String(index + 2)],
      );
      visits.set(appointment, zone);
    }
    const list = async () => {
      const read = await world.get(me.person, 'listMyAppointments', '/technician/appointments');
      expect(read.status).toBe(200);
      return new Map(
        (read.data.appointments as { id: string; time_zone: string | null }[]).map((row) => [
          row.id,
          row.time_zone,
        ]),
      );
    };
    expect(await list()).toEqual(visits);
    // the single read agrees with the list
    for (const [id, zone] of visits) {
      const one = await world.get(
        me.person,
        'getTechnicianAppointment',
        `/technician/appointments/${id}`,
      );
      expect([one.status, one.data.time_zone]).toEqual([200, zone]);
    }
    a().zones.fail(new Error('home down'));
    expect([...(await list()).values()]).toEqual([null, null, null, null]);
    a().zones.fail(undefined);
  });
});
