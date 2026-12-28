import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { EQ, P, W2, warrantyPage, wireWarranty } from '../../lib/records/fixtures.test-support';
import { HOME_SUBJECT, emptyMaintenanceDraft, emptyWarrantyDraft } from '../../lib/records/form';
import { chains, parsePage } from '../../lib/records/read';
import { FORBIDDEN, NOT_OWN } from '../../lib/records/wording-scan.test-support';
import { INTERIM_LABEL, RECORD_WORDS } from '../../lib/records/words';
import { render, testServices } from '../../lib/test-services';
import { EquipmentWarranties, RecordsLink, subjectOptions } from './records-screen';
import { ChainView, ConfirmView, EntryView, OutcomeRegion, RecordForm } from './records-view';

const noop = () => undefined;
const first = <T,>(items: readonly T[]): T => {
  const [item] = items;
  if (item === undefined) throw new Error('fixture');
  return item;
};
const entriesOf = (wire: unknown[]) => {
  const page = parsePage(warrantyPage(wire), 'warranty', P);
  if (page.kind !== 'page') throw new Error('fixture');
  return page.page.entries;
};
const options = [{ choice: { type: 'equipment' as const, id: EQ }, name: 'Furnace' }];
const text = (html: string) => html.replace(/<[^>]+>/g, ' ');

function servicesFor(appEnv: 'development' | 'staging' | 'production') {
  const { services } = testServices();
  return { ...services, settings: { ...services.settings, appEnv } };
}

describe('FIX-HO-016 D-2: the release refusal (AC-3)', () => {
  const section = (appEnv: 'development' | 'staging' | 'production') =>
    render(
      servicesFor(appEnv),
      <>
        <EquipmentWarranties propertyId={P} equipmentId={EQ} name="Furnace" zone={null} />
        <RecordsLink propertyId={P} />
      </>,
    );

  it('a production build shows no warranty section and no link', () => {
    expect(section('production')).toBe('');
  });

  it('a test environment shows the section under the interim label', () => {
    for (const env of ['development', 'staging'] as const) {
      const html = section(env);
      expect(html).toContain(INTERIM_LABEL);
      expect(html).toContain(RECORD_WORDS.itemWarrantyHeading);
      expect(html).toContain(`/maintenance?property=${P}`);
    }
  });
});

describe('FIX-HO-016 D-4, D-5: an entry as entered, with its source (AC-1, AC-2)', () => {
  it('shows the provider and the dates exactly as returned, labelled as entered and as the household', () => {
    const entry = first(entriesOf([wireWarranty()]));
    const html = renderToStaticMarkup(<EntryView entry={entry} options={options} zone={null} />);
    expect(html).toContain('Acme Home Plans');
    expect(html).toContain('2024-01-15');
    expect(html).toContain('2029-01-14');
    expect(html).toContain('Entered by your household');
    expect(html).toContain('Reported, not confirmed by Fixora');
    expect(html).toContain('Furnace');
    for (const pattern of [...FORBIDDEN, ...NOT_OWN])
      expect(pattern.test(text(html)), String(pattern)).toBe(false);
  });

  it('derives nothing from the dates: an end date long past renders like one far ahead', () => {
    const past = first(entriesOf([wireWarranty({ end_date: '2001-01-01' })]));
    const future = first(entriesOf([wireWarranty({ end_date: '2091-01-01' })]));
    const a = renderToStaticMarkup(<EntryView entry={past} options={options} zone={null} />);
    const b = renderToStaticMarkup(<EntryView entry={future} options={options} zone={null} />);
    expect(a.replace('2001-01-01', 'D')).toBe(b.replace('2091-01-01', 'D'));
  });

  it('a missing date reads "Not entered"; an unlisted subject is named so', () => {
    const entry = first(
      entriesOf([wireWarranty({ start_date: null, subject: { type: 'system', id: EQ } })]),
    );
    const html = renderToStaticMarkup(<EntryView entry={entry} options={options} zone={null} />);
    expect(html).toContain(RECORD_WORDS.notEntered);
    expect(html).toContain(RECORD_WORDS.subjectUnlisted);
  });
});

describe('FIX-HO-016 D-7: earlier versions on request', () => {
  const chain = first(
    chains(
      entriesOf([
        wireWarranty({
          warranty_id: W2,
          supersedes_warranty_id: wireWarranty().warranty_id,
          provider_name: 'New name',
        }),
        wireWarranty({
          status: 'SUPERSEDED',
          superseded_by_warranty_id: W2,
          provider_name: 'Old name',
        }),
      ]),
    ),
  );
  it('shows the current entry and hides the earlier one until asked', () => {
    const closed = renderToStaticMarkup(
      <ChainView chain={chain} options={options} zone={null} expanded={false} onToggle={noop} />,
    );
    expect(closed).toContain('New name');
    expect(closed).not.toContain('Old name');
    expect(closed).toContain(RECORD_WORDS.showEarlier);
    const open = renderToStaticMarkup(
      <ChainView chain={chain} options={options} zone={null} expanded onToggle={noop} />,
    );
    expect(open).toContain('Old name');
    expect(open).toContain('Corrected by a later entry');
  });
});

describe('FIX-HO-016 D-9, D-10, D-14: the form, the confirm state and the live region', () => {
  it('every input is labelled; a refused field is linked to its message', () => {
    const html = renderToStaticMarkup(
      <RecordForm
        form="warranty-new"
        draft={{ ...emptyWarrantyDraft(HOME_SUBJECT), providerName: '' }}
        errors={{ providerName: RECORD_WORDS.errorRequired }}
        options={options}
        fixedSubject={false}
        onChange={noop}
        onReview={noop}
        onCancel={noop}
      />,
    );
    for (const id of [
      'warranty-new-subject',
      'warranty-new-providerName',
      'warranty-new-startDate',
      'warranty-new-endDate',
    ]) {
      expect(html).toContain(`for="${id}"`);
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain(
      'aria-describedby="warranty-new-providerName-hint warranty-new-providerName-error"',
    );
  });

  it('the equipment page offers no subject choice', () => {
    const html = renderToStaticMarkup(
      <RecordForm
        form="f"
        draft={emptyMaintenanceDraft(HOME_SUBJECT)}
        errors={{}}
        options={options}
        fixedSubject
        onChange={noop}
        onReview={noop}
        onCancel={noop}
      />,
    );
    expect(html).not.toContain('<select');
  });

  it('the confirm state names the action and every value, with a focusable heading', () => {
    const html = renderToStaticMarkup(
      <ConfirmView
        form="warranty-correct-x"
        draft={{ ...emptyWarrantyDraft(HOME_SUBJECT), providerName: 'Acme', endDate: '2030-01-01' }}
        correction
        options={options}
        sending={false}
        onConfirm={noop}
        onBack={noop}
      />,
    );
    expect(html).toContain(RECORD_WORDS.confirmCorrectHeading);
    expect(html).toContain('id="record-confirm-warranty-correct-x" tabindex="-1"');
    expect(html).toContain('Acme');
    expect(html).toContain('2030-01-01');
    expect(html).toContain(RECORD_WORDS.confirmCorrectNote);
  });

  it('the outcome is a polite, focusable region holding the server answer only', () => {
    const empty = renderToStaticMarkup(<OutcomeRegion list="warranty-home" notice={undefined} />);
    expect(empty).toContain('aria-live="polite"');
    expect(empty).toContain('tabindex="-1"');
    expect(text(empty).trim()).toBe('');
    const archived = renderToStaticMarkup(
      <OutcomeRegion
        list="warranty-home"
        notice={{ kind: 'result', result: { kind: 'archived' }, correction: false }}
      />,
    );
    expect(archived).toContain(RECORD_WORDS.archived);
    expect(archived).not.toContain(RECORD_WORDS.recorded);
  });
});

describe('FIX-HO-016 D-8: the subjects of a home', () => {
  it('names systems and equipment as the dashboard does', () => {
    const named = subjectOptions({
      systems: [{ system_id: EQ, category_key: 'heating_cooling' }],
      equipment: [
        { equipment_id: P, category_key: 'furnace', identifiers: { model: 'X1', serial: null } },
      ],
      facts: [],
    } as never);
    expect(named.map((o) => o.choice.type)).toEqual(['system', 'equipment']);
    expect(named[1]?.name).toContain('X1');
  });
  it('names a system by its current category, not the one first recorded', () => {
    const named = subjectOptions({
      systems: [
        { system_id: EQ, category_key: 'heating_cooling' },
        { system_id: P, category_key: 'heating_cooling' },
      ],
      equipment: [],
      facts: [
        {
          attribute: 'category',
          value: 'electrical',
          status: 'REPORTED',
          subject: { type: 'system', system_id: P, equipment_id: null },
        },
      ],
    } as never);
    expect(named.map((o) => o.name)).toEqual(['System: Heating and cooling', 'System: Electrical']);
  });
});
