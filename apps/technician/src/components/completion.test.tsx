import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { CompletionView } from '../lib/completion';
import {
  CompletionBody,
  type CompletionBodyProps,
  STATUS_WORDS,
  type Screen,
  announcementOf,
  answerWords,
} from './completion';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const handlers = {
  open: () => undefined,
  cancel: () => undefined,
  confirm: () => undefined,
  retry: () => undefined,
  reload: () => undefined,
};
const view = (over: Partial<CompletionView> = {}): CompletionView => ({
  workOrderId: WORK_ORDER,
  version: 7,
  status: 'READY',
  canComplete: true,
  requirements: [{ kind: 'AFTER', minimum: 1, held: 1, missing: false }],
  missing: [],
  ...over,
});
const ready = (over: Partial<CompletionView> = {}): Screen => ({
  phase: 'ready',
  view: view(over),
});
function render(over: Partial<CompletionBodyProps> = {}): string {
  return renderToStaticMarkup(
    <CompletionBody
      screen={ready()}
      requestId={REQUEST}
      confirming={undefined}
      sending={false}
      answer={undefined}
      completed={false}
      notice={undefined}
      canRetry={false}
      handlers={handlers}
      {...over}
    />,
  );
}

describe('the completion body (FIX-TECH-012)', () => {
  it('READY: the checklist from the server and the one control that opens the confirm state; nothing confirms yet', () => {
    const html = render();
    expect(html).toContain(STATUS_WORDS.READY);
    expect(html).toContain('data-testid="completion-need"');
    expect(html).toContain('After work photos: at least 1. Fixora holds 1.');
    expect(html).toContain('<strong>Done</strong>');
    expect(html).toContain('data-testid="completion-open"');
    expect(html).not.toContain('data-testid="completion-confirm-yes"');
  });

  it('offers the completion only when the server says it can be done now', () => {
    for (const status of [
      'NOT_NOW',
      'CONDITIONS_UNCONFIGURED',
      'CONDITIONS_NOT_MET',
      'UNAVAILABLE',
    ] as const) {
      const html = render({ screen: ready({ status, canComplete: false }) });
      expect(html, status).toContain(STATUS_WORDS[status]);
      expect(html, status).not.toContain('data-testid="completion-open"');
      expect(html, status).not.toContain('data-testid="completion-confirm"');
    }
    // a READY status without the server's true offers nothing either
    expect(render({ screen: ready({ canComplete: false }) })).not.toContain(
      'data-testid="completion-open"',
    );
  });

  it('AC-2: CONDITIONS_NOT_MET names what the server says is still needed and links to the photos', () => {
    const html = render({
      screen: ready({
        status: 'CONDITIONS_NOT_MET',
        canComplete: false,
        requirements: [
          { kind: 'BEFORE', minimum: 1, held: 1, missing: false },
          { kind: 'AFTER', minimum: 2, held: 1, missing: true },
        ],
        missing: ['AFTER'],
      }),
    });
    expect(html).toContain('Still needed: photos of after work.');
    expect(html).toContain(`href="/jobs/${REQUEST}/evidence"`);
    expect(html).toContain('<strong>Still needed</strong>');
    expect(html.match(/<strong>Done<\/strong>/g)).toHaveLength(1);
  });

  it('OD-W5-08 placeholder: with nothing configured the screen shows the refusal and no checklist', () => {
    const html = render({
      screen: ready({ status: 'CONDITIONS_UNCONFIGURED', canComplete: false, requirements: [] }),
    });
    expect(html).toContain('has not set up what completing a job needs yet');
    expect(html).not.toContain('data-testid="completion-needs"');
  });

  it('D-4: the confirm state names the action and what follows, with Yes and Not now; the open control is gone', () => {
    const html = render({ confirming: { workOrderId: WORK_ORDER, version: 7 } });
    expect(html).toContain('data-testid="completion-confirm"');
    expect(html).toContain('Complete the work on this job?');
    expect(html).toContain('you cannot undo it here');
    expect(html).toContain('data-testid="completion-confirm-yes"');
    expect(html).toContain('data-testid="completion-confirm-no"');
    expect(html).not.toContain('data-testid="completion-open"');
  });

  it('while sending offers nothing and says it is not complete until Fixora confirms', () => {
    const html = render({ sending: true, confirming: undefined });
    expect(html).toContain('It is not complete until Fixora confirms it.');
    expect(html).not.toContain('data-testid="completion-open"');
    expect(html).not.toContain('data-testid="completion-refresh"');
    expect(html).not.toContain('data-testid="completion-links"');
  });

  it('AC-3: after the server confirmed it no job data is drawn; what happens next is said without time, price or payment', () => {
    const html = render({ completed: true, answer: { kind: 'completed' } });
    expect(html).toContain('Work completed. Fixora confirmed it.');
    expect(html).toContain('waits for the homeowner');
    expect(html).not.toContain('data-testid="completion-need"');
    expect(html).not.toContain('data-testid="completion-status"');
    expect(html).not.toContain('data-testid="completion-open"');
    expect(html).not.toMatch(/price|payment|\$|paid|earn|hour|day/i);
    expect(html).toContain('data-testid="completion-refresh"');
  });

  it('Try again is drawn only when offered; a confirm closed by a change says nothing was sent', () => {
    expect(render({ answer: { kind: 'unconfirmed' }, canRetry: true })).toContain(
      'data-testid="completion-retry"',
    );
    expect(render({ answer: { kind: 'not_met', missing: ['AFTER'] } })).not.toContain(
      'data-testid="completion-retry"',
    );
    expect(render({ notice: { kind: 'confirm_closed' } })).toContain('nothing was sent');
  });

  it('every answer has words; the unknown ones say may or may not', () => {
    for (const kind of ['unconfirmed', 'failed'] as const) {
      const words = answerWords(kind === 'failed' ? { kind, reference: 'r' } : { kind });
      expect(words.body).toContain('may or may not');
    }
    expect(answerWords({ kind: 'not_met', missing: ['BEFORE', 'AFTER'] }).body).toContain(
      'before work, after work',
    );
    expect(announcementOf(true, undefined, undefined)).toBe('Asking Fixora to complete the work.');
  });

  it('review m2: after a failed background re-read the last view is kept but no completion is offered', () => {
    const html = render({ rereadFailed: true });
    expect(html).toContain('data-testid="completion-reread-failed"');
    expect(html).toContain(STATUS_WORDS.READY);
    expect(html).not.toContain('data-testid="completion-open"');
    expect(render({ rereadFailed: false })).toContain('data-testid="completion-open"');
  });

  it('a refused read is the one neutral refusal', () => {
    const html = render({ screen: { phase: 'refused' } });
    expect(html).toContain('This job is not available to you here');
    expect(html).not.toContain('data-testid="completion-open"');
  });
});
