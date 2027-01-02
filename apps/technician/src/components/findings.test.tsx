import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { BriefAnswer } from '../lib/brief';
import type { FindingIntent } from '../lib/finding-intents';
import type { FindingSettled, FindingsView } from '../lib/findings';
import type { OfflineOperation } from '../lib/offline-queue';
import type { TextProblem } from '../lib/text-bound';
import {
  AiHypothesis,
  type Draft,
  FindingsBody,
  type Outcome,
  SETTLED_TITLES,
  type Screen,
  announcementOf,
  takesFocus,
} from './findings';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const F1 = '11111111-1111-4111-8111-111111111111';
const F2 = '22222222-2222-4222-8222-222222222222';
const handlers = {
  edit: () => undefined,
  save: () => undefined,
  saveAsNew: () => undefined,
  accept: () => undefined,
  check: () => undefined,
  forget: () => undefined,
  reload: () => undefined,
};
const view = (over: Partial<FindingsView> = {}): FindingsView => ({
  workOrderId: WORK_ORDER,
  findings: [
    {
      id: F1,
      text: 'Corroded valve',
      observedAt: '2030-01-05T15:00:00Z',
      recordedAt: '2030-01-05T15:01:00Z',
      corrects: null,
    },
    {
      id: F2,
      text: 'Corroded valve and a cracked trap',
      observedAt: '2030-01-05T15:10:00Z',
      recordedAt: '2030-01-05T15:11:00Z',
      corrects: F1,
    },
  ],
  version: 5,
  canRecord: true,
  correctable: [F2],
  canAccept: false,
  ...over,
});
const EMPTY: Draft = { text: '', correcting: null };
const render = (
  screen: Screen,
  draft: Draft = EMPTY,
  outcome?: Outcome,
  problem?: TextProblem,
  triedBefore = false,
) =>
  renderToStaticMarkup(
    <FindingsBody
      screen={screen}
      draft={draft}
      outcome={outcome}
      handlers={handlers}
      problem={problem}
      triedBefore={triedBefore}
    />,
  );
/** The markup of one `data-testid` element (the first), to assert what a region holds. */
function region(html: string, testId: string): string {
  const start = html.indexOf(`data-testid="${testId}"`);
  if (start < 0) return '';
  const open = html.lastIndexOf('<section', start);
  const close = html.indexOf('</section>', start);
  return html.slice(open, close);
}
const brief: BriefAnswer = {
  kind: 'ready',
  brief: {
    safetyNotice: 'Turn off the water before inspecting.',
    presentation: {
      preliminaryLabel: 'Likely a leaking supply valve',
      confidenceNotice: 'Moderate confidence.',
      limitationsNotice: 'Based on photos only.',
      reviewedNotice: null,
    },
    recommendations: [{ text: 'Check the shut-off valve' }],
    equipment: null,
    postalCode: null,
    systems: [],
    facts: [],
    media: null,
  },
};

describe('FIX-TECH-007 D-4: the two regions never mix (invariant 1)', () => {
  it('the findings region holds the technician’s records only; the AI region holds the brief only', () => {
    const findings = render({ phase: 'ready', view: view() });
    const ai = renderToStaticMarkup(
      <AiHypothesis answer={brief} failed={false} requestId={REQUEST} />,
    );
    expect(findings).toContain('Your findings');
    expect(findings).toContain('Corroded valve and a cracked trap');
    expect(findings).not.toMatch(/Likely a leaking|shut-off valve|Turn off the water|AI/);
    expect(ai).toContain('AI hypothesis: not a finding');
    expect(ai).toContain('Preliminary: this is not a confirmed finding and not a scope of work.');
    expect(ai).toContain('Likely a leaking supply valve');
    expect(ai).toContain('Turn off the water before inspecting.');
    expect(ai).not.toContain('Corroded');
    expect(ai).toContain(`href="/jobs/${REQUEST}/brief"`);
  });

  it('each brief state is said in the AI region and claims nothing else', () => {
    const cases: [BriefAnswer | undefined, boolean, string][] = [
      [{ kind: 'not_ready' }, false, 'No AI hypothesis is ready for this job yet.'],
      [{ kind: 'refused' }, false, 'The AI hypothesis is not available to you.'],
      [{ kind: 'unreadable' }, false, 'could not be shown safely'],
      [
        { kind: 'stopped', notice: 'Stop: gas smell reported.' },
        false,
        'Stop: gas smell reported.',
      ],
      [undefined, true, 'could not be loaded right now'],
    ];
    for (const [answer, failed, words] of cases) {
      const html = renderToStaticMarkup(
        <AiHypothesis answer={answer} failed={failed} requestId={REQUEST} />,
      );
      expect(html, words).toContain(words);
      expect(html).not.toContain('data-testid="ai-label"');
    }
  });
});

describe('the form is offered exactly when the server says (D-3)', () => {
  it('can_record_finding true: the labelled form; Correct only on the findings the server lists', () => {
    const html = render({ phase: 'ready', view: view() });
    expect(html).toContain('data-testid="finding-form"');
    expect(html).toMatch(/<label for="finding-input">What you found<\/label>/);
    expect(html).toContain('aria-describedby="finding-input-help"');
    expect(html.match(/data-testid="correct-finding"/g)).toHaveLength(1);
    expect(html).toContain('Corrected by a later finding.');
    expect(html).toContain('This corrects an earlier finding.');
  });

  it('can_record_finding false: no form, no Correct, neutral words that name no state', () => {
    const html = render({ phase: 'ready', view: view({ canRecord: false, correctable: [] }) });
    expect(html).not.toContain('data-testid="finding-form"');
    expect(html).not.toContain('data-testid="correct-finding"');
    expect(html).toContain('Findings cannot be recorded on this job right now.');
    expect(html).not.toMatch(/TECH_REVIEW|ARRIVED|IN_PROGRESS|CREATED|accepted/i);
  });

  it('an empty finding is not sent: the problem is tied to the text area', () => {
    const html = render({ phase: 'ready', view: view() }, EMPTY, undefined, 'empty');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="finding-input-help finding-problem"');
    expect(html).toContain('Write what you found before saving.');
  });

  it('FIX-TECH-008 review m2: a finding over the bound by the server count is not sent, and the problem says so', () => {
    const html = render({ phase: 'ready', view: view() }, EMPTY, undefined, 'too_long');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('The finding is longer than 4000 characters.');
    // the text area no longer counts UTF-16 units: the bound is the server count, checked on save
    expect(html).not.toContain('maxLength');
  });

  it('correcting a finding says so and offers a way back to a new finding', () => {
    const html = render({ phase: 'ready', view: view() }, { text: 'Edited', correcting: F2 });
    expect(html).toContain('Correct a finding');
    expect(html).toContain('Save the correction');
    expect(html).toContain('data-testid="finding-correct-cancel"');
  });
});

describe('a refused save shows its reason and loses no draft (AC-2)', () => {
  const draft: Draft = { text: 'My unsaved words', correcting: null };
  const refusals: FindingSettled['kind'][] = [
    'forbidden',
    'not_now',
    'correction_stale',
    'changed',
    'invalid',
    'key_reused',
  ];
  it.each(refusals)('%s: "Nothing was saved", the text kept in the form', (kind) => {
    const html = render({ phase: 'ready', view: view() }, draft, {
      kind: 'settled',
      settled: kind === 'invalid' ? { kind, fields: [] } : { kind },
    } as Outcome);
    expect(html).toContain(SETTLED_TITLES[kind]);
    expect(html).toMatch(/Nothing was saved( by this request)?\./);
    expect(html).toContain('My unsaved words');
  });

  it('where no form is offered (refused read, closed job) the unsaved text is still shown', () => {
    for (const screen of [
      { phase: 'refused' },
      { phase: 'absent' },
      { phase: 'ready', view: view({ canRecord: false, correctable: [] }) },
    ] as Screen[]) {
      const html = render(screen, draft, {
        kind: 'settled',
        settled: { kind: 'forbidden' },
      });
      expect(html, screen.phase).toContain('Your text that was not saved');
      expect(html, screen.phase).toContain('My unsaved words');
    }
  });

  it('the forbidden refusal claims no reason', () => {
    const html = render({ phase: 'refused' }, draft, {
      kind: 'settled',
      settled: { kind: 'forbidden' },
    });
    const result = region(html, 'finding-result');
    expect(result).not.toMatch(/suspend|ended|assign|removed|status|permission/i);
  });
});

describe('unknown outcomes are told apart from "not saved"', () => {
  const intent: FindingIntent = {
    subjectId: REQUEST,
    ownerId: 'u1',
    workOrderId: WORK_ORDER,
    action: 'record',
    idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
    correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
    body: {
      expected_version: 5,
      description: 'Sent words',
      observed_at: '2030-01-05T15:00:00.000Z',
      supersedes_finding_id: null,
    },
    createdAt: 1,
  };

  it('no answer: "may or may not have been saved", the sent text, Check with Fixora and Forget; no form', () => {
    const html = render({ phase: 'ready', view: view() }, EMPTY, { kind: 'pending', intent });
    expect(html).toContain('It may or may not have been saved.');
    expect(html).toContain('Sent words');
    expect(html).toContain('Check with Fixora');
    expect(html).toContain('Forget it on this device');
    expect(html).not.toContain('data-testid="finding-form"');
    expect(html).not.toContain('Nothing was saved');
  });

  it('not taken (503, rate limited, signed out): "It was not saved", Try again with the same send', () => {
    const html = render({ phase: 'ready', view: view() }, EMPTY, {
      kind: 'pending',
      intent,
      notTaken: true,
    });
    expect(html).toContain('It was not saved.');
    expect(html).toContain('Try again');
    expect(html).not.toContain('may or may not');
  });

  it('the live region speaks the outcome; a stored send found on load takes no focus', () => {
    expect(announcementOf(undefined)).toBe('');
    expect(announcementOf({ kind: 'sending' })).toBe('Saving your finding. It is not saved yet.');
    expect(announcementOf({ kind: 'pending', intent, initial: true })).toBe('');
    expect(takesFocus({ kind: 'pending', intent, initial: true })).toBe(false);
    expect(takesFocus({ kind: 'pending', intent })).toBe(true);
    expect(takesFocus({ kind: 'settled', settled: { kind: 'saved' } })).toBe(true);
    const html = render({ phase: 'loading' });
    expect(html).toContain('data-testid="findings-live"');
    // lesson 11: the always-present region reuses no app-wide selector
    expect(html).not.toMatch(
      /data-testid="findings-live"[^>]*(role="status"|class="state"|data-state)/,
    );
  });

  it('saved: the confirmation is the server’s, the findings list follows', () => {
    const html = render({ phase: 'ready', view: view() }, EMPTY, {
      kind: 'settled',
      settled: { kind: 'saved' },
    });
    expect(html).toContain('Finding saved. Fixora confirmed it.');
  });
});

describe('accepting the work order (lead ruling on G-TECH-007-1)', () => {
  const closed = view({ canRecord: false, correctable: [], findings: [] });
  it('offered only when the server says so; the words say what accepting does', () => {
    const html = render({ phase: 'ready', view: { ...closed, canAccept: true } });
    expect(html).toContain('data-testid="accept-work-order"');
    expect(html).toContain('Accept this job and start your review');
    expect(html).toContain('starts your review');
    expect(html).not.toContain('data-testid="finding-form"');
    expect(html).not.toMatch(/CREATED|ACCEPTED|TECH_REVIEW/);
    const no = render({ phase: 'ready', view: closed });
    expect(no).not.toContain('accept-work-order');
    expect(no).toContain('Findings cannot be recorded on this job right now.');
  });

  it('the form wins when a finding may already be recorded', () => {
    const html = render({ phase: 'ready', view: view({ canAccept: true }) });
    expect(html).toContain('data-testid="finding-form"');
    expect(html).not.toContain('accept-work-order');
  });

  it('an unknown accept says "may or may not have been accepted"; not taken says it changed nothing', () => {
    const intent: FindingIntent = {
      subjectId: REQUEST,
      ownerId: 'u1',
      workOrderId: WORK_ORDER,
      action: 'accept',
      idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
      correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
      body: { expected_version: 1 },
      createdAt: 1,
    };
    const unknown = render({ phase: 'ready', view: closed }, EMPTY, { kind: 'pending', intent });
    expect(unknown).toContain('It may or may not have been accepted.');
    expect(unknown).toContain('data-testid="accept-sent"');
    expect(unknown).not.toContain('finding-sent-text');
    const notTaken = render({ phase: 'ready', view: closed }, EMPTY, {
      kind: 'pending',
      intent,
      notTaken: true,
    });
    expect(notTaken).toContain('Nothing was changed by this request.');
    expect(notTaken).not.toContain('may or may not');
    expect(announcementOf({ kind: 'sending', action: 'accept' })).toBe(
      'Accepting the job. It is not accepted yet.',
    );
  });

  it.each(['accept_forbidden', 'accept_changed', 'accept_invalid', 'accept_key_reused'] as const)(
    'review M2: %s says this request changed nothing, never that the job was not accepted, and claims no reason',
    (kind) => {
      const html = render({ phase: 'ready', view: closed }, EMPTY, {
        kind: 'settled',
        settled: { kind },
      });
      expect(html).toMatch(/This request changed nothing|Nothing was changed by this request/);
      expect(html).not.toMatch(/not accepted|suspend|ended|status/i);
    },
  );
});

describe('review M2, m2, m3, m4', () => {
  it('M2: while the job is read again after an answer, no action control is offered', () => {
    const html = renderToStaticMarkup(
      <FindingsBody
        screen={{ phase: 'ready', view: view({ canAccept: false }) }}
        draft={EMPTY}
        outcome={{ kind: 'settled', settled: { kind: 'saved' } }}
        handlers={handlers}
        refreshing
      />,
    );
    for (const id of ['finding-form', 'correct-finding', 'accept-work-order', 'findings-refresh']) {
      expect(html, id).not.toContain(`data-testid="${id}"`);
    }
    const accept = renderToStaticMarkup(
      <FindingsBody
        screen={{
          phase: 'ready',
          view: view({ canRecord: false, correctable: [], canAccept: true }),
        }}
        draft={EMPTY}
        outcome={{ kind: 'settled', settled: { kind: 'accept_started' } }}
        handlers={handlers}
        refreshing
      />,
    );
    expect(accept).not.toContain('accept-work-order');
  });

  it('M2: a save conflict says this request saved nothing, not that the finding is missing', () => {
    const html = render(
      { phase: 'ready', view: view() },
      { text: 'x', correcting: null },
      {
        kind: 'settled',
        settled: { kind: 'changed' },
      },
    );
    expect(html).toContain('this request saved nothing');
    expect(html).toContain('If your finding is not listed, save it again.');
  });

  it('m2: absent and refused offer to read the findings again', () => {
    for (const phase of ['absent', 'refused', 'unreadable'] as const) {
      expect(render({ phase }), phase).toContain('data-testid="findings-refresh"');
    }
  });

  it('m3: a 400 names the fields in plain words; the help states the contract limit', () => {
    const html = render(
      { phase: 'ready', view: view() },
      { text: 'x', correcting: null },
      {
        kind: 'settled',
        settled: { kind: 'invalid', fields: ['description', 'observed_at'] },
      },
    );
    expect(html).toContain(
      'Fixora named what it did not accept: what you found (the text), the time it was observed.',
    );
    expect(html).toContain('Up to 4000 characters.');
    const none = render({ phase: 'ready', view: view() }, EMPTY, {
      kind: 'settled',
      settled: { kind: 'invalid', fields: [] },
    });
    expect(none).not.toContain('finding-invalid-fields');
  });

  it('m4: a reused key is its own neutral "saved nothing"', () => {
    const html = render({ phase: 'ready', view: view() }, EMPTY, {
      kind: 'settled',
      settled: { kind: 'key_reused' },
    });
    expect(html).toContain('This request saved nothing');
    expect(html).not.toContain('The job changed');
  });
});

describe('FIX-TECH-016: a finding kept in the offline queue (D-8, D-9)', () => {
  const operation: OfflineOperation = {
    operation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
    operation_type: 'service.record_finding',
    operation_version: 1,
    entity_type: 'WorkOrder',
    entity_id: WORK_ORDER,
    expected_entity_version: 5,
    created_at: '2030-01-05T15:00:00.000Z',
    payload: {
      expected_version: 5,
      description: 'Queued words',
      observed_at: '2030-01-05T15:00:00.000Z',
      supersedes_finding_id: null,
    },
    subject_id: REQUEST,
    owner_id: 'u1',
    correlation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
    status: 'QUEUED',
  };

  it('queued: kept on this device, not a finding until Fixora confirms it; Send now and Forget; no form', () => {
    const html = render({ phase: 'ready', view: view() }, EMPTY, { kind: 'queued', operation });
    expect(html).toContain('Kept on this device, not sent yet');
    expect(html).toContain('It is not a finding until Fixora confirms it.');
    expect(html).toContain('Queued words');
    expect(html).toContain('data-testid="finding-send-now"');
    expect(html).toContain('data-testid="finding-forget"');
    expect(html).toContain(
      'Kept since <time dateTime="2030-01-05T15:00:00.000Z">Sat, Jan 5, 9:00 AM CST</time> (this device’s clock)',
    );
    expect(html).not.toContain('data-testid="finding-form"');
    expect(html).not.toContain('data-testid="correct-finding"');
    expect(html).not.toMatch(/Finding saved|Fixora confirmed it/);
  });

  it('one the device never confirmed is said to go by a tap only; one on the page alone says so', () => {
    const shown = (stands: 'stored' | 'provisional' | 'memory' | 'suspended') =>
      render({ phase: 'ready', view: view() }, EMPTY, { kind: 'queued', operation, stands });
    const byTap = shown('provisional');
    expect(byTap).toContain('data-testid="finding-queued-by-tap"');
    expect(byTap).toContain('the app does not send it by itself');
    expect(byTap).not.toContain('The app sends it when the connection is back');
    expect(byTap).not.toContain('not sent yet');
    expect(byTap).toContain('data-testid="finding-send-now"');
    expect(byTap).toContain('data-testid="finding-forget"');
    expect(shown('memory')).toContain('Kept on this page only, not sent yet');
    expect(shown('memory')).toContain('lost if you close this page');
    expect(shown('suspended')).toContain('You asked to forget this finding');
    expect(shown('suspended')).toContain('may still send it');
    expect(shown('suspended')).not.toContain('The app sends it when the connection is back');
    expect(shown('stored')).not.toMatch(/finding-queued-(by-tap|page-only|forget-not-done)/);
  });

  it('a try with no answer says "may or may not"; not taken claims nothing of an earlier try', () => {
    const lost = render({ phase: 'ready', view: view() }, EMPTY, {
      kind: 'queued',
      operation,
      lastTry: 'unconfirmed',
    });
    expect(lost).toContain('Kept on this device, not confirmed yet');
    expect(lost).toContain('may or may not have been saved');
    const refused = render({ phase: 'ready', view: view() }, EMPTY, {
      kind: 'queued',
      operation,
      lastTry: 'not_delivered',
    });
    expect(refused).toContain(
      'Fixora did not take the last try. An earlier try may have been saved.',
    );
  });

  it('a queued finding answered with a conflict keeps the text and says it will not be sent again', () => {
    const html = render(
      { phase: 'ready', view: view() },
      { text: 'Queued words', correcting: null },
      {
        kind: 'settled',
        settled: { kind: 'changed' },
        queued: operation,
      },
    );
    expect(html).toContain('The job changed, so this request saved nothing');
    expect(html).toContain('kept on this device while it was offline');
    expect(html).toContain('the app will not send it again');
    expect(html).toContain('data-testid="finding-queued-text"');
    // review MAJOR-1: nothing of it is on the device any more; the screen says so and offers no Forget
    expect(html).toContain('This device no longer keeps these words');
    expect(html).toContain('copy them before you leave or reload this page');
    expect(html).not.toContain('data-testid="finding-forget"');
    // the form is offered again with the text back in it (a new save is a new tap)
    expect(html).toContain('data-testid="finding-form"');
    expect(html).toContain('>Queued words</textarea>');
  });

  it('MINOR-1: a queued correction says it corrects an earlier finding', () => {
    const correction: OfflineOperation = {
      ...operation,
      payload: { ...operation.payload, supersedes_finding_id: F2 },
    };
    const html = render({ phase: 'ready', view: view() }, EMPTY, {
      kind: 'queued',
      operation: correction,
    });
    expect(html).toContain('This corrects one of your earlier findings');
    expect(
      render({ phase: 'ready', view: view() }, EMPTY, { kind: 'queued', operation }),
    ).not.toContain('finding-queued-corrects');
  });

  it('MINOR-4: a Save refused because a finding already waits says so and keeps the new words on the page', () => {
    const html = render(
      { phase: 'ready', view: view() },
      { text: 'Newer words', correcting: null },
      { kind: 'queued', operation, blocked: true },
    );
    expect(html).toContain('Nothing new was kept.');
    expect(html).toContain('only one can wait at a time');
    expect(html).toContain('data-testid="finding-unsaved-text">Newer words');
    expect(html).not.toContain('data-testid="finding-form"');
  });

  it('a queued finding the server committed is the server’s confirmation, no "not saved" words', () => {
    const html = render({ phase: 'ready', view: view() }, EMPTY, {
      kind: 'settled',
      settled: { kind: 'saved' },
      queued: operation,
    });
    expect(html).toContain('Finding saved. Fixora confirmed it.');
    expect(html).not.toContain('will not send it again');
  });

  it('accept while offline: nothing sent or kept, said plainly', () => {
    const html = render(
      { phase: 'ready', view: view({ canRecord: false, canAccept: true }) },
      EMPTY,
      {
        kind: 'settled',
        settled: { kind: 'accept_offline' },
      },
    );
    expect(html).toContain('This device is offline, so the job was not accepted');
    expect(html).toContain('Nothing was sent and nothing is kept on this device.');
  });

  it('the live region speaks a queued finding; one found on load takes no focus', () => {
    expect(announcementOf({ kind: 'queued', operation })).toBe(
      'Your finding is kept on this device and has not been sent. It is not saved yet.',
    );
    expect(announcementOf({ kind: 'queued', operation, initial: true })).toBe('');
    expect(takesFocus({ kind: 'queued', operation, initial: true })).toBe(false);
    expect(takesFocus({ kind: 'queued', operation })).toBe(true);
  });
});

describe('FIX-TECH-017 section 10: words that were tried before', () => {
  it('the form offers to record them as a new finding, only then', () => {
    const ready: Screen = { phase: 'ready', view: view() };
    const words: Draft = { text: 'A worn valve.', correcting: null };
    expect(render(ready, words)).not.toContain('finding-save-as-new');
    const asked = render(ready, words, undefined, undefined, true);
    expect(asked).toContain('Record it as a new finding');
    expect(asked).toContain('Fixora may already have recorded them');
    expect(asked).toContain('A worn valve.');
  });
});
