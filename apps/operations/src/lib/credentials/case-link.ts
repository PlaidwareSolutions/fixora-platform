/**
 * The seam for linking a technician review to an operations case (FIX-OPSW-007 Part 2, D-12). The
 * OpsCase routes belong to FIX-OPS-002, which is not merged, so the link is unavailable: the
 * workbench says so, offers no control and calls nothing. Part 2 replaces this module with the case
 * read and the link command, and must change `case-link.test.ts` in the same change.
 */
export interface CaseLinkSeam {
  readonly available: false;
  /** The requirement that supplies the routes. */
  readonly waitsFor: 'FIX-OPS-002';
}

export const CASE_LINK: CaseLinkSeam = Object.freeze({ available: false, waitsFor: 'FIX-OPS-002' });
