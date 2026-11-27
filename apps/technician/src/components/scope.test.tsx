import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { ScopeView } from '../lib/scope';
import type { ScopeIntent } from '../lib/scope-intents';
import type { TextProblem } from '../lib/text-bound';
import {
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
};
const v2 = {
  id: V2,
  number: 2,
  text: 'Also replace the trap.',
  recordedAt: '2030-01-05T16:00:00Z',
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
const EMPTY: Draft = { text: '' };
const ready = (over: Partial<ScopeView> = {}): Screen => ({ phase: 'ready', view: view(over) });
const render = (
  screen: Screen,
  draft: Draft = EMPTY,
  outcome?: Outcome,
  problem?: TextProblem,
  refreshing = false,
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
      ? { expected_version: 6, work_description: 'Clear the condensate line.' }
      : { expected_version: 6 },
  createdAt: 0,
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

  it('OD-W5-04: no money word is ever rendered', () => {
    for (const screen of [
      ready(),
      ready({ canConfirm: false, canStart: true, current: v1, history: [v1] }),
    ]) {
      expect(render(screen)).not.toMatch(/price|amount|\$|USD|total|cost|labor/i);
    }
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
    const draft = { text: 'My revised scope.' };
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

  it('PRICE_REQUIRED says plainly that this version cannot be confirmed from this screen, with no reason words', () => {
    const html = render(
      ready({ canConfirm: false }),
      { text: 'Words' },
      {
        kind: 'settled',
        settled: { kind: 'confirm_not_here' },
      },
    );
    expect(html).toContain('This scope cannot be confirmed from this screen');
    expect(html).toContain('Nothing was saved.');
    expect(html).not.toMatch(/price|amount|money|pay/i);
    expect(html).toContain('data-testid="scope-unsaved-text"');
  });

  it('a refusal claims no reason', () => {
    const html = render(
      ready({ canConfirm: false }),
      { text: 'Words' },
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
      { text: 'Words' },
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
      { text: 'Words' },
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
      const html = render({ phase }, { text: 'Words' });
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
