import { type ReactElement, type ReactNode, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  ACTION_WORDS,
  PROBLEM_WORDS,
  SIGNOFF_INTERIM_LABEL,
  SIGNOFF_WORDS,
} from '../../lib/service-work/completion-actions';
import {
  ActionNoticeView,
  ActionStepUp,
  IDS,
  ProblemSection,
  type ProblemSectionProps,
  SignoffSection,
  type SignoffSectionProps,
  noticeWords,
} from './completion-controls';
import { PLACEHOLDER } from '../placeholder';

const noop = () => undefined;
const signoff = (over: Partial<SignoffSectionProps> = {}): SignoffSectionProps => ({
  offered: true,
  signed: false,
  confirming: false,
  busy: false,
  onChoose: noop,
  onConfirm: noop,
  onBack: noop,
  ...over,
});
const problem = (over: Partial<ProblemSectionProps> = {}): ProblemSectionProps => ({
  offered: true,
  stage: 'closed',
  draft: '',
  problem: undefined,
  busy: false,
  onOpen: noop,
  onChange: noop,
  onReview: noop,
  onCancel: noop,
  onConfirm: noop,
  onBack: noop,
  ...over,
});

/** Expands function components and walks the element tree for the element with this test id. */
function find(node: ReactNode, testId: string): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const hit = find(child, testId);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  const element = node as ReactElement<Record<string, unknown>>;
  if (typeof element.type === 'function') {
    return find((element.type as (p: unknown) => ReactNode)(element.props), testId);
  }
  if (element.props['data-testid'] === testId) return element;
  return find(element.props.children as ReactNode, testId);
}

describe('FIX-HO-014 H-6: the sign-off control', () => {
  it('is offered only from the server statement: absent, explained, with support when not offered', () => {
    const off = renderToStaticMarkup(<SignoffSection {...signoff({ offered: false })} />);
    expect(off).toContain(SIGNOFF_WORDS.notOffered);
    expect(off).toContain('data-testid="completion-support"');
    expect(off).not.toMatch(/<button|completion-signoff-statement|INTERIM/);
    const on = renderToStaticMarkup(<SignoffSection {...signoff()} />);
    expect(on).toContain('data-testid="completion-signoff-choose"');
    expect(on).toContain(SIGNOFF_INTERIM_LABEL);
    expect(on).toContain(SIGNOFF_WORDS.statement);
    expect(on).toContain('role="note"');
  });

  it('after the sign-off it says that they signed off, not that none is offered', () => {
    const html = renderToStaticMarkup(
      <SignoffSection {...signoff({ offered: false, signed: true })} />,
    );
    expect(html).toContain(SIGNOFF_WORDS.signed);
    expect(html).not.toContain(SIGNOFF_WORDS.notOffered);
    expect(html).not.toMatch(/<button|INTERIM/);
  });

  it('the first tap opens the in-place confirm state and sends nothing; the confirm sends; Go back sends nothing', () => {
    const calls: string[] = [];
    const tree = SignoffSection(
      signoff({
        onChoose: () => calls.push('choose'),
        onConfirm: () => calls.push('confirm'),
        onBack: () => calls.push('back'),
      }),
    );
    (find(tree, 'completion-signoff-choose')?.props.onClick as () => void)();
    expect(calls).toEqual(['choose']);
    expect(find(tree, 'completion-signoff-send')).toBeUndefined();
    const confirm = SignoffSection(
      signoff({
        confirming: true,
        onConfirm: () => calls.push('confirm'),
        onBack: () => calls.push('back'),
      }),
    );
    (find(confirm, 'completion-signoff-back')?.props.onClick as () => void)();
    (find(confirm, 'completion-signoff-send')?.props.onClick as () => void)();
    expect(calls).toEqual(['choose', 'back', 'confirm']);
    const html = renderToStaticMarkup(<SignoffSection {...signoff({ confirming: true })} />);
    expect(html).toContain(`id="${IDS.signoffConfirm}"`);
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain(SIGNOFF_WORDS.confirmText);
    expect(html).toContain(SIGNOFF_INTERIM_LABEL);
  });

  it('every control is disabled while a send is in flight', () => {
    const html = renderToStaticMarkup(
      <SignoffSection {...signoff({ confirming: true, busy: true })} />,
    );
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(html).toContain(ACTION_WORDS.sending);
  });
});

describe('FIX-HO-014 H-8: the report-a-problem control', () => {
  it('is offered only from the server statement; placeholder wording is marked not for release', () => {
    const off = renderToStaticMarkup(<ProblemSection {...problem({ offered: false })} />);
    expect(off).toContain(PROBLEM_WORDS.notOffered);
    expect(off).not.toMatch(/<button|<textarea/);
    const on = renderToStaticMarkup(<ProblemSection {...problem()} />);
    expect(on).toContain('data-testid="completion-problem-open"');
    expect(on).toContain(PLACEHOLDER);
    expect(on).not.toContain('<textarea');
  });

  it('the form: a labelled text field with its hint and a character counter as the server counts; nothing is sent from the form', () => {
    const html = renderToStaticMarkup(
      <ProblemSection {...problem({ stage: 'form', draft: '\u{1F527} leaks' })} />,
    );
    expect(html).toContain(`<label for="${IDS.problemField}">${PROBLEM_WORDS.label}</label>`);
    expect(html).toContain(`id="${IDS.problemField}"`);
    expect(html).toContain(`aria-describedby="${IDS.problemField}-hint ${IDS.problemField}-count"`);
    expect(html).toContain(PROBLEM_WORDS.counter(7));
    expect(html).toContain(PROBLEM_WORDS.hint);
    expect(html).not.toContain('aria-invalid');
    expect(html).not.toContain('completion-problem-send');
  });

  it('a refused Review shows the error summary (an alert linking the field) and the field error, associated', () => {
    const html = renderToStaticMarkup(
      <ProblemSection
        {...problem({ stage: 'form', draft: 'a'.repeat(4001), problem: 'too_long' })}
      />,
    );
    expect(html).toContain(`id="${IDS.problemSummary}"`);
    expect(html).toContain('role="alert"');
    expect(html).toContain(`href="#${IDS.problemField}"`);
    expect(html).toContain(PROBLEM_WORDS.errors.too_long);
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain(`${IDS.problemField}-error`);
    expect(html).toContain('data-over="true"');
    expect(html).toContain(PROBLEM_WORDS.counter(4001));
  });

  it('the field reports each change; Review submits the form; Cancel and Go back send nothing; Confirm sends', () => {
    const calls: string[] = [];
    const form = ProblemSection(
      problem({
        stage: 'form',
        onChange: (text) => calls.push(`change:${text}`),
        onReview: () => calls.push('review'),
        onCancel: () => calls.push('cancel'),
      }),
    );
    (find(form, 'completion-problem-input')?.props.onChange as (e: unknown) => void)({
      target: { value: 'drips' },
    });
    (find(form, 'completion-problem-form')?.props.onSubmit as (e: unknown) => void)({
      preventDefault: noop,
    });
    (find(form, 'completion-problem-cancel')?.props.onClick as () => void)();
    const confirm = ProblemSection(
      problem({
        stage: 'confirm',
        draft: 'drips',
        onConfirm: () => calls.push('confirm'),
        onBack: () => calls.push('back'),
      }),
    );
    (find(confirm, 'completion-problem-back')?.props.onClick as () => void)();
    (find(confirm, 'completion-problem-send')?.props.onClick as () => void)();
    expect(calls).toEqual(['change:drips', 'review', 'cancel', 'back', 'confirm']);
  });

  it('the confirm state shows the exact text that is sent, as text, with a focusable heading', () => {
    const html = renderToStaticMarkup(
      <ProblemSection {...problem({ stage: 'confirm', draft: '<b>still</b> wet' })} />,
    );
    expect(html).toContain('&lt;b&gt;still&lt;/b&gt; wet');
    expect(html).toContain(`id="${IDS.problemConfirm}"`);
    expect(html).toContain(PROBLEM_WORDS.confirmText);
  });
});

describe('FIX-HO-014 H-6, H-8: what the page says after an answer', () => {
  it('only the server answer: recorded words only on a recorded answer; each refusal its own calm words', () => {
    expect(noticeWords({ kind: 'result', result: { kind: 'recorded', action: 'signoff' } })).toBe(
      ACTION_WORDS.recorded.signoff,
    );
    expect(noticeWords({ kind: 'result', result: { kind: 'recorded', action: 'concern' } })).toBe(
      ACTION_WORDS.recorded.concern,
    );
    expect(noticeWords({ kind: 'result', result: { kind: 'conflict' } })).toBe(
      'Nothing was recorded. The work changed in the meantime. This page now shows what Fixora has on record. Check it, then try again.',
    );
    expect(noticeWords({ kind: 'result', result: { kind: 'not_approved' } })).toBe(
      ACTION_WORDS.notApproved,
    );
    expect(noticeWords({ kind: 'result', result: { kind: 'offline' } })).toBe(ACTION_WORDS.offline);
    expect(noticeWords({ kind: 'result', result: { kind: 'refused' } })).toBe(ACTION_WORDS.refused);
    expect(noticeWords({ kind: 'confirm_closed' })).toBe(ACTION_WORDS.confirmClosed);
    expect(noticeWords({ kind: 'result', result: { kind: 'step_up' } })).toBeUndefined();
    expect(noticeWords(undefined)).toBeUndefined();
  });

  it('the notice sits in a polite region (no role="status") and is focusable; the step-up is an alert', () => {
    const html = renderToStaticMarkup(
      <ActionNoticeView notice={{ kind: 'result', result: { kind: 'conflict' } }} />,
    );
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('role="status"');
    expect(html).toContain(`id="${IDS.notice}"`);
    expect(html).toContain('tabindex="-1"');
    const notRead = renderToStaticMarkup(
      <ActionNoticeView
        notice={{ kind: 'result', result: { kind: 'conflict' } }}
        reads={{ failed: true, running: false }}
      />,
    );
    expect(notRead).toContain('Nothing was recorded.');
    expect(notRead).toContain('could not be read just now');
    expect(notRead).not.toContain('now shows');
    expect(renderToStaticMarkup(<ActionNoticeView notice={undefined} />)).not.toContain('<p');
    const stepUp = renderToStaticMarkup(<ActionStepUp />);
    expect(stepUp).toContain('role="alert"');
    expect(stepUp).toContain(ACTION_WORDS.stepUpHeading);
  });
});
