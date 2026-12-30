import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { factDetail, historyView } from '../../lib/property-dashboard/fact-detail';
import {
  CATEGORY_FACTS,
  equipment,
  fact,
  property,
} from '../../lib/property-dashboard/fixtures.test-support';
import { pickerItems } from '../../lib/property-dashboard/views';
import { FactHistory, FactList } from './fact-list';
import { ProvenanceBadge } from './provenance-badge';
import {
  EmptyTwin,
  EquipmentList,
  EquipmentSummary,
  PendingAccess,
  PropertyPicker,
  PropertySummary,
  StaleNotice,
} from './property-views';

const view = (f: ReturnType<typeof fact>) => factDetail(f, 'Pacific/Auckland', [equipment]);
const html = (node: React.ReactElement): string => renderToStaticMarkup(node);

describe('fact list (AC-02, AC-03, AC-04, AC-11)', () => {
  it('renders four categories with four distinct labels and only the confirmed fact with the confirmed icon', () => {
    const markup = html(<FactList label="Facts" facts={CATEGORY_FACTS.map(view)} />);
    for (const text of [
      'Provided by you',
      'Inferred by Fixora, not confirmed',
      'From a standard template, not confirmed',
      'Confirmed',
    ]) {
      expect(markup).toContain(text);
    }
    expect(markup.match(/data-tone="confirmed"/g)).toHaveLength(1);
    expect(markup.match(/data-icon="check"/g)).toHaveLength(1);
    for (const icon of ['person', 'sparkle', 'template', 'check'])
      expect(markup).toContain(`data-icon="${icon}"`);
  });

  it('gives every icon a text alternative', () => {
    const markup = html(<FactList label="Facts" facts={CATEGORY_FACTS.map(view)} />);
    const icons = markup.match(/<svg[^>]*>/g) ?? [];
    expect(icons.length).toBe(4);
    for (const icon of icons) expect(icon).toMatch(/role="img" aria-label="[^"]+"/);
  });

  it('shows a disputed confirmed fact as "Confirmed" without the confirmed icon, beside the Disputed badge', () => {
    const markup = html(
      <FactList
        label="Facts"
        facts={[view(fact({ category: 'CONFIRMED', status: 'DISPUTED', disputed: true }))]}
      />,
    );
    expect(markup).toContain('Confirmed');
    expect(markup).toContain('Disputed');
    expect(markup).not.toContain('data-icon="check"');
    expect(markup).not.toContain('data-tone="confirmed"');
    expect(markup).toContain('Disputed on ');
  });

  it('shows an unknown category as Other source, never Confirmed', () => {
    const markup = html(
      <FactList label="Facts" facts={[view(fact({ category: 'VERIFIED' as never }))]} />,
    );
    expect(markup).toContain('Other source');
    expect(markup).not.toContain('data-icon="check"');
  });

  it('shows source, times, confidence and status in the detail', () => {
    const markup = html(<FactList label="Facts" facts={[view(fact({ confidence: 0.5 }))]} />);
    for (const text of ['Source', 'Observed', 'Recorded', 'Confidence', '50 %', 'Reported'])
      expect(markup).toContain(text);
    expect(markup).toContain('<details');
  });

  it('keeps superseded facts visible in the history, labelled, in order', () => {
    const entries = historyView(
      [fact({ id: 1, status: 'SUPERSEDED', value: 'old' }), fact({ id: 2, value: 'new' })],
      null,
      [],
    );
    const markup = html(<FactHistory entries={entries} />);
    expect(markup.indexOf('old')).toBeLessThan(markup.indexOf('new'));
    expect(markup).toContain('Replaced by a newer entry');
    expect(markup).toContain('data-superseded="true"');
  });

  it('says so when there are no facts', () => {
    expect(html(<FactList label="Facts" facts={[]} />)).toContain('No facts are recorded');
  });
});

describe('badge', () => {
  it('conveys the label by text, not colour alone', () => {
    const markup = html(
      <ProvenanceBadge label={view(CATEGORY_FACTS[1] ?? fact({})).presentation.label} />,
    );
    expect(markup).toContain('Inferred by Fixora, not confirmed');
  });
});

describe('property views (AC-01, AC-06, AC-09, AC-12)', () => {
  it('shows the address and the geography names the server returned', () => {
    const markup = html(<PropertySummary property={property} />);
    for (const text of ['1 Test Lane', 'Test Market', 'Test Region', 'Test Community'])
      expect(markup).toContain(text);
  });

  it('lists only the given properties in the picker', () => {
    const markup = html(
      <PropertyPicker
        items={pickerItems([property])}
        hrefFor={(id) => `/property?property=${id}`}
      />,
    );
    expect(markup).toContain('1 Test Lane');
    expect(markup).toContain(`?property=${property.property_id}`);
  });

  it('names the model and the serial number of every item', () => {
    const markup = html(<EquipmentList equipment={[equipment]} hrefFor={(id) => `/e/${id}`} />);
    expect(markup).toContain('aria-label="Equipment"');
    expect(markup).toContain('Model: M-100. Serial number: not added yet.');
  });

  it('names one item above its facts, with what is not stated', () => {
    const markup = html(<EquipmentSummary equipment={equipment} />);
    expect(markup).toContain('<dt>Model</dt><dd>M-100</dd>');
    expect(markup).toContain('<dt>Serial number</dt><dd>Not added yet</dd>');
  });

  it('shows the empty state with the equipment-step link', () => {
    const markup = html(<EmptyTwin addHref="/property/onboard/equipment" />);
    expect(markup).toContain('Nothing is recorded yet');
    expect(markup).toContain('href="/property/onboard/equipment"');
  });

  it('shows the pending access states as status, not as an error', () => {
    const waiting = html(<PendingAccess waiting />);
    expect(waiting).toContain('Setting up access to your home');
    expect(waiting).toContain('role="status"');
    const pending = html(<PendingAccess waiting={false} onRecheck={() => undefined} />);
    expect(pending).toContain('still finishing setting up access');
    expect(pending).toContain('Check again');
    expect(pending).not.toContain('role="alert"');
  });

  it('labels kept data as possibly out of date, with a retry', () => {
    const markup = html(<StaleNotice onRetry={() => undefined} />);
    expect(markup).toContain('This may be out of date');
    expect(markup).toContain('Try again');
  });
});
