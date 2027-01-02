import { describe, expect, it, vi } from 'vitest';

import type { AppointmentView } from './appointments';
import { loadNewTime, newTimeOf } from './visit-time';
import { deviceZone } from './zoned-time';

const at = (time: string): string => `2030-01-05T${time}:00.000Z`;
const visit = (id: string, start: string, end: string, state = 'CONFIRMED'): AppointmentView => ({
  id,
  state,
  startsAt: at(start),
  endsAt: at(end),
  version: 1,
  requestId: 'r1',
  allowed: ['RESCHEDULE'],
  disclosure: null,
  timeZone: null,
});
const NOW = Date.parse('2030-01-01T00:00:00Z');
const day = { startsAt: at('08:00'), endsAt: at('20:00') };
const mine = visit('mine', '09:00', '11:00');
const times = (answer: ReturnType<typeof newTimeOf>): string[] =>
  answer.kind === 'choices'
    ? answer.starts.map((s) => new Date(s).toISOString().slice(11, 16))
    : [answer.kind];

describe('the times a visit can move to', () => {
  it("stay inside the homeowner's window, leave the current time out and let the visit's own time be reused", () => {
    const home = [{ startsAt: at('09:00'), endsAt: at('12:00') }];
    expect(times(newTimeOf(mine, home, [day], 120, deviceZone(), [mine], NOW))).toEqual([
      '09:30',
      '10:00',
    ]);
  });

  it('another live appointment hides the times that overlap it; an ended one does not', () => {
    const home = [{ startsAt: at('09:00'), endsAt: at('15:00') }];
    const other = visit('other', '11:00', '13:00');
    expect(times(newTimeOf(mine, home, [day], 120, deviceZone(), [mine, other], NOW))).toEqual([
      '13:00',
    ]);
    const ended = visit('other', '11:00', '13:00', 'CANCELLED');
    expect(times(newTimeOf(mine, home, [day], 120, deviceZone(), [mine, ended], NOW))).toContain(
      '11:00',
    );
  });

  it('each way of having no other time is named', () => {
    const exact = [{ startsAt: at('09:00'), endsAt: at('11:00') }];
    const none = (...args: Parameters<typeof newTimeOf>) => newTimeOf(...args);
    expect(none(mine, exact, [day], 120, deviceZone(), [mine], NOW)).toEqual({
      kind: 'none',
      reason: 'only_current',
    });
    expect(none(mine, exact, [], 120, deviceZone(), [mine], NOW)).toEqual({
      kind: 'none',
      reason: 'no_overlap',
    });
    expect(none(mine, exact, [day], 120, deviceZone(), [], Date.parse(at('23:00')))).toEqual({
      kind: 'none',
      reason: 'no_homeowner_time',
    });
  });

  it('only the time it has fits: said only when no other minute does', () => {
    const home = [{ startsAt: at('09:00'), endsAt: at('11:20') }];
    const held = visit('mine', '09:20', '11:20');
    const from = (time: string) =>
      times(newTimeOf(held, home, [day], 120, deviceZone(), [held], Date.parse(at(time))));
    expect(from('09:05')).toEqual(['09:10', '09:15']);
    expect(from('09:17')).toEqual(['09:18', '09:19']);
    expect(from('09:19')).toEqual(['none']);
  });

  it('the gap between two other appointments is a time to move to', () => {
    const home = [{ startsAt: at('10:00'), endsAt: at('15:00') }];
    const others = [visit('before', '09:10', '11:10'), visit('after', '13:10', '15:10')];
    expect(times(newTimeOf(mine, home, [day], 120, deviceZone(), [mine, ...others], NOW))).toEqual([
      '11:10',
    ]);
  });

  it('a failed read is unknown, never "no time"', async () => {
    const call = vi.fn(() =>
      Promise.resolve({
        ok: false,
        failure: { kind: 'network', correlationId: 'c', message: '' },
      }),
    );
    await expect(
      loadNewTime(
        { call } as never,
        (read) => read(),
        mine,
        'c',
        () => NOW,
      ),
    ).resolves.toEqual({ kind: 'unknown' });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('a refusal of the account is said as one, never typed around', async () => {
    const call = () =>
      Promise.resolve({
        ok: false,
        failure: {
          kind: 'api',
          status: 403,
          code: 'IDENTITY_ACCOUNT_RESTRICTED',
          message: '',
          retryable: false,
          details: {},
          correlationId: 'c',
        },
      });
    await expect(
      loadNewTime(
        { call } as never,
        (read) => read(),
        mine,
        'c',
        () => NOW,
      ),
    ).resolves.toEqual({ kind: 'refused', state: 'account_restricted', reference: 'c' });
  });
});
