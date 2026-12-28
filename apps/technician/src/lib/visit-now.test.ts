import { createApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { loadAppointment } from './appointments';
import { type Asked, VISIT_NOW_OPERATIONS, settledByRead, stateNow, visitAfter } from './visit-now';

const OLD = '77777777-7777-4777-8777-777777777777';
const MINE = '78787878-7878-4878-8878-787878787878';
const THEIRS = '79797979-7979-4979-8979-797979797979';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const ASKED = { starts_at: '2030-02-01T16:00:00.000Z', ends_at: '2030-02-01T18:00:00.000Z' };
const OTHER = { starts_at: '2030-02-03T16:00:00.000Z', ends_at: '2030-02-03T18:00:00.000Z' };
const move: Asked = { action: 'reschedule', appointmentId: OLD, payload: ASKED };
const cancel: Asked = { action: 'cancel', appointmentId: OLD, payload: { reason_code: 'OTHER' } };

interface Row {
  readonly state: string;
  readonly at: typeof ASKED;
}

/** The visits of one job as the server holds them; `current` is the live one it names. */
function holding(rows: Record<string, Row>, current: string | null, down: readonly string[] = []) {
  const sent: string[] = [];
  const reply = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'technician-web', version: 't', buildId: 't' },
    credential: () => 'credential.for.test',
    fetch: (url, init) => {
      const path = new URL(url instanceof Request ? url.url : url).pathname;
      const method = init?.method ?? 'GET';
      sent.push(method);
      const last = path.split('/').pop() ?? '';
      if (down.includes(last)) return Promise.reject(new TypeError('network'));
      if (last === 'assignments') {
        const assignment = { service_request_id: REQUEST, current_appointment_id: current };
        return Promise.resolve(
          reply(200, {
            data: {
              assignments: [
                { ...assignment, id: 'a', trade_code: 'PLUMBING', availability_windows: [] },
              ],
              next_after: null,
            },
          }),
        );
      }
      const row = rows[last];
      return Promise.resolve(
        row === undefined
          ? reply(403, { error: { code: 'AUTH_FORBIDDEN', message: '', details: {} } })
          : reply(200, {
              data: {
                id: last,
                service_request_id: REQUEST,
                state: row.state,
                window_starts_at: row.at.starts_at,
                window_ends_at: row.at.ends_at,
                version: 1,
                allowed_actions: [],
              },
            }),
      );
    },
  });
  return { api, sent };
}
const moved: Record<string, Row> = {
  [OLD]: { state: 'RESCHEDULED', at: OTHER },
  [MINE]: { state: 'CONFIRMED', at: ASKED },
};
const movedAgain: Record<string, Row> = {
  [OLD]: { state: 'RESCHEDULED', at: OTHER },
  [MINE]: { state: 'RESCHEDULED', at: ASKED },
  [THEIRS]: { state: 'CONFIRMED', at: OTHER },
};
const after = (server: ReturnType<typeof holding>, asked: Asked, answered?: string) =>
  visitAfter(server.api, asked, answered, REQUEST);

describe('what a reschedule came to, by the visit as it is now', () => {
  it('its answer, and the visit at that time: confirmed', async () => {
    expect(await after(holding(moved, MINE), move, MINE)).toMatchObject({
      kind: 'rescheduled',
      appointment: { id: MINE },
    });
  });
  it('a stored answer, and the visit was moved again since: the time it has now, never "confirmed"', async () => {
    const server = holding(movedAgain, THEIRS);
    expect(await after(server, move, MINE)).toMatchObject({
      kind: 'time_changed',
      appointment: { id: THEIRS, startsAt: OTHER.starts_at },
    });
    expect(new Set(server.sent)).toEqual(new Set(['GET']));
  });
  it('moved again to the same time: that is the time it has', async () => {
    const rows = { ...movedAgain, [THEIRS]: { state: 'EN_ROUTE', at: ASKED } };
    expect(await after(holding(rows, THEIRS), move, MINE)).toMatchObject({
      kind: 'rescheduled',
      appointment: { id: THEIRS },
    });
  });
  it('compares the end as well as the start', async () => {
    const longer = { ...ASKED, ends_at: '2030-02-01T19:00:00.000Z' };
    const rows = { ...moved, [MINE]: { state: 'CONFIRMED', at: longer } };
    expect(await after(holding(rows, MINE), move, MINE)).toMatchObject({ kind: 'time_changed' });
  });
  it('cancelled since: changed since, on what was read', async () => {
    const gone = { ...moved, [MINE]: { state: 'CANCELLED', at: ASKED } };
    expect(await after(holding(gone, null), move, MINE)).toMatchObject({
      kind: 'visit_changed',
      appointment: { id: MINE, state: 'CANCELLED' },
    });
  });
  it('replaced, and the job has no visit now: that is said, and no replaced time is shown', async () => {
    for (const answered of [MINE, undefined])
      expect(await after(holding(movedAgain, null), move, answered)).toEqual({ kind: 'no_visit' });
  });
  it.each([
    ['the job list', 'assignments'],
    ['the newer visit', THEIRS],
  ])(
    'replaced, and %s cannot be read: never the replaced time; without an answer it stays open',
    async (_name, down) => {
      expect(await after(holding(movedAgain, THEIRS, [down]), move, MINE)).toEqual({
        kind: 'unread',
      });
      expect(await after(holding(movedAgain, THEIRS, [down]), move)).toBeUndefined();
    },
  );
  it('answered and not readable: nothing is said of the visit', async () => {
    expect(await after(holding(moved, MINE, [MINE]), move, MINE)).toEqual({ kind: 'unread' });
  });
  it('no clear answer: confirmed when the visit has that time, open while it stands unchanged', async () => {
    expect(await after(holding(moved, MINE), move)).toMatchObject({ kind: 'rescheduled' });
    expect(await after(holding(movedAgain, THEIRS), move)).toMatchObject({ kind: 'time_changed' });
    for (const state of ['SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'SOMETHING_NEW'])
      expect(await after(holding({ [OLD]: { state, at: OTHER } }, OLD), move)).toBeUndefined();
    expect(await after(holding(moved, MINE, [OLD]), move)).toBeUndefined();
  });
});

describe('what a cancel came to', () => {
  const cancelled: Record<string, Row> = {
    [OLD]: { state: 'CANCELLED', at: ASKED },
    [THEIRS]: { state: 'CONFIRMED', at: OTHER },
  };
  it('cancelled and no other visit: confirmed, with or without an answer', async () => {
    for (const answered of [OLD, undefined])
      expect(await after(holding(cancelled, null), cancel, answered)).toMatchObject({
        kind: 'cancelled',
        appointment: { id: OLD },
      });
  });
  it('another visit was set since: that one is shown and nothing is called cancelled', async () => {
    expect(await after(holding(cancelled, THEIRS), cancel, OLD)).toMatchObject({
      kind: 'visit_changed',
      appointment: { id: THEIRS },
    });
  });
});

it('a cancel whose other visits cannot be read: answered, its own read proves it; without an answer it stays open', async () => {
  const rows = { [OLD]: { state: 'CANCELLED', at: ASKED } };
  const down = ['assignments'];
  expect(await after(holding(rows, null, down), cancel, OLD)).toMatchObject({ kind: 'cancelled' });
  expect(await after(holding(rows, null, down), cancel)).toBeUndefined();
});

describe('a stored send whose visit is closed when it is opened again', () => {
  const opened = async (server: ReturnType<typeof holding>, asked: Asked) => {
    const read = await loadAppointment(server.api, OLD, REQUEST);
    if (!read.ok) throw new Error('fixture unreadable');
    return settledByRead(server.api, asked, read.data, REQUEST);
  };
  it('is settled by what the reads show, for each way a visit closes', async () => {
    expect(await opened(holding(moved, MINE), move)).toMatchObject({ kind: 'rescheduled' });
    expect(await opened(holding(movedAgain, THEIRS), move)).toMatchObject({ kind: 'time_changed' });
    expect(await opened(holding(moved, null), move)).toEqual({ kind: 'no_visit' });
    for (const state of ['CANCELLED', 'NO_SHOW'])
      expect(await opened(holding({ [OLD]: { state, at: OTHER } }, null), move)).toMatchObject({
        kind: 'visit_changed',
        appointment: { state },
      });
  });
  it('stays open while the visit stands, in a state this app does not know, or when the job cannot be read', async () => {
    for (const state of ['SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED', 'SOMETHING_NEW'])
      expect(await opened(holding({ [OLD]: { state, at: OTHER } }, OLD), move)).toBeUndefined();
    expect(await opened(holding(moved, MINE, ['assignments']), move)).toBeUndefined();
    expect(await opened(holding(moved, MINE, [MINE]), move)).toBeUndefined();
  });
});

describe('the current state of a visit that was read', () => {
  const view = async (server: ReturnType<typeof holding>, id: string) => {
    const read = await loadAppointment(server.api, id, REQUEST);
    if (!read.ok) throw new Error('not readable');
    return stateNow(server.api, read.data, REQUEST);
  };
  it('is the one that took its place, and never the replaced one', async () => {
    expect(await view(holding(moved, MINE), OLD)).toMatchObject({ id: MINE });
    expect(await view(holding(movedAgain, null), OLD)).toBe('no_visit');
    expect(await view(holding(movedAgain, THEIRS, ['assignments']), OLD)).toBe('unread');
    // replaced once more between the two reads
    expect(await view(holding(movedAgain, MINE), OLD)).toBe('unread');
  });
  it('is itself while it stands, or when it was cancelled and no other can be read', async () => {
    const server = holding(moved, MINE);
    expect(await view(server, MINE)).toMatchObject({ id: MINE });
    expect(server.sent).toHaveLength(1);
    const rows = { [OLD]: { state: 'CANCELLED', at: ASKED } };
    expect(await view(holding(rows, null, ['assignments']), OLD)).toMatchObject({ id: OLD });
  });
});

it('only reads', () => {
  expect(VISIT_NOW_OPERATIONS).toEqual(['getTechnicianAppointment', 'listMyAssignments']);
});
