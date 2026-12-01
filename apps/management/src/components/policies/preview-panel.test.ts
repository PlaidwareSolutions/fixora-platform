import { describe, expect, it } from 'vitest';

import { type PreviewText, previewOf } from './preview-panel';

const base: PreviewText = {
  subjectType: 'property',
  subjectId: 'p-1',
  country: '',
  state: '',
  market: '',
  serviceRegion: '',
  trade: '',
  context: '',
};
const MARKET = '30000000-0000-4000-8000-000000000001';

describe('the simulation request (FIX-MGMT-005 D-7)', () => {
  it('sends the subject, only the levels given, and the context object', () => {
    expect(previewOf({ ...base, country: 'US', context: '{"a":1}' })).toEqual({
      ok: true,
      body: {
        subject_type: 'property',
        subject_id: 'p-1',
        scope: { country: 'US' },
        context: { a: 1 },
      },
    });
    expect(previewOf(base)).toMatchObject({ ok: true, body: { scope: {}, context: {} } });
    // trade is its own dimension: no geography level is needed above it
    expect(previewOf({ ...base, trade: 'plumbing' })).toMatchObject({
      ok: true,
      body: { scope: { trade: 'plumbing' } },
    });
  });

  it('refuses a path with a missing ancestor (ADR-0010 PE-3)', () => {
    expect(previewOf({ ...base, state: 'US-TX' })).toMatchObject({ ok: false, field: 'country' });
    expect(previewOf({ ...base, country: 'US', market: MARKET }).ok).toBe(false);
    expect(previewOf({ ...base, country: 'US', state: 'US-TX', market: MARKET }).ok).toBe(true);
  });

  it('refuses a malformed subject, identifier or context', () => {
    expect(previewOf({ ...base, subjectType: 'Property' }).ok).toBe(false);
    expect(previewOf({ ...base, subjectId: ' ' }).ok).toBe(false);
    expect(previewOf({ ...base, country: 'US', state: 'US-TX', market: 'not-a-uuid' }).ok).toBe(
      false,
    );
    expect(previewOf({ ...base, context: '{' })).toEqual({
      ok: false,
      field: 'context',
      problem: 'The context is not valid JSON.',
    });
    expect(previewOf({ ...base, subjectType: 'Property' })).toMatchObject({ field: 'subjectType' });
    expect(previewOf({ ...base, context: '[1]' }).ok).toBe(false);
    expect(previewOf({ ...base, context: 'null' }).ok).toBe(false);
  });
});
