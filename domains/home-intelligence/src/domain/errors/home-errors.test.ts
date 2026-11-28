import { AppError, createErrorCatalog } from '@fixora/platform-errors';
import { describeError } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  HOME_ERRORS,
  HOME_ERROR_DETAIL_KEYS,
  HOME_GEOGRAPHY_ERRORS,
  HOME_LIFECYCLE_ERRORS,
  HOME_PROPERTY_NOT_FOUND,
  HOME_RECORD_ERRORS,
  HOME_REQUEST_INVALID,
  HOME_WRITE_REJECTED,
} from './home-errors.js';

describe('FIX-HOME-001 D10: home errors', () => {
  test('the two FIX-HOME-001 definitions compose into one catalog with the lifecycle ones', () => {
    const catalog = createErrorCatalog(HOME_ERRORS);
    expect(HOME_ERRORS.slice(0, 2).map((definition) => definition.code)).toEqual([
      'HOME_PROPERTY_NOT_FOUND',
      'HOME_WRITE_REJECTED',
    ]);
    for (const definition of HOME_ERRORS) {
      expect(catalog.get(definition.code)).toBe(definition);
      // the one retryable code: a failed consent read (FIX-HOME-006 D4; ADR-0011 S6)
      expect(definition.retryable).toBe(definition.code === 'HOME_WAITLIST_CONSENT_UNAVAILABLE');
    }
    for (const definition of HOME_ERRORS.slice(0, 2)) expect(definition.owner).toBe('FIX-HOME-001');
    expect([HOME_PROPERTY_NOT_FOUND.category, HOME_PROPERTY_NOT_FOUND.status]).toEqual([
      'NOT_FOUND',
      404,
    ]);
    expect([HOME_WRITE_REJECTED.category, HOME_WRITE_REJECTED.status]).toEqual(['INTERNAL', 500]);
  });

  test('every definition serialises and logs as fixed text; with no details, none appear', () => {
    for (const definition of HOME_ERRORS) {
      const error = new AppError(definition);
      expect(JSON.parse(JSON.stringify(error))).toEqual({
        code: definition.code,
        message: definition.message,
        retryable: definition.retryable,
      });
      const described = describeError(error);
      expect(described.error).not.toHaveProperty('details');
      expect(described.error.message).toBe(definition.message);
    }
  });
});

describe('FIX-HOME-003 D10: lifecycle errors', () => {
  test('eleven definitions, owned by FIX-HOME-003, with the D10 category and status', () => {
    expect(
      HOME_LIFECYCLE_ERRORS.map((definition) => [
        definition.code,
        definition.category,
        definition.status,
      ]),
    ).toEqual([
      ['HOME_PROPERTY_TRANSITION_INVALID', 'CONFLICT', 409],
      ['HOME_PROPERTY_ARCHIVED', 'CONFLICT', 409],
      ['HOME_PROPERTY_ADDRESS_REQUIRED', 'CONFLICT', 409],
      ['HOME_FACT_TRANSITION_INVALID', 'CONFLICT', 409],
      ['HOME_FACT_CURRENT_EXISTS', 'CONFLICT', 409],
      ['HOME_FACT_NOT_FOUND', 'NOT_FOUND', 404],
      ['HOME_SUBJECT_NOT_FOUND', 'NOT_FOUND', 404],
      ['HOME_FACT_SOURCE_INVALID', 'VALIDATION', 422],
      ['HOME_FACT_CONFIRMATION_ACTOR_INVALID', 'VALIDATION', 422],
      ['HOME_EQUIPMENT_CATEGORY_MISMATCH', 'VALIDATION', 422],
      ['HOME_ACTOR_INVALID', 'VALIDATION', 422],
    ]);
    for (const definition of HOME_LIFECYCLE_ERRORS) {
      expect(definition.owner).toBe('FIX-HOME-003');
      expect(definition.retryable).toBe(false);
      expect(definition.message).toMatch(/^[A-Z][a-z ,.]+\.$/);
    }
    expect(HOME_ERRORS).toHaveLength(23);
  });

  test('the detail keys are the three enum-valued keys only; details serialise as given', () => {
    expect(HOME_ERROR_DETAIL_KEYS).toEqual(['current_status', 'target_status', 'operation']);
    const [transition] = HOME_LIFECYCLE_ERRORS;
    const error = new AppError(transition, {
      details: { current_status: 'ACTIVE', target_status: 'DRAFT' },
    });
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'HOME_PROPERTY_TRANSITION_INVALID',
      message: transition.message,
      retryable: false,
      details: { current_status: 'ACTIVE', target_status: 'DRAFT' },
    });
  });
});

describe('FIX-HOME-002 D7: the request error', () => {
  test('HOME_REQUEST_INVALID is VALIDATION 400, owned by FIX-HOME-002, before the FIX-HOME-006 codes', () => {
    expect(HOME_ERRORS.at(-1 - HOME_GEOGRAPHY_ERRORS.length - HOME_RECORD_ERRORS.length)).toBe(
      HOME_REQUEST_INVALID,
    );
    expect([
      HOME_REQUEST_INVALID.code,
      HOME_REQUEST_INVALID.category,
      HOME_REQUEST_INVALID.status,
      HOME_REQUEST_INVALID.owner,
      HOME_REQUEST_INVALID.retryable,
    ]).toEqual(['HOME_REQUEST_INVALID', 'VALIDATION', 400, 'FIX-HOME-002', false]);
  });
});

describe('FIX-HOME-006 D4: the geography and waitlist errors', () => {
  test('seven definitions, before the FIX-HOME-009 ones, with their category, status and retry flag', () => {
    expect(
      HOME_ERRORS.slice(
        -HOME_GEOGRAPHY_ERRORS.length - HOME_RECORD_ERRORS.length,
        -HOME_RECORD_ERRORS.length,
      ),
    ).toEqual([...HOME_GEOGRAPHY_ERRORS]);
    expect(
      HOME_GEOGRAPHY_ERRORS.map((definition) => [
        definition.code,
        definition.category,
        definition.status,
        definition.retryable,
        definition.owner,
      ]),
    ).toEqual([
      ['HOME_WAITLIST_CONSENT_REQUIRED', 'CONFLICT', 422, false, 'FIX-HOME-006'],
      ['HOME_WAITLIST_CONSENT_UNAVAILABLE', 'INTERNAL', 503, true, 'FIX-HOME-006'],
      ['HOME_WAITLIST_AREA_SERVED', 'CONFLICT', 409, false, 'FIX-HOME-006'],
      ['HOME_WAITLIST_ENTRY_NOT_FOUND', 'NOT_FOUND', 404, false, 'FIX-HOME-006'],
      ['HOME_GEOGRAPHY_NOT_FOUND', 'NOT_FOUND', 404, false, 'FIX-HOME-006'],
      ['HOME_SERVICE_REGION_TRANSITION_INVALID', 'CONFLICT', 409, false, 'FIX-HOME-006'],
      ['HOME_POSTAL_CODE_COVERED', 'CONFLICT', 409, false, 'FIX-HOME-006'],
    ]);
  });
});

describe('FIX-HOME-009 D-5, D-18: the record errors', () => {
  test('two definitions, last in the domain list, with neutral fixed text', () => {
    expect(HOME_ERRORS.slice(-HOME_RECORD_ERRORS.length)).toEqual([...HOME_RECORD_ERRORS]);
    expect(
      HOME_RECORD_ERRORS.map((definition) => [
        definition.code,
        definition.category,
        definition.status,
        definition.retryable,
        definition.owner,
      ]),
    ).toEqual([
      ['HOME_RECORD_NOT_FOUND', 'NOT_FOUND', 404, false, 'FIX-HOME-009'],
      ['HOME_RECORD_SUPERSEDED', 'CONFLICT', 409, false, 'FIX-HOME-009'],
    ]);
    for (const definition of HOME_RECORD_ERRORS) {
      expect(definition.message).not.toMatch(/warrant|cover|claim|insur|expir|maint|due/i);
    }
  });
});
