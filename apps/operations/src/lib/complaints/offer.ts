import type { ComplaintStatus, ComplaintStep } from './complaint-api';

/**
 * What the complaint workbench offers in each state (FIX-OPSW-009 Part 2 D-15): a presentation copy
 * of the Trust & Risk complaint machine (`complaint-state-machine.ts`: one step at a time, no skip,
 * no way back, `CLOSED` terminal). `offer.test.ts` ties it to the domain's own table. Every step
 * needs `risk.complaint.advance`. The server decides each command.
 */
const NEXT: Readonly<Record<ComplaintStatus, ComplaintStep | undefined>> = Object.freeze({
  OPEN: 'triage',
  TRIAGED: 'investigate',
  INVESTIGATING: 'propose',
  RESOLUTION_PENDING: 'resolve',
  RESOLVED: 'close',
  CLOSED: undefined,
});

export const complaintOffer = (status: ComplaintStatus): ComplaintStep | undefined => NEXT[status];

/** The route key of every complaint step (the contract's). */
export const COMPLAINT_STEP_KEY = 'risk.complaint.advance';

/** The state each step moves a complaint to. */
export const COMPLAINT_STEP_TARGET: Readonly<Record<ComplaintStep, ComplaintStatus>> =
  Object.freeze({
    triage: 'TRIAGED',
    investigate: 'INVESTIGATING',
    propose: 'RESOLUTION_PENDING',
    resolve: 'RESOLVED',
    close: 'CLOSED',
  });
