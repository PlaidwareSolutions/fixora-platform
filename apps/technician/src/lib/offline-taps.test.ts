import { describe, expect, it } from 'vitest';

import type { ActionKind } from './action-intents';
import { routeAppointmentTap, routeOfferResponse } from './offline-taps';

describe('FIX-TECH-016 Part 2: the never-queued taps refuse offline (G-TECH-016-3 option A)', () => {
  it('"I\'m on my way" and "I\'ve arrived" refuse while the device says it is offline, and send online', () => {
    for (const action of ['en_route', 'arrived'] as const) {
      expect(routeAppointmentTap(action, false), action).toBe('refuse_offline');
      expect(routeAppointmentTap(action, true), action).toBe('send');
    }
  });
  it('every other action of the store keeps its behaviour (registered, G-TECH-016-4)', () => {
    const others: readonly ActionKind[] = [
      'reschedule',
      'cancel',
      'availability',
      'profile_start',
      'profile_submit',
      'schedule',
    ];
    for (const action of others) {
      expect(routeAppointmentTap(action, false), action).toBe('send');
      expect(routeAppointmentTap(action, true), action).toBe('send');
    }
  });
  it('accepting a job offer refuses offline (never-queue list); declining is unchanged', () => {
    expect(routeOfferResponse('accept', false)).toBe('refuse_offline');
    expect(routeOfferResponse('accept', true)).toBe('send');
    expect(routeOfferResponse('decline', false)).toBe('send');
    expect(routeOfferResponse('decline', true)).toBe('send');
  });
});
