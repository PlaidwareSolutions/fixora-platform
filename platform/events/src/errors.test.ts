import { describe, expect, test } from 'vitest';

import { AppError } from '@fixora/platform-errors';

import {
  EVENT_CONTRACT_FINDING_CODES,
  EVENT_CONTRACT_VIOLATION,
  EVENT_ERRORS,
  EventContractsError,
  formatEventContractFinding,
} from './errors.js';

describe('error definitions', () => {
  test('EVENT_CONTRACT_VIOLATION is an INTERNAL, non-retryable producer defect owned by FIX-EVT-001', () => {
    expect(EVENT_CONTRACT_VIOLATION).toEqual({
      code: 'EVENT_CONTRACT_VIOLATION',
      category: 'INTERNAL',
      status: 500,
      retryable: false,
      message: 'The event does not satisfy its registered contract.',
      owner: 'FIX-EVT-001',
      description: undefined,
    });
    expect(EVENT_ERRORS).toEqual([EVENT_CONTRACT_VIOLATION]);
    expect(new AppError(EVENT_CONTRACT_VIOLATION).toJSON()).toEqual({
      code: 'EVENT_CONTRACT_VIOLATION',
      message: 'The event does not satisfy its registered contract.',
      retryable: false,
    });
  });

  test('the finding codes are the documented set', () => {
    expect([...EVENT_CONTRACT_FINDING_CODES]).toEqual([
      'EVT_INPUT_UNREADABLE',
      'EVT_CATALOG_INVALID',
      'EVT_REGISTRY_INVALID',
      'EVT_REGISTRY_NOT_IN_CATALOG',
      'EVT_SCHEMA_INVALID',
      'EVT_SCHEMA_UNREGISTERED',
      'EVT_EXAMPLE_INVALID',
    ]);
  });

  test('EventContractsError lists every finding and freezes them', () => {
    const error = new EventContractsError([
      {
        code: 'EVT_SCHEMA_UNREGISTERED',
        path: 'contracts/events/a.schema.json',
        message: 'orphan',
      },
      { code: 'EVT_CATALOG_INVALID', path: 'catalog.yaml#/events/0', message: 'bad' },
    ]);
    expect(error.message).toBe(
      [
        'event contracts invalid (2 findings)',
        '  EVT_SCHEMA_UNREGISTERED [contracts/events/a.schema.json]: orphan',
        '  EVT_CATALOG_INVALID [catalog.yaml#/events/0]: bad',
      ].join('\n'),
    );
    expect(Object.isFrozen(error.findings)).toBe(true);
    expect(Object.isFrozen(error.findings[0])).toBe(true);
    expect(
      formatEventContractFinding({ code: 'EVT_EXAMPLE_INVALID', path: 'p', message: 'm' }),
    ).toBe('EVT_EXAMPLE_INVALID [p]: m');
  });
});
