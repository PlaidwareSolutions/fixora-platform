/**
 * FIX-TECH-018: the technician app's location and arrival estimate behaviour while the founder's
 * decisions are open. OD-W4-05 (location) and OD-W4-06 (ETA) fail closed at option A: the app asks
 * for no location permission, reads no position, sends no coordinates and offers no arrival
 * estimate. "I'm on my way" and "I've arrived" are explicit taps and the server holds the state
 * (Technician App Specification section 7, journey 2). Nothing here is a switch: changing a value
 * needs the founder's decision and the hand-off of `docs/implementation/FIX-TECH-018-plan.md`
 * section 6.
 */
export const LOCATION_ETA = Object.freeze({
  requestsLocationPermission: false,
  sendsCoordinates: false,
  offersArrivalEstimate: false,
} as const);

/**
 * The one body of the en-route and arrival commands: empty by contract (`DispatchCommandRequest`,
 * no properties), so it can carry no position, time or estimate.
 */
export const PROGRESS_BODY: Readonly<Record<string, never>> = Object.freeze({});
