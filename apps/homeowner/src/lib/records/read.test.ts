import { describe, expect, it } from 'vitest';

import {
  EQ,
  M1,
  M2,
  P,
  W1,
  W2,
  W3,
  maintenancePage,
  warrantyPage,
  wireMaintenance,
  wireWarranty,
} from './fixtures.test-support';
import {
  aboutSubject,
  chains,
  isCurrent,
  parsePage,
  readEntry,
  sourceLabel,
  statesEmpty,
  statusLabel,
} from './read';
import { RECORD_WORDS } from './words';

describe('FIX-HO-016 D-6: the record reads are field allowlists', () => {
  it('reads a warranty entry as entered: provider, the dates as strings, no actor and no derived state', () => {
    const entry = readEntry(
      wireWarranty({ actor_id: 'x', coverage_state: 'ACTIVE' }),
      'warranty',
      P,
    );
    expect(entry).toEqual({
      kind: 'warranty',
      id: W1,
      subject: { type: 'equipment', id: EQ },
      sourceType: 'USER_PROVIDED',
      status: 'REPORTED',
      supersedesId: null,
      supersededById: null,
      recordedAt: '2026-11-20T15:00:00.000Z',
      providerName: 'Acme Home Plans',
      startDate: '2024-01-15',
      endDate: '2029-01-14',
    });
  });

  it('reads a maintenance record with its line breaks', () => {
    const entry = readEntry(wireMaintenance(), 'maintenance', P);
    expect(entry).toMatchObject({ kind: 'maintenance', performedOn: '2026-10-01' });
    expect(entry?.kind === 'maintenance' && entry.description).toBe(
      'Changed the filter.\nCleaned the drain line.',
    );
  });

  it('one entry it cannot read makes the page unreadable, never partly shown', () => {
    expect(
      parsePage(
        warrantyPage([wireWarranty(), wireWarranty({ warranty_id: W2, start_date: '15/01/2024' })]),
        'warranty',
        P,
      ),
    ).toEqual({ kind: 'unreadable' });
    expect(parsePage(warrantyPage([wireWarranty({ property_id: EQ })]), 'warranty', P).kind).toBe(
      'unreadable',
    );
    expect(parsePage(warrantyPage([wireWarranty(), wireWarranty()]), 'warranty', P).kind).toBe(
      'unreadable',
    );
    expect(parsePage({ ...warrantyPage([]), property_id: EQ }, 'warranty', P).kind).toBe(
      'unreadable',
    );
    expect(
      parsePage(
        maintenancePage([wireMaintenance({ subject: { type: 'installed_part', id: EQ } })]),
        'maintenance',
        P,
      ).kind,
    ).toBe('unreadable');
    expect(
      parsePage(
        maintenancePage([wireMaintenance({ description: 'a'.repeat(4001) })]),
        'maintenance',
        P,
      ).kind,
    ).toBe('unreadable');
  });

  it('keeps the next page marker', () => {
    const parsed = parsePage(maintenancePage([wireMaintenance()], M2), 'maintenance', P);
    expect(parsed.kind === 'page' && parsed.page.nextAfter).toBe(M2);
  });
});

describe('FIX-HO-016 D-4: every entry shows its source and reads as reported (AC-2)', () => {
  it('labels USER_PROVIDED as the household, never "you"; any other source fails closed', () => {
    expect(sourceLabel({ sourceType: 'USER_PROVIDED' })).toBe('Entered by your household');
    expect(sourceLabel({ sourceType: 'TECHNICIAN_CONFIRMED' })).toBe(RECORD_WORDS.sourceOther);
  });

  it('labels the status from the server', () => {
    expect(statusLabel({ status: 'REPORTED' })).toBe('Reported, not confirmed by Fixora');
    expect(statusLabel({ status: 'SUPERSEDED' })).toBe('Corrected by a later entry');
    expect(statusLabel({ status: 'CONFIRMED' })).toBe(RECORD_WORDS.statusOther);
  });
});

describe('FIX-HO-016 D-7: a correction supersedes; the current entry and its earlier versions', () => {
  const page = parsePage(
    warrantyPage([
      wireWarranty({ warranty_id: W3, supersedes_warranty_id: W2, provider_name: 'Third' }),
      wireWarranty({
        warranty_id: W2,
        status: 'SUPERSEDED',
        supersedes_warranty_id: W1,
        superseded_by_warranty_id: W3,
        provider_name: 'Second',
      }),
      wireWarranty({
        warranty_id: W1,
        status: 'SUPERSEDED',
        superseded_by_warranty_id: W2,
        provider_name: 'First',
      }),
    ]),
    'warranty',
    P,
  );
  const entries = page.kind === 'page' ? page.page.entries : [];

  it('groups the chain under its head, newest first, each entry once', () => {
    const grouped = chains(entries);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]?.head.id).toBe(W3);
    expect(grouped[0]?.earlier.map((e) => e.id)).toEqual([W2, W1]);
  });

  it('only the head is current; a superseded entry is not', () => {
    expect(isCurrent(entries, W3)).toBe(true);
    expect(isCurrent(entries, W2)).toBe(false);
    expect(isCurrent(entries, W1)).toBe(false);
    expect(isCurrent(entries, M1)).toBe(false);
    expect(isCurrent(undefined, W3)).toBe(false);
  });

  it('a superseded entry whose successor is not loaded is still shown, as a head', () => {
    const only = entries.filter((e) => e.id === W1);
    expect(chains(only).map((c) => c.head.id)).toEqual([W1]);
  });

  it('matches entries to the item a section is about', () => {
    const [entry] = entries;
    expect(entry !== undefined && aboutSubject(entry, { type: 'equipment', id: EQ })).toBe(true);
    expect(entry !== undefined && aboutSubject(entry, { type: 'property', id: null })).toBe(false);
  });
});

describe('FIX-HO-016 review m-3: a list says it is empty only when the server has nothing more', () => {
  it('an empty first page of a filtered list with more pages states nothing', () => {
    expect(statesEmpty(0, true)).toBe(false);
    expect(statesEmpty(0, false)).toBe(true);
    expect(statesEmpty(1, false)).toBe(false);
  });
});
