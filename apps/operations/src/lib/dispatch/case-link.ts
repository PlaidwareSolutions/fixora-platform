/**
 * The seam for linking a dispatch exception to an operations case and recording the action as a
 * `ManualAction` (FIX-OPSW-006 Part 2, D-11; primary flow step 5). The OpsCase routes belong to
 * FIX-OPS-002, which is not merged, so the link is unavailable: the workbench says so, offers no
 * control and calls nothing. Part 2 replaces this module with the case read and the link command,
 * and must change `case-link.test.ts` in the same change.
 */
export interface DispatchCaseLinkSeam {
  readonly available: false;
  /** The requirement that supplies the routes. */
  readonly waitsFor: 'FIX-OPS-002';
}

export const DISPATCH_CASE_LINK: DispatchCaseLinkSeam = Object.freeze({
  available: false,
  waitsFor: 'FIX-OPS-002',
});
