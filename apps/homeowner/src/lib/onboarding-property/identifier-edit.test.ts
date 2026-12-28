import { describe, expect, it } from 'vitest';

import { EMPTY_ADDRESS, addressFields, buildAddressPayload } from './address';
import {
  changedIdentifiers,
  identifierEditErrors,
  identifiersOf,
  partlySaved,
} from './identifier-edit';

const recorded = identifiersOf({ model: 'FX-100', serial: null });

describe('the correction of a model and a serial number', () => {
  it('sends only what differs from the record, the model first', () => {
    expect(recorded).toEqual({ model: 'FX-100', serial: '' });
    expect(changedIdentifiers(recorded, { model: ' FX-100 ', serial: '' })).toEqual([]);
    expect(changedIdentifiers(recorded, { model: 'FX-101', serial: '' })).toEqual(['model']);
    expect(changedIdentifiers(recorded, { model: 'FX-101', serial: 'S1' })).toEqual([
      'model',
      'serial',
    ]);
  });

  it('refuses to empty a recorded number, and keeps an empty one optional', () => {
    expect(identifierEditErrors(recorded, { model: ' ', serial: '' })).toEqual({
      model: 'A recorded number can be corrected, not removed.',
    });
    expect(identifierEditErrors(recorded, { model: 'A', serial: 'x'.repeat(129) })).toEqual({
      serial: 'That is too long.',
    });
  });
});

describe('the address a correction starts from', () => {
  it('is what the server holds, field by field, and goes back unchanged', () => {
    const address = {
      line1: '1 Test Street',
      line2: null,
      city: 'Fixtureville',
      region_code: 'TX',
      postal_code: '00001',
      country_code: 'US',
    };
    expect(buildAddressPayload(addressFields(address))).toEqual(address);
    expect(addressFields(null)).toEqual(EMPTY_ADDRESS);
  });
});

describe('one number saved and the next not', () => {
  const LABEL = { model: 'Model number', serial: 'Serial number' };
  const api = (status: number, code = 'X') =>
    ({
      kind: 'api',
      status,
      code,
      message: 'm',
      retryable: false,
      details: {},
      correlationId: 'c',
    }) as const;

  it('says which is which; a lost answer is only not confirmed', () => {
    expect(partlySaved(LABEL, ['model'], 'serial', api(422))).toBe(
      'Model number saved. Serial number was not.',
    );
    for (const failure of [
      api(503),
      api(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS'),
      { kind: 'timeout', correlationId: 'c' } as const,
    ]) {
      expect(partlySaved(LABEL, ['model'], 'serial', failure)).toBe(
        'Model number saved. Serial number is not confirmed yet.',
      );
    }
  });

  it('says nothing when no other number was saved', () => {
    expect(partlySaved(LABEL, [], 'model', api(422))).toBeUndefined();
    expect(partlySaved(LABEL, ['model'], 'model', api(422))).toBeUndefined();
  });
});
