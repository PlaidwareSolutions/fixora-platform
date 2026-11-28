import type { ActionKind } from './action-intents';
import type { OfferAction } from './pending-intents';

/**
 * FIX-TECH-016 Part 2 (G-TECH-016-3 option A; plan section 10): the offline decisions of the
 * appointment and job-offer screens, as pure functions so the unit suite holds them without a
 * browser. Neither screen queues anything: an action on the requirement's never-queue list tapped
 * while the device says it is offline is refused in place, and nothing is sent or kept. The device's
 * word is a hint read at the tap; the server decides everything else.
 */

export type TapRoute = 'send' | 'refuse_offline';

/**
 * "I'm on my way" and "I've arrived" need a live connection (arrival is on the never-queue list; en
 * route by the lead's ruling). Reschedule and cancel keep their FIX-TECH-004 behaviour (registered,
 * G-TECH-016-4).
 */
export function routeAppointmentTap(action: ActionKind, online: boolean): TapRoute {
  if (online) return 'send';
  return action === 'en_route' || action === 'arrived' ? 'refuse_offline' : 'send';
}

/**
 * Accepting a job offer is on the never-queue list ("job acceptance where an offer may have
 * changed"): offline it is refused. Declining keeps its FIX-TECH-003 behaviour (G-TECH-016-4).
 */
export function routeOfferResponse(action: OfferAction, online: boolean): TapRoute {
  return !online && action === 'accept' ? 'refuse_offline' : 'send';
}
