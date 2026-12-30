import type { Logger } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import type { JobPartiesPort } from '../ports/job-parties.js';
import { independenceOf, tiesOfAll } from './staff-independence.js';

const HOME = 'home';
const COMPANY = 'company';
const REQUEST = { requesterUserId: 'requester', propertyId: HOME };
const JOB = { request: REQUEST, technicianId: 'technician' };
const logger = { warn: () => undefined } as unknown as Logger;

/** `neighbour` belongs to the home and `colleague` to the company; the named facts cannot be read. */
function source(...down: (keyof JobPartiesPort)[]) {
  const fact = <T>(name: keyof JobPartiesPort, value: T): Promise<T> =>
    down.includes(name) ? Promise.reject(new Error(`${name} is down`)) : Promise.resolve(value);
  const parties: JobPartiesPort = {
    technician: () => fact('technician', { contractorId: COMPANY, userId: 'technician-user' }),
    isTechnicianOfContractor: () => fact('isTechnicianOfContractor', false),
    organizationIdsOfUser: (userId) =>
      fact('organizationIdsOfUser', userId === 'colleague' ? [COMPANY] : []),
    propertyIdsOfUser: (userId) => fact('propertyIdsOfUser', userId === 'neighbour' ? [HOME] : []),
    activeTechniciansAmong: () => fact('activeTechniciansAmong', []),
  };
  return { parties, logger };
}

const COMPANY_FACTS = [
  'technician',
  'organizationIdsOfUser',
  'isTechnicianOfContractor',
] as const satisfies readonly (keyof JobPartiesPort)[];

describe('G-FUL-002-1: a known tie wins over a fact that could not be read', () => {
  test.each(COMPANY_FACTS)(
    'a household tie while the company read %s fails: tied, not "could not be read"',
    async (down) => {
      expect(await independenceOf(source(down), 'neighbour', JOB)).toBe('TIED');
      expect(await independenceOf(source(down), 'stranger', JOB)).toBe('NOT_KNOWN');
    },
  );

  test('a company tie while the homes cannot be read: tied', async () => {
    expect(await independenceOf(source('propertyIdsOfUser'), 'colleague', JOB)).toBe('TIED');
  });

  test('nobody is tied and every fact was read: independent', async () => {
    expect(await independenceOf(source(), 'stranger', JOB)).toBe('INDEPENDENT');
  });

  test('G-FUL-002-3: one person cannot be read and a later one is tied: tied', async () => {
    const { parties } = source();
    const some: JobPartiesPort = {
      ...parties,
      propertyIdsOfUser: (userId) =>
        userId === 'unread' ? Promise.reject(new Error('down')) : parties.propertyIdsOfUser(userId),
    };
    const household = (...people: string[]) =>
      tiesOfAll({ parties: some, logger }, people).household(REQUEST);
    expect(await household('unread', 'neighbour')).toBe('TIED');
    expect(await household('unread', 'stranger')).toBe('NOT_KNOWN');
  });
});
