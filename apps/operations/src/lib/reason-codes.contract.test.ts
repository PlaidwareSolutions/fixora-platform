import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CREDENTIAL_REJECTION_REASONS,
  DISPATCH_ESCALATION_REASONS,
  OPS_ESCALATION_REASONS,
  PAYMENT_READINESS_REASONS,
  type ReasonOption,
  TAKEOVER_REASONS,
  TECHNICIAN_AVAILABILITY_REASONS,
  TECHNICIAN_REJECTION_REASONS,
  TECHNICIAN_SUSPENSION_REASONS,
  WORK_ORDER_CLOSE_REASONS,
} from './reason-codes';

/**
 * Founder round 34 item 4: the screen offers exactly the server's list for each command, in the
 * same order, so it never offers a code the server refuses and never hides one it accepts. The
 * server's lists are read from the owning domains' source (the client imports no domain code).
 */
const ROOT = join(import.meta.dirname, '..', '..', '..', '..');

function serverList(
  domain: string,
  name: string,
  file = join('domain', 'value-objects', 'staff-reasons.ts'),
): string[] {
  const text = readFileSync(join(ROOT, 'domains', domain, 'src', file), 'utf8');
  const match = new RegExp(`export const ${name}[^=]*= Object\\.freeze\\(\\[([^\\]]*)\\]`).exec(
    text,
  );
  if (match === null) throw new Error(`${domain}: ${name} not found`);
  return [...(match[1] ?? '').matchAll(/'([A-Z][A-Z0-9_]*)'/g)].map((m) => m[1] ?? '');
}

const codes = (options: readonly ReasonOption[]): string[] => options.map((o) => o.code);

describe('the screen reason lists equal the server lists (founder round 34 item 4)', () => {
  it.each([
    ['marketplace-fulfillment', 'STAFF_DISPATCH_ESCALATION_REASONS', DISPATCH_ESCALATION_REASONS],
    ['marketplace-fulfillment', 'STAFF_TAKEOVER_REASONS', TAKEOVER_REASONS],
    ['marketplace-supply', 'CREDENTIAL_REJECTION_REASONS', CREDENTIAL_REJECTION_REASONS],
    ['marketplace-supply', 'PAYMENT_READINESS_REASONS', PAYMENT_READINESS_REASONS],
    ['marketplace-supply', 'TECHNICIAN_REJECTION_REASONS', TECHNICIAN_REJECTION_REASONS],
    ['marketplace-supply', 'TECHNICIAN_SUSPENSION_REASONS', TECHNICIAN_SUSPENSION_REASONS],
    ['marketplace-supply', 'TECHNICIAN_AVAILABILITY_REASONS', TECHNICIAN_AVAILABILITY_REASONS],
  ] as const)('%s %s', (domain, name, options) => {
    const server = serverList(domain, name);
    expect(server.length).toBeGreaterThan(0);
    expect(codes(options)).toEqual(server);
  });

  it('operations ESCALATION_REASONS (FIX-OPSW-010)', () => {
    const server = serverList(
      'operations',
      'ESCALATION_REASONS',
      join('domain', 'value-objects', 'catalogue.ts'),
    );
    expect(server.length).toBeGreaterThan(0);
    expect(codes(OPS_ESCALATION_REASONS)).toEqual(server);
  });

  it('service-execution SERVICE_CLOSE_REASONS_PROVISIONAL (FIX-OPSW-011)', () => {
    const server = serverList(
      'service-execution',
      'SERVICE_CLOSE_REASONS_PROVISIONAL',
      join('application', 'ports', 'governed-configuration.ts'),
    );
    expect(server.length).toBeGreaterThan(0);
    expect(codes(WORK_ORDER_CLOSE_REASONS)).toEqual(server);
  });
});
