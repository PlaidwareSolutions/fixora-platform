import { describe, expect, it } from 'vitest';

import type { AvailabilityView } from '../lib/availability';
import { EMPTY_PRICE_DRAFT } from '../lib/price-entry';
import { unsentStage as appointmentStage } from './appointment-detail';
import { unsentStage as availabilityStage } from './availability';
import { unsentStage as completionStage } from './completion';
import { unsentStage as evidenceStage } from './evidence';
import { unsentStage as findingsStage } from './findings';
import { unsentStage as offerStage } from './job-offer-detail';
import { EMPTY_DRAFT as EMPTY_PART, unsentStage as partsStage } from './parts';
import { unsentStage as scopeChangeStage } from './scope-change';
import { unsentStage as scopeStage } from './scope';
import { unsentStage as visitStage } from './visit-time';

/** The key of the unresolved send a screen shows. */
const SHOWN_KEY = 'aaaaaaaa-0000-4000-8000-00000000000a';

/**
 * FIX-TECH-019 Part 2 D-4 (plan section 3, R5): what each of the ten form screens says it holds
 * unsent. Each screen's own pure `unsentStage` is the value its `useHoldsUnsent` signal receives.
 * The states are built as the screens hold them; fields a stage does not read are cast.
 */

// a ready screen whose view the stage function never reads
const ready = { phase: 'ready', view: {} } as never;
const loading = { phase: 'loading' } as never;
const sending = { kind: 'sending' } as never;
const pending = { kind: 'pending', intent: {} } as never;
const settled = { kind: 'settled', settled: { kind: 'saved' } } as never;
const confirming = {} as never;

describe('the unsent stage of each form screen (T-ST)', () => {
  it('findings: words typed, in any phase (a failed read keeps them on the page), not while a send is in flight or waiting (T-ST-1)', () => {
    const words = { text: 'Water stain', correcting: null };
    const none = { text: '  ', correcting: null };
    expect(findingsStage(none, undefined)).toBeUndefined();
    expect(findingsStage(words, undefined)).toBe('entry_unsent');
    expect(findingsStage(words, settled)).toBe('entry_unsent'); // a refusal kept the words
    expect(findingsStage(words, sending)).toBeUndefined();
    expect(findingsStage(words, pending)).toBeUndefined();
  });

  it('scope: the confirmation open, or words or a price typed (T-ST-2)', () => {
    const empty = { text: '', price: EMPTY_PRICE_DRAFT };
    const words = { text: 'Replace the trap', price: EMPTY_PRICE_DRAFT };
    const price = { text: '', price: { labor: '125.50', materials: '' } };
    expect(scopeStage(ready, empty, undefined, undefined)).toBeUndefined();
    expect(scopeStage(ready, words, undefined, undefined)).toBe('entry_unsent');
    expect(scopeStage(ready, price, undefined, undefined)).toBe('entry_unsent');
    expect(scopeStage(ready, words, undefined, confirming)).toBe('confirm_open');
    expect(scopeStage(ready, words, pending, undefined)).toBeUndefined();
    expect(scopeStage(ready, words, sending, undefined)).toBeUndefined();
    // a failed read keeps the words on the page; a confirmation counts only on the ready form
    expect(scopeStage(loading, words, undefined, confirming)).toBe('entry_unsent');
    expect(scopeStage(loading, empty, undefined, confirming)).toBeUndefined();
  });

  it('scope change: the confirmation open, or words, a price or a chosen path (T-ST-3)', () => {
    const empty = { text: '', price: EMPTY_PRICE_DRAFT };
    const words = { text: 'Add a valve', price: EMPTY_PRICE_DRAFT };
    const path = 'CONTINUE_ORIGINAL' as never;
    expect(scopeChangeStage(ready, empty, undefined, undefined, undefined)).toBeUndefined();
    expect(scopeChangeStage(ready, words, undefined, undefined, undefined)).toBe('entry_unsent');
    expect(scopeChangeStage(ready, empty, path, undefined, undefined)).toBe('entry_unsent');
    expect(scopeChangeStage(ready, empty, undefined, undefined, confirming)).toBe('confirm_open');
    expect(scopeChangeStage(ready, words, undefined, pending, undefined)).toBeUndefined();
    expect(scopeChangeStage(loading, words, undefined, undefined, undefined)).toBe('entry_unsent');
    expect(scopeChangeStage(loading, empty, undefined, undefined, confirming)).toBeUndefined();
  });

  it('parts: any field typed or an item chosen (T-ST-4)', () => {
    expect(partsStage(EMPTY_PART, undefined)).toBeUndefined();
    expect(partsStage({ ...EMPTY_PART, quantity: '2' }, undefined)).toBe('entry_unsent');
    expect(partsStage({ ...EMPTY_PART, equipmentId: 'e' }, undefined)).toBe('entry_unsent');
    expect(partsStage({ ...EMPTY_PART, serialNumber: 'SN' }, sending)).toBeUndefined();
    expect(partsStage({ ...EMPTY_PART, serialNumber: 'SN' }, pending)).toBeUndefined();
  });

  it('evidence: a photo in memory, even while its upload runs; a kind chosen alone (T-ST-5)', () => {
    const picked = { file: new Blob(['x']), contentType: 'image/jpeg', sizeBytes: 1 };
    expect(evidenceStage(ready, undefined, null)).toBeUndefined();
    expect(evidenceStage(ready, undefined, 'BEFORE')).toBe('entry_unsent');
    expect(evidenceStage(ready, picked, null)).toBe('photo_unsent');
    expect(evidenceStage(loading, picked, 'BEFORE')).toBe('photo_unsent');
    expect(evidenceStage(loading, undefined, 'BEFORE')).toBeUndefined();
  });

  it('completion: the confirmation open (T-ST-6)', () => {
    expect(completionStage(ready, undefined)).toBeUndefined();
    expect(completionStage(ready, { workOrderId: 'w', version: 1 })).toBe('confirm_open');
    expect(completionStage(loading, { workOrderId: 'w', version: 1 })).toBeUndefined();
  });

  it('visit time: a day or a start chosen (T-ST-7)', () => {
    expect(visitStage('', '')).toBeUndefined();
    expect(visitStage('2030-01-05', '')).toBe('entry_unsent');
    expect(visitStage('', '2030-01-05T14:00:00.000Z')).toBe('entry_unsent');
  });

  it('availability: rows that differ from what Fixora holds, while ready (T-ST-8)', () => {
    const view = {
      windows: [{ startsAt: '2030-01-05T14:00:00Z', endsAt: '2030-01-05T18:00:00Z' }],
    } as unknown as AvailabilityView;
    const same = [{ start: '2030-01-05T08:00', end: '2030-01-05T12:00' }];
    const readyEditor = { phase: 'ready' } as const;
    expect(availabilityStage(readyEditor, view, same)).toBeUndefined();
    expect(
      availabilityStage(readyEditor, view, [
        { start: '2030-01-05T08:00', end: '2030-01-05T13:00' },
      ]),
    ).toBe('entry_unsent');
    expect(availabilityStage(readyEditor, view, [])).toBe('entry_unsent');
    expect(availabilityStage(readyEditor, view, [...same, { start: '', end: '' }])).toBe(
      'entry_unsent',
    );
    expect(availabilityStage({ phase: 'sending' }, view, [])).toBeUndefined();
    expect(
      availabilityStage({ phase: 'unconfirmed', sendKey: SHOWN_KEY }, view, []),
    ).toBeUndefined();
    expect(availabilityStage(readyEditor, undefined, [])).toBeUndefined();
  });

  it('offer: the decline confirmation open (T-ST-9)', () => {
    const offer = {} as never;
    expect(offerStage({ phase: 'ready', offer, confirmingDecline: false })).toBeUndefined();
    expect(offerStage({ phase: 'ready', offer, confirmingDecline: true })).toBe('confirm_open');
    expect(offerStage({ phase: 'sending', offer, action: 'decline' as never })).toBeUndefined();
  });

  it('appointment: the reschedule or cancel step open (T-ST-10)', () => {
    const appointment = {} as never;
    expect(appointmentStage({ phase: 'ready', appointment, form: 'none' })).toBeUndefined();
    expect(appointmentStage({ phase: 'ready', appointment, form: 'reschedule' })).toBe(
      'confirm_open',
    );
    expect(appointmentStage({ phase: 'ready', appointment, form: 'cancel' })).toBe('confirm_open');
    expect(
      appointmentStage({ phase: 'sending', appointment, action: 'cancel' as never }),
    ).toBeUndefined();
  });
});
