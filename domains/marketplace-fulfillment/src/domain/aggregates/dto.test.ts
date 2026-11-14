import { describe, expect, test } from 'vitest';

import { toAppointmentDto, toAssignmentDto, toJobOfferDto, toServiceRequestDto } from './dto.js';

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
});
