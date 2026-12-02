import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { TaskIntent } from '../lib/task-intents';
import type { TasksView } from '../lib/tasks';
import {
  type Draft,
  EMPTY_DRAFT,
  type Outcome,
  SETTLED_BODIES,
  SETTLED_TITLES,
  type Screen,
  TasksBody,
  announcementOf,
  isEmptyDraft,
  problemOf,
  takesFocus,
  unsentStage,
} from './tasks';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const V1 = '33333333-3333-4333-8333-333333333333';
const handlers = {
  edit: () => undefined,
  save: () => undefined,
  check: () => undefined,
  forget: () => undefined,
  reload: () => undefined,
};
const view = (over: Partial<TasksView> = {}): TasksView => ({
  workOrderId: WORK_ORDER,
  tasks: [
    { id: T1, description: 'Cleared the trap', completedAt: '2030-01-05T15:00:00Z' },
    { id: T2, description: 'Tested the flow', completedAt: '2030-01-05T15:10:00Z' },
  ],
  version: 7,
  canRecord: true,
  scopeVersionId: V1,
  ...over,
});
const ready = (over: Partial<TasksView> = {}): Screen => ({ phase: 'ready', view: view(over) });
const render = (
  screen: Screen,
  draft: Draft = EMPTY_DRAFT,
  outcome?: Outcome,
  extra: { refreshing?: boolean; rereadFailed?: boolean; problem?: 'empty' | 'too_long' } = {},
) =>
  renderToStaticMarkup(
    <TasksBody
      screen={screen}
      draft={draft}
      outcome={outcome}
      handlers={handlers}
      requestId={REQUEST}
      {...extra}
    />,
  );
const intent: TaskIntent = {
  subjectId: REQUEST,
  ownerId: '44444444-4444-4444-8444-444444444444',
  workOrderId: WORK_ORDER,
  action: 'record',
  idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
  correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
  body: {
    expected_version: 7,
    scope_version_id: V1,
    description: 'Replaced the washer',
    completed_at: '2030-01-05T15:20:00.000Z',
  },
  createdAt: 0,
};
const typed: Draft = 'Replaced the washer';

describe('the task list (AC-2): the server history, shown truthfully', () => {
  it('every task as the server holds it, in its order, with its time; no edit or correction', () => {
    const html = render(ready());
    expect(html.indexOf('Cleared the trap')).toBeLessThan(html.indexOf('Tested the flow'));
    expect(html.match(/data-testid="task"/g)).toHaveLength(2);
    expect(html).toContain('dateTime="2030-01-05T15:00:00Z"');
    expect(html).not.toMatch(/Correct|Edit|Delete/);
  });

  it('no tasks: a statement of what Fixora holds', () => {
    expect(render(ready({ tasks: [] }))).toContain('No tasks are recorded on this job.');
  });

  it('OD-W5-04: no money word anywhere on any state of the screen', () => {
    for (const html of [
      render(ready()),
      render(ready({ canRecord: false, scopeVersionId: null }), typed),
      render(ready(), typed, { kind: 'pending', intent }),
      ...Object.values(SETTLED_TITLES),
      ...Object.values(SETTLED_BODIES),
    ]) {
      expect(html).not.toMatch(/price|cost|amount|\$/i);
    }
  });
});

describe('the form (D-4, D-10): ARIA, problems and the server bound', () => {
  it('can_record_task true: a labelled, described text area; no maxLength; the scope and time are stated, never typed', () => {
    const html = render(ready());
    expect(html).toContain('<label for="task-description">Task done</label>');
    expect(html).toContain('aria-describedby="task-description-help"');
    expect(html).not.toContain('maxLength');
    expect(html).toContain('data-testid="task-scope-note"');
    expect(html).toContain('data-testid="task-time-note"');
    expect(html.match(/<textarea/g)).toHaveLength(1);
    expect(html).not.toMatch(/<input/);
  });

  it('a problem is on the control itself (aria-invalid) and described', () => {
    const html = render(ready(), EMPTY_DRAFT, undefined, { problem: 'empty' });
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="task-description-help task-description-problem"');
    expect(html).toContain('Write what was done before recording the task.');
  });

  it('the server bound, counted in code points: 4000', () => {
    expect(problemOf('')).toBe('empty');
    expect(problemOf('   ')).toBe('empty');
    expect(problemOf('😀'.repeat(4000))).toBeUndefined();
    expect(problemOf('😀'.repeat(4001))).toBe('too_long');
    expect(isEmptyDraft(' ')).toBe(true);
  });
});

describe('truthful copy (rule 4) and completability (rule 7)', () => {
  it('a proven refusal says nothing was saved; an unknown outcome says may or may not, keeps the key, offers Check and Forget', () => {
    for (const kind of [
      'forbidden',
      'not_now',
      'changed',
      'invalid',
      'key_reused',
      'refused',
    ] as const) {
      expect(SETTLED_BODIES[kind], kind).toMatch(/^Nothing was saved/);
    }
    for (const kind of ['unconfirmed', 'failed'] as const) {
      expect(SETTLED_BODIES[kind], kind).toMatch(/may or may not have been saved/);
    }
    const unknown = render(ready(), typed, { kind: 'pending', intent });
    expect(unknown).toContain('may or may not have been saved');
    expect(unknown).toContain('Replaced the washer');
    expect(unknown).toContain('Check with Fixora');
    expect(unknown).toContain('data-testid="task-forget"');
    expect(unknown).not.toContain('data-testid="task-form"');
    const failed = render(ready(), typed, { kind: 'pending', intent, reference: 'ref-7' });
    expect(failed).toContain('ref-7');
    const notTaken = render(ready(), typed, { kind: 'pending', intent, notTaken: true });
    expect(notTaken).toContain('It was not saved.');
    expect(notTaken).toContain('Try again');
  });

  it('offline: nothing was sent and nothing kept to send later; the words stay', () => {
    const html = render(ready(), typed, { kind: 'settled', settled: { kind: 'offline' } });
    expect(html).toContain('You are offline, so nothing was sent');
    expect(html).toContain('Nothing was kept to send later');
    expect(html).toContain('>Replaced the washer</textarea>');
  });

  it('can_record_task false: no form, a sentence that points to the scope screen and links to it; typed words kept', () => {
    const html = render(ready({ canRecord: false, scopeVersionId: null }), typed);
    expect(html).not.toContain('data-testid="task-form"');
    expect(html).toContain('Fixora does not offer recording a task on this job right now.');
    expect(html).not.toMatch(/in progress/i);
    expect(html).toContain('data-testid="task-unsaved"');
    expect(html).toContain(`href="/jobs/${REQUEST}/scope"`);
    expect(html).toContain(`href="/jobs/${REQUEST}/parts"`);
    expect(html).toContain('href="/jobs"');
  });

  it('every closed state says where to go next; none is a dead end', () => {
    for (const phase of ['absent', 'refused', 'unreadable'] as const) {
      const html = render({ phase });
      expect(html, phase).toContain('data-testid="tasks-refresh"');
      expect(html, phase).toContain('href="/jobs"');
      expect(html, phase).toContain(`href="/jobs/${REQUEST}/scope"`);
    }
    const error = render({ phase: 'error', state: 'unavailable', reference: 'ref-3' }, typed);
    expect(error).toContain('ref-3');
    expect(error).toContain('data-testid="task-unsaved"');
  });

  it('while a send or re-read is in flight: no form, no links (nothing moves under a double tap)', () => {
    for (const html of [
      render(ready(), typed, { kind: 'sending' }),
      render(ready(), EMPTY_DRAFT, undefined, { refreshing: true }),
    ]) {
      expect(html).not.toContain('data-testid="task-form"');
      expect(html).not.toContain('data-testid="tasks-links"');
      expect(html).not.toContain('data-testid="tasks-refresh"');
    }
  });

  it('rule 6: a failed background re-read keeps the last view with a small notice', () => {
    const html = render(ready(), EMPTY_DRAFT, undefined, { rereadFailed: true });
    expect(html).toContain('data-testid="tasks-reread-failed"');
    expect(html).toContain('data-testid="tasks-list"');
  });

  it('the live region is its own and speaks the outcome; a stored send found on load takes no focus', () => {
    const html = render(ready(), EMPTY_DRAFT, { kind: 'sending' });
    expect(html).toContain('data-testid="tasks-live"');
    expect(html).not.toMatch(/role="status"|data-state=|class="state"/);
    expect(announcementOf({ kind: 'settled', settled: { kind: 'saved' } })).toBe(
      'Task recorded. Fixora confirmed it.',
    );
    expect(announcementOf({ kind: 'pending', intent, initial: true })).toBe('');
    expect(takesFocus({ kind: 'pending', intent, initial: true })).toBe(false);
    expect(takesFocus({ kind: 'settled', settled: { kind: 'saved' } })).toBe(true);
  });

  it('a 400 names the fields in plain words', () => {
    const html = render(ready(), typed, {
      kind: 'settled',
      settled: { kind: 'invalid', fields: ['completed_at', 'scope_version_id'] },
    });
    expect(html).toContain(
      'Fixora named what it did not accept: the time it was recorded, the scope it was recorded under.',
    );
  });

  it('FIX-TECH-019 Part 2: typed words with nothing in flight are unsent; a send in flight or waiting is not', () => {
    expect(unsentStage(EMPTY_DRAFT, undefined)).toBeUndefined();
    expect(unsentStage(typed, undefined)).toBe('entry_unsent');
    expect(unsentStage(typed, { kind: 'sending' })).toBeUndefined();
    expect(unsentStage(typed, { kind: 'pending', intent })).toBeUndefined();
  });
});
