import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { COMPLAINT_STATUSES } from './complaint-api';
import { COMPLAINT_STEP_KEY, COMPLAINT_STEP_TARGET, complaintOffer } from './offer';

/**
 * The complaint offers (FIX-OPSW-009 Part 2 D-15) and the contract test that holds them to the Trust &
 * Risk complaint machine, read as text (a client holds no domain code): a state or step added or
 * moved fails here until the offer changes with it.
 */
const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const MACHINE = readFileSync(
  join(
    ROOT,
    'domains',
    'trust-risk',
    'src',
    'domain',
    'state-machines',
    'complaint-state-machine.ts',
  ),
  'utf8',
);
const OPENAPI = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

describe('the complaint offers (D-15)', () => {
  it('the states are the domain machine, in its order', () => {
    const start = MACHINE.indexOf('export const COMPLAINT_STATUSES');
    const body = MACHINE.slice(start, MACHINE.indexOf(']', start));
    expect([...body.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1])).toEqual([...COMPLAINT_STATUSES]);
  });

  it('each state offers exactly the domain step from it, to its target; CLOSED offers nothing', () => {
    const steps = [
      ...MACHINE.matchAll(/operation: '([a-z-]+)',\s*from: '([A-Z_]+)',\s*to: '([A-Z_]+)'/g),
    ].map((m) => ({ operation: m[1] ?? '', from: m[2] ?? '', to: m[3] ?? '' }));
    expect(steps).toHaveLength(5);
    for (const status of COMPLAINT_STATUSES) {
      const offered = complaintOffer(status);
      const domain = steps.find((s) => s.from === status);
      if (domain === undefined) {
        expect(offered, status).toBeUndefined();
        continue;
      }
      expect(offered, status).toBeDefined();
      if (offered === undefined) continue;
      expect(COMPLAINT_STEP_TARGET[offered], status).toBe(domain.to);
      // the client's step name and the route's path name the same operation
      const path = offered === 'propose' ? 'propose-resolution' : offered;
      expect(domain.operation).toBe(path);
    }
    expect(complaintOffer('CLOSED')).toBeUndefined();
  });

  it('every step route states the one key the offer checks', () => {
    for (const path of ['triage', 'investigate', 'propose-resolution', 'resolve', 'close']) {
      const at = OPENAPI.indexOf(`  /api/v1/manage/complaints/{complaintId}/${path}:\n`);
      expect(at, path).toBeGreaterThan(-1);
      expect(/risk\.complaint\.[a-z]+/.exec(OPENAPI.slice(at, at + 2500))?.[0], path).toBe(
        COMPLAINT_STEP_KEY,
      );
    }
  });
});
