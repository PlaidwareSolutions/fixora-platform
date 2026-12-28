import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { type BriefAnswer, type BriefView, parseBrief } from '../lib/brief';
import { BriefBody, BriefContent } from './brief';

const REQ = '99999999-9999-4999-8999-999999999999';
const NOW = Date.parse('2030-01-01T00:00:00Z');
const retry = () => undefined;
const html = (answer: BriefAnswer) =>
  renderToStaticMarkup(<BriefBody answer={answer} onRetry={retry} />);

const view = (over: Partial<BriefView> = {}): BriefView => ({
  safetyNotice: 'If you smell gas, leave.',
  presentation: {
    preliminaryLabel: 'Preliminary result',
    confidenceNotice: 'Confidence is limited.',
    limitationsNotice: 'Not a diagnosis.',
    reviewedNotice: null,
  },
  recommendations: [{ text: 'Inspect the igniter.' }],
  equipment: { category: 'WATER_HEATER', model: 'M-1', serial: 'S-9' },
  postalCode: '77406',
  systems: ['PLUMBING'],
  facts: [{ subject: 'system', attribute: 'age_years', value: '12', status: 'CURRENT' }],
  media: null,
  ...over,
});

describe('the ready brief (FIX-TECH-006)', () => {
  it('puts the safety text first, then the preliminary result, then the context', () => {
    const out = html({ kind: 'ready', brief: view() });
    const at = (needle: string) => out.indexOf(needle);
    expect(at('If you smell gas')).toBeGreaterThan(-1);
    expect(at('If you smell gas')).toBeLessThan(at('Inspect the igniter.'));
    expect(at('Inspect the igniter.')).toBeLessThan(at('Water heater'));
    expect(at('Plumbing')).toBeGreaterThan(-1);
    expect(out).toContain('not a confirmed finding and not a scope of work');
    expect(out).toContain('Preliminary result');
    expect(out).toContain('Confidence is limited.');
    expect(out).toContain('Not a diagnosis.');
    expect(out).toContain('77406');
    expect(out).toContain('System: age_years: 12 (');
  });
  it('the steps of the job come after the safety text, and never with a brief that says stop', () => {
    const ready = renderToStaticMarkup(
      <BriefBody answer={{ kind: 'ready', brief: view() }} onRetry={retry} requestId={REQ} />,
    );
    expect(ready.indexOf('data-testid="job-steps"')).toBeGreaterThan(
      ready.indexOf('If you smell gas'),
    );
    const stopped = renderToStaticMarkup(
      <BriefBody
        answer={{ kind: 'stopped', notice: 'Stop. Do not travel.' }}
        onRetry={retry}
        requestId={REQ}
      />,
    );
    expect(stopped).toContain('Do not travel');
    expect(stopped).not.toContain('job-steps');
  });
  it('the safety section is described by its sentence and can take focus', () => {
    const out = html({ kind: 'ready', brief: view() });
    expect(out).toContain('aria-labelledby="safety-heading"');
    expect(out).toContain('aria-describedby="safety-notice"');
    expect(out).toContain('tabindex="-1"');
  });
  it('shows no price, address, link, writable control or time', () => {
    const out = html({ kind: 'ready', brief: view() });
    expect(out).not.toMatch(/\$|<a [^>]*href="(?!\/schedule")|<input|<textarea|<select|<time/i);
    expect(out).not.toMatch(/price|estimate|quote|street/i);
  });
  it('without governed wording, no recommendation reaches the screen', () => {
    const out = html({ kind: 'ready', brief: view({ presentation: null, recommendations: [] }) });
    expect(out).toContain('If you smell gas');
    expect(out).not.toContain('Inspect the igniter.');
    expect(out).toContain('not a confirmed finding');
  });
  it('an empty context renders no context section', () => {
    const out = html({
      kind: 'ready',
      brief: view({ equipment: null, postalCode: null, systems: [], facts: [] }),
    });
    expect(out).not.toContain('Property context');
  });
  it('a null fact value says it is not stated', () => {
    const out = html({
      kind: 'ready',
      brief: view({
        facts: [{ subject: 'property', attribute: 'roof', value: null, status: 'CURRENT' }],
      }),
    });
    expect(out).toContain('Not stated');
  });
});

describe('the dark media state implies nothing', () => {
  const dark = html({ kind: 'ready', brief: view({ media: null }) });
  it('renders no tile, heading, placeholder or count', () => {
    expect(dark).not.toMatch(/media|photo|video|audio|<img|<video|<audio|attachment/i);
  });
});

describe('released media (valid in full only)', () => {
  const items = parseBrief(
    {
      state: 'READY',
      label: 'PRELIMINARY',
      technician_confirmed: false,
      request_id: REQ,
      safety: { notice: 'Careful.' },
      scope: null,
      media: {
        state: 'AVAILABLE',
        assets: [
          {
            asset_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            content_type: 'image/png',
            read_url: 'https://store.example/o/1?sig=1',
            expires_at: '2030-01-01T00:05:00Z',
          },
        ],
      },
    },
    REQ,
    NOW,
  );
  it('renders an image tile from the validated link, with no link element and no referrer', () => {
    if (items.kind !== 'ready') throw new Error('expected ready');
    const out = renderToStaticMarkup(<BriefContent brief={items.brief} />);
    expect(out).toContain('<img');
    expect(out).toContain('src="https://store.example/o/1?sig=1"');
    expect(out).toContain('referrerPolicy="no-referrer"');
    expect(out).not.toMatch(/<a /);
  });
});

describe('the stopped state is the safety notice alone', () => {
  it('shows only the notice and a way back', () => {
    const out = html({ kind: 'stopped', notice: 'Stop. Leave the home.' });
    expect(out).toContain('Stop. Leave the home.');
    expect(out).not.toMatch(
      /Preliminary|result|context|equipment|media|Check for an update|<button/i,
    );
  });
});

describe('refusal and not-ready claim nothing they cannot prove', () => {
  it('the refusal names no reason and offers no retry', () => {
    const out = html({ kind: 'refused' });
    expect(out).toContain('This brief is not available to you');
    expect(out).not.toMatch(
      /assign|cancel|ended|suspend|removed|permission|another technician|company|account|<button/i,
    );
  });
  it('not ready is calm, blames nobody and offers a retry', () => {
    const out = html({ kind: 'not_ready' });
    expect(out).toContain('not ready yet');
    expect(out).toContain('Try again');
    expect(out).not.toMatch(/error|failed|fault|stopped|safety|homeowner|diagnos/i);
  });
  it('an unreadable answer shows nothing of it', () => {
    const out = html({ kind: 'unreadable' });
    expect(out).toContain('could not be shown');
    expect(out).not.toMatch(/Preliminary|safety/i);
  });
});

describe('hostile server strings render as text', () => {
  const hostile =
    '<script>alert(1)</script><img src=x onerror=alert(1)> javascript:alert(1) &lt;b&gt;';
  it('escapes every string field', () => {
    const out = renderToStaticMarkup(
      <BriefContent
        brief={view({
          safetyNotice: hostile,
          recommendations: [{ text: hostile }],
          presentation: {
            preliminaryLabel: hostile,
            confidenceNotice: hostile,
            limitationsNotice: hostile,
            reviewedNotice: hostile,
          },
          equipment: { category: hostile, model: hostile, serial: hostile },
          postalCode: hostile,
          systems: [hostile],
          facts: [{ subject: 'system', attribute: hostile, value: hostile, status: hostile }],
        })}
      />,
    );
    expect(out).not.toMatch(/<script|<img|onerror=alert\(1\)>/);
    expect(out).toContain('&lt;script&gt;');
  });
});

describe('FIX-TECH-007 D-1: from the brief to the findings of the same job', () => {
  const withId = (answer: BriefAnswer, requestId: string) =>
    renderToStaticMarkup(<BriefBody answer={answer} onRetry={retry} requestId={requestId} />);
  it('the ready and not-ready brief link to the findings; the link is built from a UUID only', () => {
    expect(withId({ kind: 'ready', brief: view() }, REQ)).toContain(`href="/jobs/${REQ}/findings"`);
    expect(withId({ kind: 'not_ready' }, REQ)).toContain(`href="/jobs/${REQ}/findings"`);
    expect(withId({ kind: 'ready', brief: view() }, '../x')).not.toContain('/findings');
  });
  it('a stopped, refused or unreadable brief offers no other control', () => {
    for (const answer of [
      { kind: 'stopped', notice: 'Stop.' },
      { kind: 'refused' },
      { kind: 'unreadable' },
    ] as BriefAnswer[]) {
      expect(withId(answer, REQ)).not.toContain('/findings');
    }
  });
});
