import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Question } from '../../lib/diagnose/answers';
import { StateView, type ViewState } from '../state-view';
import {
  CapturePlaceholder,
  OutcomeScreen,
  PlaceholderMarker,
  QuestionsView,
  SentView,
  StartView,
} from './diagnose-views';

const html = (node: React.ReactElement): string => renderToStaticMarkup(node);
const noop = () => undefined;

const QUESTIONS: readonly Question[] = [
  {
    question_key: 'q_text',
    section: 'intake',
    prompt: 'SERVER TEXT PROMPT',
    answer_type: 'text',
    required: true,
  },
  {
    question_key: 'q_yn',
    section: 'intake',
    prompt: 'SERVER YES NO PROMPT',
    answer_type: 'yes_no',
    required: false,
  },
];

describe('the start view (AC-07)', () => {
  const items = [
    { propertyId: 'p1', address: '1 Test Lane, Testville, ZZ 00000', status: 'Active' },
    { propertyId: 'p2', address: '2 Test Lane, Testville, ZZ 00000', status: 'Active' },
  ];
  it('labels every choice and marks the selected one', () => {
    const markup = html(
      <StartView items={items} selected="p2" onSelect={noop} onStart={noop} busy={false} />,
    );
    expect(markup).toContain('<legend>Your homes</legend>');
    expect(markup).toContain('1 Test Lane');
    expect(markup).toMatch(
      /<input[^>]*value="p2"[^>]*checked=""|<input[^>]*checked=""[^>]*value="p2"/,
    );
    expect(markup).not.toMatch(
      /<input[^>]*value="p1"[^>]*checked=""|<input[^>]*checked=""[^>]*value="p1"/,
    );
  });
  it('cannot start with nothing chosen and while busy', () => {
    expect(
      html(<StartView items={items} selected="" onSelect={noop} onStart={noop} busy={false} />),
    ).toMatch(/<button[^>]*disabled/);
    expect(
      html(<StartView items={items} selected="p1" onSelect={noop} onStart={noop} busy />),
    ).toMatch(/<button[^>]*disabled/);
  });
});

describe('the questions view (AC-07, rendering of server-provided questions)', () => {
  const view = (missing: readonly string[], values: Record<string, string> = {}) =>
    html(
      <QuestionsView
        heading="H"
        step={1}
        steps={2}
        questions={QUESTIONS}
        values={values}
        missing={missing}
        onChange={noop}
        onSave={noop}
        busy={false}
        actionLabel="Save and continue"
      />,
    );

  it('renders the server prompts, each tied to its control', () => {
    const markup = view([]);
    expect(markup).toContain('SERVER TEXT PROMPT (required)');
    expect(markup).toContain('SERVER YES NO PROMPT (optional)');
    expect(markup).toMatch(/<label for="q-q_text">/);
    expect(markup).toMatch(/<textarea[^>]*id="q-q_text"/);
    expect(markup).toContain('<legend>SERVER YES NO PROMPT (optional)</legend>');
    expect(markup).toContain('Save and continue');
    expect(markup).toContain('Text you have not saved is lost if you reload');
  });

  it('associates an error with its field and marks it invalid', () => {
    const markup = view(['q_text']);
    expect(markup).toMatch(/aria-describedby="q-q_text-error"/);
    expect(markup).toMatch(/aria-invalid="true"/);
    expect(markup).toMatch(/<p id="q-q_text-error" role="alert"/);
    expect(view([])).not.toContain('aria-invalid');
  });

  it('shows the values it is given', () => {
    expect(view([], { q_text: 'typed here', q_yn: 'yes' })).toMatch(/typed here<\/textarea>/);
    expect(view([], { q_yn: 'yes' })).toMatch(
      /<input[^>]*value="yes"[^>]*checked=""|<input[^>]*checked=""[^>]*value="yes"/,
    );
    expect(view([], { q_yn: 'yes' })).not.toMatch(
      /<input[^>]*value="no"[^>]*checked=""|<input[^>]*checked=""[^>]*value="no"/,
    );
  });
});

describe('the placeholder marker (OD-W2-03, OD-W2-04, OD-W2-07)', () => {
  it('shows only for a set the server marks not for release', () => {
    expect(html(<PlaceholderMarker status="NOT_FOR_RELEASE" />)).toContain('not for release');
    expect(html(<PlaceholderMarker status="GOVERNED" />)).toBe('');
  });
});

describe('the outcome screen (AC-04)', () => {
  it('a stop is an alert with the server wording only: no raw code in view, no way on, no way back to answers', () => {
    const markup = html(
      <OutcomeScreen
        view={{ kind: 'stop', outcome: 'deny', notice: 'SERVER DENY' }}
        captureHref="/diagnose/capture?case=x"
        onEdit={noop}
      />,
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('SERVER DENY');
    expect(markup).toContain('data-outcome="deny"');
    expect(markup).not.toContain('Safety check result');
    expect(markup).not.toContain('/diagnose/capture');
    expect(markup).not.toContain('Change my answers');
  });
  it('a held case shows the server outcome and wording, offers capture and a way back, and is not an alert', () => {
    const markup = html(
      <OutcomeScreen
        view={{ kind: 'held', outcome: 'review', notice: 'SERVER REVIEW' }}
        captureHref="/diagnose/capture?case=x"
        onEdit={noop}
      />,
    );
    expect(markup).toContain('SERVER REVIEW');
    expect(markup).toContain('data-outcome="review"');
    expect(markup).toContain('href="/diagnose/capture?case=x"');
    expect(markup).toContain('Change my answers');
    expect(markup).not.toContain('role="alert"');
    expect(markup).not.toMatch(/stop/i);
  });
  it('the neutral state (deny without wording, or an unknown outcome) never reads as sent and makes no safety claim', () => {
    const markup = html(
      <OutcomeScreen view={{ kind: 'neutral' }} captureHref="/x" onEdit={noop} />,
    );
    expect(markup).toContain('Contact support');
    expect(markup).not.toMatch(/\bsent\b/i);
    expect(markup).not.toContain('role="alert"');
    expect(markup).not.toContain('/x');
    expect(markup).not.toContain('Change my answers');
  });
});

describe('the other screens', () => {
  it('the sent view states the status label only', () => {
    expect(html(<SentView statusLabel="Sent" />)).toContain('Sent');
  });
  it('the capture placeholder is honest: nothing can be added', () => {
    const markup = html(<CapturePlaceholder />);
    expect(markup).toContain('not built yet');
    expect(markup).not.toContain('<input');
  });
});

describe('AC-05: every state the intake can reach has a screen', () => {
  const states: readonly ViewState[] = [
    'loading',
    'empty',
    'session_expired',
    'forbidden',
    'not_found',
    'conflict',
    'validation',
    'offline',
    'unavailable',
    'timeout',
    'unexpected',
  ];
  for (const state of states) {
    it(`${state} renders a titled state with a retry where retrying can help`, () => {
      const markup = html(<StateView state={state} reference="ref-1" onRetry={noop} />);
      expect(markup).toMatch(/<h2>[^<]+<\/h2>/);
      if (state === 'forbidden') expect(markup).toContain('You do not have access');
      if (state === 'conflict' || state === 'offline' || state === 'unavailable') {
        expect(markup).toContain('Try again');
      }
      if (state === 'forbidden') expect(markup).not.toContain('Try again');
    });
  }
});
