/**
 * Waitlist demand (FIX-MGMT-002 D-8). OD-W8-11 was decided (a) in founder round 23: no waitlist count
 * is shown until the owner names a minimum count below which a number is hidden. No minimum is named,
 * so the screen shows no count and `getWaitlistDemand` is neither called nor forwarded. The row that
 * records the minimum changes this seam; `demand.test.ts` pins it.
 */
export const WAITLIST_DEMAND = Object.freeze<{
  readonly available: boolean;
  readonly waitsFor: string;
}>({
  available: false,
  waitsFor: 'OD-W8-11',
});
