import type { ServiceZoneOptionsResponse } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ZoneAdder, ZoneList } from './service-zones';

const OPEN = '11111111-1111-4111-8111-111111111111';
const TRADE = '33333333-3333-4333-8333-333333333333';
const options: ServiceZoneOptionsResponse = {
  regions: [
    { id: OPEN, display_name: 'Open fixture', status: 'OPEN', postal_codes: ['55501', '55502'] },
  ],
  trades: [],
  held_retired_trades: [],
};

describe('the zone list', () => {
  it('says there are no areas yet, calmly', () => {
    const markup = renderToStaticMarkup(<ZoneList zones={[]} options={options} />);
    expect(markup).toContain('No service areas yet.');
    expect(markup).not.toContain('<ul');
  });

  it('shows a covered zone and a zone outside coverage as such, with a remove button when editable', () => {
    const markup = renderToStaticMarkup(
      <ZoneList
        zones={[
          { trade_id: null, service_region_id: OPEN, postal_code: '55501' },
          { trade_id: null, service_region_id: OPEN, postal_code: '99999' },
        ]}
        options={options}
        onRemove={() => undefined}
      />,
    );
    expect(markup).toContain('data-coverage="covered"');
    expect(markup).toContain('data-coverage="outside"');
    expect(markup).toContain('Fixora does not work here yet');
    expect(markup).toContain('ZIP 55501');
    expect(markup).toContain('every trade');
    expect((markup.match(/>Remove</g) ?? []).length).toBe(2);
  });

  it('names a trade that is no longer listed as unknown, never by guessing', () => {
    const markup = renderToStaticMarkup(
      <ZoneList
        zones={[{ trade_id: TRADE, service_region_id: OPEN, postal_code: null }]}
        options={options}
      />,
    );
    expect(markup).toContain('unknown trade');
  });

  it('names a retired trade the zone still holds by its code, as no longer offered, and never offers it (FIX-SUP-007)', () => {
    const withRetired = {
      ...options,
      held_retired_trades: [{ id: TRADE, trade_code: 'FIXTURE_RETIRED' }],
    };
    const markup = renderToStaticMarkup(
      <ZoneList
        zones={[{ trade_id: TRADE, service_region_id: OPEN, postal_code: null }]}
        options={withRetired}
      />,
    );
    expect(markup).toContain('data-testid="zone-trade-retired"');
    expect(markup).toContain('Fixture retired (');
    expect(markup).toContain('no longer offered');
    expect(markup).not.toContain('unknown trade');
    // the picker offers the active list only: no trade choice at all while none is active
    const picker = renderToStaticMarkup(
      <ZoneAdder options={withRetired} onAdd={() => undefined} />,
    );
    expect(picker).not.toContain('FIXTURE_RETIRED');
    expect(picker).not.toContain('name="trade"');
  });
});

describe('the screen resets per scope (FIX-CON-007 N-1)', () => {
  it('keys the panel by the selected scope so notices do not carry over', () => {
    const source = readFileSync(join(import.meta.dirname, 'service-zones.tsx'), 'utf8');
    expect(source).toMatch(/<ZonePanel\s+key=\{scopeValue\}/);
  });
});

describe('nothing to choose from', () => {
  it('does not ask for an area that cannot be added', () => {
    const none = { regions: [], trades: [], held_retired_trades: [] };
    const empty = renderToStaticMarkup(<ZoneList zones={[]} options={none} />);
    expect(empty).toContain('No service areas yet.');
    expect(empty).not.toContain('Add the first one');
    expect(renderToStaticMarkup(<ZoneList zones={[]} options={options} />)).toContain(
      'Add the first one here, then save.',
    );
  });
});

describe('the area picker', () => {
  it('offers the regions the server listed and no ZIP until a region is chosen', () => {
    const markup = renderToStaticMarkup(<ZoneAdder options={options} onAdd={() => undefined} />);
    expect(markup).toContain('Open fixture');
    expect(markup).toContain('All ZIP codes of the region');
    expect(markup).not.toContain('55501');
  });

  it('with no trade list shows no trade choice and the register reference (fails closed)', () => {
    const markup = renderToStaticMarkup(<ZoneAdder options={options} onAdd={() => undefined} />);
    expect(markup).toContain('data-register="OD-W2-03"');
    expect(markup).not.toContain('name="trade"');
  });

  it('with trades listed offers every trade and each by its code', () => {
    const markup = renderToStaticMarkup(
      <ZoneAdder
        options={{ ...options, trades: [{ id: TRADE, trade_code: 'FIXTURE_TRADE' }] }}
        onAdd={() => undefined}
      />,
    );
    expect(markup).toContain('name="trade"');
    expect(markup).toContain('Fixture trade');
    expect(markup).not.toContain('no-trades');
  });

  it('with no regions says nothing is set up and offers no form', () => {
    const markup = renderToStaticMarkup(
      <ZoneAdder
        options={{ regions: [], trades: [], held_retired_trades: [] }}
        onAdd={() => undefined}
      />,
    );
    expect(markup).toContain('No service areas are set up yet');
    expect(markup).not.toContain('<form');
  });

  it('shows a refused choice as an alert', () => {
    const markup = renderToStaticMarkup(
      <ZoneAdder options={options} problem="Choose a region." onAdd={() => undefined} />,
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('Choose a region.');
  });
});
