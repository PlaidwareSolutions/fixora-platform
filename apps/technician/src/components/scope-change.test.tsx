import { money } from '@fixora/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { ScopeView } from '../lib/scope';
import type { ChangeView, ScopeChangeView } from '../lib/scope-change';
import type { PathChoice, ScopeChangeIntent } from '../lib/scope-change-intents';
import type { TextProblem } from '../lib/text-bound';
import { readPrice } from '../lib/price-entry';
import {
  ChangeBody,
  type Confirming,
  type Draft,
  type Outcome,
  SETTLED_TITLES,
  STATUS_TEXT,
  type Screen,
  announcementOf,
  takesFocus,
} from './scope-change';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const CHANGE = '77777777-7777-4777-8777-777777777777';
const handlers = {
  edit: () => undefined,
  copyCurrent: () => undefined,
  choose: () => undefined,
  review: () => undefined,
  cancel: () => undefined,
  request: () => undefined,
  record: () => undefined,
  check: () => undefined,
  forget: () => undefined,
  reload: () => undefined,
};
const v1 = {
  id: V1,
  number: 1,
  text: 'Clear the condensate line.',
  recordedAt: '2030-01-05T15:00:00Z',
  price: null,
};
const v2 = {
  id: V2,
  number: 2,
  text: 'Also replace the trap.',
  recordedAt: '2030-01-05T16:00:00Z',
  price: null,
};
const scope = (over: Partial<ScopeView> = {}): ScopeView => ({
  workOrderId: WORK_ORDER,
  version: 6,
  canConfirm: false,
  canStart: false,
  current: v1,
  proposedId: null,
  workInProgress: true,
  history: [v1, v2],
  ...over,
});
const change = (status: ChangeView['status']): ChangeView => ({
  id: CHANGE,
  status,
  proposed: v2,
  baseNumber: 1,
  requestedAt: '2030-01-05T16:00:00Z',
  decidedAt: status === 'waiting' ? null : '2030-01-05T17:00:00Z',
});
const view = (
  over: Partial<Omit<ScopeChangeView, 'scope'>> = {},
  scopeOver: Partial<ScopeView> = {},
): ScopeChangeView => ({
  scope: scope(scopeOver),
  canRequest: true,
  canRecordPath: false,
  changes: [],
  recordedPath: null,
  ...over,
});
const NO_PRICE = { labor: '', materials: '' };
const EMPTY: Draft = { text: '', price: NO_PRICE };
/** React escapes the apostrophe in markup. */
const escaped = (text: string): string => text.replace(/'/g, '&#x27;');
const ready = (v: ScopeChangeView): Screen => ({ phase: 'ready', view: v });
const render = (
  screen: Screen,
  options: {
    readonly draft?: Draft;
    readonly outcome?: Outcome;
    readonly problem?: TextProblem;
    readonly choice?: PathChoice;
    readonly pathMissing?: boolean;
    readonly refreshing?: boolean;
    readonly confirming?: Confirming;
    readonly confirmClosed?: boolean;
    readonly priceShown?: boolean;
    readonly pollFailed?: boolean;
  } = {},
) =>
  renderToStaticMarkup(
    <ChangeBody
      screen={screen}
      draft={options.draft ?? EMPTY}
      choice={options.choice}
      outcome={options.outcome}
      handlers={handlers}
      requestId={REQUEST}
      problem={options.problem}
      pathMissing={options.pathMissing ?? false}
      refreshing={options.refreshing ?? false}
      confirming={options.confirming}
      confirmClosed={options.confirmClosed ?? false}
      priceShown={options.priceShown ?? false}
      pollFailed={options.pollFailed ?? false}
    />,
  );
const intent = (action: 'request' | 'path'): ScopeChangeIntent => ({
  subjectId: REQUEST,
  ownerId: 'u',
  workOrderId: WORK_ORDER,
  action,
  idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
  correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
  body:
    action === 'request'
      ? {
          expected_version: 6,
          work_description: 'Clear the line and replace the trap.',
          price: {
            lines: [{ kind: 'LABOR', amount: { amount_minor: 14550, currency: 'USD' } }],
            total: { amount_minor: 14550, currency: 'USD' },
          },
        }
      : { expected_version: 6, choice: 'RESUME' },
  createdAt: 1,
});
const waiting = view(
  { canRequest: false, changes: [change('waiting')] },
  { proposedId: V2, workInProgress: false },
);

describe('the scope-change screen (FIX-TECH-009)', () => {
  it('work in progress: the request form, labelled and described, with the current scope and the price entry (FIX-TECH-021)', () => {
    const html = render(ready(view()));
    expect(html).toContain('data-testid="change-form"');
    expect(html).toContain('for="change-input"');
    expect(html).toContain('aria-describedby="change-input-help"');
    expect(html).toContain('Current scope: version 1');
    expect(html).toContain('Clear the condensate line.');
    expect(html).toContain('based on the current scope (version 1)');
    expect(html).toContain('Work on the change may not start until the homeowner approves it');
    expect(html).not.toMatch(/maxlength/i);
    // FIX-TECH-021 D-6: the new price, marked as not final
    expect(html).toContain('data-testid="change-labor"');
    expect(html).toContain('data-testid="change-materials"');
    expect(html).toContain('Enter the whole price of the job after the change');
    expect(html).toContain('data-status="not-for-release"');
    expect(html).toContain('(Placeholder)');
    expect(html).not.toMatch(/not for release|OD-W/);
    expect(html).toContain('Review the change and price');
    expect(html).toContain('data-testid="change-current-price-none"');
    expect(html).not.toMatch(/data-state=|role="status"/);
  });

  it('AC-2: a pending change offers no second request and says why, promising no answer or time', () => {
    const html = render(ready(waiting));
    expect(html).not.toContain('data-testid="change-form"');
    expect(html).toContain('data-reason="waiting"');
    expect(html).toContain('Only one change can wait for a decision at a time');
    expect(html).toContain(escaped(STATUS_TEXT.waiting));
    expect(html).toContain('reads Fixora again every 30 seconds');
    expect(html).toContain('Fixora does not say when the homeowner will answer');
    expect(html).not.toMatch(/will be approved|within|shortly|soon/i);
  });

  it("AC-3: each change shows the server's word, its proposed words and its instants", () => {
    for (const status of ['waiting', 'approved', 'rejected'] as const) {
      const html = render(ready(view({ canRequest: false, changes: [change(status)] })));
      expect(html, status).toContain(`data-change-status="${status}"`);
      expect(html, status).toContain(escaped(STATUS_TEXT[status]));
      expect(html, status).toContain('Version 2, based on version 1');
      expect(html, status).toContain('class="change-text"');
      expect(html, status).toContain('Also replace the trap.');
    }
    expect(render(ready(view()))).toContain('No change to the scope has been requested');
  });

  it('after a rejection: the path form with a legend, two choices and no dead end', () => {
    const html = render(
      ready(
        view(
          { canRequest: false, canRecordPath: true, changes: [change('rejected')] },
          { workInProgress: false },
        ),
      ),
    );
    expect(html).toContain('data-testid="path-form"');
    expect(html).toContain('<legend>Your choice</legend>');
    expect(html).toContain('Continue the work under the current approved scope (version 1)');
    expect(html).toContain('Stop the job');
    expect(html).toContain('nothing changes on the job until a person at Fixora confirms it');
    expect(html).toContain('data-reason="rejected"');
    const missing = render(
      ready(view({ canRequest: false, canRecordPath: true, changes: [change('rejected')] })),
      { pathMissing: true },
    );
    // review m7: the invalid state is on the radios (supported there), never on the fieldset
    expect(
      missing.match(/type="radio"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*type="radio"/g),
    ).toHaveLength(2);
    expect(missing).not.toMatch(/<fieldset[^>]*aria-invalid/);
    expect(missing).toContain('path-help path-once path-problem');
    expect(missing).toContain('Choose one before recording it.');
    // review m4: recorded once, as the server behaves (a second is SERVICE_WRITE_CONFLICT)
    expect(html).toContain('data-testid="path-once"');
    expect(html).toContain('once it is recorded it cannot be changed here');
    // review m5: the rejected reason implies no later change
    expect(html).not.toContain('recorded and confirmed');
  });

  it('the recorded path: not yet confirmed (the company or Fixora), then confirmed by Fixora', () => {
    const path = {
      changeId: CHANGE,
      choice: 'RESUME' as const,
      chosenAt: '2030-01-05T18:00:00Z',
      confirmedAt: null,
    };
    const unconfirmed = render(
      ready(
        view(
          { canRequest: false, changes: [change('rejected')], recordedPath: path },
          { workInProgress: false },
        ),
      ),
    );
    expect(unconfirmed).toContain('data-testid="path-recorded"');
    expect(unconfirmed).toContain('A person at Fixora has not confirmed it yet');
    expect(unconfirmed).toContain('contact your company or Fixora');
    expect(unconfirmed).not.toContain('data-testid="path-form"');
    expect(unconfirmed).toContain('data-testid="path-recorded-once"');
    const confirmed = render(
      ready(
        view({
          changes: [change('rejected')],
          recordedPath: { ...path, confirmedAt: '2030-01-05T19:00:00Z' },
        }),
      ),
    );
    expect(confirmed).toContain('data-testid="path-confirmed"');
    expect(confirmed).toContain('Fixora confirmed it');
    // work resumed: a new change may be requested again
    expect(confirmed).toContain('data-testid="change-form"');
  });

  it('rule 6: every closed state says where to go next (no confirmed scope, not started, priced, cancelled)', () => {
    const noScope = render(
      ready(view({ canRequest: false }, { current: null, history: [], workInProgress: false })),
    );
    expect(noScope).toContain('data-reason="no-scope"');
    expect(noScope).toContain(`href="/jobs/${REQUEST}/scope"`);
    const notStarted = render(ready(view({ canRequest: false }, { workInProgress: false })));
    expect(notStarted).toContain('data-reason="not-now"');
    expect(notStarted).toContain('only while work on the job is in progress');
    expect(notStarted).toContain(`href="/jobs/${REQUEST}/scope"`);
    // in progress but the server offers no priced change: only "not from this screen"
    const refused = render(ready(view({ canRequest: false })));
    expect(refused).toContain('data-reason="not-here"');
    expect(refused).toContain('A change to this scope cannot be requested from this screen.');
    const cancelled = render(
      ready(
        view(
          {
            canRequest: false,
            changes: [change('rejected')],
            recordedPath: {
              changeId: CHANGE,
              choice: 'CANCEL',
              chosenAt: '2030-01-05T18:00:00Z',
              confirmedAt: '2030-01-05T19:00:00Z',
            },
          },
          { workInProgress: false },
        ),
      ),
    );
    expect(cancelled).toContain(
      'You chose: <strong data-testid="path-recorded-choice">Stop the job',
    );
    expect(cancelled).toContain('Fixora confirmed it');
    // review m5: a confirmed stop is said as such, and nothing implies a change becomes possible
    expect(cancelled).toContain('data-reason="stopped"');
    expect(cancelled).toContain('confirmed your choice to stop this job');
    expect(cancelled).not.toMatch(/right now|until the path/);
  });

  it('the neutral refusal (completed, ended, suspended, foreign: one answer) offers a re-read', () => {
    const html = render({ phase: 'refused' });
    expect(html).toContain('The scope of this job is not available to you');
    expect(html).toContain('data-testid="change-refresh"');
    expect(render({ phase: 'absent' })).toContain('Fixora lists no work order of this job for you');
    expect(render({ phase: 'unreadable' })).toContain('Nothing from it is displayed');
  });

  it('an empty or too long proposal is described on the field', () => {
    for (const [problem, words] of [
      ['empty', 'Write the changed scope of work before requesting it.'],
      ['too_long', 'longer than 4000 characters'],
    ] as const) {
      const html = render(ready(view()), { problem });
      expect(html).toContain('aria-invalid="true"');
      expect(html).toContain('aria-describedby="change-input-help change-problem"');
      expect(html).toContain(words);
    }
  });

  it('D-9: a stale version shows what Fixora holds now (a waiting change) beside the unsent words', () => {
    const html = render(ready(waiting), {
      draft: { text: 'Replace the valve too.', price: NO_PRICE },
      outcome: { kind: 'settled', settled: { kind: 'request_conflict' }, reference: 'ref-7' },
    });
    expect(html).toContain('data-testid="change-conflict"');
    expect(html).toContain('A change (version 2) is waiting for the homeowner&#x27;s decision');
    expect(html).toContain('Only one change can wait for a decision at a time');
    expect(html).toContain('Replace the valve too.');
    expect(html).toContain('No change can be requested from this screen now');
    expect(html).toContain('ref-7');
    expect(html).toContain('saved nothing');
  });

  it('refusals say nothing was saved; unknown outcomes say "may or may not" and keep the key', () => {
    for (const kind of ['request_forbidden', 'request_pending', 'request_refused'] as const) {
      const html = render(ready(view()), { outcome: { kind: 'settled', settled: { kind } } });
      expect(html, kind).toContain('Nothing was saved');
    }
    const unknown = render(ready(view()), {
      outcome: { kind: 'pending', intent: intent('request') },
    });
    expect(unknown).toContain('may or may not have been saved');
    expect(unknown).toContain('Check with Fixora');
    expect(unknown).toContain('Clear the line and replace the trap.');
    expect(unknown).not.toContain('data-testid="change-form"');
    const failed = render(ready(view()), {
      outcome: { kind: 'pending', intent: intent('path'), reference: 'ref-3' },
    });
    expect(failed).toContain('may or may not have been recorded');
    expect(failed).toContain('ref-3');
    expect(failed).toContain('You chose: Continue the work under the current approved scope.');
    const notTaken = render(ready(view()), {
      outcome: { kind: 'pending', intent: intent('request'), notTaken: true },
    });
    expect(notTaken).toContain('Try again');
    expect(notTaken).toContain('It was not saved.');
  });

  it('the live region is its own; every settled kind has a title; a found send does not take focus', () => {
    expect(render(ready(view()))).toContain('data-testid="change-live"');
    for (const kind of Object.keys(SETTLED_TITLES)) {
      expect(SETTLED_TITLES[kind as keyof typeof SETTLED_TITLES]).not.toBe('');
    }
    expect(announcementOf({ kind: 'sending', action: 'request' })).toContain('not saved yet');
    expect(announcementOf({ kind: 'pending', intent: intent('request'), initial: true })).toBe('');
    expect(takesFocus({ kind: 'pending', intent: intent('request'), initial: true })).toBe(false);
    expect(takesFocus({ kind: 'settled', settled: { kind: 'requested' } })).toBe(true);
  });

  it('no action is offered while a re-read is in flight', () => {
    const html = render(ready(view({ canRecordPath: true })), { refreshing: true });
    expect(html).not.toContain('data-testid="change-form"');
    expect(html).not.toContain('data-testid="path-form"');
  });
});

describe('FIX-TECH-009 review round', () => {
  it('m3: the copy of the current scope is offered only while the form is empty', () => {
    expect(render(ready(view()))).toContain('data-testid="change-copy-current"');
    expect(render(ready(view()), { draft: { text: 'My words', price: NO_PRICE } })).not.toContain(
      'data-testid="change-copy-current"',
    );
  });

  it('m1: a failed re-read keeps the last view and says so with its own selector', () => {
    const html = renderToStaticMarkup(
      <ChangeBody
        screen={ready(waiting)}
        draft={EMPTY}
        choice={undefined}
        outcome={undefined}
        handlers={handlers}
        requestId={REQUEST}
        pollFailed
      />,
    );
    expect(html).toContain('data-testid="change-poll-failed"');
    expect(html).toContain('The latest check with Fixora failed');
    expect(html).toContain(escaped(STATUS_TEXT.waiting));
    expect(html).not.toMatch(/data-state=|role="status"/);
    expect(render(ready(waiting))).not.toContain('change-poll-failed');
  });

  it('m2: a decision note is spoken in the live region', () => {
    const html = renderToStaticMarkup(
      <ChangeBody
        screen={ready(view({ changes: [change('approved')] }))}
        draft={EMPTY}
        choice={undefined}
        outcome={undefined}
        handlers={handlers}
        requestId={REQUEST}
        liveNote="The homeowner approved the change to version 2."
      />,
    );
    expect(html).toMatch(
      /data-testid="change-live"[^>]*>The homeowner approved the change to version 2\.</,
    );
  });
});

describe('FIX-TECH-021: the price of a change', () => {
  const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
  const priced = (minor: number) => {
    const price = readPrice({ total: usd(minor), lines: [{ kind: 'LABOR', amount: usd(minor) }] });
    if (price === undefined) throw new Error('fixture');
    return price;
  };

  it('D-9: the current version and each proposed version show their price', () => {
    const base = { ...v1, price: priced(12550) };
    const proposed = { ...v2, price: priced(14550) };
    const html = render(
      ready(
        view(
          { canRequest: false, changes: [{ ...change('waiting'), proposed }] },
          { current: base, history: [base, proposed], proposedId: V2 },
        ),
      ),
    );
    expect(html).toContain('data-testid="change-current-price-total"');
    expect(html).toContain('$125.50');
    expect(html).toContain('data-testid="change-proposed-price-total"');
    expect(html).toContain('$145.50');
    expect(html).toContain('data-testid="change-proposed-price-not-for-release"');
  });

  it('D-7: the confirm state shows what will be sent; nothing else is offered; it closes with a notice', () => {
    const confirming: Confirming = {
      workOrderId: WORK_ORDER,
      version: 6,
      words: 'Clear the line and replace the trap.',
      price: { lines: [{ kind: 'LABOR', amount: usd(14550) }], total: usd(14550) },
      view: priced(14550),
    };
    const html = render(ready(view()), { confirming });
    expect(html).toContain('data-testid="change-confirm"');
    expect(html).toContain('Request this change and price');
    expect(html).toContain('based on version 1');
    expect(html).toContain('$145.50');
    expect(html).toContain('Nothing has been sent yet.');
    expect(html).toContain('data-testid="change-confirm-yes"');
    expect(html).toContain('data-testid="change-confirm-cancel"');
    expect(html).not.toContain('data-testid="change-form"');
    expect(render(ready(view({ canRequest: false })), { confirming })).not.toContain(
      'data-testid="change-confirm-yes"',
    );
    // review MINOR-2: a re-read naming another work-order version: no Yes is offered
    expect(render(ready(view({}, { version: 7 })), { confirming })).not.toContain(
      'data-testid="change-confirm-yes"',
    );
    expect(render(ready(view()), { confirming, refreshing: true })).not.toContain(
      'data-testid="change-confirm-yes"',
    );
    expect(render(ready(view()), { confirmClosed: true })).toContain(
      'data-testid="change-confirm-closed"',
    );
  });

  it('FIX-TECH-012 MINOR-2: after a failed background re-read neither the form nor the confirm state is offered', () => {
    const confirming: Confirming = {
      workOrderId: WORK_ORDER,
      version: 6,
      words: 'x',
      price: { lines: [{ kind: 'LABOR', amount: usd(1) }], total: usd(1) },
      view: priced(1),
    };
    for (const options of [{ pollFailed: true }, { pollFailed: true, confirming }]) {
      const html = render(ready(view()), options);
      expect(html).not.toContain('data-testid="change-form"');
      expect(html).not.toContain('data-testid="change-confirm-yes"');
      expect(html).toContain('data-reason="poll-failed"');
    }
  });

  it('D-6, D-10: a refused amount is described on its field; a refused price names its part and keeps the amounts', () => {
    const draft = { text: 'Words', price: { labor: '1.234', materials: '' } };
    expect(render(ready(view()), { draft, priceShown: true })).toContain(
      'data-testid="change-labor-problem"',
    );
    const refused = render(ready(view()), {
      draft: { text: 'Words', price: { labor: '145.50', materials: '' } },
      outcome: { kind: 'settled', settled: { kind: 'request_invalid', fields: ['price_line'] } },
    });
    expect(refused).toContain('an amount of the price');
    expect(refused).toContain('Your amounts are kept below.');
    expect(refused).toContain('value="145.50"');
  });

  it('G-SVC-006-1: a change priced below the minimum says why; with an unusable minimum it says that nothing was saved', () => {
    const draft = { text: 'Words', price: { labor: '49.99', materials: '' } };
    const below = render(ready(view()), {
      draft,
      outcome: {
        kind: 'settled',
        settled: {
          kind: 'request_below_minimum',
          minimum: money(5000n, 'USD'),
          placeholder: true,
        },
      },
    });
    expect(below).toContain('The lowest total Fixora accepts for a job is $50.00.');
    expect(below).toContain('(Placeholder)');
    expect(below).toContain('value="49.99"');
    const none = render(ready(view()), {
      draft,
      outcome: { kind: 'settled', settled: { kind: 'request_minimum_unusable' } },
    });
    expect(none).toContain(
      'The lowest price for a job needs a correction by Fixora, so nothing was saved.',
    );
  });
});
