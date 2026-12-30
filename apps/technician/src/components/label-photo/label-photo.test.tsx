import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { LabelProblem, LabelTexts } from '../../lib/label-photo/read';
import { EMPTY_DRAFT, PartsBody } from '../parts';
import { type LabelPhase, LabelPhotoView } from './label-photo-view';

const nothing = () => undefined;
const actions = {
  onTake: nothing,
  onChoose: nothing,
  onCancel: nothing,
  onFillEmpty: nothing,
  onAgain: nothing,
  onType: nothing,
};
const picture = { url: 'data:image/jpeg;base64,AAAA', base64: 'AAAA' };
const EMPTY: LabelTexts = { manufacturer: '', modelNumber: '', serialNumber: '' };
const view = (phase: LabelPhase, current: Partial<LabelTexts> = {}, online = true) =>
  renderToStaticMarkup(
    <LabelPhotoView
      phase={phase}
      current={{ ...EMPTY, ...current }}
      online={online}
      actions={actions}
    />,
  );
const found = {
  manufacturer: { value: 'Northvale', unsure: false },
  modelNumber: { value: 'NVC-1', unsure: true },
  serialNumber: null,
};

describe('the label photo panel of the parts screen (FIX-TECH-023)', () => {
  it('shows the values beside the photo, what was unclear and what is missing, and claims no accuracy', () => {
    const html = view(
      { kind: 'read', picture, found },
      { manufacturer: 'Northvale', modelNumber: 'NVC-7' },
    );
    expect(html).toContain('alt="The photo of the label"');
    expect(html.match(/Look twice/g)).toHaveLength(1);
    expect(html).toContain('Not found on this photo.');
    expect(html).toContain('In the form below.');
    expect(html).toContain('The form keeps “NVC-7”.');
    expect(html).toContain('Nothing is recorded yet.');
    expect(html).not.toContain('Fill the empty fields');
    expect(html).not.toMatch(/accura|confirmed|verified|guarantee/i);
  });

  it('offers to fill a field that is empty although the photo showed its value', () => {
    expect(view({ kind: 'read', picture, found }, { manufacturer: 'Northvale' })).toContain(
      'Fill the empty fields',
    );
  });

  it('says before any photo who reads it and how long it may be kept, as a draft', () => {
    const html = view({ kind: 'ready' });
    expect(html).toContain('An AI service reads the text on your photo.');
    expect(html).toContain('for up to 30 days, and longer if its safety systems flag it.');
    expect(html.match(/\(Placeholder\)/g)).toHaveLength(1);
  });

  it('offline: says that it needs a connection and offers no photo', () => {
    const html = view({ kind: 'ready' }, {}, false);
    expect(html).toContain('Reading a label needs a connection');
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(view({ kind: 'ready' })).not.toContain('disabled');
  });

  it.each([
    'unreadable',
    'nothing_found',
    'refused_picture',
    'not_allowed',
    'offline',
    'too_many',
    'day_full',
    'failed',
  ] as const)('leads to typing after: %s', (problem: LabelProblem) => {
    expect(view({ kind: 'problem', problem })).toContain('Type the numbers instead');
  });

  it.each(['not_allowed', 'too_many', 'day_full'] as const)(
    'offers no other photo that would end the same way: %s',
    (problem) => {
      const html = view({ kind: 'problem', problem, picture, retryAfterMs: 90_000 });
      expect(html).toContain('in about 2 minutes');
      expect(html).not.toMatch(/Take another photo|Try again</);
    },
  );

  it('says that the homeowner has not allowed photos', () => {
    const html = view({ kind: 'problem', problem: 'not_allowed' });
    expect(html).toContain('The homeowner has not allowed photos');
  });

  it('once it is not available, offers no photo any more', () => {
    const html = view({ kind: 'not_available' });
    expect(html).toContain('Type the numbers.');
    expect(html).not.toContain('<button');
  });

  it('has no button that could submit the part form', () => {
    for (const phase of [
      { kind: 'ready' },
      { kind: 'reading', picture },
      { kind: 'read', picture, found },
      { kind: 'problem', problem: 'failed', picture },
    ] as const) {
      const buttons = view(phase).match(/<button[^>]*>/g) ?? [];
      expect(buttons.length).toBeGreaterThan(0);
      for (const button of buttons) expect(button).toContain('type="button"');
    }
  });
});

describe('where the photo is offered', () => {
  const screen = (offered: boolean, canRecord = true) =>
    renderToStaticMarkup(
      <PartsBody
        screen={{
          phase: 'ready',
          view: {
            workOrderId: '66666666-6666-4666-8666-666666666666',
            parts: [],
            version: 1,
            canRecord,
            correctable: [],
          },
          equipment: { kind: 'list', items: [] },
        }}
        draft={EMPTY_DRAFT}
        outcome={undefined}
        requestId="99999999-9999-4999-8999-999999999999"
        handlers={{
          edit: nothing,
          correct: nothing,
          save: nothing,
          check: nothing,
          forget: nothing,
          reload: nothing,
          ...(offered ? { readLabel: () => Promise.resolve({ kind: 'cancelled' as const }) } : {}),
        }}
      />,
    );

  it('in the part form, before its three fields, and nowhere while the setting is off', () => {
    const html = screen(true);
    expect(html.indexOf('Photograph the label')).toBeGreaterThan(-1);
    expect(html.indexOf('Photograph the label')).toBeLessThan(html.indexOf('id="part-model"'));
    expect(screen(false)).not.toMatch(/photo/i);
    expect(screen(false)).toContain('id="part-model"');
  });

  it('not where no part may be recorded', () => {
    expect(screen(true, false)).not.toMatch(/photograph/i);
  });
});
