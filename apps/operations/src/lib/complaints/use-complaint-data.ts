'use client';

import type {
  ComplaintListResponse,
  ComplaintResponse,
  IncidentListResponse,
  IncidentResponse,
} from '@fixora/api-client';
import { useMemo } from 'react';

import type { ClaimDeps, ClaimResult } from '../claims/claim-api';
import { type ReadState, useRead } from '../claims/use-claim-data';
import { readIncident, readIncidents } from '../incidents/incident-api';
import { readComplaint, readComplaints } from './complaint-api';

/**
 * The reads of the complaint and incident screens (FIX-OPSW-009 Part 2 D-16): the claim screens'
 * rule (read on open, tab visible, back online and refresh; no timer; a failed re-read keeps what is
 * shown and switches actions off). `undefined` reads nothing (no work order yet, or an id that is not
 * a uuid).
 */

const COMPLAINT_LOAD = Object.freeze({ name: 'complaint_load_failed', route: '/ops/complaints' });
const INCIDENT_LOAD = Object.freeze({ name: 'incident_load_failed', route: '/ops/incidents' });

function useReadOf<T>(
  id: string | undefined,
  read: (deps: ClaimDeps, id: string) => Promise<ClaimResult<T>>,
  report: { readonly name: string; readonly route: string },
): ReadState<T> {
  const bound = useMemo(
    () => (id === undefined ? undefined : (d: ClaimDeps) => read(d, id)),
    [id, read],
  );
  return useRead(bound, report);
}

export const useComplaintList = (
  workOrderId: string | undefined,
): ReadState<ComplaintListResponse> => useReadOf(workOrderId, readComplaints, COMPLAINT_LOAD);

export const useComplaint = (complaintId: string | undefined): ReadState<ComplaintResponse> =>
  useReadOf(complaintId, readComplaint, COMPLAINT_LOAD);

export const useIncidentList = (workOrderId: string | undefined): ReadState<IncidentListResponse> =>
  useReadOf(workOrderId, readIncidents, INCIDENT_LOAD);

export const useIncident = (incidentId: string | undefined): ReadState<IncidentResponse> =>
  useReadOf(incidentId, readIncident, INCIDENT_LOAD);
