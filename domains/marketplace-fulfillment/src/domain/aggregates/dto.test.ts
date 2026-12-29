import { describe, expect, test } from 'vitest';

import {
  toAppointmentDto,
  toAssignmentDto,
  toHomeownerAppointmentDto,
  toHomeownerServiceRequestDto,
  toJobOfferDto,
  toServiceRequestDto,
  toTechnicianAppointmentDto,
} from './dto.js';

const at = new Date('2026-11-10T12:00:00.000Z');
const id = '0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11';

describe('the DTOs (FIX-FUL-001; specification section 8)', () => {
  test('a request DTO is area level: no requester, property, case, region or technician field', () => {
    const dto = toServiceRequestDto({
      id,
      state: 'CREATED',
      stateChangedAt: at,
      requestedAt: at,
      requesterUserId: id,
      propertyId: id,
      diagnosticCaseId: id,
      tradeCode: 'HVAC',
      serviceRegionId: id,
      postalCode: '77406',
      geographyScope: { geography: {} },
      version: 1,
      createdAt: at,
      updatedAt: at,
    });
    expect(Object.keys(dto).sort()).toEqual(
      ['id', 'postal_code', 'state', 'state_changed_at', 'trade_code', 'version'].sort(),
    );
  });

  test('offer, assignment and appointment DTOs name no technician, price, position or ETA', () => {
    const keys = [
      Object.keys(
        toJobOfferDto({
          id,
          matchCandidateId: id,
          serviceRequestId: id,
          technicianId: id,
          state: 'OFFERED',
          stateChangedAt: at,
          offeredAt: at,
          expiresAt: at,
          respondedAt: null,
          version: 1,
          createdAt: at,
          updatedAt: at,
        }),
      ),
      Object.keys(
        toAssignmentDto({
          id,
          matchCandidateId: id,
          serviceRequestId: id,
          technicianId: id,
          jobOfferId: id,
          assignedAt: at,
          endedAt: null,
          endReason: null,
          version: 1,
          createdAt: at,
          updatedAt: at,
        }),
      ),
      Object.keys(
        toAppointmentDto({
          id,
          serviceRequestId: id,
          assignmentId: id,
          technicianId: id,
          state: 'SCHEDULED',
          stateChangedAt: at,
          windowStartsAt: at,
          windowEndsAt: at,
          enRouteAt: null,
          arrivedAt: null,
          cancelledAt: null,
          version: 1,
          createdAt: at,
          updatedAt: at,
        }),
      ),
    ].flat();
    expect(
      keys.filter((key) => /technician|price|latitude|longitude|eta|arrival|address/.test(key)),
    ).toEqual([]);
  });

  test('FIX-FUL-007: each audience has its own allowance shape and one added field; nothing names a person or a position', () => {
    const appointment = {
      id,
      serviceRequestId: id,
      assignmentId: id,
      technicianId: id,
      state: 'CONFIRMED' as const,
      stateChangedAt: at,
      windowStartsAt: at,
      windowEndsAt: at,
      enRouteAt: null,
      arrivedAt: null,
      cancelledAt: null,
      version: 1,
      createdAt: at,
      updatedAt: at,
    };
    const base = Object.keys(toAppointmentDto(appointment)).sort();
    const homeowner = toHomeownerAppointmentDto(appointment, {
      reschedule: { windows: [] },
      cancel: { reason_codes: ['OTHER'] },
    });
    const technician = toTechnicianAppointmentDto(appointment, ['CANCEL']);
    expect(Object.keys(homeowner).sort()).toEqual([...base, 'allowed_actions'].sort());
    expect(Object.keys(technician).sort()).toEqual([...base, 'allowed_actions'].sort());
    expect(Array.isArray(homeowner.allowed_actions)).toBe(false);
    expect(technician.allowed_actions).toEqual(['CANCEL']);
    expect(Object.isFrozen(technician.allowed_actions)).toBe(true);
    const request = toHomeownerServiceRequestDto(
      {
        id,
        state: 'SCHEDULED',
        stateChangedAt: at,
        requestedAt: at,
        requesterUserId: id,
        propertyId: id,
        diagnosticCaseId: id,
        tradeCode: 'HVAC',
        serviceRegionId: id,
        postalCode: '77406',
        geographyScope: { geography: {} },
        version: 1,
        createdAt: at,
        updatedAt: at,
      },
      null,
    );
    expect(Object.keys(request).sort()).toEqual(
      [
        'current_appointment_id',
        'diagnostic_case_id',
        'id',
        'postal_code',
        'property_id',
        'state',
        'state_changed_at',
        'trade_code',
        'version',
      ].sort(),
    );
    // only the household's own request read names the home and the case
    const keys = [
      ...Object.keys(homeowner),
      ...Object.keys(technician),
      ...Object.keys(request).filter((key) => key !== 'property_id'),
    ];
    expect(
      [...Object.keys(homeowner), ...Object.keys(technician)].filter((key) =>
        key.includes('diagnostic_case'),
      ),
    ).toEqual([]);
    expect(
      keys.filter((key) =>
        /technician|requester|property|price|latitude|longitude|eta|address/.test(key),
      ),
    ).toEqual([]);
  });
});
