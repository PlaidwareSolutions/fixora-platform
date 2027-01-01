import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Answered } from '../../lib/tracking/use-keep-looking';
import { type KeepLookingStep, KeepLookingView, keepLookingStep } from './keep-looking';

const Q = 'question-1';
const step = (over: Partial<Parameters<typeof keepLookingStep>[0]> = {}) =>
  keepLookingStep({ questionId: Q, told: undefined, since: 'landed', waits: true, ...over });
const told = (as: Answered) => ({ questionId: Q, as });
const noop = () => undefined;
const html = (now: KeepLookingStep | undefined, mayCancel = true) =>
  renderToStaticMarkup(
    <KeepLookingView
      step={now}
      sending={false}
      mayCancel={mayCancel}
      onYes={noop}
      onNo={noop}
      onGone={noop}
      onReadAgain={noop}
    />,
  );

describe('the question from Fixora on the page of the request (G-ID-009-4)', () => {
  it('is there only while the server asks, and a new question is asked after an old answer', () => {
    expect(step()).toBe('ask');
    expect(step({ questionId: undefined })).toBeUndefined();
    expect(step({ questionId: 'question-2', told: told('accepted') })).toBe('ask');
  });
  it('thanks only when the request, read after the answer, still waits', () => {
    const accepted = told('accepted');
    const gone = { questionId: undefined, told: accepted };
    expect(step({ told: accepted, since: 'running' })).toBe('checking');
    expect(step({ ...gone, since: 'failed' })).toBe('unread');
    expect(step(gone)).toBe('thanks');
    // the same yes again, after the request was cancelled or closed: accepted, and not kept open
    expect(step({ ...gone, waits: false })).toBe('over');
  });
  it('a late answer is not needed any more', () => {
    expect(step({ questionId: undefined, told: told('not_needed'), waits: false })).toBe('over');
    expect(step({ told: told('not_needed'), since: 'running' })).toBe('checking');
  });
  it('an answer that did not get through leaves the question, until the server stops asking', () => {
    expect(step({ told: told('not_sent') })).toBe('ask_not_sent');
    expect(step({ told: told('unclear') })).toBe('ask_unclear');
    expect(step({ told: told('unclear'), questionId: undefined })).toBe('over');
  });

  const STEPS: readonly KeepLookingStep[] = [
    'ask',
    'ask_not_sent',
    'ask_unclear',
    'checking',
    'unread',
    'thanks',
    'over',
  ];
  it.each(STEPS)('%s: marked as a placeholder, no money, no time, no promise', (one) => {
    const said = html(one);
    expect(said).toContain('(Placeholder)');
    expect(said.replace(/<[^>]*>/g, ' ')).not.toMatch(
      /\$|price|cost|fee\b|free|charge|pay|refund|\bhold|\bday|hour|minute|soon|\d/i,
    );
    expect(said.includes('keep your request open')).toBe(one === 'thanks');
  });
  it('two answers with nothing chosen, and no "no" where the request cannot be cancelled', () => {
    expect(html('ask')).toContain('Yes, keep looking');
    expect(html('ask')).toContain('No, cancel my request');
    expect(html('ask')).not.toMatch(/checked|autofocus/i);
    expect(html('ask', false)).not.toContain('No, cancel');
  });
  it('without a question only the empty place that reads one out', () => {
    expect(html(undefined)).toMatch(/^<p role="status"[^>]*><\/p>$/);
  });
});
