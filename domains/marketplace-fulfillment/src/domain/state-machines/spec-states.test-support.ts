import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Reads the state names of one machine from specification section 5 (test-only). The machine tests
 * derive their expectations from this, so a state added to the specification fails them until the
 * machine handles it.
 */
const specification = readFileSync(
  fileURLToPath(
    new URL('../../../../../docs/04-domains/05-marketplace-fulfillment.md', import.meta.url),
  ),
  'utf8',
);

export function specificationStates(
  machine: 'ServiceRequest' | 'JobOffer' | 'Appointment',
): string[] {
  const section = specification.slice(
    specification.indexOf('# 5. State Machines'),
    specification.indexOf('# 6. Non-Negotiable Invariants'),
  );
  const start = section.indexOf(`${machine}:`);
  const next = section.slice(start + machine.length + 1);
  const end = next.search(/\n\n|```/);
  const block = next.slice(0, end === -1 ? undefined : end);
  return [...new Set(block.split(/[^A-Z_]+/).filter((token) => /^[A-Z][A-Z_]+$/.test(token)))];
}
