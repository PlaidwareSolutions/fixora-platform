import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { BRIEF_OPERATIONS, cleanText, loadBrief, parseBrief, safeMediaUrl } from './brief';

const REQ = '99999999-9999-4999-8999-999999999999';
const NOW = Date.parse('2030-01-01T00:00:00Z');
const FUTURE = '2030-01-01T00:05:00Z';

const ready = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  state: 'READY',
  label: 'PRELIMINARY',
  technician_confirmed: false,
  request_id: REQ,
  safety: { notice: 'If you smell gas, leave and call the gas company.' },
  recommendations: [{ text: 'Inspect the igniter.', source_type: 'AI_MODEL', confidence: 0.7 }],
  presentation: {
    wording_set_id: 'WS',
    wording_version: 1,
    release_status: 'PLACEHOLDER',
    preliminary_label: 'Preliminary result',
    confidence_notice: 'Confidence is limited.',
    limitations_notice: 'This is not a diagnosis.',
    reviewed_notice: null,
  },
  scope: null,
  equipment: { category_key: 'WATER_HEATER', model: 'M-1', serial: null },
  area: { postal_code: '77406', service_region_id: '88888888-8888-4888-8888-888888888888' },
  property_context: {
    systems: [{ category_key: 'PLUMBING' }],
    facts: [{ subject: 'system', attribute: 'age_years', value: 12, status: 'CURRENT' }],
  },
  media: { state: 'NOT_RELEASED', assets: [] },
  ...over,
});
const asset = (over: Record<string, unknown> = {}) => ({
  asset_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  content_type: 'image/jpeg',
  read_url: 'https://store.example/o/1?sig=abc',
  expires_at: FUTURE,
  ...over,
});
const parse = (raw: unknown) => parseBrief(raw, REQ, NOW);
const brief = (raw: unknown) => {
  const answer = parse(raw);
  if (answer.kind !== 'ready') throw new Error(`expected ready, got ${answer.kind}`);
  return answer.brief;
};

describe('parseBrief: a valid body (FIX-TECH-006 Part B)', () => {
  it('reads exactly the contract fields', () => {
    const b = brief(ready());
    expect(b.safetyNotice).toContain('gas');
    expect(b.recommendations).toEqual([{ text: 'Inspect the igniter.' }]);
    expect(b.presentation?.confidenceNotice).toBe('Confidence is limited.');
    expect(b.equipment).toEqual({ category: 'WATER_HEATER', model: 'M-1', serial: null });
    expect(b.postalCode).toBe('77406');
    expect(b.systems).toEqual(['PLUMBING']);
    expect(b.facts).toEqual([
      { subject: 'system', attribute: 'age_years', value: '12', status: 'CURRENT' },
    ]);
    expect(b.media).toBeNull();
    expect(JSON.stringify(b)).not.toMatch(/WS|PLACEHOLDER|8888|0\.7/);
  });
  it('declares one read-only operation', () => {
    expect(BRIEF_OPERATIONS).toEqual(['getTechnicianDiagnosticBrief']);
  });
});

describe('parseBrief: the header fails closed', () => {
  it.each([
    ['not an object', 'x'],
    ['null', null],
    ['an array', []],
    ['an empty object', {}],
    ['an unknown state', ready({ state: 'DONE' })],
    [
      'a missing state',
      (() => {
        const r = ready();
        delete r.state;
        return r;
      })(),
    ],
    ['a wrong label', ready({ label: 'FINAL' })],
    ['a confirmed brief', ready({ technician_confirmed: true })],
    [
      'a missing confirmation flag',
      (() => {
        const r = ready();
        delete r.technician_confirmed;
        return r;
      })(),
    ],
    [
      'a request id of another request',
      ready({ request_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
    ],
    ['a missing request id', ready({ request_id: undefined })],
    ['a scope that is not null', ready({ scope: 'Replace the heater' })],
    [
      'an absent scope',
      (() => {
        const r = ready();
        delete r.scope;
        return r;
      })(),
    ],
    ['no safety section', ready({ safety: undefined })],
    ['a null safety section', ready({ safety: null })],
    ['a non-string notice', ready({ safety: { notice: 5 } })],
    ['an empty notice', ready({ safety: { notice: '   ' } })],
    ['a notice that is only controls', ready({ safety: { notice: '\u0000‮' } })],
  ])('%s is unreadable', (_name, raw) => {
    expect(parse(raw)).toEqual({ kind: 'unreadable' });
  });
  it('a request id matches case-insensitively', () => {
    expect(parse(ready({ request_id: REQ.toUpperCase() })).kind).toBe('ready');
  });
});

describe('parseBrief: STOPPED is the safety notice alone', () => {
  it('reads nothing but the notice, even when the body carries more', () => {
    const answer = parse(
      ready({
        state: 'STOPPED',
        media: { state: 'AVAILABLE', assets: [asset()] },
        recommendations: [{ text: 'LEAK', source_type: 'x', confidence: null }],
      }),
    );
    expect(answer).toEqual({
      kind: 'stopped',
      notice: 'If you smell gas, leave and call the gas company.',
    });
    expect(JSON.stringify(answer)).not.toMatch(/LEAK|store\.example|WATER_HEATER|77406/);
  });
  it('a stopped body with no usable notice is unreadable, never an empty safety view', () => {
    expect(parse({ state: 'STOPPED' })).toEqual({ kind: 'unreadable' });
    expect(parse({ state: 'STOPPED', safety: { notice: '' } })).toEqual({ kind: 'unreadable' });
  });
});

describe('parseBrief: each section fails closed on its own', () => {
  it.each([
    ['absent', undefined],
    ['null', null],
    ['a string', 'x'],
    ['an array', []],
    [
      'a missing field',
      { preliminary_label: 'a', confidence_notice: 'b', limitations_notice: 'c' },
    ],
    [
      'a non-string field',
      {
        preliminary_label: 1,
        confidence_notice: 'b',
        limitations_notice: 'c',
        reviewed_notice: null,
      },
    ],
    [
      'an empty field',
      {
        preliminary_label: 'a',
        confidence_notice: '',
        limitations_notice: 'c',
        reviewed_notice: null,
      },
    ],
    [
      'an over-long field',
      {
        preliminary_label: 'a',
        confidence_notice: 'x'.repeat(5000),
        limitations_notice: 'c',
        reviewed_notice: null,
      },
    ],
  ])('presentation %s: no governed words and therefore no recommendations', (_n, presentation) => {
    const b = brief(ready({ presentation }));
    expect(b.presentation).toBeNull();
    expect(b.recommendations).toEqual([]);
    expect(b.safetyNotice).not.toBe('');
  });
  it('a reviewed notice is kept when a string and dropped as a whole presentation when malformed', () => {
    const p = { ...(ready().presentation as object), reviewed_notice: 'Reviewed by a person.' };
    expect(brief(ready({ presentation: p })).presentation?.reviewedNotice).toBe(
      'Reviewed by a person.',
    );
    expect(brief(ready({ presentation: { ...p, reviewed_notice: 3 } })).presentation).toBeNull();
    expect(
      brief(ready({ presentation: { ...p, reviewed_notice: undefined } })).presentation,
    ).toBeNull();
  });
  it.each([
    ['absent', undefined],
    ['null', null],
    ['an object', {}],
    ['a string', 'x'],
  ])('recommendations %s: none shown', (_n, recommendations) => {
    expect(brief(ready({ recommendations })).recommendations).toEqual([]);
  });
  it('a malformed recommendation is dropped alone; the others stay', () => {
    const good = { text: 'Good', source_type: 'AI_MODEL', confidence: null };
    const b = brief(
      ready({
        recommendations: [
          good,
          { text: 5, source_type: 'x', confidence: null },
          { text: 'No source', confidence: null },
          { text: 'Bad confidence', source_type: 'x', confidence: '0.9' },
          { text: 'Infinite', source_type: 'x', confidence: Infinity },
          null,
          'str',
        ],
      }),
    );
    expect(b.recommendations).toEqual([{ text: 'Good' }]);
  });
  it.each([
    ['absent', undefined],
    ['null (the server says there is none)', null],
    ['a missing field', { category_key: 'A', model: null }],
    ['an empty category', { category_key: '', model: null, serial: null }],
    ['a numeric model', { category_key: 'A', model: 4, serial: null }],
    ['an undefined serial', { category_key: 'A', model: null, serial: undefined }],
  ])('equipment %s: not shown', (_n, equipment) => {
    expect(brief(ready({ equipment })).equipment).toBeNull();
  });
  it.each([
    ['absent', undefined],
    ['a string', 'x'],
    ['a bad region id', { postal_code: '77406', service_region_id: 'nope' }],
    ['a missing region', { postal_code: '77406' }],
    ['a numeric postal code', { postal_code: 77406, service_region_id: null }],
  ])('area %s: not shown', (_n, area) => {
    expect(brief(ready({ area })).postalCode).toBeNull();
  });
  it('a null postal code is no area, and a null region is fine', () => {
    expect(
      brief(ready({ area: { postal_code: null, service_region_id: null } })).postalCode,
    ).toBeNull();
    expect(
      brief(ready({ area: { postal_code: '77407', service_region_id: null } })).postalCode,
    ).toBe('77407');
  });
  it('property context: absent, malformed and partly malformed', () => {
    expect(brief(ready({ property_context: undefined })).facts).toEqual([]);
    expect(brief(ready({ property_context: 'x' })).systems).toEqual([]);
    const b = brief(
      ready({
        property_context: {
          systems: [{ category_key: 'HVAC' }, { category_key: 4 }, {}, null],
          facts: [
            { subject: 'property', attribute: 'roof', value: true, status: 'CURRENT' },
            { subject: 'equipment', attribute: 'note', value: null, status: 'CURRENT' },
            { subject: 'household', attribute: 'x', value: 'y', status: 'CURRENT' },
            { subject: 'system', attribute: 'x', value: { a: 1 }, status: 'CURRENT' },
            { subject: 'system', attribute: 'x', value: 'y' },
            { subject: 'system', attribute: '', value: 'y', status: 'CURRENT' },
            { subject: 'system', attribute: 'x', value: NaN, status: 'CURRENT' },
          ],
        },
      }),
    );
    expect(b.systems).toEqual(['HVAC']);
    expect(b.facts.map((f) => [f.subject, f.attribute, f.value])).toEqual([
      ['property', 'roof', 'Yes'],
      ['equipment', 'note', null],
    ]);
  });
});

describe('parseBrief: media stays dark unless the released shape is valid in full', () => {
  const media = (assets: unknown[], state = 'AVAILABLE') => ready({ media: { state, assets } });
  it('a valid released asset is read', () => {
    const items = brief(media([asset(), asset({ content_type: 'video/mp4' })])).media;
    expect(items?.map((i) => i.kind)).toEqual(['image', 'video']);
    expect(items?.[0]?.url).toBe('https://store.example/o/1?sig=abc');
  });
  it.each([
    ['NOT_RELEASED', media([], 'NOT_RELEASED')],
    ['NOT_RELEASED with a link anyway', media([asset()], 'NOT_RELEASED')],
    ['AVAILABLE with no assets', media([])],
    ['an unknown state', media([asset()], 'MAYBE')],
    ['absent', ready({ media: undefined })],
    ['null', ready({ media: null })],
    ['a string', ready({ media: 'x' })],
    ['assets not an array', ready({ media: { state: 'AVAILABLE', assets: {} } })],
    [
      'one malformed asset among valid ones',
      media([asset(), asset({ read_url: 'http://x.example/' })]),
    ],
    ['a non-object asset', media([asset(), 'x'])],
    ['a bad asset id', media([asset({ asset_id: 'nope' })])],
    ['a missing asset id', media([asset({ asset_id: undefined })])],
    ['a non-media content type', media([asset({ content_type: 'text/html' })])],
    ['a script content type', media([asset({ content_type: 'image/<script>' })])],
    ['an unparseable expiry', media([asset({ expires_at: 'soon' })])],
    ['an expired link', media([asset({ expires_at: '2029-12-31T23:59:59Z' })])],
    ['an expiry that is now', media([asset({ expires_at: '2030-01-01T00:00:00Z' })])],
    ['a missing expiry', media([asset({ expires_at: undefined })])],
  ])('%s: nothing media-shaped', (_n, raw) => {
    expect(brief(raw).media).toBeNull();
  });
});

describe('safeMediaUrl', () => {
  it.each([
    'http://store.example/x',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    'blob:https://x/y',
    'ftp://x/y',
    '//store.example/x',
    '/relative',
    'https://user:pw@store.example/x',
    'https://store.example/a b',
    'https://store.example/\u0000',
    'https://store.example/x\n',
    '',
    5,
    null,
    undefined,
    `https://store.example/${'a'.repeat(5000)}`,
  ])('refuses %j', (value) => {
    expect(safeMediaUrl(value)).toBeUndefined();
  });
  it('keeps an https link', () => {
    expect(safeMediaUrl('https://store.example/o?sig=1')).toBe('https://store.example/o?sig=1');
  });
});

describe('cleanText: hostile server strings become plain text', () => {
  it('removes controls and bidirectional overrides, trims, and bounds length', () => {
    expect(cleanText('a\u0000b‮c⁦d‏e\u0085', 50)).toBe('abcde');
    expect(cleanText('  hi  ', 50)).toBe('hi');
    expect(cleanText('x'.repeat(51), 50)).toBeUndefined();
    expect(cleanText(7, 50)).toBeUndefined();
    expect(cleanText('', 50)).toBeUndefined();
  });
  it('leaves markup and entities as characters for React to escape', () => {
    expect(cleanText('<script>alert(1)</script> &amp;', 100)).toBe(
      '<script>alert(1)</script> &amp;',
    );
  });
});

const failure = (status: number, code: string): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'text the app never reads',
    retryable: false,
    details: {},
    correlationId: 'ref-1',
  } satisfies ApiFailure,
});
const ok = (data: unknown): ApiResult<unknown> => ({
  ok: true,
  status: 200,
  data,
  replayed: false,
  correlationId: 'c',
});
function scripted(answer: ApiResult<unknown>) {
  const calls: { operation: string; options: unknown }[] = [];
  return {
    calls,
    api: {
      call: (operation: string, options: unknown) => {
        calls.push({ operation, options });
        return Promise.resolve(answer);
      },
    } as never,
  };
}

describe('loadBrief maps the answers only by status and code (never the message)', () => {
  it('reads the one operation with the request id', async () => {
    const s = scripted(ok(ready()));
    const out = await loadBrief(s.api, REQ, 'c1', NOW);
    expect(s.calls).toEqual([
      {
        operation: 'getTechnicianDiagnosticBrief',
        options: { params: { requestId: REQ }, correlationId: 'c1' },
      },
    ]);
    expect(out.ok && out.data.kind).toBe('ready');
  });
  it('a 200 that cannot be trusted is unreadable', async () => {
    const out = await loadBrief(scripted(ok({ state: 'READY' })).api, REQ, 'c', NOW);
    expect(out.ok && out.data).toEqual({ kind: 'unreadable' });
  });
  it.each(['FULFILLMENT_ACTOR_NOT_PERMITTED', 'AUTH_FORBIDDEN', 'SOMETHING_NEW'])(
    'a 403 %s is the neutral refusal',
    async (code) => {
      const out = await loadBrief(scripted(failure(403, code)).api, REQ, 'c', NOW);
      expect(out.ok && out.data).toEqual({ kind: 'refused' });
    },
  );
  it('409 DIAGNOSIS_RESULT_NOT_READY is a safe not-ready state', async () => {
    const out = await loadBrief(
      scripted(failure(409, 'DIAGNOSIS_RESULT_NOT_READY')).api,
      REQ,
      'c',
      NOW,
    );
    expect(out.ok && out.data).toEqual({ kind: 'not_ready' });
  });
  it.each([
    [409, 'SOME_OTHER_CONFLICT'],
    [404, 'NOT_FOUND'],
    [503, 'DIAGNOSIS_STORAGE_UNAVAILABLE'],
    [500, 'INTERNAL_UNEXPECTED'],
    [401, 'AUTH_REQUIRED'],
  ])('%s %s stays a failure, never a not-ready or refusal claim', async (status, code) => {
    const out = await loadBrief(scripted(failure(status, code)).api, REQ, 'c', NOW);
    expect(out.ok).toBe(false);
  });
});
