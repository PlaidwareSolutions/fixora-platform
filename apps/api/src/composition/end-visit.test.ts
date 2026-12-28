import { describe, expect, test } from 'vitest';

import { createJobPartiesAdapter } from './end-visit.js';

/** G-FUL-002-1 step 1: a thin map over the two facades; a failed read is never turned into an answer. */
const down = () => Promise.reject(new Error('down'));

describe('the job parties adapter', () => {
  test('each fact is the answer of the domain that owns it', async () => {
    const port = createJobPartiesAdapter(
      {
        technicianAffiliation: (id) =>
          Promise.resolve(id === 't' ? { contractorId: 'c', userId: 'u' } : null),
        isTechnicianOfContractor: (contractorId, userId) =>
          Promise.resolve(contractorId === 'c' && userId === 'u'),
        activeTechniciansAmong: (ids) => Promise.resolve(ids.slice(0, 1)),
      },
      {
        getPropertyAccess: (userId) => Promise.resolve({ userId, propertyIds: ['home'] }),
        getOrganizationMemberships: (userId) =>
          Promise.resolve({ userId, organizationIds: ['company'] }),
      },
    );
    expect(await port.technician('t')).toEqual({ contractorId: 'c', userId: 'u' });
    expect(await port.technician('other')).toBeNull();
    expect(await port.isTechnicianOfContractor('c', 'u')).toBe(true);
    expect(await port.isTechnicianOfContractor('c', 'x')).toBe(false);
    expect(await port.organizationIdsOfUser('u')).toEqual(['company']);
    expect(await port.propertyIdsOfUser('u')).toEqual(['home']);
    expect(await port.activeTechniciansAmong(['a', 'b'])).toEqual(['a']);
  });

  test('a facade that cannot answer rejects', async () => {
    const port = createJobPartiesAdapter(
      { technicianAffiliation: down, isTechnicianOfContractor: down, activeTechniciansAmong: down },
      { getPropertyAccess: down, getOrganizationMemberships: down },
    );
    await expect(port.technician('t')).rejects.toThrow('down');
    await expect(port.isTechnicianOfContractor('c', 'u')).rejects.toThrow('down');
    await expect(port.organizationIdsOfUser('u')).rejects.toThrow('down');
    await expect(port.propertyIdsOfUser('u')).rejects.toThrow('down');
    await expect(port.activeTechniciansAmong(['a'])).rejects.toThrow('down');
  });
});
