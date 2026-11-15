/**
 * The technician as the server reveals them to the homeowner (FIX-HO-009 D3). OD-W4-09 (what a
 * homeowner may see of a technician) is OPEN and the contract's homeowner reads carry no technician
 * field (`AppointmentResponse`: "No technician, address or position"), so the allowlist is EMPTY and
 * nothing is shown. Deciding OD-W4-09 adds rows here, one per field, with its label; no other code
 * changes, and no field is ever shown that is not a row.
 */
export interface TechnicianField {
  readonly key: string;
  readonly label: string;
}

export const TECHNICIAN_FIELDS: readonly TechnicianField[] = Object.freeze([]);

export interface TechnicianRow {
  readonly label: string;
  readonly value: string;
}

const MAX_VALUE = 200;

/** Rows for the fields the table names, each a plain string the server sent; nothing else is read. */
export function readTechnician(
  raw: unknown,
  fields: readonly TechnicianField[] = TECHNICIAN_FIELDS,
): readonly TechnicianRow[] {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return [];
  const record = raw as Record<string, unknown>;
  const rows: TechnicianRow[] = [];
  for (const field of fields) {
    if (!Object.hasOwn(record, field.key)) continue;
    const value = record[field.key];
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_VALUE) continue;
    rows.push({ label: field.label, value });
  }
  return rows;
}
