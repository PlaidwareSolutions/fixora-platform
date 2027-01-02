import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { schema, validate } from '../../lib/property-dashboard/contract-schema.test-support';
import { result } from '../../lib/result/fixtures.test-support';
import { CASE_ID, status } from '../../lib/status/fixtures.test-support';
import { STEP_VIEWS } from '../../lib/status/steps';
import { ResultScreenView } from './result-views';

/**
 * FIX-HO-007 at the view level: every section is the server's text, the label and the safety
 * instruction come first, a stop is shown alone, the three not-ready outcomes are normal pages,
 * a stale result keeps its safety text, and nothing the server did not send is shown.
 */
const noop = () => undefined;
type Loaded = Parameters<typeof ResultScreenView>[0]['loaded'];
const ready = (over = result()): Loaded => ({
  kind: 'result',
  status: status({ step: 'READY', status: 'CUSTOMER_DECISION' }),
  result: over,
  at: new Date(0),
});
const notReady = (step: string, over = {}): Loaded => ({
  kind: 'status',
  status: status({ step: step as never, ...over }),
  at: new Date(0),
});
const html = (loaded: Loaded, stale = false): string =>
  renderToStaticMarkup(
    <ResultScreenView
      caseId={CASE_ID}
      loaded={loaded}
      stale={stale}
      onRetry={noop}
      onNext={noop}
    />,
  );
const position = (markup: string, text: string): number => {
  const at = markup.indexOf(text);
  expect(at, text).toBeGreaterThanOrEqual(0);
  return at;
};

describe('AC-01: a ready result renders every section of the response, verbatim', () => {
  it('the fixture is valid against the generated schema', () => {
    expect(validate(schema('PreliminaryResultResponse'), result())).toEqual([]);
  });

  it('shows the label, the safety instruction, the text, how sure, what is not known, the next step, booking and the reviewed notice', () => {
    const markup = html(ready());
    for (const text of [
      'SERVER PRELIMINARY LABEL',
      'SERVER SAFETY INSTRUCTION',
      'SERVER RECOMMENDATION TEXT',
      'SERVER CONFIDENCE',
      'SERVER LIMITS',
      'SERVER NEXT STEP',
      'SERVER BOOKING',
      'SERVER REVIEWED',
    ]) {
      expect(markup, text).toContain(text);
    }
  });

  it('shows no raw code, no source type and no number from the response', () => {
    const markup = html(ready());
    expect(markup).not.toContain('RAW_CODE_NOT_FOR_DISPLAY');
    expect(markup).not.toContain('HUMAN_REVIEWED');
    expect(markup).not.toContain('0.42');
    expect(markup).not.toContain('42%');
  });

  it('the reviewed notice appears only when the server sends one', () => {
    const base = result();
    const without = result({ presentation: { ...base.presentation, reviewed_notice: null } });
    expect(html(ready(without))).not.toContain('result-reviewed');
    expect(html(ready())).toContain('result-reviewed');
  });

  it('shows the reviewer scope as plain paragraphs, escaped, and nothing when there is none', () => {
    const withScope = result({
      scope: { scope_version: 1, content: { summary: 'inspect <b>the</b> blower', n: 4 } },
    });
    const markup = html(ready(withScope));
    expect(markup).toContain('inspect &lt;b&gt;the&lt;/b&gt; blower');
    expect(markup).not.toContain('<b>');
    expect(html(ready())).not.toContain('result-scope');
    expect(html(ready(result({ scope: { scope_version: 1, content: null } })))).not.toContain(
      'result-scope',
    );
  });
});

describe('AC-03: no price, range or estimate', () => {
  it('shows no currency sign or digit from the fixture and no pricing control', () => {
    const markup = html(ready());
    // the page chrome has no digit; the only digits in the markup are attribute values (the case id)
    // the display time of the last read is the device's own and is not part of the response
    const text = markup
      .replace(/<p data-testid="result-updated">.*?<\/p>/, '')
      .replace(/<[^>]*>/g, ' ');
    expect(text).not.toMatch(/[$€£]|\d/);
    expect(markup).not.toMatch(/price|estimate|quote|\bcost\b/i);
  });
});

describe('AC-02: a stop is shown alone, first, with the server text and no result content', () => {
  const stopped = notReady('STOPPED', {
    status: 'CLOSED',
    safety_notice: 'SERVER EMERGENCY TEXT',
  });

  it('is an alert with the server wording, the support path and nothing else', () => {
    const markup = html(stopped);
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('SERVER EMERGENCY TEXT');
    expect(markup).toContain('href="/support"');
    for (const absent of [
      'result-page',
      'result-safety',
      'result-booking',
      'result-next-step',
      'SERVER BOOKING',
      'SERVER NEXT STEP',
      'result-recommendations',
    ]) {
      expect(markup, absent).not.toContain(absent);
    }
  });

  it('a stop wins even when a result was read with it (no result is shown beside a stop)', () => {
    const both: Loaded = {
      kind: 'result',
      status: status({ step: 'STOPPED', status: 'CLOSED', safety_notice: 'SERVER EMERGENCY TEXT' }),
      result: result(),
      at: new Date(0),
    };
    const markup = html(both);
    expect(markup).toContain('SERVER EMERGENCY TEXT');
    expect(markup).not.toContain('SERVER RECOMMENDATION TEXT');
    expect(markup).not.toContain('SERVER SAFETY INSTRUCTION');
    expect(markup).not.toContain('SERVER BOOKING');
  });

  it('a stop with no server wording invents none', () => {
    const markup = html(notReady('STOPPED', { status: 'CLOSED', safety_notice: null }));
    expect(markup).not.toContain('safety-notice');
    expect(markup).toContain('SERVER TITLE STOPPED');
  });
});

describe('AC-04: insufficient evidence, a person at work and a result being prepared are normal pages', () => {
  it.each(['MORE_EVIDENCE', 'WAITING_FOR_PERSON', 'WITH_A_PERSON', 'PREPARING_RESULT'])(
    '%s shows the server step text, no alert and no error styling',
    (step) => {
      const markup = html(notReady(step));
      expect(markup).toContain(`SERVER TITLE ${step}`);
      expect(markup).toContain(`SERVER TEXT ${step}`);
      expect(markup).toContain('data-testid="result-not-ready"');
      expect(markup).not.toContain('role="alert"');
      expect(markup).not.toContain('data-state=');
      expect(markup).toContain(`href="/diagnose/status?case=${CASE_ID}"`);
      // no result sections are shown for a result that does not exist
      expect(markup).not.toContain('result-recommendations');
      expect(markup).not.toContain('SERVER BOOKING');
    },
  );

  it('more evidence offers the way back to capture as a plain link', () => {
    const markup = html(notReady('MORE_EVIDENCE', { status: 'DRAFT' }));
    expect(markup).toContain(`href="/diagnose/capture?case=${CASE_ID}"`);
    expect(html(notReady('WITH_A_PERSON'))).not.toContain('result-action');
  });

  it('the server safety notice of an in-progress case is shown as it came, in the live region', () => {
    const markup = html(notReady('WAITING_FOR_PERSON', { safety_notice: 'SERVER REVIEW WORDING' }));
    expect(markup).toContain('SERVER REVIEW WORDING');
    expect(markup).not.toContain('role="alert"');
  });

  it('an unknown step from a newer server is a neutral page that shows no step text', () => {
    const markup = html(notReady('FROM_A_NEWER_SERVER'));
    expect(markup).toContain('result-neutral');
    expect(markup).not.toContain('SERVER TITLE');
  });

  it('every step of the table has a defined page, and only READY is a result', () => {
    for (const step of Object.keys(STEP_VIEWS)) {
      const markup = html(notReady(step));
      expect(markup, step).toMatch(/result-not-ready|role="alert"/);
      expect(markup, step).not.toContain('result-page');
    }
  });
});

describe('AC-06: a stale result keeps its safety text', () => {
  it('labels the result stale and still carries the safety instruction and the label', () => {
    const markup = html(ready(), true);
    expect(markup).toContain('data-testid="status-stale"');
    expect(markup).toContain('SERVER SAFETY INSTRUCTION');
    expect(markup).toContain('SERVER PRELIMINARY LABEL');
    expect(html(ready(), false)).not.toContain('status-stale');
  });
});

describe('AC-07: the safety instruction comes first', () => {
  it('is the first content of the page, before the label, the summary and everything else', () => {
    const markup = html(ready(), true);
    const safety = position(markup, 'SERVER SAFETY INSTRUCTION');
    for (const later of [
      'SERVER PRELIMINARY LABEL',
      'SERVER RECOMMENDATION TEXT',
      'SERVER CONFIDENCE',
      'SERVER LIMITS',
      'SERVER NEXT STEP',
      'SERVER BOOKING',
      'status-stale',
    ]) {
      expect(safety, later).toBeLessThan(position(markup, later));
    }
    // the page heading is the only thing before it
    expect(markup.indexOf('<h1')).toBeLessThan(safety);
  });

  it('has one polite region holding the label and the stale notice; the stop is an alert', () => {
    const markup = html(ready(), true);
    expect(markup.match(/role="status"/g)).toHaveLength(1);
    expect(markup.match(/aria-live=/g)).toHaveLength(1);
    const start = markup.indexOf('data-testid="result-live"');
    const region = markup.slice(start, markup.indexOf('</div>', start));
    expect(region).toContain('SERVER PRELIMINARY LABEL');
    expect(region).toContain('status-stale');
  });
});

describe('AC-07: the focused safety section announces the sentence itself (M2)', () => {
  it('the section is named by its heading and described by the paragraph with the sentence', () => {
    const markup = html(ready());
    const id = /id="(result-safety-text)"[^>]*data-testid="result-safety-text"/.exec(markup);
    expect(id?.[1]).toBe('result-safety-text');
    expect(markup).toMatch(/<section[^>]*tabindex="-1"[^>]*aria-describedby="result-safety-text"/);
    expect(markup).toMatch(/aria-labelledby="result-safety-heading"/);
    expect(markup).toContain('id="result-safety-heading"');
    // the described element holds the server sentence
    expect(markup).toMatch(/id="result-safety-text"[^>]*>SERVER SAFETY INSTRUCTION</);
  });
});

describe('M5: a stale not-ready or neutral page is labelled', () => {
  it('shows the stale label on the not-ready page and the neutral page, and not when fresh', () => {
    for (const loaded of [
      notReady('WITH_A_PERSON'),
      notReady('FROM_A_NEWER_SERVER'),
      { ...notReady('READY'), kind: 'neutral' as const },
    ]) {
      expect(html(loaded, true)).toContain('data-testid="status-stale"');
      expect(html(loaded, false)).not.toContain('status-stale');
    }
  });

  it('a neutral race page never shows the ready notice', () => {
    const markup = html({ ...notReady('READY'), kind: 'neutral' as const });
    expect(markup).toContain('result-neutral');
    expect(markup).not.toContain('SERVER TITLE READY');
  });
});

describe('AC-08: another wording set renders with no client change', () => {
  it('shows exactly the text of whichever set the server sends', () => {
    const base = result();
    const other = result({
      recommendations: base.recommendations.map((r) => ({ ...r, text: 'APPROVED TEXT' })),
      presentation: {
        ...base.presentation,
        wording_set_id: 'approved',
        release_status: 'GOVERNED',
        preliminary_label: 'APPROVED LABEL',
        safety_instruction: 'APPROVED SAFETY',
      },
    });
    const markup = html(ready(other));
    for (const text of ['APPROVED TEXT', 'APPROVED LABEL', 'APPROVED SAFETY']) {
      expect(markup).toContain(text);
    }
    expect(markup).not.toContain('SERVER SAFETY INSTRUCTION');
  });
});

describe('the actions on a result', () => {
  it('hands the sentence about booking to the slot, which decides whether it is shown', () => {
    const shown = (booking: Parameters<typeof ResultScreenView>[0]['booking']) =>
      renderToStaticMarkup(
        <ResultScreenView
          caseId={CASE_ID}
          loaded={ready()}
          stale={false}
          onRetry={noop}
          onNext={noop}
          booking={booking}
        />,
      );
    expect(shown((notice) => notice)).toContain('SERVER BOOKING');
    const action = shown(() => 'ACTION');
    expect(action).toContain('ACTION');
    expect(action).not.toContain('SERVER BOOKING');
  });

  it('offers progress, the support path and home, and no booking, close or do-it-yourself control', () => {
    const markup = html(ready());
    expect(markup).toContain(`href="/diagnose/status?case=${CASE_ID}"`);
    expect(markup).toContain('href="/support"');
    expect(markup).toContain('This does not look right');
    expect(markup).not.toMatch(/<button/);
    expect(markup).not.toMatch(/href="[^"]*(book|diy|repair|close)/i);
  });
});
