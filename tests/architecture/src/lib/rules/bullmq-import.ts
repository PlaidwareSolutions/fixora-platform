import { type ScanResult, edgeLocation } from '../scan.js';
import { type Violation, violation } from '../violation.js';

/** The one package that may name BullMQ (FIX-ID-004 AC-10; Constitution: vendor SDKs behind adapters). */
export const BULLMQ_OWNER_DIR = 'platform/queues';

/**
 * `bullmq` is imported only under `platform/queues` (FIX-ID-004 AC-10): the event worker and the
 * publisher live there, so no domain, deployable, other platform package or test package depends on
 * the queue vendor. Every import form counts (type-only included), in every file of the other
 * packages, test files too: a test that names BullMQ couples itself to the vendor all the same.
 */
export function bullmqImportRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    if (edge.target.kind !== 'external') continue;
    if (edge.target.name !== 'bullmq' && !edge.target.name.startsWith('bullmq/')) continue;
    if (edge.file.pkg.dir === BULLMQ_OWNER_DIR) continue;
    violations.push(
      violation(
        'ARCH_BULLMQ_IMPORT',
        `imports "${edge.target.name}", which only ${BULLMQ_OWNER_DIR} may import (FIX-ID-004 AC-10); publish and consume events through @fixora/platform-queues`,
        edgeLocation(edge),
      ),
    );
  }
  return violations;
}
