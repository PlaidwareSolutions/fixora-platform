import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { VISIT_ACTION_PERMISSIONS } from '@fixora/domain-marketplace-fulfillment/application';

import { stubFulfillmentRoutes } from '../test-support/domains.js';
import { fulfillmentRoutes } from './fulfillment.js';

/**
 * The static shape of the Fulfillment Part A routes (FIX-FUL-002 plan sections 10 and 12): every
 * route authenticated and authorised, every POST idempotent and opted in to the bounded serialization
 * retry, the dispatch routes staff routes under /manage, the permissions the plan names, and no body
 * field that names an actor (guard G-10).
 */
const ROUTES = fulfillmentRoutes(stubFulfillmentRoutes());
const byId = new Map(ROUTES.map((route) => [route.operationId, route]));

describe('fulfillmentRoutes', () => {
  test('the nine Part A operations, the seventeen of Part B, the two technician reads of FIX-FUL-007, the staff takeover of FIX-FUL-008, the two booking reads of FIX-FUL-006, the equipment list of FIX-SVC-008 the single dispatch read of FIX-OPSW-006 the two staff routes of G-FUL-002-1, the two of its Q7a, the two of G-ID-009-4 and the staff list of technicians', () => {
    expect([...byId.keys()].sort()).toEqual([
      'acceptJobOffer',
      // G-ID-009-4: the question to the homeowner in the app, and their answer
      'answerHomeownerQuestion',
      'askHomeowner',
      'assignTechnician',
      'cancelAppointmentAsHomeowner',
      'cancelAppointmentAsTechnician',
      'cancelServiceRequest',
      // G-FUL-002-1, Q7a: staff close a job whose homeowner cannot be reached
      'closeServiceRequestBeforeWork',
      'createServiceRequest',
      'declineJobOffer',
      // G-FUL-002-1 step 1: the staff ending of a visit under way, and its list
      'endVisitUnderWay',
      'escalateManualDispatch',
      'generateMatchCandidates',
      'getAppointment',
      'getAssignment',
      'getBookingOffer',
      'getDispatchRequest',
      'getJobOffer',
      'getMatchCandidates',
      'getServiceRequest',
      'getTechnicianAppointment',
      'getTechnicianDiagnosticBrief',
      'getTechnicianEta',
      'listCaseServiceRequests',
      'listMyAppointments',
      'listMyAssignments',
      'listMyJobOffers',
      'listOpenDispatchExceptions',
      // FIX-SVC-008 D-11: the equipment a part may name, under the brief's access rule
      'listTechnicianPropertyEquipment',
      // the technicians staff can choose from for a request in manual dispatch
      'listTechniciansForRequest',
      'listVisitsForStaff',
      'markTechnicianArrived',
      'markTechnicianEnRoute',
      'offerJob',
      'recordHomeownerContact',
      'rescheduleAppointmentAsHomeowner',
      'rescheduleAppointmentAsTechnician',
      'scheduleAppointment',
      'startMatching',
      'takeOverServiceRequest',
      'updateOperationalLocation',
    ]);
  });

  test('every route is authenticated and declares its permission', () => {
    const expected: Record<string, string> = {
      createServiceRequest: 'service-request.create',
      getServiceRequest: 'service-request.read',
      cancelServiceRequest: 'service-request.cancel',
      listOpenDispatchExceptions: 'dispatch.exception.read',
      getDispatchRequest: 'dispatch.exception.read',
      getMatchCandidates: 'dispatch.exception.read',
      startMatching: 'dispatch.match',
      generateMatchCandidates: 'dispatch.match',
      offerJob: 'dispatch.match',
      escalateManualDispatch: 'dispatch.escalate',
      // Part B
      assignTechnician: 'dispatch.assign',
      listTechniciansForRequest: 'dispatch.assign',
      getAppointment: 'service-request.read',
      getTechnicianEta: 'service-request.read',
      rescheduleAppointmentAsHomeowner: 'appointment.reschedule',
      cancelAppointmentAsHomeowner: 'appointment.cancel',
      listMyJobOffers: 'job-offer.read',
      getJobOffer: 'job-offer.read',
      acceptJobOffer: 'job-offer.respond',
      declineJobOffer: 'job-offer.respond',
      listMyAppointments: 'technician.appointment.read',
      getAssignment: 'technician.appointment.read',
      getTechnicianDiagnosticBrief: 'technician.diagnostic-brief.read',
      // FIX-SVC-008 D-11: the brief's permission (the FIX-TECH-006 access rule)
      listTechnicianPropertyEquipment: 'technician.diagnostic-brief.read',
      scheduleAppointment: 'technician.appointment.schedule',
      rescheduleAppointmentAsTechnician: 'technician.appointment.reschedule',
      cancelAppointmentAsTechnician: 'technician.appointment.cancel',
      markTechnicianEnRoute: 'technician.appointment.progress',
      markTechnicianArrived: 'technician.appointment.progress',
      updateOperationalLocation: 'technician.location.update',
      // FIX-FUL-007
      getTechnicianAppointment: 'technician.appointment.read',
      listMyAssignments: 'technician.appointment.read',
      // FIX-FUL-008 D-4: the takeover is the first half of a reassignment, the assigner's authority
      takeOverServiceRequest: 'dispatch.assign',
      // G-FUL-002-1: the same authority as the takeover
      endVisitUnderWay: 'dispatch.assign',
      listVisitsForStaff: 'dispatch.exception.read',
      // G-FUL-002-1, Q7a: the same authority again
      recordHomeownerContact: 'dispatch.assign',
      closeServiceRequestBeforeWork: 'dispatch.assign',
      // G-ID-009-4: asking follows the recorded try, answering follows the cancellation
      askHomeowner: 'dispatch.assign',
      answerHomeownerQuestion: 'service-request.cancel',
      // FIX-FUL-006
      getBookingOffer: 'service-request.create',
      listCaseServiceRequests: 'service-request.read',
    };
    for (const route of ROUTES) {
      expect(route.auth, route.operationId).toBe('authenticated');
      expect(route.access?.permission.key, route.operationId).toBe(expected[route.operationId]);
    }
  });

  test('every POST is idempotent and retries a serialization failure at most twice; no GET does', () => {
    for (const route of ROUTES) {
      if (route.method === 'POST') {
        expect(route.idempotency, route.operationId).toBe('required');
        expect(route.serializationRetries, route.operationId).toBe(2);
      } else {
        expect(route.serializationRetries, route.operationId).toBe(0);
      }
    }
  });

  test('the dispatch routes are staff routes under /manage with the staff session rules; homeowner routes are not', () => {
    for (const route of ROUTES) {
      const staff = route.path.startsWith('/api/v1/manage/');
      expect(route.access?.requiredFactors === 'multi', route.operationId).toBe(staff);
      expect(route.access?.sessionAge === 'staff', route.operationId).toBe(staff);
      // a routine operational action, not a power action (lead ruling 15); the exceptions are the
      // takeover and the staff ending of a visit, which end a technician's assignment (FIX-FUL-008 D-4,
      // OD-FUL-008-02; G-FUL-002-1), and the staff closing of a job before work (its Q7a)
      expect(route.access?.recentAuthentication ?? false, route.operationId).toBe(
        ['takeOverServiceRequest', 'endVisitUnderWay', 'closeServiceRequestBeforeWork'].includes(
          route.operationId,
        ),
      );
    }
    // FIX-FUL-008: the takeover's body carries the request version the staff member read
    expect(byId.get('takeOverServiceRequest')?.concurrency).toBe('expected-version');
    expect(byId.get('endVisitUnderWay')?.concurrency).toBe('expected-version');
    expect(byId.get('closeServiceRequestBeforeWork')?.concurrency).toBe('expected-version');
  });

  test("every technician route is authorised in the actor's own technician's contractor never by a body or a path id (Part B); none declares the technician session age, which is the technician.self.* surface (ADR-0014)", () => {
    const technician = ROUTES.filter((route) => route.path.startsWith('/api/v1/technician/'));
    // FIX-SVC-008 adds listTechnicianPropertyEquipment
    expect(technician).toHaveLength(16);
    for (const route of technician) {
      expect(route.access?.organization, route.operationId).toBeDefined();
      expect(route.access?.resource, route.operationId).toBeUndefined();
      expect(route.access?.sessionAge, route.operationId).toBeUndefined();
      expect(route.access?.requiredFactors, route.operationId).toBeUndefined();
    }
  });

  test("every homeowner Part B route is property-typed; the reschedule and cancel keys are the household owner's", () => {
    for (const id of [
      'getAppointment',
      'getTechnicianEta',
      'rescheduleAppointmentAsHomeowner',
      'cancelAppointmentAsHomeowner',
    ]) {
      const route = byId.get(id);
      expect(route?.access?.resource, id).toBeDefined();
      expect(route?.access?.organization, id).toBeUndefined();
    }
  });

  test('FIX-FUL-007: the visit allowance asks exactly the permission of the route that serves each action, per side', () => {
    const served: Record<string, Record<string, string>> = {
      HOMEOWNER: {
        RESCHEDULE: 'rescheduleAppointmentAsHomeowner',
        CANCEL: 'cancelAppointmentAsHomeowner',
      },
      TECHNICIAN: {
        RESCHEDULE: 'rescheduleAppointmentAsTechnician',
        CANCEL: 'cancelAppointmentAsTechnician',
        MARK_EN_ROUTE: 'markTechnicianEnRoute',
        MARK_ARRIVED: 'markTechnicianArrived',
      },
    };
    for (const [side, actions] of Object.entries(served)) {
      const declared = VISIT_ACTION_PERMISSIONS[side as 'HOMEOWNER' | 'TECHNICIAN'];
      expect(Object.keys(declared).sort(), side).toEqual(Object.keys(actions).sort());
      for (const [action, operationId] of Object.entries(actions)) {
        expect(declared[action as keyof typeof declared]?.permission.key, `${side} ${action}`).toBe(
          byId.get(operationId)?.access?.permission.key,
        );
      }
    }
  });

  test('guard G-10: no route reads an actor, user, technician or requester id from a body', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./fulfillment.ts', import.meta.url)),
      'utf8',
    );
    expect(source).not.toMatch(/body\.(actor|user_id|userId|technician_id|requester)/);
    // the technician id of a technician route is the signed-in user's own (resolved by the port), and the
    // one id a body names is the staff dispatcher's TARGET, under a name that says so
    expect(source).not.toMatch(/body\.technicianId|body\.assignee_technician_id.*actor/);
    expect(source).toMatch(/const actor = request\.actor/);
  });
});
