import type { ActionReportNames } from '../../lib/review/use-action';
import type { ComplaintStatus, SubjectKind } from '../../lib/complaints/complaint-api';

/** Plain readings of the complaint states and subject kinds (functional text, not for release). */
export const COMPLAINT_STATUS: Readonly<Record<ComplaintStatus, string>> = Object.freeze({
  OPEN: 'Open',
  TRIAGED: 'Triaged',
  INVESTIGATING: 'Being investigated',
  RESOLUTION_PENDING: 'Resolution proposed',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
});

export const SUBJECT_KIND: Readonly<Record<SubjectKind, string>> = Object.freeze({
  WORK_ORDER: 'The job',
  TECHNICIAN: 'The technician on it',
  CONTRACTOR: 'The contractor on it',
});

/** Section 15 names (OD-W8-26 A) of the complaint and incident commands; never an id or a code. */
export const COMPLAINT_REPORTS: ActionReportNames = Object.freeze({
  ok: 'complaint_action_completed',
  failed: 'complaint_action',
  route: '/ops/complaints',
});

export const INCIDENT_REPORTS: ActionReportNames = Object.freeze({
  ok: 'incident_action_completed',
  failed: 'incident_action',
  route: '/ops/incidents',
});
