import { describe, expect, it } from 'vitest';

import { TECHNICIAN_FIELDS, readTechnician } from './technician';

describe('the technician allowlist (FIX-HO-009 D3, OD-W4-09 open)', () => {
  it('is empty until the decision names a field: nothing is shown, whatever the server sends', () => {
    expect(TECHNICIAN_FIELDS).toEqual([]);
    expect(
      readTechnician({
        technician_name: 'HOSTILE',
        display_name: 'HOSTILE',
        phone: '1',
        address: 'x',
      }),
    ).toEqual([]);
  });
  it('with a table, shows exactly the rows it names and nothing else', () => {
    const fields = [{ key: 'display_name', label: 'Name' }];
    expect(readTechnician({ display_name: 'Ana', phone: '555', toString: 'x' }, fields)).toEqual([
      { label: 'Name', value: 'Ana' },
    ]);
  });
  it('drops a non-string, empty, oversize or inherited value and a non-object', () => {
    const fields = [
      { key: 'display_name', label: 'Name' },
      { key: 'toString', label: 'Inherited' },
    ];
    for (const v of [4, null, '', 'x'.repeat(201), {}, ['a']])
      expect(readTechnician({ display_name: v }, fields)).toEqual([]);
    expect(readTechnician({}, fields)).toEqual([]);
    for (const raw of [null, undefined, 'x', 3, ['Ana']])
      expect(readTechnician(raw, fields)).toEqual([]);
  });
});
