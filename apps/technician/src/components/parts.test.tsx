import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { PartIntent } from '../lib/part-intents';
import type { PartsView } from '../lib/parts';
import {
  type Draft,
  EMPTY_DRAFT,
  type Outcome,
  PartsBody,
  type Problems,
  SETTLED_BODIES,
  SETTLED_TITLES,
  type Screen,
  announcementOf,
  draftOfSent,
  firstProblemField,
  isEmptyDraft,
  problemsOf,
  takesFocus,
} from './parts';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const handlers = {
  edit: () => undefined,
  save: () => undefined,
  check: () => undefined,
  forget: () => undefined,
  reload: () => undefined,
};
const view = (over: Partial<PartsView> = {}): PartsView => ({
  workOrderId: WORK_ORDER,
  parts: [
    {
      id: P1,
      description: 'P-trap',
      quantity: 2,
      manufacturer: 'Acme',
      modelNumber: null,
      serialNumber: null,
      installedAt: '2030-01-05T15:00:00Z',
      corrects: null,
    },
    {
      id: P2,
      description: 'P-trap, 1.5 inch',
      quantity: 1,
      manufacturer: null,
      modelNumber: 'PT-15',
      serialNumber: 'SN-1',
      installedAt: '2030-01-05T15:10:00Z',
      corrects: P1,
    },
  ],
  version: 7,
  canRecord: true,
  correctable: [P2],
  ...over,
});
const ready = (over: Partial<PartsView> = {}): Screen => ({ phase: 'ready', view: view(over) });
const render = (
  screen: Screen,
  draft: Draft = EMPTY_DRAFT,
  outcome?: Outcome,
  problems?: Problems,
  extra: { refreshing?: boolean; rereadFailed?: boolean } = {},
) =>
  renderToStaticMarkup(
    <PartsBody
      screen={screen}
      draft={draft}
      outcome={outcome}
      handlers={handlers}
      requestId={REQUEST}
      {...(problems === undefined ? {} : { problems })}
      {...extra}
    />,
  );
const intent: PartIntent = {
  subjectId: REQUEST,
  ownerId: '44444444-4444-4444-8444-444444444444',
  workOrderId: WORK_ORDER,
  action: 'record',
  idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
  correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
  body: {
    expected_version: 7,
    description: 'Shut-off valve',
    quantity: 1,
    installed_at: '2030-01-05T15:20:00.000Z',
    manufacturer: null,
    model_number: null,
    serial_number: null,
    supersedes_installed_part_id: null,
  },
  createdAt: 0,
};
const typed: Draft = { ...EMPTY_DRAFT, description: 'Shut-off valve', quantity: '1' };

describe('the parts list (AC-1, AC-2): the server history, shown truthfully', () => {
  it('every part as the server holds it; the corrected one marked only by the server link; none hidden', () => {
    const html = render(ready());
    expect(html.match(/data-testid="part"/g)).toHaveLength(2);
    expect(html).toContain('P-trap, 1.5 inch');
    expect(html).toContain('Quantity 2');
    expect(html).toContain('Maker: <span class="part-text">Acme</span>');
    expect(html).toContain('Serial number: <span class="part-text">SN-1</span>');
    expect(html).toMatch(/data-corrected="yes"[\s\S]*Corrected by a later entry/);
    expect(html).toContain('This corrects an earlier entry.');
    // Correct only on the part the server lists
    expect(html.match(/data-testid="correct-part"/g)).toHaveLength(1);
  });

  it('no parts: a statement of what Fixora holds, not a recorded fact', () => {
    const html = render(ready({ parts: [], correctable: [] }));
    expect(html).toContain('No parts are recorded on this job.');
    expect(html).not.toMatch(/no parts were used|none used/i);
  });

  it('rule 5: Correct (which fills the form) is offered only while the form is empty', () => {
    expect(render(ready(), typed)).not.toContain('data-testid="correct-part"');
    expect(render(ready(), { ...EMPTY_DRAFT, serialNumber: 'x' })).not.toContain(
      'data-testid="correct-part"',
    );
    expect(isEmptyDraft({ ...EMPTY_DRAFT, quantity: '  ' })).toBe(true);
  });

  it('OD-W5-04: no money word anywhere on any state of the screen', () => {
    const outcomes: (Outcome | undefined)[] = [
      undefined,
      { kind: 'sending' },
      { kind: 'pending', intent },
      { kind: 'pending', intent, reference: 'ref' },
      ...Object.keys(SETTLED_TITLES).map(
        (kind) =>
          ({
            kind: 'settled',
            settled:
              kind === 'invalid'
                ? { kind, fields: ['quantity'] }
                : kind === 'failed'
                  ? { kind, state: 'x', reference: 'r' }
                  : { kind },
          }) as Outcome,
      ),
    ];
    for (const outcome of outcomes) {
      const html = render(ready(), EMPTY_DRAFT, outcome);
      expect(html, JSON.stringify(outcome)).not.toMatch(/price|cost|amount|\$|currency|total/i);
    }
  });
});

describe('the form (D-4, D-11): ARIA, problems and the server bounds', () => {
  it('can_record_part true: labelled controls, each described; no maxLength (the server counts code points)', () => {
    const html = render(ready());
    for (const id of [
      'part-description',
      'part-quantity',
      'part-manufacturer',
      'part-model',
      'part-serial',
    ]) {
      expect(html, id).toContain(`for="${id}"`);
      expect(html, id).toMatch(new RegExp(`id="${id}"[^>]*aria-describedby="${id}-help"`));
    }
    expect(html).toContain('inputMode="numeric"');
    expect(html).not.toContain('maxLength');
    expect(html).toContain('<legend>Optional details</legend>');
    // review m1: the time is this device's clock at the tap; nothing claims a server time
    expect(html).toContain('data-testid="part-time-note"');
    expect(html).toContain('this device&#x27;s clock when you tap Record');
    expect(html).not.toMatch(/Fixora records the part as installed/);
    expect(html).not.toContain('aria-invalid');
  });

  it('a problem is on the control itself (aria-invalid), described, and the first one takes focus', () => {
    const problems = problemsOf({ ...EMPTY_DRAFT, quantity: '1.5', serialNumber: 'x'.repeat(201) });
    expect(problems).toEqual({
      description: 'empty',
      quantity: 'not_whole',
      serialNumber: 'too_long',
    });
    expect(firstProblemField(problems)).toBe('part-description');
    const html = render(ready(), EMPTY_DRAFT, undefined, problems);
    for (const id of ['part-description', 'part-quantity', 'part-serial']) {
      expect(html, id).toMatch(
        new RegExp(
          `id="${id}"[^>]*aria-describedby="${id}-help ${id}-problem"[^>]*aria-invalid="true"`,
        ),
      );
      expect(html, id).toContain(`id="${id}-problem"`);
    }
    expect(html).not.toMatch(/id="part-manufacturer"[^>]*aria-invalid/);
    expect(html).not.toMatch(/<fieldset[^>]*aria-invalid/);
    expect(firstProblemField({ quantity: 'missing' })).toBe('part-quantity');
  });

  it('the server bounds, counted in code points: 4000 for the part, 200 for each detail', () => {
    const emoji = '\u{1F527}';
    expect(problemsOf({ ...typed, description: emoji.repeat(4000) })).toEqual({});
    expect(problemsOf({ ...typed, description: emoji.repeat(4001) })).toEqual({
      description: 'too_long',
    });
    expect(problemsOf({ ...typed, manufacturer: emoji.repeat(200) })).toEqual({});
    expect(problemsOf({ ...typed, quantity: '2147483648' })).toEqual({ quantity: 'too_large' });
  });

  it('correcting a part says the earlier entry stays and offers a way back', () => {
    const html = render(ready(), { ...typed, correcting: P2 });
    expect(html).toContain('Correct a part');
    expect(html).toContain('Fixora keeps the earlier entry in the history, marked as corrected');
    expect(html).toContain('data-testid="part-correct-cancel"');
    expect(html).toContain('Record the correction');
  });
});

describe('truthful copy (rule 4) and completability (rule 7)', () => {
  it('a proven refusal says nothing was saved; an unknown outcome says may or may not, keeps the key, offers Check and Forget', () => {
    for (const kind of [
      'forbidden',
      'not_now',
      'correction_stale',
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
    expect(unknown).toContain('Shut-off valve');
    expect(unknown).toContain('Check with Fixora');
    expect(unknown).toContain('data-testid="part-forget"');
    expect(unknown).not.toContain('data-testid="part-form"');
    const failed = render(ready(), typed, { kind: 'pending', intent, reference: 'ref-7' });
    expect(failed).toContain('ref-7');
    expect(failed).toContain('Check with Fixora');
    const notTaken = render(ready(), typed, { kind: 'pending', intent, notTaken: true });
    expect(notTaken).toContain('It was not saved.');
    expect(notTaken).toContain('Try again');
  });

  it('no copy promises what happens next (the home record, a time, an outcome)', () => {
    const all = [...Object.values(SETTLED_TITLES), ...Object.values(SETTLED_BODIES)].join(' ');
    expect(all).not.toMatch(/home record|digital twin|home's record|will be|soon|within/i);
  });

  it('offline: nothing was sent and nothing kept to send later; the words stay', () => {
    const html = render(ready(), typed, { kind: 'settled', settled: { kind: 'offline' } });
    expect(html).toContain('You are offline, so nothing was sent');
    expect(html).toContain('Nothing was kept to send later');
    expect(html).toContain('>Shut-off valve</textarea>');
  });

  it('can_record_part false: no form, no Correct, a sentence that points to the scope screen and links to it', () => {
    const html = render(ready({ canRecord: false, correctable: [] }), typed);
    expect(html).not.toContain('data-testid="part-form"');
    expect(html).not.toContain('data-testid="correct-part"');
    expect(html).toContain('Fixora does not offer recording a part on this job right now.');
    // review m4: no copy restates the command's state rule
    expect(html).not.toMatch(/in progress/i);
    // the typed words are not lost where no form is offered
    expect(html).toContain('data-testid="part-unsaved"');
    expect(html).toContain(`href="/jobs/${REQUEST}/scope"`);
    expect(html).toContain(`href="/jobs/${REQUEST}/scope-change"`);
    expect(html).toContain('href="/jobs"');
  });

  it('every closed state says where to go next; none is a dead end', () => {
    for (const phase of ['absent', 'refused', 'unreadable'] as const) {
      const html = render({ phase });
      expect(html, phase).toContain('data-testid="parts-refresh"');
      expect(html, phase).toContain('href="/jobs"');
      expect(html, phase).toContain(`href="/jobs/${REQUEST}/scope"`);
    }
    expect(render({ phase: 'refused' })).toContain('not available to you');
    const error = render({ phase: 'error', state: 'unavailable', reference: 'ref-3' }, typed);
    expect(error).toContain('ref-3');
    expect(error).toContain('data-testid="part-unsaved"');
  });

  it('while a send or re-read is in flight: no form, no Correct, no links (nothing moves under a double tap)', () => {
    for (const html of [
      render(ready(), typed, { kind: 'sending' }),
      render(ready(), EMPTY_DRAFT, undefined, undefined, { refreshing: true }),
    ]) {
      expect(html).not.toContain('data-testid="part-form"');
      expect(html).not.toContain('data-testid="correct-part"');
      expect(html).not.toContain('data-testid="parts-links"');
      expect(html).not.toContain('data-testid="parts-refresh"');
    }
  });

  it('rule 6: a failed background re-read keeps the last view with a small notice', () => {
    const html = render(ready(), EMPTY_DRAFT, undefined, undefined, { rereadFailed: true });
    expect(html).toContain('data-testid="parts-reread-failed"');
    expect(html).toContain('data-testid="parts-list"');
  });

  it('the live region is its own and speaks the outcome; a stored send found on load takes no focus', () => {
    const html = render(ready(), EMPTY_DRAFT, { kind: 'sending' });
    expect(html).toContain('data-testid="parts-live"');
    expect(html).not.toMatch(/role="status"|data-state=|class="state"/);
    expect(announcementOf({ kind: 'settled', settled: { kind: 'saved' } })).toBe(
      'Part recorded. Fixora confirmed it.',
    );
    expect(announcementOf({ kind: 'pending', intent, initial: true })).toBe('');
    expect(takesFocus({ kind: 'pending', intent, initial: true })).toBe(false);
    expect(takesFocus({ kind: 'settled', settled: { kind: 'saved' } })).toBe(true);
  });

  it('a 400 names the fields in plain words, the recorded time included', () => {
    const html = render(ready(), typed, {
      kind: 'settled',
      settled: { kind: 'invalid', fields: ['installed_at', 'quantity'] },
    });
    expect(html).toContain(
      'Fixora named what it did not accept: the time it was recorded, the quantity.',
    );
  });
});

describe('review m3: a stored send refills the form as it was sent', () => {
  it('a forgotten or refused correction comes back as the correction, not as a new part', () => {
    const correction = { ...intent.body, supersedes_installed_part_id: P2, serial_number: 'SN-9' };
    expect(draftOfSent(correction)).toEqual({
      description: 'Shut-off valve',
      quantity: '1',
      manufacturer: '',
      modelNumber: '',
      serialNumber: 'SN-9',
      correcting: P2,
    });
    expect(draftOfSent(intent.body).correcting).toBeNull();
  });
});
