import { money } from '@fixora/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { ScopeView } from '../lib/scope';
import type { ScopeIntent } from '../lib/scope-intents';
import type { TextProblem } from '../lib/text-bound';
import { readPrice } from '../lib/price-entry';
import {
  type Confirming,
  type Draft,
  type Outcome,
  SETTLED_TITLES,
  type Screen,
  ScopeBody,
  announcementOf,
  takesFocus,
} from './scope';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const handlers = {
  edit: () => undefined,
  review: () => undefined,
  cancel: () => undefined,
  confirm: () => undefined,
  start: () => undefined,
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
const view = (over: Partial<ScopeView> = {}): ScopeView => ({
  workOrderId: WORK_ORDER,
  version: 6,
  canConfirm: true,
  canStart: false,
  current: null,
  proposedId: null,
  workInProgress: false,
  history: [],
  ...over,
});
const NO_PRICE = { labor: '', materials: '' };
const EMPTY: Draft = { text: '', price: NO_PRICE };
const ready = (over: Partial<ScopeView> = {}): Screen => ({ phase: 'ready', view: view(over) });
const render = (
  screen: Screen,
  draft: Draft = EMPTY,
  outcome?: Outcome,
  problem?: TextProblem,
  refreshing = false,
  extra: {
    readonly confirming?: Confirming;
    readonly confirmClosed?: boolean;
    readonly priceShown?: boolean;
  } = {},
) =>
  renderToStaticMarkup(
    <ScopeBody
      screen={screen}
      draft={draft}
      outcome={outcome}
      handlers={handlers}
      requestId={REQUEST}
      problem={problem}
      refreshing={refreshing}
      {...extra}
    />,
  );
const intent = (action: 'confirm' | 'start'): ScopeIntent => ({
  subjectId: REQUEST,
  ownerId: 'u',
  workOrderId: WORK_ORDER,
  action,
  idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
  correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
  body:
    action === 'confirm'
      ? {
          expected_version: 6,
          work_description: 'Clear the condensate line.',
          price: {
            lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
            total: { amount_minor: 12550, currency: 'USD' },
          },
        }
      : { expected_version: 6 },
  createdAt: 0,
});

describe('what a person needs is there and in view', () => {
  it('a scope that could not be read still leads to the job’s other screens, never while sending', () => {
    const failed: Screen = { phase: 'error', state: 'unavailable', reference: 'r' };
    const html = render(failed);
    for (const id of ['change', 'parts', 'tasks', 'evidence', 'complete', 'findings']) {
      expect(html).toContain(`data-testid="scope-${id}-link"`);
    }
    expect(render(failed, EMPTY, undefined, undefined, true)).not.toContain('scope-parts-link');
  });
  it('what confirming cannot undo is said before the button and never behind a closed panel', () => {
    const html = render(ready());
    expect(html).not.toContain('<details');
    expect(html.indexOf('cannot be edited afterwards')).toBeGreaterThan(-1);
    expect(html.indexOf('cannot be edited afterwards')).toBeLessThan(
      html.indexOf('data-testid="confirm-scope"'),
    );
  });
  it('what "Forget it" does is said before its button', () => {
    const html = render(ready(), EMPTY, { kind: 'pending', intent: intent('confirm') });
    expect(html.indexOf('Forgetting it removes it')).toBeGreaterThan(-1);
    expect(html.indexOf('Forgetting it removes it')).toBeLessThan(
      html.indexOf('data-testid="scope-forget"'),
    );
  });
});

describe('the scope screen offers exactly what the server says (D-3)', () => {
  it('no scope yet, confirmation allowed: the form, no start of work, and why work cannot start', () => {
    const html = render(ready());
    expect(html).toContain('data-testid="scope-none"');
    expect(html).toContain('data-testid="scope-form"');
    expect(html).toContain('data-testid="confirm-scope"');
    expect(html).toContain('Up to 4000 characters.');
    expect(html).not.toContain('maxLength');
    expect(html).not.toContain('data-testid="start-work"');
    expect(html).toContain(
      'Work cannot be started yet: Fixora has no confirmed scope for this job.',
    );
    expect(html).not.toContain('data-testid="scope-history"');
  });

  it('can_confirm_scope false and no scope: no form, a neutral sentence that names no state', () => {
    const html = render(ready({ canConfirm: false }));
    expect(html).not.toContain('data-testid="scope-form"');
    expect(html).toContain('data-testid="scope-closed"');
    expect(html).toContain('The scope cannot be confirmed from this screen right now.');
    expect(html).not.toMatch(/TECH_REVIEW|ARRIVED|IN_PROGRESS|CREATED|accepted|arriv/i);
  });

  it('a confirmed scope and can_start_work: the immutable version, the history, the start; no form', () => {
    const html = render(ready({ canConfirm: false, canStart: true, current: v1, history: [v1] }));
    expect(html).toContain('Current scope: version 1');
    expect(html).toContain('Clear the condensate line.');
    expect(html).toContain('it cannot be edited');
    expect(html).toContain('data-testid="start-work"');
    expect(html).not.toContain('data-testid="scope-form"');
    expect(html).not.toContain('data-testid="scope-closed"');
    expect(html).toContain('data-current="yes"');
  });

  it('a confirmed scope without can_start_work: no start, a neutral sentence', () => {
    const html = render(ready({ canConfirm: false, canStart: false, current: v1, history: [v1] }));
    expect(html).not.toContain('data-testid="start-work"');
    expect(html).toContain('Fixora does not offer the start of work on this job right now.');
  });

  it('review m5: work in progress (the server word, display only) says so; before it, the visit points to the schedule', () => {
    const done = render(
      ready({
        canConfirm: false,
        canStart: false,
        current: v1,
        workInProgress: true,
        history: [v1],
      }),
    );
    expect(done).toContain('data-testid="start-done"');
    expect(done).toContain('Fixora holds the work on this job as in progress.');
    expect(done).not.toContain('data-testid="start-closed"');
    const waiting = render(
      ready({ canConfirm: false, canStart: false, current: v1, history: [v1] }),
    );
    expect(waiting).toContain('data-testid="scope-schedule-link"');
    // the display word never offers a control: can_start_work alone does
    const offered = render(
      ready({ canConfirm: false, canStart: true, current: v1, workInProgress: true }),
    );
    expect(offered).toContain('data-testid="start-work"');
    const closed = render(ready({ canConfirm: false }));
    expect(closed).toContain(
      'Accepting the job and recording your findings are on the findings screen.',
    );
    expect(closed).toContain('data-testid="scope-findings-link"');
  });

  it('a pending change is shown from the server link; the proposed version is marked, never decided here', () => {
    const html = render(
      ready({ canConfirm: false, current: v1, proposedId: V2, history: [v1, v2] }),
    );
    expect(html).toContain('data-testid="scope-pending"');
    expect(html).toContain('(proposed in a change waiting for a decision)');
  });

  it('an empty confirmation is marked aria-invalid with its problem described', () => {
    const html = render(ready(), EMPTY, undefined, 'empty');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="scope-input-help scope-problem"');
    expect(html).toContain('Write the scope of work before confirming.');
  });

  it('review m2: a scope over the bound by the server count is described on the field', () => {
    const html = render(ready(), EMPTY, undefined, 'too_long');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain(
      'The scope is longer than 4000 characters. Shorten it before confirming.',
    );
  });

  it('FIX-TECH-021 D-6: the form takes a labor and a materials amount and shows what Fixora will receive, marked as not final', () => {
    const empty = render(ready());
    expect(empty).toContain('data-testid="scope-labor"');
    expect(empty).toContain('data-testid="scope-materials"');
    expect(empty).toContain('inputMode="decimal"');
    expect(empty).toContain('Nothing yet: no amount is understood.');
    expect(empty).toContain('data-status="not-for-release"');
    expect(empty).toContain('(Placeholder)');
    expect(empty).not.toMatch(/not for release|OD-W/);
    expect(empty).toContain('Review the scope and price');
    const typed = render(ready(), { text: 'Words', price: { labor: '100', materials: '25.50' } });
    expect(typed).toContain('data-testid="scope-understood-price-total"');
    expect(typed).toContain('$125.50');
    expect(typed).toContain('125.50 USD');
    expect(typed).toContain('$100.00');
    expect(typed).toContain('$25.50');
  });

  it('FIX-TECH-021 D-6 (AC-3): a refused amount is described on its field once a review was asked, never rounded', () => {
    const draft = { text: 'Words', price: { labor: '10.505', materials: '' } };
    expect(render(ready(), draft)).not.toContain('data-testid="scope-labor-problem"');
    const shown = render(ready(), draft, undefined, undefined, false, { priceShown: true });
    expect(shown).toContain('data-testid="scope-labor-problem"');
    expect(shown).toContain('aria-invalid="true"');
    expect(shown).toContain('not rounded');
    expect(shown).not.toContain('$10.51');
    expect(shown).not.toContain('$10.50');
    const none = render(ready(), { text: 'Words', price: NO_PRICE }, undefined, undefined, false, {
      priceShown: true,
    });
    expect(none).toContain('data-testid="scope-price-empty"');
  });

  it('FIX-TECH-021 D-9: each version shows its price as Fixora holds it, or that none is recorded', () => {
    const price = readPrice({
      total: { amount_minor: 12550, currency: 'USD' },
      lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
    });
    const priced = { ...v2, price: price ?? null };
    const html = render(ready({ canConfirm: false, current: priced, history: [v1, priced] }));
    expect(html).toContain('data-testid="scope-version-price-total"');
    expect(html).toContain('$125.50');
    expect(html).toContain('data-testid="scope-version-price-none"');
    expect(html).toContain('data-testid="scope-version-price-not-for-release"');
  });
  it('no app-wide selector is reused for the always-present live region', () => {
    const html = render({ phase: 'loading' });
    expect(html).toContain('data-testid="scope-live"');
    expect(html).toContain('aria-live="polite"');
    expect(render(ready())).not.toMatch(/role="status"[^>]*data-testid="scope-live"/);
  });
});

describe('answers, conflicts and unknown outcomes (D-8, D-9)', () => {
  it('a stale version: what Fixora holds now beside the unsent words; the words stay in the form when it may still be confirmed', () => {
    const draft = { price: NO_PRICE, text: 'My revised scope.' };
    const outcome: Outcome = {
      kind: 'settled',
      settled: { kind: 'confirm_conflict' },
      reference: 'ref-7',
    };
    const held = render(ready({ canConfirm: false, current: v1, history: [v1] }), draft, outcome);
    expect(held).toContain('data-testid="scope-conflict"');
    expect(held).toContain('data-testid="scope-conflict-current"');
    expect(held).toContain('Clear the condensate line.');
    expect(held).toContain('data-testid="scope-conflict-unsent"');
    expect(held).toContain('My revised scope.');
    expect(held).toContain('nothing was merged');
    expect(held).toContain('This scope cannot be confirmed from this screen now.');
    expect(held).toContain('ref-7');
    expect(held).not.toContain('data-testid="scope-form"');
    const open = render(ready(), draft, outcome);
    expect(open).toContain('data-testid="scope-conflict-none"');
    expect(open).toContain('data-testid="scope-form"');
    expect(open).toContain('>My revised scope.</textarea>');
  });

  it('FIX-TECH-021 D-7: the confirm state shows exactly what will be sent and offers only Yes or Not now', () => {
    const view = readPrice({
      total: { amount_minor: 12550, currency: 'USD' },
      lines: [
        { kind: 'LABOR', amount: { amount_minor: 10000, currency: 'USD' } },
        { kind: 'MATERIALS', amount: { amount_minor: 2550, currency: 'USD' } },
      ],
    });
    if (view === undefined) throw new Error('fixture');
    const confirming: Confirming = {
      workOrderId: WORK_ORDER,
      version: 6,
      words: 'Clear the line.',
      price: {
        lines: [
          { kind: 'LABOR', amount: { amount_minor: 10000, currency: 'USD' } },
          { kind: 'MATERIALS', amount: { amount_minor: 2550, currency: 'USD' } },
        ],
        total: { amount_minor: 12550, currency: 'USD' },
      },
      view,
    };
    const html = render(ready(), EMPTY, undefined, undefined, false, { confirming });
    expect(html).toContain('data-testid="scope-confirm"');
    expect(html).toContain('Confirm this scope and price');
    expect(html).toContain('Clear the line.');
    expect(html).toContain('$100.00');
    expect(html).toContain('$25.50');
    expect(html).toContain('$125.50');
    expect(html).toContain('Nothing has been sent yet.');
    expect(html).toContain('data-testid="scope-confirm-yes"');
    expect(html).toContain('data-testid="scope-confirm-cancel"');
    expect(html).toContain('data-testid="scope-confirm-not-for-release"');
    expect(html).not.toContain('data-testid="scope-form"');
    // review MINOR-2: a re-read naming another work-order version: no Yes is offered
    expect(
      render(ready({ version: 7 }), EMPTY, undefined, undefined, false, { confirming }),
    ).not.toContain('data-testid="scope-confirm-yes"');
    // the server no longer offers it: no confirm state, no form
    const closed = render(ready({ canConfirm: false }), EMPTY, undefined, undefined, false, {
      confirming,
    });
    expect(closed).not.toContain('data-testid="scope-confirm-yes"');
    // while a send or a re-read is in flight: nothing offered
    expect(render(ready(), EMPTY, undefined, undefined, true, { confirming })).not.toContain(
      'data-testid="scope-confirm-yes"',
    );
    // closed by a read: the notice
    expect(render(ready(), EMPTY, undefined, undefined, false, { confirmClosed: true })).toContain(
      'data-testid="scope-confirm-closed"',
    );
  });

  it('FIX-TECH-021 D-10: a refused price names its part in words and keeps the amounts', () => {
    const html = render(
      ready(),
      { text: 'Words', price: { labor: '100', materials: '' } },
      { kind: 'settled', settled: { kind: 'confirm_invalid', fields: ['price_total'] } },
    );
    // review MINOR-4: the price title, with the OD-W6-12 marker
    expect(html).toContain('Fixora did not accept this price');
    expect(html).toContain('data-testid="scope-refused-not-for-release"');
    expect(html).toContain('the total of the price');
    expect(html).toContain('Your amounts are kept below.');
    expect(html).toContain('value="100"');
  });

  it('G-SVC-006-1: a price below the minimum says why, with the amount, and keeps the form filled', () => {
    const view = (placeholder: boolean) =>
      render(
        ready(),
        { text: 'Words', price: { labor: '49.99', materials: '' } },
        {
          kind: 'settled',
          settled: {
            kind: 'confirm_below_minimum',
            minimum: money(5000n, 'USD'),
            placeholder,
          },
        },
      );
    const html = view(true);
    expect(html).toContain('This price is too low for a job');
    expect(html).toContain('The lowest total Fixora accepts for a job is $50.00.');
    expect(html).toContain('change the price and send it again. (Placeholder)');
    expect(html).toContain('value="49.99"');
    // an approved amount carries no mark
    expect(view(false)).not.toContain('send it again. (Placeholder)');
  });

  it('a refusal claims no reason', () => {
    const html = render(
      ready({ canConfirm: false }),
      { price: NO_PRICE, text: 'Words' },
      {
        kind: 'settled',
        settled: { kind: 'confirm_forbidden' },
      },
    );
    expect(html).toContain('Fixora did not let you confirm this scope');
    expect(html).not.toMatch(/suspend|assign|ended|removed|status/i);
  });

  it('an unknown outcome offers the check with the same request and shows what was sent; no other control', () => {
    const html = render(ready(), EMPTY, { kind: 'pending', intent: intent('confirm') });
    expect(html).toContain('It may or may not have been confirmed.');
    expect(html).toContain('data-testid="scope-sent-text"');
    expect(html).toContain('data-testid="scope-check"');
    expect(html).toContain('Check with Fixora');
    expect(html).not.toContain('data-testid="scope-form"');
    expect(html).not.toContain('data-testid="start-work"');
    const start = render(ready({ canStart: true, current: v1 }), EMPTY, {
      kind: 'pending',
      intent: intent('start'),
      notTaken: true,
    });
    expect(start).toContain('data-testid="start-sent"');
    expect(start).toContain('Try again');
    expect(start).not.toContain('data-testid="start-work"');
  });

  it('review m1: an answer this app could not read is "may or may not" with the key kept and the support reference; a pipeline refusal says nothing was saved', () => {
    const unread = render(ready(), EMPTY, {
      kind: 'pending',
      intent: intent('confirm'),
      reference: 'ref-9',
    });
    expect(unread).toContain('may or may not have been confirmed');
    expect(unread).toContain('ref-9');
    expect(unread).toContain('data-testid="scope-check"');
    expect(unread).not.toContain('could not be sent');
    expect(unread).not.toContain('does not know whether');
    const refused = render(
      ready(),
      { price: NO_PRICE, text: 'Words' },
      {
        kind: 'settled',
        settled: { kind: 'confirm_refused' },
      },
    );
    expect(refused).toContain('Fixora did not take this confirmation');
    expect(refused).toContain('Nothing was saved.');
    const start = render(ready({ canStart: true, current: v1 }), EMPTY, {
      kind: 'settled',
      settled: { kind: 'start_refused' },
    });
    expect(start).toContain('This request changed nothing.');
  });

  it('offline: nothing was sent and nothing was kept to send later; the words stay in the form', () => {
    const html = render(
      ready(),
      { price: NO_PRICE, text: 'Words' },
      {
        kind: 'settled',
        settled: { kind: 'confirm_offline' },
      },
    );
    expect(html).toContain('You are offline, so nothing was sent');
    expect(html).toContain('never kept to send later');
    expect(html).toContain('>Words</textarea>');
  });

  it('while sending or reading again, no control is offered', () => {
    for (const html of [
      render(ready({ canStart: true, current: v1 }), EMPTY, { kind: 'sending', action: 'start' }),
      render(ready({ canStart: true, current: v1 }), EMPTY, undefined, undefined, true),
    ]) {
      expect(html).not.toContain('data-testid="scope-form"');
      expect(html).not.toContain('data-testid="start-work"');
      expect(html).not.toContain('data-testid="scope-refresh"');
    }
  });

  it('every closed phase says so and offers a re-read; the words are kept', () => {
    for (const phase of ['absent', 'refused', 'unreadable'] as const) {
      const html = render({ phase }, { price: NO_PRICE, text: 'Words' });
      expect(html).toContain(`data-testid="scope-${phase}"`);
      expect(html).toContain('data-testid="scope-refresh"');
      expect(html).toContain('data-testid="scope-unsaved-text"');
    }
  });

  it('the live region and the focus follow the outcome', () => {
    expect(announcementOf(undefined)).toBe('');
    expect(announcementOf({ kind: 'sending', action: 'confirm' })).toBe(
      'Confirming your scope. It is not confirmed yet.',
    );
    expect(announcementOf({ kind: 'settled', settled: { kind: 'confirmed' } })).toBe(
      SETTLED_TITLES.confirmed,
    );
    expect(announcementOf({ kind: 'pending', intent: intent('confirm'), initial: true })).toBe('');
    expect(takesFocus({ kind: 'pending', intent: intent('start'), initial: true })).toBe(false);
    expect(takesFocus({ kind: 'settled', settled: { kind: 'started' } })).toBe(true);
  });
});

describe('FIX-TECH-009 D-1: the scope screen links to the changes of the same job', () => {
  it('offers the link on a ready read, never while a send or a re-read is in flight', () => {
    const html = render(ready({ current: v1, history: [v1] }));
    expect(html).toContain(`href="/jobs/${REQUEST}/scope-change"`);
    expect(html).toContain('data-testid="scope-change-link"');
    const sending = render(ready({ current: v1, history: [v1] }), EMPTY, {
      kind: 'sending',
      action: 'start',
    });
    expect(sending).not.toContain('data-testid="scope-change-link"');
    const rereading = render(
      ready({ current: v1, history: [v1] }),
      EMPTY,
      undefined,
      undefined,
      true,
    );
    expect(rereading).not.toContain('data-testid="scope-change-link"');
  });
});

describe('FIX-TECH-011 D-1: the scope screen links to the parts of the same job', () => {
  it('offers the link below the scope controls on a ready read, never while a send or a re-read is in flight', () => {
    const html = render(ready({ current: v1, history: [v1] }));
    expect(html).toContain(`href="/jobs/${REQUEST}/parts"`);
    // below the start of work and the history: the link cannot move a control above it
    expect(html.indexOf('data-testid="scope-parts-link"')).toBeGreaterThan(
      html.indexOf('data-testid="scope-change-link"'),
    );
    const sending = render(ready({ current: v1, history: [v1] }), EMPTY, {
      kind: 'sending',
      action: 'start',
    });
    expect(sending).not.toContain('data-testid="scope-parts-link"');
    const rereading = render(
      ready({ current: v1, history: [v1] }),
      EMPTY,
      undefined,
      undefined,
      true,
    );
    expect(rereading).not.toContain('data-testid="scope-parts-link"');
  });
});

describe('FIX-TECH-022 D-1: the scope screen links to the tasks of the same job', () => {
  it('offers the link right after the parts link on a ready read, never while a send or a re-read is in flight', () => {
    const html = render(ready({ current: v1, history: [v1] }));
    expect(html).toContain(`href="/jobs/${REQUEST}/tasks"`);
    expect(html.indexOf('data-testid="scope-tasks-link"')).toBeGreaterThan(
      html.indexOf('data-testid="scope-parts-link"'),
    );
    const sending = render(ready({ current: v1, history: [v1] }), EMPTY, {
      kind: 'sending',
      action: 'start',
    });
    expect(sending).not.toContain('data-testid="scope-tasks-link"');
    const rereading = render(
      ready({ current: v1, history: [v1] }),
      EMPTY,
      undefined,
      undefined,
      true,
    );
    expect(rereading).not.toContain('data-testid="scope-tasks-link"');
  });
});

describe('FIX-TECH-010 D-1: the scope screen links to the photos of the same job', () => {
  it('offers the link after the parts link on a ready read, never while a send or a re-read is in flight', () => {
    const html = render(ready({ current: v1, history: [v1] }));
    expect(html).toContain(`href="/jobs/${REQUEST}/evidence"`);
    expect(html.indexOf('data-testid="scope-evidence-link"')).toBeGreaterThan(
      html.indexOf('data-testid="scope-parts-link"'),
    );
    const sending = render(ready({ current: v1, history: [v1] }), EMPTY, {
      kind: 'sending',
      action: 'start',
    });
    expect(sending).not.toContain('data-testid="scope-evidence-link"');
    const rereading = render(
      ready({ current: v1, history: [v1] }),
      EMPTY,
      undefined,
      undefined,
      true,
    );
    expect(rereading).not.toContain('data-testid="scope-evidence-link"');
  });

  it('FIX-TECH-012 D-1: offers the completion link after the photos link, never while a send or a re-read is in flight', () => {
    const html = render(ready({ current: v1, history: [v1] }));
    expect(html).toContain(`href="/jobs/${REQUEST}/complete"`);
    expect(html.indexOf('data-testid="scope-complete-link"')).toBeGreaterThan(
      html.indexOf('data-testid="scope-evidence-link"'),
    );
    const sending = render(ready({ current: v1, history: [v1] }), EMPTY, {
      kind: 'sending',
      action: 'start',
    });
    expect(sending).not.toContain('data-testid="scope-complete-link"');
    const rereading = render(
      ready({ current: v1, history: [v1] }),
      EMPTY,
      undefined,
      undefined,
      true,
    );
    expect(rereading).not.toContain('data-testid="scope-complete-link"');
  });
});
