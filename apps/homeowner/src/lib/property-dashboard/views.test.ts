import { describe, expect, it } from 'vitest';

import { CATEGORY_FACTS, fact, property } from './fixtures.test-support';
import {
  addressLine,
  chooseView,
  geographyRows,
  openHomes,
  pickerItems,
  provenanceReports,
} from './views';

describe('view models', () => {
  it('shows only the geography names the server returned', () => {
    expect(geographyRows(property.geography).map((row) => row.value)).toEqual([
      'Test Market',
      'Test Region',
      'Test Community',
    ]);
    expect(
      geographyRows({
        ...property.geography,
        market_name: null,
        community_name: null,
        service_region_name: null,
      }),
    ).toEqual([]);
  });

  it('formats the address and tolerates none', () => {
    expect(addressLine(property.address)).toBe('1 Test Lane, Testville, ZZ 00000');
    expect(addressLine(null)).toBe('Address not recorded');
  });

  it('chooses empty, one twin, a picker, or the asked-for id', () => {
    const second = { ...property, property_id: '00000000-0000-4000-8000-0000000000aa' };
    expect(chooseView([], null)).toEqual({ kind: 'empty' });
    expect(chooseView([property], null)).toEqual({
      kind: 'twin',
      propertyId: property.property_id,
    });
    expect(chooseView([property, second], null)).toEqual({ kind: 'picker' });
    expect(chooseView([property], 'anything')).toEqual({ kind: 'twin', propertyId: 'anything' });
    expect(pickerItems([property, second])).toHaveLength(2);
  });

  it('offers a new diagnosis for every home but an archived one', () => {
    const draft = { ...property, property_id: 'd', status: 'DRAFT' as const };
    const archived = { ...property, property_id: 'a', status: 'ARCHIVED' as const };
    expect(openHomes([archived, property, draft])).toEqual([property, draft]);
    expect(openHomes([archived])).toEqual([]);
  });

  it('reports contradictions and unknowns once each, and never a withdrawn confirmed fact', () => {
    expect(provenanceReports(CATEGORY_FACTS, '/property')).toEqual([]);
    const reports = provenanceReports(
      [
        fact({ id: 1, category: 'CONFIRMED', status: 'REPORTED' }),
        fact({ id: 2, category: 'CONFIRMED', status: 'INFERRED' }),
        fact({ id: 3, category: 'CONFIRMED', status: 'DISPUTED' }),
        fact({ id: 4, category: 'CONFIRMED', status: 'SUPERSEDED' }),
        fact({ id: 5, category: 'NEW' as never }),
      ],
      '/property',
    );
    expect(reports.map((r) => r.state)).toEqual(['category', 'mismatch']);
    expect(JSON.stringify(reports)).not.toContain('NEW');
  });
});
