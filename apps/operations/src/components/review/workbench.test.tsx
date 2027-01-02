import type { DiagnosticEvidenceResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createDraftStore } from '@fixora/staff-shell';
import { CASE_ID, ME, OTHER, REVIEW_ID, entry } from '../../lib/review/fixtures';
import type { ReviewDeps } from '../../lib/review/review-api';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { ShellContext } from '../../lib/shell-context';
import { closeStatement } from './action-forms';
import { EvidenceList } from './evidence-panel';
import { afterStep } from './labels';
import { ReviewNotice } from './review-notice';
import { WorkbenchBody } from './review-workbench';

/**
 * The workbench body for each offer (FIX-OPSW-005 AC-05 to AC-09, AC-12), rendered to static markup.
 * What is not offered is absent from the markup, whatever else is on the page. The effects (reads,
 * timers) are proved in the browser suite.
 */
const noop = (): void => undefined;

function body(
  overrides: Parameters<typeof entry>[0] = {},
  options: {
    userId?: string | undefined;
    appEnv?: 'development' | 'production';
    degraded?: boolean;
    drafts?: Record<string, string>;
    lastCommand?: string;
  } = {},
): string {
  const { services } = testServices(scriptedProvider(), {
    ...CONFIGURED,
    appEnv: options.appEnv ?? 'development',
  });
  for (const [key, value] of Object.entries(options.drafts ?? {})) services.drafts.set(key, value);
  const deps = { drafts: createDraftStore(() => 0) } as unknown as ReviewDeps;
  return render(
    services,
    <ShellContext.Provider
      value={{
        userId: 'userId' in options ? options.userId : ME,
        degraded: options.degraded === true ? 'unavailable' : undefined,
      }}
    >
      <WorkbenchBody
        entry={entry(overrides)}
        userId={'userId' in options ? options.userId : ME}
        deps={deps}
        onDone={noop}
        onRefetch={noop}
        onBlock={noop}
        onNotice={noop}
        onSend={noop}
        notice={undefined}
        lastCommand={options.lastCommand}
      />
    </ShellContext.Provider>,
  );
}

const has = (markup: string, action: string): boolean => markup.includes(`data-action="${action}"`);

describe('WorkbenchBody offers', () => {
  it('a waiting review: start, and no way to conclude', () => {
    const markup = body({ status: 'REQUESTED', reviewer_user_id: null });
    expect(has(markup, 'start')).toBe(true);
    for (const other of ['safety-close', 'conclude', 'send-back', 'complete']) {
      expect(has(markup, other), other).toBe(false);
    }
    expect(markup).toContain('Not started');
  });

  it('a refused or escalated case: the safety close only, and it says why (AC-05; B1, B2, B6)', () => {
    for (const overrides of [
      { hold_reasons: ['SAFETY_CHECK_REFUSED' as const] },
      { safety_escalation_recorded: true },
      { safety_escalation_recorded: true, hold_reasons: ['NO_ACTIVE_SAFETY_POLICY' as const] },
    ]) {
      const markup = body(overrides);
      expect(has(markup, 'safety-close')).toBe(true);
      for (const other of ['conclude', 'send-back', 'complete', 'start']) {
        expect(has(markup, other), `${other} ${JSON.stringify(overrides)}`).toBe(false);
      }
      expect(markup).toContain('data-testid="safety-only"');
      expect(markup).toContain('never sent to AI');
    }
  });

  it('a case held for a person with evidence: the written result and the send-back (AC-06)', () => {
    const markup = body({ hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'] });
    expect(has(markup, 'conclude')).toBe(true);
    expect(has(markup, 'send-back')).toBe(true);
    expect(has(markup, 'safety-close')).toBe(false);
    expect(has(markup, 'complete')).toBe(false);
    expect(markup).toContain('data-testid="usable-count">1<');
  });

  it('with no usable upload the safety close is offered with the send-back, and the copy promises no send-back (M1)', () => {
    const markup = body({ hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'], usable_media_count: 0 });
    expect(has(markup, 'safety-close')).toBe(true);
    expect(has(markup, 'send-back')).toBe(true);
    expect(markup).toContain('Fixora refuses it once its limit is reached');
    // the close says it is for a case held for a person, not a refused one
    const withDrafts = body(
      { hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'], usable_media_count: 0 },
      {},
    );
    expect(withDrafts).toContain('id="guidance-id"');
  });

  it('while a result is allowed, or an upload is arriving, the safety close is not offered (M1)', () => {
    expect(has(body({ hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'] }), 'safety-close')).toBe(false);
    expect(
      has(
        body({
          hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'],
          usable_media_count: 0,
          uploads_in_progress_count: 1,
        }),
        'safety-close',
      ),
    ).toBe(false);
  });

  it('with no usable upload the written result is not offered and the text says why; send-back stays (B3)', () => {
    const markup = body({ hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'], usable_media_count: 0 });
    expect(has(markup, 'conclude')).toBe(false);
    expect(has(markup, 'send-back')).toBe(true);
    expect(markup).toContain('data-testid="result-not-offered"');
    expect(markup).toContain('no verified, processed upload');
    expect(markup).toContain('data-testid="usable-count">0<');
  });

  it('with an upload arriving the written result is not offered and the text says why (B4)', () => {
    const markup = body({
      hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED'],
      usable_media_count: 3,
      uploads_in_progress_count: 2,
    });
    expect(has(markup, 'conclude')).toBe(false);
    expect(markup).toContain('an upload is still arriving');
    expect(markup).toContain('data-testid="arriving-count">2<');
  });

  it('an ordinary review: complete and send-back (AC-07)', () => {
    const markup = body();
    expect(has(markup, 'complete')).toBe(true);
    expect(has(markup, 'send-back')).toBe(true);
    expect(has(markup, 'conclude')).toBe(false);
    expect(has(markup, 'safety-close')).toBe(false);
  });

  it('another reviewer sees the facts and the take-over, with its condition, and no other action (AC-08; B5; A-57)', () => {
    const markup = body({ reviewer_user_id: OTHER });
    expect(markup).toContain('data-testid="read-only"');
    expect(markup).toContain('Another reviewer');
    for (const action of ['start', 'safety-close', 'conclude', 'send-back', 'complete']) {
      expect(has(markup, action), action).toBe(false);
    }
    expect(has(markup, 'take-over')).toBe(true);
    // it is no invitation to an ordinary reviewer: the text says so before anything is pressed
    expect(markup).toContain('You normally do nothing here');
    // the named reviewer is not offered their own review, nor is it offered before a start
    expect(has(body({}), 'take-over')).toBe(false);
    expect(has(body({ status: 'REQUESTED', reviewer_user_id: null }), 'take-over')).toBe(false);
  });

  it('an unknown signed-in user sees no action', () => {
    const markup = body({}, { userId: undefined });
    expect(markup).toContain('data-testid="read-only"');
    expect(has(markup, 'complete')).toBe(false);
    expect(has(markup, 'take-over')).toBe(false);
  });
});

describe('each action is told from the others before it is pressed', () => {
  const held = { hold_reasons: ['NO_ACTIVE_SAFETY_POLICY' as const] };
  /** The words of the buttons under "What you can do", and whether each is on. */
  const buttons = (markup: string): [string, 'on' | 'off'][] =>
    [
      ...markup
        .slice(markup.indexOf('data-section="actions"'))
        .matchAll(/<button type="button"( disabled="")?[^>]*>([^<]+)</g),
    ].map((m) => [m[2] ?? '', m[1] === undefined ? 'on' : 'off']);
  /** The line that folds the action away: `open`, `closed`, or `undefined` for an action that is not. */
  const fold = (markup: string, action: string): 'open' | 'closed' | undefined => {
    const before = markup.slice(0, markup.indexOf(`data-action="${action}"`));
    const at = before.lastIndexOf('<details');
    if (at <= before.lastIndexOf('</details>')) return undefined;
    return before.slice(at, before.indexOf('>', at)).includes('open=""') ? 'open' : 'closed';
  };

  it('no two buttons read the same, whatever is offered', () => {
    expect(buttons(body(held))).toEqual([
      ['Review the result', 'off'],
      ['Send back to the household', 'on'],
    ]);
    expect(buttons(body())).toEqual([
      ['Complete the review', 'on'],
      ['Send back to the household', 'on'],
    ]);
    expect(buttons(body({ ...held, usable_media_count: 0 }))).toEqual([
      ['Send back to the household', 'on'],
      ['Close the case for safety', 'off'],
    ]);
    expect(buttons(body({ status: 'REQUESTED', reviewer_user_id: null }))).toEqual([
      ['Review and confirm: Start review', 'on'],
    ]);
  });

  it('the send-back is folded below the result, and open when a note was begun', () => {
    for (const offer of [held, {}]) {
      const main = 'hold_reasons' in offer ? 'conclude' : 'complete';
      const markup = body(offer);
      expect(fold(markup, main)).toBeUndefined();
      expect(fold(markup, 'send-back')).toBe('closed');
      expect(markup.indexOf('data-action="send-back"')).toBeGreaterThan(
        markup.indexOf(`data-action="${main}"`),
      );
      const begun = body(offer, { drafts: { [`review-${REVIEW_ID}:send-back-notes`]: 'begun' } });
      expect(fold(begun, 'send-back')).toBe('open');
    }
  });

  it('the send-back is open only where nothing else can be done; waiting for an upload is something else', () => {
    const nothingUsable = { ...held, usable_media_count: 0 };
    expect(fold(body(nothingUsable), 'send-back')).toBe('open');
    expect(fold(body({ ...nothingUsable, uploads_in_progress_count: 1 }), 'send-back')).toBe(
      'closed',
    );
    expect(fold(body({ ...held, uploads_in_progress_count: 1 }), 'send-back')).toBe('closed');
    expect(fold(body(nothingUsable), 'safety-close')).toBe('closed');
    const begun = { drafts: { [`review-${REVIEW_ID}:guidance-id`]: 'G' } };
    expect(fold(body(nothingUsable, begun), 'safety-close')).toBe('open');
    expect(fold(body({ safety_escalation_recorded: true }), 'safety-close')).toBeUndefined();
  });

  it('the last command of the page keeps its line open when this part is built again', () => {
    const nothingUsable = { ...held, usable_media_count: 0 };
    for (const [offer, command, action] of [
      [held, 'send_back', 'send-back'],
      [{}, 'send_back', 'send-back'],
      [nothingUsable, 'safety_close', 'safety-close'],
    ] as const) {
      expect(fold(body(offer, { lastCommand: command }), action), action).toBe('open');
      expect(fold(body(offer, { lastCommand: 'conclude' }), action), action).toBe('closed');
    }
  });

  it('beside a button that is off stands what is still missing, and only that', () => {
    const missing = (markup: string, id: string) =>
      new RegExp(`data-testid="${id}-missing">([^<]*)<`).exec(markup)?.[1];
    expect(missing(body(held), 'conclude')).toBe(
      'To go on, fill in: the recommendation code and the trade the household can book.',
    );
    const code = { [`review-${REVIEW_ID}:code`]: 'CODE_ONE' };
    expect(missing(body(held, { drafts: code }), 'conclude')).toBe(
      'To go on, fill in: the trade the household can book.',
    );
    const both = { ...code, [`review-${REVIEW_ID}:trade`]: 'none' };
    expect(missing(body(held, { drafts: both }), 'conclude')).toBeUndefined();
    const refused = { safety_escalation_recorded: true };
    expect(missing(body(refused), 'safety-close')).toBe(
      'To go on, fill in: the guidance reference and the guidance version.',
    );
    const id = { [`review-${REVIEW_ID}:guidance-id`]: 'GUIDE_ONE' };
    expect(missing(body(refused, { drafts: id }), 'safety-close')).toBe(
      'To go on, fill in: the guidance version.',
    );
    // filled in and not usable: the field says why, and the line does not ask for it as if it were empty
    const wrong = body(held, { drafts: { [`review-${REVIEW_ID}:code`]: 'code one' } });
    expect(missing(wrong, 'conclude')).toBe(
      'To go on, fill in: the trade the household can book; correct: the recommendation code.',
    );
    expect(wrong).toContain('id="rec-code-error"');
    expect(wrong).toContain(
      'Use capital letters, digits and underscores, starting with a letter, at most 64.',
    );
  });
});

describe('the result form (AC-09; B20)', () => {
  const held = { hold_reasons: ['NO_ACTIVE_SAFETY_POLICY' as const] };

  it('carries the duty, has no price or estimate field, and shows the scope field outside production', () => {
    const markup = body(held);
    expect(markup).toContain('data-testid="result-duty"');
    expect(markup).toContain('do the repair themselves');
    expect(markup).toContain('id="scope-summary"');
    expect(markup).toContain('id="rec-code"');
    expect(markup).not.toMatch(/(name|id|aria-label)="[^"]*(price|estimate|cost|amount)/i);
    for (const id of markup.matchAll(/id="([^"]+)"/g)) {
      expect(id[1], 'a field id').not.toMatch(/price|estimate|cost|amount/i);
    }
  });

  it('shows no scope field in production; the code field stays', () => {
    const markup = body(held, { appEnv: 'production' });
    expect(markup).not.toContain('id="scope-summary"');
    expect(markup).toContain('id="rec-code"');
  });

  it('shows what was typed before, from the draft store (AC-11)', () => {
    const markup = body(held, {
      drafts: {
        [`review-${REVIEW_ID}:code`]: 'TYPED_CODE',
        [`review-${REVIEW_ID}:conclude-notes`]: 'a private note',
      },
    });
    // the draft store is read under the person epoch of the session (none yet: 0)
    expect(markup).toContain('value="TYPED_CODE"');
    expect(markup).toContain('a private note');
  });

  it('the safety close takes a reference and a version and has no free text for the household', () => {
    const markup = body({ safety_escalation_recorded: true });
    expect(markup).toContain('id="guidance-id"');
    expect(markup).toContain('id="guidance-version"');
    expect(markup).not.toContain('<textarea');
  });
});

describe('the copy promises only what is offered (MAJOR 2; break D1)', () => {
  const intro = (markup: string): string =>
    /data-testid="held-intro">([^<]*)</.exec(markup)?.[1]?.replace(/&#x27;/g, "'") ?? '';

  it('with a result allowed: write it or ask for more evidence, and no promise of a plain send-back', () => {
    const text = intro(body({ hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'] }));
    expect(text).toContain('held for a person');
    expect(text).toContain('You may write the result');
    expect(text).not.toContain('send it back');
  });

  it('with nothing usable: no promise of a result; more evidence or close', () => {
    const text = intro(body({ hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'], usable_media_count: 0 }));
    expect(text).toContain('held for a person');
    expect(text).not.toContain('write the result or');
    expect(text).not.toContain('You may write the result');
    expect(text).toContain('or close the case');
  });

  it('with an upload arriving: no promise of a result, no promise that sending back will work, no close', () => {
    const markup = body({
      hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'],
      usable_media_count: 3,
      uploads_in_progress_count: 1,
    });
    const text = intro(markup);
    expect(text).not.toContain('You may write the result');
    expect(text).not.toContain('close');
    expect(markup).not.toContain('send the case back for more evidence');
    expect(markup).toContain('Fixora refuses that once its limit is reached');
  });

  it('the close of a held case says what the household reads and what is recorded', () => {
    const markup = body(
      { hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'], usable_media_count: 0 },
      {
        drafts: {
          [`review-${REVIEW_ID}:guidance-id`]: 'G',
          [`review-${REVIEW_ID}:guidance-version`]: '1',
        },
      },
    );
    expect(markup).toContain('id="guidance-id"');
    expect(closeStatement(true)).toContain('safety-stop notice');
    expect(closeStatement(true)).toContain('outcome safety escalation');
    expect(closeStatement(true)).toContain('not refused');
    expect(closeStatement(true)).not.toContain('no text is sent');
    expect(closeStatement(false)).not.toContain('no text is sent');
  });
});

describe('actions are switched off while the server cannot be reached (AC-12; B24)', () => {
  // a valid form, so the button would be enabled if the server could be reached
  const ready = {
    [`review-${REVIEW_ID}:guidance-id`]: 'GUIDE_ONE',
    [`review-${REVIEW_ID}:guidance-version`]: '1',
  };

  it('the same form is enabled when the server answers', () => {
    const markup = body({ safety_escalation_recorded: true }, { drafts: ready });
    expect(markup).toMatch(/<button type="button">Close the case for safety</);
    expect(markup).not.toContain('Fixora cannot be reached');
  });

  it('the button is disabled and the text says so, and the typed fields stay', () => {
    const markup = body({ safety_escalation_recorded: true }, { degraded: true, drafts: ready });
    expect(markup).toMatch(/<button type="button" disabled="">Close the case for safety</);
    expect(markup).toContain('Fixora cannot be reached');
    expect(markup).toContain('value="GUIDE_ONE"');
  });
});

describe('actions are switched off while the lists may be out of date (minor 2)', () => {
  const ready = {
    [`review-${REVIEW_ID}:guidance-id`]: 'GUIDE_ONE',
    [`review-${REVIEW_ID}:guidance-version`]: '1',
  };
  it('a stale list disables the action and says so, without a degraded server', () => {
    const { services } = testServices(scriptedProvider(), CONFIGURED);
    for (const [key, value] of Object.entries(ready)) services.drafts.set(key, value);
    const deps = { drafts: services.drafts } as unknown as ReviewDeps;
    const markup = render(
      services,
      <ShellContext.Provider value={{ userId: ME, staleLists: true }}>
        <WorkbenchBody
          entry={entry({ safety_escalation_recorded: true })}
          userId={ME}
          deps={deps}
          onDone={noop}
          onRefetch={noop}
          onBlock={noop}
          onNotice={noop}
          onSend={noop}
          notice={undefined}
        />
      </ShellContext.Provider>,
    );
    expect(markup).toMatch(/<button type="button" disabled="">Close the case for safety</);
    expect(markup).toContain('The list could not be read again');
  });
});

describe('send-back shows the returns used', () => {
  it('names the count and does not claim the limit', () => {
    const markup = body({ evidence_returns_used: 1 });
    expect(markup).toContain('It has been sent back once already.');
    expect(markup).toContain('Fixora allows only so many returns');
  });
});

describe('EvidenceList (AC-04; B16)', () => {
  const assets: DiagnosticEvidenceResponse['assets'] = [
    {
      asset_id: '66666666-6666-4666-8666-666666666661',
      content_type: 'image/jpeg',
      read_url: 'https://storage.example.test/signed-image',
      expires_at: '2026-11-06T12:00:00.000Z',
    },
    {
      asset_id: '66666666-6666-4666-8666-666666666662',
      content_type: 'video/mp4',
      read_url: 'https://storage.example.test/signed-video',
      expires_at: '2026-11-06T12:00:00.000Z',
    },
    {
      asset_id: '66666666-6666-4666-8666-666666666663',
      content_type: 'audio/mpeg',
      read_url: 'https://storage.example.test/signed-audio',
      expires_at: '2026-11-06T12:00:00.000Z',
    },
  ];
  const { services } = testServices();

  it('shows media elements when the storage origin is set', () => {
    const markup = render(
      services,
      <EvidenceList assets={assets} origin="https://storage.example.test" />,
    );
    expect(markup).toContain('<img');
    expect(markup).toContain('<video');
    expect(markup).toContain('<audio');
    expect(markup).toContain(
      '<img src="https://storage.example.test/signed-image" alt="Evidence item 1 (image/jpeg)" referrerPolicy="no-referrer"',
    );
  });

  it('without the origin shows counts and types only: no element, no link text', () => {
    const markup = render(services, <EvidenceList assets={assets} origin={undefined} />);
    expect(markup).not.toMatch(/<img|<video|<audio|signed-|https:/);
    expect(markup).toContain('3 verified item(s)');
    expect(markup).toContain('image/jpeg');
    expect(markup).toContain('Media cannot be shown here');
  });

  it('a link that is not on the configured origin is listed by type and never rendered (minor 6)', () => {
    const elsewhere = [{ ...assets[0], read_url: 'https://evil.example.test/x' }] as typeof assets;
    const markup = render(
      services,
      <EvidenceList assets={elsewhere} origin="https://storage.example.test" />,
    );
    expect(markup).not.toMatch(/<img|evil\.example/);
    // the origin is set, so the copy does not say it is unset (minor 7)
    expect(markup).toContain('do not point at the configured evidence origin');
    expect(markup).not.toContain('storage origin is not set');
    expect(
      render(
        services,
        <EvidenceList
          assets={[{ ...assets[0], read_url: 'not a url' }] as typeof assets}
          origin="https://storage.example.test"
        />,
      ),
    ).not.toMatch(/<img/);
  });

  it('says so when a case has no verified media', () => {
    expect(
      render(services, <EvidenceList assets={[]} origin="https://storage.example.test" />),
    ).toContain('No verified media is available');
  });
});

describe('ReviewNotice', () => {
  it('shows the closed text and the reference, and role alert', () => {
    const { services } = testServices();
    const markup = render(
      services,
      <ReviewNotice refusal={{ id: 'case_held', effect: 'refetch', reference: 'ref-9' }} />,
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('refused by the safety check');
    expect(markup).toContain('ref-9');
    expect(markup).not.toContain(CASE_ID);
  });
});

describe('what a step left the case in, said after it', () => {
  it('is a sentence, never the code', () => {
    expect(afterStep('CUSTOMER_DECISION')).toBe(' The case now waits for the household to decide.');
    expect(afterStep('CLOSED')).toBe('');
    expect(afterStep('SAFETY_ESCALATION')).toBe(' The case status is now: Safety escalation.');
  });
});
