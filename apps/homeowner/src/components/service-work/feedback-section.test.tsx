import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { FEEDBACK_QUESTIONS, FEEDBACK_WORDS } from '../../lib/service-work/feedback';
import { FeedbackView, type FeedbackViewProps, feedbackNotice } from './feedback-section';
import { PLACEHOLDER } from '../placeholder';

const noop = () => undefined;
const REVIEW = '66666666-6666-4666-8666-666666666666';
const props = (over: Partial<FeedbackViewProps> = {}): FeedbackViewProps => ({
  read: { kind: 'requested', reviewId: REVIEW, version: 1 },
  choices: {},
  busy: false,
  result: undefined,
  onChoose: noop,
  onSend: noop,
  onClear: noop,
  onReadAgain: noop,
  ...over,
});
const html = (over: Partial<FeedbackViewProps> = {}) =>
  renderToStaticMarkup(<FeedbackView {...props(over)} />);

describe('FIX-HO-014 Part 4 (P4-9): the feedback section', () => {
  it('no request (none made, or not theirs): no section at all', () => {
    expect(html({ read: { kind: 'none' } })).toBe('');
  });

  it('a request: the five questions as radio groups with legends, none preselected, one Send button, no text field and no score', () => {
    const markup = html();
    for (const q of FEEDBACK_QUESTIONS) {
      expect(markup).toContain(`<legend>${q.question}</legend>`);
      for (const [code] of q.answers) {
        expect(markup).toContain(`data-testid="completion-feedback-${q.key}-${code}"`);
      }
    }
    expect(markup.match(/<fieldset/g)).toHaveLength(5);
    expect(markup.match(/type="radio"/g)).toHaveLength(14);
    expect(markup).not.toContain('checked');
    expect(markup).not.toMatch(/<textarea|type="text"|type="range"|type="number"|\bstars?\b/i);
    expect(markup.match(/<button/g)).toHaveLength(1);
    expect(markup).toContain(FEEDBACK_WORDS.send);
    expect(markup).toContain(PLACEHOLDER);
  });

  it('a chosen answer is checked; while sending every control is disabled', () => {
    expect(html({ choices: { problem_fixed: 'PARTLY' } }).match(/checked=""/g)).toHaveLength(1);
    const busy = html({ busy: true });
    expect(busy).toContain(FEEDBACK_WORDS.sending);
    expect(busy.match(/disabled=""/g)).toHaveLength(15);
  });

  it('review m2: an answered question offers Clear (presentation, not for release); an unanswered one does not', () => {
    expect(html()).not.toContain(FEEDBACK_WORDS.clear);
    const markup = html({ choices: { problem_fixed: 'PARTLY', area_left_clean: 'NO' } });
    expect(markup.split(FEEDBACK_WORDS.clear)).toHaveLength(3);
    expect(markup).toContain('data-testid="completion-feedback-problem_fixed-clear"');
    expect(markup).toContain('data-testid="completion-feedback-area_left_clean-clear"');
    expect(markup).not.toContain('data-testid="completion-feedback-arrived_in_window-clear"');
    expect(markup).toMatch(
      /type="button"[^>]*data-testid="completion-feedback-problem_fixed-clear"/,
    );
    expect(markup).toContain(PLACEHOLDER);
  });

  it('already sent: one line, the answers not repeated and nothing to send', () => {
    const markup = html({ read: { kind: 'sent' }, choices: { problem_fixed: 'PARTLY' } });
    expect(markup).toContain(FEEDBACK_WORDS.sent);
    expect(markup).not.toMatch(/<form|<button|<fieldset|Partly/);
  });

  it("the outcome is the server's answer, said once in the polite region", () => {
    const sent = html({ read: { kind: 'sent' }, result: { kind: 'sent' } });
    expect(sent.split(FEEDBACK_WORDS.sent)).toHaveLength(2);
    expect(sent).toContain('data-kind="sent"');
    expect(feedbackNotice({ kind: 'conflict' })).toBe(
      'Nothing new was recorded. This page now shows what Fixora has on record. Check it, then try again.',
    );
    expect(feedbackNotice({ kind: 'conflict' }, 'failed')).not.toContain('now shows');
    expect(feedbackNotice({ kind: 'offline' })).toBe(FEEDBACK_WORDS.offline);
    expect(feedbackNotice({ kind: 'refused' })).toBe(FEEDBACK_WORDS.refused);
    expect(feedbackNotice({ kind: 'empty' })).toBe(FEEDBACK_WORDS.empty);
    expect(feedbackNotice({ kind: 'invalid' })).toBe(FEEDBACK_WORDS.invalid);
    expect(feedbackNotice({ kind: 'step_up' })).toBe(FEEDBACK_WORDS.stepUp);
    expect(feedbackNotice({ kind: 'failed', state: 'unexpected' })).toBeUndefined();
    expect(feedbackNotice(undefined)).toBeUndefined();
  });
});
