import { describe, expect, test } from 'vitest';

import { REQUEST_ID, codeOf, request } from './fixtures.test-support.js';
import {
  beginOffering,
  cancelRequest,
  escalateToManualDispatch,
  markUnfulfilled,
  requestMove,
  startMatching,
} from './service-request-operations.js';

describe('the ServiceRequest operations', () => {
  test('the chain CREATED -> MATCHING -> OFFERING, each carrying the version it read', () => {
    const matching = startMatching(request('CREATED'));
    expect(matching.change).toEqual({ id: REQUEST_ID, state: 'MATCHING', version: 3 });
    expect(matching.transition).toEqual({
      aggregate: 'ServiceRequest',
      operation: 'startMatching',
      aggregateId: REQUEST_ID,
      versionRead: 3,
      from: 'CREATED',
      to: 'MATCHING',
    });
    expect(beginOffering(request('MATCHING')).change.state).toBe('OFFERING');
  });

  test('automation that cannot match safely escalates to manual dispatch from MATCHING or OFFERING only', () => {
    for (const state of ['MATCHING', 'OFFERING'] as const) {
      expect(escalateToManualDispatch(request(state)).change.state).toBe('MANUAL_DISPATCH');
    }
    for (const state of [
      'CREATED',
      'MANUAL_DISPATCH',
      'ASSIGNED',
      'SCHEDULED',
      'CANCELLED',
      'UNFULFILLED',
    ] as const) {
      expect(codeOf(() => escalateToManualDispatch(request(state))).code).toBe(
        'FULFILLMENT_INVALID_STATE_TRANSITION',
      );
    }
  });

  test('cancel and unfulfilled are internal legal moves with no command; their sources are fixed', () => {
    for (const state of [
      'CREATED',
      'MATCHING',
      'OFFERING',
      'MANUAL_DISPATCH',
      'ASSIGNED',
      'SCHEDULED',
    ] as const) {
      expect(cancelRequest(request(state)).change.state).toBe('CANCELLED');
    }
    for (const state of ['MATCHING', 'OFFERING', 'MANUAL_DISPATCH'] as const) {
      expect(markUnfulfilled(request(state)).change.state).toBe('UNFULFILLED');
    }
    for (const state of ['CREATED', 'ASSIGNED', 'SCHEDULED', 'CANCELLED', 'UNFULFILLED'] as const) {
      expect(codeOf(() => markUnfulfilled(request(state))).code).toBe(
        'FULFILLMENT_INVALID_STATE_TRANSITION',
      );
    }
  });

  test('nothing leaves a terminal state, and a malformed request is the caller error', () => {
    for (const state of ['CANCELLED', 'UNFULFILLED'] as const) {
      for (const move of [
        startMatching,
        beginOffering,
        cancelRequest,
        markUnfulfilled,
        escalateToManualDispatch,
      ]) {
        expect(codeOf(() => move(request(state))).code).toBe(
          'FULFILLMENT_INVALID_STATE_TRANSITION',
        );
      }
      expect(codeOf(() => requestMove(request(state), 'assignRequest')).code).toBe(
        'FULFILLMENT_INVALID_STATE_TRANSITION',
      );
    }
    expect(() => startMatching(null as never)).toThrow(TypeError);
  });
});
