import { randomUUID } from 'node:crypto';

import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { REFUSING_OVERRIDE_SCOPE, createOverrideScopeReader } from './override-scope.js';

/**
 * FIX-RISK-012 D-7: the scope reader answers what it can show and `null` for everything else; no
 * failure can make an override pass, and nothing it logs names an id.
 */

const ACTOR = randomUUID();
const BLOCK = randomUUID();
const TECHNICIAN = randomUUID();
const CONTRACTOR = randomUUID();
const TECH_USER = randomUUID();
const IDENTITY = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

function reader(
  parts: {
    subject?: { type: 'technician' | 'contractor'; id: string };
    blockFails?: boolean;
    memberships?: readonly string[] | Error;
    affiliation?: { contractorId: string; userId: string | null } | null | Error;
    colleague?: boolean | Error;
  } = {},
) {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const read = createOverrideScopeReader({
    blockSubject: () =>
      parts.blockFails === true
        ? Promise.reject(new Error('block read failed'))
        : Promise.resolve({ subject: parts.subject ?? { type: 'technician', id: TECHNICIAN } }),
    memberships: {
      getOrganizationMemberships: () =>
        parts.memberships instanceof Error
          ? Promise.reject(parts.memberships)
          : Promise.resolve({ userId: ACTOR, organizationIds: parts.memberships ?? [] }),
    },
    supply: {
      isTechnicianOfContractor: () =>
        parts.colleague instanceof Error
          ? Promise.reject(parts.colleague)
          : Promise.resolve(parts.colleague ?? false),
      technicianAffiliation: () => {
        const found =
          parts.affiliation === undefined
            ? { contractorId: CONTRACTOR, userId: TECH_USER }
            : parts.affiliation;
        return found instanceof Error ? Promise.reject(found) : Promise.resolve(found);
      },
    },
    logger,
  });
  return { read, sink };
}

describe('the override scope reader (D-7)', () => {
  test('a technician block: the technician contractor, their user and the caller organizations', async () => {
    const orgs = [randomUUID()];
    const { read } = reader({ memberships: orgs });
    expect(await read({ actorId: ACTOR, blockId: BLOCK })).toEqual({
      subject: { type: 'technician', id: TECHNICIAN },
      contractorId: CONTRACTOR,
      actorContractorIds: orgs,
      subjectUserId: TECH_USER,
      actorIsTechnicianOfContractor: false,
    });
  });

  test('an invited technician has no user', async () => {
    const { read } = reader({ affiliation: { contractorId: CONTRACTOR, userId: null } });
    expect(await read({ actorId: ACTOR, blockId: BLOCK })).toMatchObject({ subjectUserId: null });
  });

  test('a contractor block: the contractor is the subject and Supply is not asked', async () => {
    const { read } = reader({
      subject: { type: 'contractor', id: CONTRACTOR },
      affiliation: new Error('must not be read'),
    });
    expect(await read({ actorId: ACTOR, blockId: BLOCK })).toEqual({
      subject: { type: 'contractor', id: CONTRACTOR },
      contractorId: CONTRACTOR,
      actorContractorIds: [],
      subjectUserId: null,
      actorIsTechnicianOfContractor: false,
    });
  });

  test('SEC-1: the colleague test is read for both subject types', async () => {
    expect(
      await reader({ colleague: true }).read({ actorId: ACTOR, blockId: BLOCK }),
    ).toMatchObject({
      actorIsTechnicianOfContractor: true,
    });
    expect(
      await reader({ subject: { type: 'contractor', id: CONTRACTOR }, colleague: true }).read({
        actorId: ACTOR,
        blockId: BLOCK,
      }),
    ).toMatchObject({ actorIsTechnicianOfContractor: true });
  });

  test.each([
    ['the block read fails', { blockFails: true }],
    ['the membership read fails', { memberships: new Error('down') }],
    ['the technician read fails', { affiliation: new Error('down') }],
    ['the technician is unknown', { affiliation: null }],
    ['the colleague read fails (technician block)', { colleague: new Error('down') }],
    [
      'the colleague read fails (contractor block)',
      { subject: { type: 'contractor' as const, id: CONTRACTOR }, colleague: new Error('down') },
    ],
  ])('%s: null, never a scope, and the log names no id', async (_name, parts) => {
    const { read, sink } = reader(parts);
    expect(await read({ actorId: ACTOR, blockId: BLOCK })).toBeNull();
    const lines = JSON.stringify(sink.records);
    expect(lines).toContain('trust_risk.override_scope');
    for (const id of [ACTOR, BLOCK, TECHNICIAN, CONTRACTOR, TECH_USER]) {
      expect(lines).not.toContain(id);
    }
  });

  test('the refusing reader answers null for everyone', async () => {
    expect(await REFUSING_OVERRIDE_SCOPE({ actorId: ACTOR, blockId: BLOCK })).toBeNull();
  });
});
