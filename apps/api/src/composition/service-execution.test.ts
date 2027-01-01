import { readFileSync } from 'node:fs';

import { PENDING_TRANSITION_SINK } from '@fixora/domain-service-execution/application';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  PROVISIONAL_CLOSE_REASONS,
  composeServiceApplication,
  createServiceFulfillmentAdapter,
  createServicePropertyAccessAdapter,
  createServiceTechnicianAdapter,
  INTERIM_SIGNOFF_STATEMENT_VERSION,
  acceptPlaceholderValues,
  interimSignoffStatementVersion,
} from './service-execution.js';

/**
 * The Service Execution composition of `fixora-api` (FIX-SVC-002 plan D-12, D-13, D-20): the ports
 * are thin maps over the provider entries (ids, instants and states only), an unknown fact is `null`,
 * a provider failure propagates (the command reads it as unavailable), and the events sink is the
 * pending one until FIX-SVC-004 replaces it with the outbox writer.
 */
const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('the Service Execution composition', () => {
  test('the Fulfillment adapter maps the assignment context and the request parties, null when unknown', async () => {
    const endedAt = new Date('2026-11-24T10:00:00Z');
    const port = createServiceFulfillmentAdapter({
      assignmentContext: (id) =>
        Promise.resolve(
          id === ID(1)
            ? {
                assignmentId: ID(1),
                serviceRequestId: ID(2),
                technicianId: ID(3),
                assignedAt: endedAt,
                endedAt,
                endReason: 'STAFF_TAKEOVER',
                serviceRequestState: 'ASSIGNED',
                liveAppointment: { appointmentId: ID(4), state: 'ARRIVED' },
              }
            : undefined,
        ),
      requestFacts: (id) =>
        Promise.resolve(
          id === ID(2)
            ? {
                id: ID(2),
                propertyId: ID(5),
                diagnosticCaseId: ID(6),
                requesterUserId: ID(7),
                serviceRegionId: null,
                postalCode: '77406',
                tradeCode: 'PLUMBING',
                geographyScope: { geography: { country: 'US', state: 'US-TX' } },
              }
            : undefined,
        ),
    });
    expect(await port.assignment(ID(1))).toEqual({
      assignmentId: ID(1),
      serviceRequestId: ID(2),
      technicianId: ID(3),
      assignedAt: endedAt,
      endedAt,
      // FIX-FUL-008: the end reason crosses as Fulfillment states it
      endReason: 'STAFF_TAKEOVER',
      serviceRequestState: 'ASSIGNED',
      liveAppointment: { appointmentId: ID(4), state: 'ARRIVED' },
    });
    expect(await port.assignment(ID(9))).toBeNull();
    // only the facts the domain needs: no case or postal code crosses; the area is the policy scope
    expect(await port.request(ID(2))).toEqual({
      serviceRequestId: ID(2),
      propertyId: ID(5),
      requesterUserId: ID(7),
      // G-SVC-006-1: a minimum price of the job's area applies to the job
      geography: { country: 'US', state: 'US-TX' },
      // C-10: so does one of its trade
      tradeCode: 'PLUMBING',
    });
    expect(await port.request(ID(9))).toBeNull();
  });

  test.each([null, {}, { geography: {} }, { geography: { country: 1 } }, { geography: 'US' }])(
    'G-SVC-006-1: a stored scope of %j is an unknown area, never an empty one',
    async (geographyScope) => {
      const port = createServiceFulfillmentAdapter({
        assignmentContext: () => Promise.resolve(undefined),
        requestFacts: () =>
          Promise.resolve({
            id: ID(2),
            propertyId: ID(5),
            requesterUserId: ID(7),
            geographyScope: geographyScope,
            tradeCode: 'PLUMBING',
          }),
      });
      expect(await port.request(ID(2))).toMatchObject({ geography: null });
    },
  );

  test('the technician adapter keeps id, contractor and status only; a failure propagates', async () => {
    const port = createServiceTechnicianAdapter({
      techniciansOfUser: (userId) =>
        userId === ID(1)
          ? Promise.resolve([
              { technicianId: ID(2), contractorId: ID(3), status: 'SUSPENDED' } as never,
            ])
          : Promise.reject(new Error('supply down')),
      isTechnicianOfContractor: (contractorId, userId) =>
        contractorId === ID(3) && userId === ID(5)
          ? Promise.resolve(true)
          : contractorId === ID(9)
            ? Promise.reject(new Error('supply down'))
            : Promise.resolve(false),
      technicianAffiliation: (technicianId) =>
        technicianId === ID(2)
          ? Promise.resolve({ contractorId: ID(3), userId: ID(1) })
          : technicianId === ID(4)
            ? Promise.resolve(null)
            : Promise.reject(new Error('supply down')),
    });
    expect(await port.techniciansOfUser(ID(1))).toEqual([
      { technicianId: ID(2), contractorId: ID(3), status: 'SUSPENDED' },
    ]);
    await expect(port.techniciansOfUser(ID(9))).rejects.toThrow('supply down');
    // FIX-SVC-005 review M1: the owner of a row (any status), null when unknown, a failure propagates
    // OD-SVC-003-02 D-5: with the row's contractor
    expect(await port.ownerOfTechnician(ID(2))).toEqual({ userId: ID(1), contractorId: ID(3) });
    expect(await port.ownerOfTechnician(ID(4))).toBeNull();
    await expect(port.ownerOfTechnician(ID(9))).rejects.toThrow('supply down');
    // OD-SVC-003-02 review MAJOR-1: Supply's affiliation test, passed through unchanged
    expect(await port.isTechnicianOfContractor(ID(3), ID(5))).toBe(true);
    expect(await port.isTechnicianOfContractor(ID(3), ID(1))).toBe(false);
    await expect(port.isTechnicianOfContractor(ID(9), ID(1))).rejects.toThrow('supply down');
  });

  test('FIX-SVC-004 D-4: the composed application writes its transitions through the outbox, and refuses to compose without one', () => {
    const logger = createLogger({
      identity: {
        service_name: 'fixora-api',
        service_version: 'test',
        environment: 'development',
      },
      sink: createMemorySink(),
    });
    const app = composeServiceApplication({
      logger,
      outbox: { append: () => Promise.resolve() } as never,
    });
    expect(app.transitionSink.kind).toBe('OUTBOX');
    expect(app.transitionSink).not.toBe(PENDING_TRANSITION_SINK);
    expect(() => composeServiceApplication({ logger })).toThrow(/outbox is required/);
  });

  test('OD-SVC-003-04 option D: the property-access adapter passes Customer & Identity property and organization ids through; a failure propagates', async () => {
    const port = createServicePropertyAccessAdapter({
      getPropertyAccess: (userId: string) =>
        userId === ID(9)
          ? Promise.reject(new Error('identity down'))
          : Promise.resolve({ userId, propertyIds: userId === ID(1) ? [ID(5), ID(6)] : [] }),
      getOrganizationMemberships: (userId: string) =>
        userId === ID(9)
          ? Promise.reject(new Error('identity down'))
          : Promise.resolve({ userId, organizationIds: userId === ID(1) ? [ID(7)] : [] }),
    });
    expect(await port.propertyIdsOfUser(ID(1))).toEqual([ID(5), ID(6)]);
    expect(await port.propertyIdsOfUser(ID(2))).toEqual([]);
    await expect(port.propertyIdsOfUser(ID(9))).rejects.toThrow('identity down');
    expect(await port.organizationIdsOfUser(ID(1))).toEqual([ID(7)]);
    expect(await port.organizationIdsOfUser(ID(2))).toEqual([]);
    await expect(port.organizationIdsOfUser(ID(9))).rejects.toThrow('identity down');
  });

  test('founder round 25: the bootstrap composes the provisional close reasons and the property-access port over the decision-pool facade', async () => {
    const source = readFileSync(new URL('../bootstrap.ts', import.meta.url), 'utf8');
    const service = source.slice(
      source.indexOf('const serviceExecution = composeServiceApplication({'),
    );
    const deps = service.slice(0, service.indexOf('});'));
    expect(deps).toMatch(/propertyAccess: createServicePropertyAccessAdapter\(identityFacade\),/);
    expect(deps).toMatch(/closeReasons: PROVISIONAL_CLOSE_REASONS,/);
    // C-10: without the trade of the job a minimum for one trade refuses every price
    expect(deps).toMatch(/trades: createServiceTradeAdapter\(fulfillmentSupply\),/);
    expect(source).toMatch(
      /const identityFacade = createCustomerIdentityFacade\(\{ database: decisionDatabase \}\);/,
    );
    // FIX-HO-014 Part 2 (OD-W7-13): the interim sign-off statement, never in production
    expect(deps).toMatch(
      /signoffStatementVersion: interimSignoffStatementVersion\(config\.runtime\.APP_ENV\),/,
    );
    expect(interimSignoffStatementVersion('production')).toBeNull();
    expect(interimSignoffStatementVersion('development')).toBe(INTERIM_SIGNOFF_STATEMENT_VERSION);
    expect(interimSignoffStatementVersion('staging')).toBe(INTERIM_SIGNOFF_STATEMENT_VERSION);
    const list = await PROVISIONAL_CLOSE_REASONS.current();
    expect(list?.codes).toHaveLength(5);
    expect(list?.listVersion).toContain('provisional');
  });

  test('G-SVC-006-1: a placeholder minimum price is accepted everywhere but in production, and the API passes the answer of its own environment', () => {
    expect(acceptPlaceholderValues('production')).toBe(false);
    expect(acceptPlaceholderValues('development')).toBe(true);
    expect(acceptPlaceholderValues('staging')).toBe(true);
    expect(readFileSync(new URL('../bootstrap.ts', import.meta.url), 'utf8')).toMatch(
      /acceptPlaceholderValues: acceptPlaceholderValues\(config\.runtime\.APP_ENV\),\n\s+minimumPriceAlert,/,
    );
  });
});
