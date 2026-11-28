import { describe, expect, test } from 'vitest';

import { toMaintenanceRecordResponse, toWarrantyResponse } from './record-queries.js';

/**
 * FIX-HOME-009 review item 7 (D-4, D-13; FD-13 statement 2): the response mappers return exactly
 * these keys. A field added to a response (a coverage, expiry or due state, an actor id) fails here,
 * without a database. The values are the stored ones, unchanged; the status is derived only from
 * the successor.
 */

const PROPERTY = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const ID = '5e6f7081-92a3-4b4c-8d5e-000000009101';
const SUCCESSOR = '5e6f7081-92a3-4b4c-8d5e-000000009102';
const EQUIPMENT = '3c4d5e6f-7081-4a92-a3b4-000000009201';
const RECORDED = new Date('2026-11-27T16:00:00.000Z');

const base = {
  id: ID,
  subject_type: 'equipment' as const,
  system_id: null,
  equipment_id: EQUIPMENT,
  supersedes_id: null,
  source_type: 'USER_PROVIDED',
  recorded_at: RECORDED,
};

describe('FIX-HOME-009: the record response mappers', () => {
  test('a warranty maps to exactly its eleven keys, as entered; a successor makes it SUPERSEDED', () => {
    const row = { ...base, provider_name: 'Heronfield', start_date: '1999-01-01', end_date: null };
    const current = toWarrantyResponse(PROPERTY, row, undefined);
    expect(current).toEqual({
      warranty_id: ID,
      property_id: PROPERTY,
      subject: { type: 'equipment', id: EQUIPMENT },
      provider_name: 'Heronfield',
      start_date: '1999-01-01',
      end_date: null,
      source_type: 'USER_PROVIDED',
      status: 'REPORTED',
      supersedes_warranty_id: null,
      superseded_by_warranty_id: null,
      recorded_at: '2026-11-27T16:00:00.000Z',
    });
    expect(Object.keys(current).sort()).toEqual([
      'end_date',
      'property_id',
      'provider_name',
      'recorded_at',
      'source_type',
      'start_date',
      'status',
      'subject',
      'superseded_by_warranty_id',
      'supersedes_warranty_id',
      'warranty_id',
    ]);
    expect(toWarrantyResponse(PROPERTY, row, SUCCESSOR)).toMatchObject({
      status: 'SUPERSEDED',
      superseded_by_warranty_id: SUCCESSOR,
    });
  });

  test('a maintenance record maps to exactly its ten keys, as entered', () => {
    const row = {
      ...base,
      subject_type: 'property' as const,
      equipment_id: null,
      performed_on: '2025-10-04',
      description: 'Flushed the tank\nChecked the anode',
    };
    const mapped = toMaintenanceRecordResponse(PROPERTY, row, undefined);
    expect(Object.keys(mapped).sort()).toEqual([
      'description',
      'maintenance_record_id',
      'performed_on',
      'property_id',
      'recorded_at',
      'source_type',
      'status',
      'subject',
      'superseded_by_maintenance_record_id',
      'supersedes_maintenance_record_id',
    ]);
    expect(mapped).toMatchObject({
      subject: { type: 'property', id: null },
      performed_on: '2025-10-04',
      description: 'Flushed the tank\nChecked the anode',
      status: 'REPORTED',
    });
  });
});
