import { BUNDLED_MIGRATION_TABLES } from '@fixora/platform-database/testing';
import { describe, expect, test } from 'vitest';

import { COPY, type CopyLine, leadsUnsaid } from './test-support/privacy-drill-copy.js';
import { REGISTER } from './test-support/privacy-drill-register.js';

/**
 * FIX-PROD-005 plan section 17, P3-7: whoever adds a table says in the same change whether it names a
 * person and, if it does or leads to one, whether it is in the person's copy or left out, and why.
 */
function unplaced(tables: readonly string[], copy: Readonly<Record<string, CopyLine>>): string[] {
  return tables.flatMap((table) => {
    const line = REGISTER[table];
    if (line === undefined) return [`${table}: no line in the register`];
    if (!line.person && line.open === undefined) return [];
    const placed = copy[table];
    if (placed === undefined) return [`${table}: neither in the copy nor left out`];
    if (typeof placed !== 'string' && placed.leftOut.trim() === '') return [`${table}: no reason`];
    return [];
  });
}

describe('the list of the person’s copy', () => {
  test('every table of the migrations is placed, and the list names no other', () => {
    expect(unplaced(BUNDLED_MIGRATION_TABLES, COPY)).toEqual([]);
    expect(Object.keys(COPY).filter((table) => !BUNDLED_MIGRATION_TABLES.includes(table))).toEqual(
      [],
    );
  });

  test('a new table, a missing line and an empty reason are refused', () => {
    const without = Object.fromEntries(
      Object.entries(COPY).filter(([table]) => table !== 'service.work_orders'),
    );
    expect(
      unplaced(['service.new_table', 'service.work_orders', 'service.work_tasks'], {
        ...without,
        'service.work_tasks': { leftOut: ' ' },
      }),
    ).toEqual([
      'service.new_table: no line in the register',
      'service.work_orders: neither in the copy nor left out',
      'service.work_tasks: no reason',
    ]);
  });

  test('a new table with any ..._user_id column is refused until it has a line, also through another table', () => {
    const columns = new Map(
      Object.entries({
        'growth.new_notes': ['id', 'closed_by_user_id'],
        'growth.new_note_lines': ['id', 'new_note_id'],
        'growth.new_counts': ['id', 'approved_by', 'user_identity'],
      }).map(([table, names]) => [table, names.map((name) => ({ name, references: null }))]),
    );
    const said = "and the copy's list does not name it";
    expect(leadsUnsaid(columns)).toEqual([
      `growth.new_notes.closed_by_user_id: leads to identity.users, ${said}`,
    ]);
    const listed = { ...COPY, 'growth.new_notes': { leftOut: 'not decided yet' } };
    expect(leadsUnsaid(columns, listed)).toEqual([
      `growth.new_note_lines.new_note_id: leads to growth.new_notes, ${said}`,
    ]);
  });
});
