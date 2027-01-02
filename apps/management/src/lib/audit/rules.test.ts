import { instantOfLocal } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import {
  AUDIT_AREAS,
  type AuditEvent,
  actorLink,
  filterOf,
  filterProblems,
  NO_FILTER,
  isUnfiltered,
  recordLink,
  recordedParts,
} from './rules';

/** The audit history's presentation rules (FIX-MGMT-013 D-2, D-3, D-6). */

const ID = '70000000-0000-4000-8000-000000000001';
const draft = (change: Record<string, string> = {}) => ({
  area: '' as const,
  actorId: '',
  fromLocal: '',
  beforeLocal: '',
  ...change,
});

const event = (change: Partial<AuditEvent> = {}): AuditEvent => ({
  audit_id: ID,
  actor_type: 'user',
  actor_id: ID,
  action: 'role.assign',
  resource_type: 'user',
  resource_id: ID,
  request_id: null,
  correlation_id: null,
  occurred_at: '2026-12-01T10:00:00.000Z',
  reason_recorded: false,
  before_recorded: false,
  after_recorded: false,
  withheld: [],
  ...change,
});

describe('the filter (D-2)', () => {
  it('sends nothing for an empty filter and every given field, the actor lower-cased', () => {
    expect(filterOf(draft())).toEqual({ area: '', actorId: '', from: '', before: '' });
    const filter = filterOf(
      draft({
        area: 'market',
        actorId: ` ${ID.toUpperCase()} `,
        fromLocal: '2026-11-01T08:30',
        beforeLocal: '2026-11-02T08:30',
      }),
    );
    expect(filter).toMatchObject({ area: 'market', actorId: ID });
    expect(filter?.from).toBe(new Date('2026-11-01T08:30').toISOString());
    expect(filter?.before).toBe(new Date('2026-11-02T08:30').toISOString());
  });

  it('refuses an actor that is not an identifier, a time that is not one, and an inverted window', () => {
    expect(filterProblems(draft({ actorId: 'someone@example.test' })).actorId).toBe(
      'This is not a whole account identifier. Copy it from the top of the account’s page, under Accounts and access.',
    );
    expect(filterProblems(draft({ fromLocal: '2026-02-30' }))).toHaveProperty('fromLocal');
    expect(
      filterProblems(draft({ fromLocal: '2026-11-02T00:00', beforeLocal: '2026-11-01T00:00' })),
    ).toEqual({ beforeLocal: 'The end must be later than the start.' });
    expect(
      filterProblems(draft({ fromLocal: '2026-11-01T00:00', beforeLocal: '2026-11-01T00:00' })),
    ).toHaveProperty('beforeLocal');
    expect(filterOf(draft({ actorId: 'x' }))).toBeUndefined();
    expect(instantOfLocal('not a time')).toBeUndefined();
    expect(instantOfLocal('2026-02-30T10:00')).toBeUndefined();
    expect(instantOfLocal('2026-01-01T24:00')).toBeUndefined();
    expect(instantOfLocal('2028-02-29T10:00')).toBe(new Date('2028-02-29T10:00').toISOString());
  });

  it('offers every area the requirement names, and "every area" first', () => {
    expect(AUDIT_AREAS.map((area) => area.code)).toEqual([
      '',
      'user',
      'role_assignment',
      'role_change_request',
      'market',
      'trade',
      'skill',
      'policy_version',
      'audit_event',
    ]);
  });
});

describe('the links (D-3)', () => {
  it('opens an account on its page and the other managed records on their area page', () => {
    expect(recordLink('user', ID)).toBe(`/manage/access/${ID}`);
    expect(recordLink('user', null)).toBeUndefined();
    expect(recordLink('market', ID)).toBe('/manage/markets');
    expect(recordLink('trade', ID)).toBe('/manage/trades');
    expect(recordLink('skill', null)).toBe('/manage/trades');
    expect(recordLink('policy_version', ID)).toBe('/manage/policies');
    expect(recordLink('work_order', ID)).toBeUndefined();
    expect(recordLink(null, null)).toBeUndefined();
  });

  it('links a person who acted, never a system actor or a withheld id', () => {
    expect(actorLink('user', ID)).toBe(`/manage/access/${ID}`);
    expect(actorLink('system', ID)).toBeUndefined();
    expect(actorLink('user', null)).toBeUndefined();
  });
});

describe('what an entry recorded (D-4)', () => {
  it('names only the parts the server says were recorded', () => {
    expect(recordedParts(event())).toEqual([]);
    expect(
      recordedParts(event({ reason_recorded: true, before_recorded: true, after_recorded: true })),
    ).toEqual(['a reason', 'the state before', 'the state after']);
    expect(recordedParts(event({ after_recorded: true }))).toEqual(['the state after']);
  });
});

describe('whether anything is filtered', () => {
  it('compares the four fields, so a form sent empty is no filter', () => {
    expect(isUnfiltered(NO_FILTER)).toBe(true);
    expect(isUnfiltered({ ...NO_FILTER })).toBe(true);
    for (const change of [
      { area: 'market' as const },
      { actorId: ID },
      { from: '2026-01-01T00:00:00.000Z' },
      { before: '2026-01-01T00:00:00.000Z' },
    ])
      expect(isUnfiltered({ ...NO_FILTER, ...change })).toBe(false);
  });
});
