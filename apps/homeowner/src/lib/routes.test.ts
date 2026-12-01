import { describe, expect, it } from 'vitest';

import { ROUTES } from './routes';

const id = '11111111-1111-4111-8111-111111111111';

describe('the homeowner routes (K1)', () => {
  it('builds the FIX-HO-002 routes', () => {
    expect(ROUTES.propertyOnboarding).toBe('/property/onboard');
    expect(ROUTES.propertyOnboardEquipment(id)).toBe(`/property/onboard/equipment?property=${id}`);
    expect(ROUTES.propertyOnboardDone(id)).toBe(`/property/onboard/done?property=${id}`);
    expect(ROUTES.waitlist).toBe('/waitlist');
  });

  it('builds the FIX-HO-003 routes', () => {
    expect(ROUTES.property).toBe('/property');
    expect(ROUTES.propertyFor(id)).toBe(`/property?property=${id}`);
    expect(ROUTES.propertyEquipmentList(id)).toBe(`/property/equipment?property=${id}`);
    expect(ROUTES.propertyEquipmentItem(id, 'e1')).toBe(`/property/equipment/e1?property=${id}`);
  });

  it('builds the FIX-HO-008 routes', () => {
    expect(ROUTES.diagnoseBook(id)).toBe(`/diagnose/book?case=${id}`);
    expect(ROUTES.diagnoseRequest(id)).toBe(`/diagnose/request?request=${id}`);
    expect(ROUTES.diagnoseRequest('a&b=c')).toBe('/diagnose/request?request=a%26b%3Dc');
  });

  it('builds the FIX-HO-011 route', () => {
    expect(ROUTES.serviceScope(id)).toBe(`/service/${id}/scope`);
    expect(ROUTES.serviceScope('../x?y')).toBe('/service/..%2Fx%3Fy/scope');
    expect(ROUTES.serviceScopeChange(id)).toBe(`/service/${id}/scope-change`);
    expect(ROUTES.serviceScopeChange('../x?y')).toBe('/service/..%2Fx%3Fy/scope-change');
  });

  it('builds the FIX-HO-016 routes', () => {
    expect(ROUTES.maintenance).toBe('/maintenance');
    expect(ROUTES.maintenanceFor(id)).toBe(`/maintenance?property=${id}`);
    expect(ROUTES.maintenanceFor('a&b=c')).toBe('/maintenance?property=a%26b%3Dc');
  });

  it('builds the FIX-HO-015 routes', () => {
    expect(ROUTES.history).toBe('/history');
    expect(ROUTES.historyFor(id)).toBe(`/history?property=${id}`);
    expect(ROUTES.historyFor('a&b=c')).toBe('/history?property=a%26b%3Dc');
  });

  it('encodes identifiers so they cannot add path or query parts', () => {
    expect(ROUTES.propertyOnboardEquipment('a&b=c')).toBe(
      '/property/onboard/equipment?property=a%26b%3Dc',
    );
    expect(ROUTES.propertyEquipmentItem(id, '../x')).toContain('/equipment/..%2Fx?');
  });
});
