import { describe, expect, it } from 'vitest';

import { caseStatusLabel, outcomeView, reportableOutcome } from './outcome';

const NOTICES = [
  { outcome: 'allow', text: 'SERVER ALLOW SENTENCE' },
  { outcome: 'review', text: 'SERVER REVIEW SENTENCE' },
  { outcome: 'deny', text: 'SERVER DENY SENTENCE' },
] as const;

const submitted = (outcome: string) =>
  ({
    diagnostic_case_id: 'c',
    safety_check: { outcome, allows_result: outcome === 'allow', reason_codes: [] },
  }) as unknown as Parameters<typeof outcomeView>[0];

describe('the submit outcome view (AC-04): only the server decides', () => {
  it('shows the server wording of the outcome the server returned, verbatim', () => {
    expect(outcomeView(submitted('allow'), NOTICES)).toEqual({
      kind: 'proceed',
      outcome: 'allow',
      notice: 'SERVER ALLOW SENTENCE',
    });
    expect(outcomeView(submitted('review'), NOTICES)).toEqual({
      kind: 'held',
      outcome: 'review',
      notice: 'SERVER REVIEW SENTENCE',
    });
    expect(outcomeView(submitted('deny'), NOTICES)).toEqual({
      kind: 'stop',
      outcome: 'deny',
      notice: 'SERVER DENY SENTENCE',
    });
  });

  it('a stop is produced by the server outcome deny and by nothing else', () => {
    const others = ['allow', 'review', 'DENY', 'stop', 'emergency', 'deny ', '', 'unknown'];
    for (const outcome of others) {
      expect(outcomeView(submitted(outcome), NOTICES).kind, outcome).not.toBe('stop');
    }
  });

  it('the review outcome (no active safety policy, OD-W2-04) is neither a stop nor an all-clear', () => {
    const view = outcomeView(submitted('review'), NOTICES);
    expect(view.kind).toBe('held');
    expect(view.kind).not.toBe('stop');
    expect(view.kind).not.toBe('proceed');
  });

  it('an outcome this client does not know is the neutral state and carries no wording', () => {
    expect(outcomeView(submitted('quarantine'), NOTICES)).toEqual({ kind: 'neutral' });
  });

  it('a known outcome (deny too) for which the server stated no wording invents none: neutral, never a stop and never a way on', () => {
    expect(
      outcomeView(
        submitted('deny'),
        NOTICES.filter((n) => n.outcome !== 'deny'),
      ),
    ).toEqual({
      kind: 'neutral',
    });
  });

  it('only the three closed outcomes are ever reported', () => {
    expect(reportableOutcome(outcomeView(submitted('review'), NOTICES))).toBe('review');
    expect(reportableOutcome(outcomeView(submitted('quarantine'), NOTICES))).toBeUndefined();
  });
});

describe('case status labels', () => {
  it('names the two states the requirement names and invents none for the rest', () => {
    expect(caseStatusLabel('DRAFT')).toBe('Not sent yet');
    expect(caseStatusLabel('SUBMITTED')).toBe('Sent');
    expect(caseStatusLabel('CUSTOMER_DECISION')).toBe('Result ready');
    // a result that is not published yet is not one the person can open
    expect(caseStatusLabel('PRELIMINARY_RESULT_READY')).toBe('Other status');
    expect(caseStatusLabel('REVIEWING')).toBe('Other status');
    expect(caseStatusLabel('constructor')).toBe('Other status');
  });
});
