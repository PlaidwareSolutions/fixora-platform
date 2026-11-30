import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { PartIntent } from '../lib/part-intents';
import type { EquipmentState, PartsView } from '../lib/parts';
import {
  type Draft,
  EMPTY_DRAFT,
  type Outcome,
  PartsBody,
  type Problems,
  SETTLED_BODIES,
  SETTLED_TITLES,
  type Screen,
  EQUIPMENT_EARLIER_GONE,
  EQUIPMENT_EARLIER_NOT_READ,
  EQUIPMENT_GONE,
  EQUIPMENT_NOT_READ,
  type EquipmentGone,
  announcementOf,
  correctionOf,
  goneAfterRead,
  goneReason,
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
  correct: () => undefined,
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
      equipmentId: null,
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
      equipmentId: null,
    },
  ],
  version: 7,
  canRecord: true,
  correctable: [P2],
  ...over,
});
const ready = (
  over: Partial<PartsView> = {},
  equipment: EquipmentState = { kind: 'list', items: [] },
): Screen => ({ phase: 'ready', view: view(over), equipment });
const render = (
  screen: Screen,
  draft: Draft = EMPTY_DRAFT,
  outcome?: Outcome,
  problems?: Problems,
  extra: { refreshing?: boolean; rereadFailed?: boolean; gone?: EquipmentGone } = {},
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
    equipment_id: null,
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
      equipmentId: null,
    });
    expect(draftOfSent(intent.body).correcting).toBeNull();
  });
});

const E1 = 'eeeeeeee-1111-4111-8111-111111111111';
const E2 = 'eeeeeeee-2222-4222-8222-222222222222';
const E3 = 'eeeeeeee-3333-4333-8333-333333333333';
/** Three items; only the second carries a category (OD-SVC-008-B1 offers it alone). */
const MIXED: EquipmentState = {
  kind: 'list',
  items: [
    { id: E1, number: 1, category: null },
    { id: E2, number: 2, category: 'furnace' },
    { id: E3, number: 3, category: null },
  ],
};
const [FIRST, SECOND] = view().parts;
if (FIRST === undefined || SECOND === undefined) throw new Error('the fixture has two parts');
const BOTH: EquipmentState = {
  kind: 'list',
  items: [
    { id: E1, number: 1, category: 'water_heater' },
    { id: E2, number: 2, category: 'furnace' },
  ],
};
const radios = (html: string) =>
  [...html.matchAll(/<input type="radio" id="([^"]+)"/g)].map((m) => m[1] ?? '');

describe('FIX-SVC-008 Part B: "Fitted to" (D-1, D-5)', () => {
  it('C-1 only the offered items are radios, in server order with their server numbers; none checked by default; a hostile category is text', () => {
    const html = render(ready({}, MIXED));
    expect(radios(html)).toEqual(['part-equipment-none', 'part-equipment-2']);
    expect(html).toContain('Equipment item 2, furnace');
    expect(html).not.toMatch(/Equipment item 1|Equipment item 3/);
    expect(html).toMatch(/id="part-equipment-none"[^>]*checked=""/);
    expect(html).not.toMatch(/id="part-equipment-2"[^>]*checked=""/);
    expect(html).toContain(`value="${E2}"`);
    const both = render(ready({}, BOTH));
    expect(radios(both)).toEqual(['part-equipment-none', 'part-equipment-1', 'part-equipment-2']);
    expect(both.indexOf('Equipment item 1, water_heater')).toBeLessThan(
      both.indexOf('Equipment item 2, furnace'),
    );
    const hostile = render(
      ready({}, { kind: 'list', items: [{ id: E1, number: 1, category: '<img src=x>' }] }),
    );
    expect(hostile).toContain('Equipment item 1, &lt;img src=x&gt;');
    expect(hostile).not.toContain('<img');
    // a choice shows checked
    expect(render(ready({}, BOTH), { ...EMPTY_DRAFT, equipmentId: E2 })).toMatch(
      /id="part-equipment-2"[^>]*checked=""/,
    );
  });

  it('C-2 an empty list: only the none radio and the empty sentence; the form is offered', () => {
    const html = render(ready({}, { kind: 'list', items: [] }));
    expect(radios(html)).toEqual(['part-equipment-none']);
    expect(html).toContain('data-testid="part-equipment-empty"');
    expect(html).toContain('data-testid="part-form"');
  });

  it('C-3 not listed, failed and unreadable: the form is still offered, no item radio, each its own sentence', () => {
    for (const [equipment, id] of [
      [{ kind: 'not_listed' }, 'part-equipment-not-listed'],
      [{ kind: 'failed' }, 'part-equipment-unavailable'],
      [{ kind: 'unreadable' }, 'part-equipment-unavailable'],
    ] as const) {
      const html = render(ready({}, equipment));
      expect(html, id).toContain('data-testid="part-form"');
      expect(radios(html), id).toEqual(['part-equipment-none']);
      expect(html, id).toContain(`data-testid="${id}"`);
      expect(html, id).toMatch(
        new RegExp(
          `aria-describedby="part-equipment-help ${id}"[^>]*data-testid="part-equipment-choice"|data-testid="part-equipment-choice"[^>]*aria-describedby="part-equipment-help ${id}"`,
        ),
      );
    }
  });

  it('C-8 nothing offered (only null categories): only the none radio and the empty sentence; save builds no equipment', () => {
    const allNull: EquipmentState = {
      kind: 'list',
      items: [
        { id: E1, number: 1, category: null },
        { id: E3, number: 2, category: null },
      ],
    };
    const html = render(ready({}, allNull));
    expect(radios(html)).toEqual(['part-equipment-none']);
    expect(html).toContain('data-testid="part-equipment-empty"');
    expect(html).toContain('data-testid="part-form"');
    expect(html).not.toContain(E1);
    // the stored body built from the empty choice carries equipment_id null (sendPart then omits the key)
    expect(draftOfSent({ ...intent.body, equipment_id: null }).equipmentId).toBeNull();
    expect(EMPTY_DRAFT.equipmentId).toBeNull();
  });

  it('C-7 accessibility structure: a fieldset with a legend, a label per radio, the help named by the group, no tabindex', () => {
    const html = render(ready({}, BOTH));
    const group =
      /<fieldset[^>]*data-testid="part-equipment-choice"[\s\S]*?<\/fieldset>/.exec(html)?.[0] ?? '';
    expect(group).not.toBe('');
    expect(group).toContain('<legend>Fitted to</legend>');
    expect(group).toMatch(/aria-describedby="part-equipment-help"/);
    expect(group).toContain('id="part-equipment-help"');
    for (const id of radios(group)) expect(group, id).toContain(`for="${id}"`);
    expect(group).not.toContain('tabindex');
    expect(group).not.toContain('tabIndex');
    expect(group.match(/name="part-equipment"/g)).toHaveLength(3);
    // nested inside "Optional details"
    expect(html).toMatch(/<legend>Optional details<\/legend>[\s\S]*<legend>Fitted to<\/legend>/);
    expect(group).not.toMatch(/aria-invalid/);
  });

  it('C-6 the gone notice: in the group, named by it and spoken by the live region', () => {
    const html = render(ready({}, BOTH), EMPTY_DRAFT, undefined, undefined, {
      gone: 'not_offered',
    });
    expect(html).toContain('data-testid="part-equipment-gone"');
    expect(html).toContain(EQUIPMENT_GONE.replace("'", '&#x27;'));
    expect(html).toMatch(/aria-describedby="part-equipment-help part-equipment-gone"/);
    const live = /data-testid="parts-live"[^>]*>([^<]*)</.exec(html)?.[1] ?? '';
    expect(live).toContain('no longer listed by Fixora');
    expect(render(ready({}, BOTH))).not.toContain('part-equipment-gone');
  });

  const liveOf = (html: string): string =>
    /data-testid="parts-live"[^>]*>([^<]*)</.exec(html)?.[1] ?? '';
  const escaped = (words: string): string => words.replaceAll("'", '&#x27;');

  it('C-6b review m1: a list that could not be read says only that, never "no longer listed"', () => {
    const html = render(ready({}, BOTH), EMPTY_DRAFT, undefined, undefined, { gone: 'not_read' });
    expect(EQUIPMENT_NOT_READ).toBe(
      'The equipment list could not be read just now, so Fitted to was set back to None of these. Read the parts again to choose the item again, or record the part without it.',
    );
    expect(html).toContain(escaped(EQUIPMENT_NOT_READ));
    expect(liveOf(html)).toContain(escaped(EQUIPMENT_NOT_READ));
    expect(html).not.toContain('no longer listed');
    expect(html).not.toContain('you chose');
  });

  it('C-6c review m2: a correction whose earlier item is not offered names the earlier part, not a choice', () => {
    const html = render(ready({}, BOTH), EMPTY_DRAFT, undefined, undefined, {
      gone: 'earlier_not_offered',
    });
    expect(EQUIPMENT_EARLIER_GONE).toBe(
      'The equipment item on the earlier part is no longer offered, so Fitted to is set to None of these.',
    );
    expect(html).toContain(escaped(EQUIPMENT_EARLIER_GONE));
    expect(liveOf(html)).toContain(escaped(EQUIPMENT_EARLIER_GONE));
    expect(html).not.toContain('you chose');
    expect(html).not.toContain('no longer listed by Fixora');
  });

  it('C-6e review m-4: a correction while the list could not be read says only that, and claims no earlier choice', () => {
    const html = render(ready({}, BOTH), EMPTY_DRAFT, undefined, undefined, {
      gone: 'earlier_not_read',
    });
    expect(EQUIPMENT_EARLIER_NOT_READ).toBe(
      "The equipment list could not be read just now, so Fitted to is set to None of these for this correction. Read the parts again to choose the earlier part's item, or record the part without it.",
    );
    expect(html).toContain(escaped(EQUIPMENT_EARLIER_NOT_READ));
    expect(liveOf(html)).toContain(escaped(EQUIPMENT_EARLIER_NOT_READ));
    expect(html).not.toContain('set back');
    expect(html).not.toContain('no longer');
    expect(html).not.toContain('you chose');
  });

  it('C-6f second review min-2: a list Fixora answered clears only the notices that said it could not be read', () => {
    const list = { kind: 'list', items: [] } as const;
    for (const answered of [list, { kind: 'not_listed' } as const]) {
      expect(goneAfterRead('not_read', answered)).toBeUndefined();
      expect(goneAfterRead('earlier_not_read', answered)).toBeUndefined();
      expect(goneAfterRead('not_offered', answered)).toBe('not_offered');
      expect(goneAfterRead('earlier_not_offered', answered)).toBe('earlier_not_offered');
      expect(goneAfterRead(undefined, answered)).toBeUndefined();
    }
    for (const kind of ['failed', 'unreadable', 'not_read'] as const) {
      expect(goneAfterRead('not_read', { kind }), kind).toBe('not_read');
      expect(goneAfterRead('earlier_not_read', { kind }), kind).toBe('earlier_not_read');
    }
  });

  it('C-6d the reason follows what the list says: an answer, or only that it could not be read', () => {
    const list = { kind: 'list', items: [] } as const;
    expect(goneReason(list, false)).toBe('not_offered');
    expect(goneReason({ kind: 'not_listed' }, false)).toBe('not_offered');
    expect(goneReason(list, true)).toBe('earlier_not_offered');
    expect(goneReason({ kind: 'not_listed' }, true)).toBe('earlier_not_offered');
    for (const kind of ['failed', 'unreadable', 'not_read'] as const) {
      expect(goneReason({ kind }, false), kind).toBe('not_read');
      // review m-4: a correction chose nothing, so it has its own words
      expect(goneReason({ kind }, true), kind).toBe('earlier_not_read');
    }
  });
});

describe('FIX-SVC-008 Part B: one label everywhere (D-7, ruling 3)', () => {
  const fitted = (equipmentId: string | null) => ({
    parts: [{ ...FIRST, equipmentId }],
    correctable: [P1],
  });
  const line = (html: string, id: string) =>
    new RegExp(`data-testid="${id}">Fitted to: <span class="part-text">([^<]*)<`).exec(html)?.[1];

  it('C-4 the stored reference: an offered item, an item named but not offered, an id not listed, no list; never the id', () => {
    expect(line(render(ready(fitted(E2), MIXED)), 'part-equipment')).toBe(
      'Equipment item 2, furnace',
    );
    expect(line(render(ready(fitted(E1), MIXED)), 'part-equipment')).toBe('Equipment item 1');
    const unknown = 'eeeeeeee-9999-4999-8999-999999999999';
    expect(line(render(ready(fitted(unknown), MIXED)), 'part-equipment')).toBe(
      'a home equipment item that Fixora no longer lists',
    );
    for (const equipment of [
      { kind: 'not_read' },
      { kind: 'failed' },
      { kind: 'not_listed' },
    ] as const) {
      expect(line(render(ready(fitted(E2), equipment)), 'part-equipment'), equipment.kind).toBe(
        'a home equipment item',
      );
    }
    expect(render(ready(fitted(null), MIXED))).not.toContain('data-testid="part-equipment"');
    for (const html of [render(ready(fitted(E2), MIXED)), render(ready(fitted(unknown), MIXED))]) {
      const shown = html.replace(/value="[^"]*"/g, '');
      expect(shown).not.toContain(E2);
      expect(shown).not.toContain(unknown);
    }
  });

  it('C-9 the pending and the unsaved lines equal the picker label for the same item; none in the pending view; never the id', () => {
    const named = { ...intent, body: { ...intent.body, equipment_id: E2 } };
    const pending = render(ready({}, MIXED), EMPTY_DRAFT, { kind: 'pending', intent: named });
    expect(line(pending, 'part-sent-equipment')).toBe('Equipment item 2, furnace');
    expect(pending).not.toContain(E2);
    const none = render(ready({}, MIXED), EMPTY_DRAFT, { kind: 'pending', intent });
    expect(line(none, 'part-sent-equipment')).toBe('none');
    const lost = render({ phase: 'unreadable' }, EMPTY_DRAFT, { kind: 'pending', intent: named });
    expect(line(lost, 'part-sent-equipment')).toBe('a home equipment item');
    // the unsaved view (no form offered) keeps the choice with the same label
    const unsaved = render(ready({ canRecord: false, correctable: [] }, MIXED), {
      ...typed,
      equipmentId: E2,
    });
    expect(line(unsaved, 'part-unsaved-equipment')).toBe('Equipment item 2, furnace');
    expect(unsaved.replace(/value="[^"]*"/g, '')).not.toContain(E2);
    // a choice alone (no words) is still kept visible where no form is offered
    const choiceOnly = render(ready({ canRecord: false, correctable: [] }, MIXED), {
      ...EMPTY_DRAFT,
      equipmentId: E2,
    });
    expect(choiceOnly).toContain('data-testid="part-unsaved"');
    expect(choiceOnly).not.toContain('data-testid="part-unsaved-text"');
  });

  it('C-5 Correct fills the choice when the list offers it, else none with the notice; a chosen item hides Correct (rule 5)', () => {
    const part = { ...SECOND, equipmentId: E2 };
    expect(correctionOf(part, MIXED)).toEqual({
      draft: {
        description: 'P-trap, 1.5 inch',
        quantity: '1',
        manufacturer: '',
        modelNumber: 'PT-15',
        serialNumber: 'SN-1',
        correcting: P2,
        equipmentId: E2,
      },
      gone: undefined,
    });
    expect(correctionOf({ ...part, equipmentId: E1 }, MIXED)).toMatchObject({
      draft: { equipmentId: null },
      gone: 'earlier_not_offered',
    });
    // review m1, m-4: a list that could not be read is not "no longer offered", and nothing was chosen
    expect(correctionOf({ ...part, equipmentId: E2 }, { kind: 'failed' })).toMatchObject({
      draft: { equipmentId: null },
      gone: 'earlier_not_read',
    });
    expect(correctionOf({ ...part, equipmentId: null }, MIXED).gone).toBeUndefined();
    expect(isEmptyDraft({ ...EMPTY_DRAFT, equipmentId: E2 })).toBe(false);
    expect(render(ready({}, BOTH), { ...EMPTY_DRAFT, equipmentId: E2 })).not.toContain(
      'data-testid="correct-part"',
    );
    expect(render(ready({}, BOTH))).toContain('data-testid="correct-part"');
  });

  it('a 400 naming equipment_id says "the equipment it was fitted to"', () => {
    const html = render(ready({}, BOTH), typed, {
      kind: 'settled',
      settled: { kind: 'invalid', fields: ['equipment_id'] },
    });
    expect(html).toContain('Fixora named what it did not accept: the equipment it was fitted to.');
  });

  it('no money word and no system category on any "Fitted to" state', () => {
    for (const equipment of [MIXED, BOTH, { kind: 'failed' }, { kind: 'not_listed' }] as const) {
      const html = render(ready({}, equipment), { ...EMPTY_DRAFT, equipmentId: E2 });
      expect(html).not.toMatch(/price|cost|amount|\$|currency|total|heating_cooling/i);
    }
  });
});
