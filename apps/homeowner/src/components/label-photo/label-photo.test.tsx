import type { EquipmentResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import type { LabelProblem } from '../../lib/label-photo/read';
import { render, testServices } from '../../lib/test-services';
import { IdentifyEquipment } from '../property/identify-equipment';
import { LabelPhoto } from './label-photo';
import { type LabelPhase, LabelPhotoView } from './label-photo-view';

const nothing = () => undefined;
const actions = {
  onTake: nothing,
  onChoose: nothing,
  onAllow: nothing,
  onCancel: nothing,
  onUse: nothing,
  onAgain: nothing,
  onType: nothing,
};
const picture = { url: 'data:image/jpeg;base64,AAAA', base64: 'AAAA' };
const { services } = testServices();
const view = (phase: LabelPhase, typed: { model?: string; serial?: string } = {}) =>
  render(services, <LabelPhotoView phase={phase} typed={typed} busy={false} actions={actions} />);

describe('the label photo panel (FIX-HO-023)', () => {
  it('shows what was read as something to check, with the photo, and claims no accuracy', () => {
    const html = view({
      kind: 'read',
      picture,
      found: { model: { value: 'NVC-1', unsure: false }, serial: { value: 'SYN1', unsure: true } },
    });
    expect(html).toContain('Check these numbers');
    expect(html).toContain('alt="The photo of your label"');
    expect(html).toContain('<code>NVC-1</code>');
    expect(html.match(/Look twice/g)).toHaveLength(1);
    expect(html).toContain('Use these numbers');
    expect(html).not.toMatch(/accura|confirmed|verified|guarantee/i);
  });

  it('says what the photo did not show, and is silent about a number the form does not need', () => {
    const partly = view({
      kind: 'read',
      picture,
      found: { model: { value: 'NVC-1', unsure: false }, serial: null },
    });
    expect(partly).toContain('Not found on the photo');
    const one = view({ kind: 'read', picture, found: { serial: { value: 'S', unsure: false } } });
    expect(one).not.toContain('Model number');
  });

  it.each<LabelPhase>([
    { kind: 'consent' },
    { kind: 'read', picture, found: { model: { value: 'M', unsure: false } } },
    ...(
      [
        'unreadable',
        'no_numbers',
        'refused_picture',
        'offline',
        'too_many',
        'day_full',
        'failed',
      ] as const
    ).map((problem: LabelProblem) => ({ kind: 'problem' as const, problem })),
  ])('offers typing in every state that is not finished (%#)', (phase) => {
    expect(view(phase)).toContain('Type the numbers instead');
  });

  it('offers no other photo while there have been too many, and says how long to wait', () => {
    const html = view({ kind: 'problem', problem: 'too_many', retryAfterMs: 90_000 });
    expect(html).toContain('in about 2 minutes');
    expect(html).not.toContain('Take another photo');
    expect(html).not.toContain('Try again<');
  });

  it('says that there are no more photos today, and offers none', () => {
    const html = view({ kind: 'problem', problem: 'day_full' });
    expect(html).toContain('No more photos today');
    expect(html).toContain('again in a day');
    expect(html).not.toContain('Take another photo');
    expect(html).not.toContain('Try again<');
  });

  it('once it is not available, offers no photo any more', () => {
    const html = view({ kind: 'not_available' });
    expect(html).toContain('Please type the numbers.');
    expect(html).not.toContain('<button');
  });

  it.each<LabelPhase>([{ kind: 'ready' }, { kind: 'consent' }])(
    'says who reads the photo and how long it may be kept, as a draft, before any photo (%#)',
    (phase) => {
      const html = view(phase);
      expect(html).toContain('An AI service reads the numbers from your photo.');
      expect(html).toContain('for up to 30 days, and longer if its safety systems flag it.');
      expect(html.match(/\(Placeholder\)/g)).toHaveLength(1);
    },
  );

  it('says before the press that typed text stays, and offers no press that would do nothing', () => {
    const found = {
      model: { value: 'NVC-1', unsure: false },
      serial: { value: 'SYN1', unsure: false },
    };
    const one = view({ kind: 'read', picture, found }, { model: 'ABC' });
    expect(one).toContain('Your form keeps “ABC”');
    expect(one).toContain('Use these numbers');
    const both = view({ kind: 'read', picture, found }, { model: 'NVC-1', serial: 'X' });
    expect(both).toContain('The same as in your form.');
    expect(both).not.toContain('Use these numbers');
    expect(both).toContain('Type the numbers instead');
  });
});

describe('where the photo is offered', () => {
  const on = {
    ...services,
    settings: { ...services.settings, labelPhoto: true },
  };
  const equipment = (model: string | null, serial: string | null) =>
    ({
      equipment_id: 'e',
      category_key: 'furnace',
      identifiers: { model, serial },
    }) as unknown as EquipmentResponse;
  const form = (item: EquipmentResponse, using = services) =>
    render(
      using,
      <IdentifyEquipment
        propertyId="p"
        equipment={item}
        version={1}
        onReread={() => Promise.resolve()}
      />,
    );

  it('nowhere while the setting is off: the form is complete with typing alone', () => {
    const panel = (
      <LabelPhoto
        propertyId="p"
        wanted={['model']}
        current={{}}
        saved={0}
        nothingSaved
        onUse={nothing}
        onType={nothing}
      />
    );
    expect(render(services, panel)).toBe('');
    expect(render(on, panel)).toContain('Take a photo of the label');
    const html = form(equipment(null, null));
    expect(html).toContain('Add the model number and serial number');
    expect(html).not.toMatch(/photo/i);
  });

  it('on an item only for what is missing', () => {
    expect(form(equipment('M', 'S'), on)).toBe('');
    const html = form(equipment('M', null), on);
    expect(html).toContain('Add the serial number');
    expect(html).not.toContain('id="identify-model"');
  });
});
