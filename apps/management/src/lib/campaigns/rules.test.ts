import type { GrowthAudience } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  CAMPAIGN_TYPE,
  GATED_ATTRIBUTES,
  OPEN_ATTRIBUTES,
  actionsFor,
  attributeWords,
  instantOf,
  latestVersion,
  mayApprove,
  nameProblem,
  openAudiences,
  reasonProblem,
  scheduleProblem,
  segmentText,
  stateWords,
  takesValue,
  typeWords,
  usableAudiences,
  valueProblem,
} from './rules';

const AT = '2026-12-01T09:00:00.000Z';
const version = (n: number) => ({
  id: `v${String(n)}`,
  campaign_id: 'c',
  version_number: n,
  audience_definition_id: 'a',
  trigger_type: 'STAFF_SCHEDULED',
  created_at: AT,
});
const audience = (id: string, inUse: boolean, segments: number): GrowthAudience => ({
  id,
  display_name: id,
  created_at: AT,
  in_use: inUse,
  segments: Array.from({ length: segments }, (_, i) => ({
    id: `${id}-s${String(i)}`,
    audience_definition_id: id,
    attribute: 'MARKETING_CONSENT',
    attribute_value: null,
    created_at: AT,
  })),
});

describe('the campaign rules (FIX-MGMT-010 D-4 to D-9)', () => {
  it('offers the three open attributes and never a gated one (AC-4, B2)', () => {
    expect([...OPEN_ATTRIBUTES]).toEqual([
      'OPEN_SERVICE_REGION',
      'MARKETING_CONSENT',
      'COMMUNICATION_PREFERENCE',
    ]);
    expect([...GATED_ATTRIBUTES]).toEqual(['EQUIPMENT_TYPE', 'PAST_SERVICE']);
    for (const gated of GATED_ATTRIBUTES) expect(OPEN_ATTRIBUTES).not.toContain(gated);
    expect(CAMPAIGN_TYPE).toBe('SEASONAL_MAINTENANCE_REMINDER');
  });

  it('puts codes into words and shows an unknown one as the server names it', () => {
    expect(typeWords(CAMPAIGN_TYPE)).toBe('Seasonal maintenance reminder');
    expect(typeWords('OTHER')).toBe('OTHER');
    expect(typeWords('toString')).toBe('toString');
    expect(stateWords('RUNNING')).toBe('Running');
    expect(stateWords('NEW_STATE')).toBe('NEW_STATE');
    expect(attributeWords('PAST_SERVICE')).toBe('Past service');
    expect(attributeWords('constructor')).toBe('constructor');
    expect(segmentText({ attribute: 'MARKETING_CONSENT', attribute_value: null })).toBe(
      'Has given marketing consent',
    );
    expect(segmentText({ attribute: 'COMMUNICATION_PREFERENCE', attribute_value: 'IN_APP' })).toBe(
      'Accepts this channel: IN_APP',
    );
  });

  it('checks a criterion value as the server does: a code or an identifier, never free text', () => {
    expect(takesValue('MARKETING_CONSENT')).toBe(false);
    expect(valueProblem('MARKETING_CONSENT', '')).toBeUndefined();
    expect(valueProblem('MARKETING_CONSENT', 'X')).toBeDefined();
    expect(valueProblem('COMMUNICATION_PREFERENCE', 'IN_APP')).toBeUndefined();
    expect(
      valueProblem('OPEN_SERVICE_REGION', '10000000-0000-4000-8000-000000000001'),
    ).toBeUndefined();
    for (const bad of ['', 'in_app', 'Jane Doe', 'a@b.example', 'A'.repeat(65), '1A']) {
      expect(valueProblem('COMMUNICATION_PREFERENCE', bad), bad).toBeDefined();
    }
    expect(
      valueProblem('OPEN_SERVICE_REGION', '10000000-0000-4000-8000-00000000000A'),
    ).toBeDefined();
  });

  it('checks a name and a reason', () => {
    expect(nameProblem('Spring check')).toBeUndefined();
    expect(nameProblem('   ')).toBeDefined();
    expect(nameProblem('a'.repeat(201))).toBeDefined();
    expect(nameProblem('😀'.repeat(200))).toBeUndefined();
    expect(nameProblem('a\nb')).toBeDefined();
    expect(reasonProblem('why')).toBeUndefined();
    expect(reasonProblem('')).toBeDefined();
    expect(reasonProblem('a'.repeat(1001))).toBeDefined();
    expect(reasonProblem('a\u0007')).toBeDefined();
  });

  it('a criterion goes only to an audience no version names; a version names one with a criterion', () => {
    const all = [
      audience('free', false, 1),
      audience('used', true, 2),
      audience('empty', false, 0),
    ];
    expect(openAudiences(all).map((a) => a.id)).toEqual(['free', 'empty']);
    expect(usableAudiences(all).map((a) => a.id)).toEqual(['free', 'used']);
  });

  it('offers each command only from a state the server accepts it from (B4)', () => {
    const none = {
      addVersion: false,
      validate: false,
      approve: false,
      start: false,
      pause: false,
      complete: false,
    };
    const of = (state: string, versions = [version(1)]) => actionsFor({ state, versions });
    expect(of('DRAFT', [])).toEqual({ ...none, addVersion: true });
    expect(of('DRAFT')).toEqual({ ...none, addVersion: true, validate: true });
    expect(of('VALIDATED')).toEqual({ ...none, approve: true });
    expect(of('SCHEDULED')).toEqual({ ...none, start: true });
    expect(of('RUNNING')).toEqual({ ...none, pause: true, complete: true });
    expect(of('PAUSED')).toEqual({ ...none, complete: true });
    expect(of('COMPLETED')).toEqual(none);
    expect(of('CANCELLED')).toEqual(none);
    expect(of('SOMETHING_NEW')).toEqual(none);
  });

  it('the newest version is the one validated', () => {
    expect(latestVersion({ versions: [] })).toBeUndefined();
    expect(latestVersion({ versions: [version(2), version(3), version(1)] })?.id).toBe('v3');
  });

  it('never offers the approval to the creator, the validator or an unknown person (AC-3, B1)', () => {
    const record = { created_by_user_id: 'creator', validated_by_user_id: 'validator' };
    expect(mayApprove(record, 'creator')).toBe(false);
    expect(mayApprove(record, 'validator')).toBe(false);
    expect(mayApprove(record, undefined)).toBe(false);
    expect(mayApprove(record, 'second')).toBe(true);
  });

  it('a run is scheduled for a real minute of the computer (US Central here), in the future', () => {
    expect(instantOf('2027-03-01', '09:30')).toBe('2027-03-01T15:30:00.000Z');
    expect(instantOf('2027-07-01', '09:30')).toBe('2027-07-01T14:30:00.000Z');
    // the hour the clocks jump over
    expect(instantOf('2027-03-14', '02:30')).toBeUndefined();
    expect(instantOf('2027-02-30', '09:30')).toBeUndefined();
    expect(instantOf('2027-03-01', '24:00')).toBeUndefined();
    expect(instantOf('01/03/2027', '09:30')).toBeUndefined();
    const now = new Date('2027-03-01T15:30:00.000Z');
    expect(scheduleProblem('2027-03-01', '09:31', now)).toBeUndefined();
    expect(scheduleProblem('2027-03-01', '09:30', now)).toBe('The run must be in the future.');
    expect(scheduleProblem('2027-02-28', '23:59', now)).toBe('The run must be in the future.');
    expect(scheduleProblem('2028-03-12', '02:30', now)).toBe(
      'This time does not exist: the clocks go forward.',
    );
    expect(scheduleProblem('', '', now)).toBe('Give a date and a time that exist.');
  });
});
