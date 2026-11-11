import type { Transaction } from '@fixora/platform-database';
import type {
  RetentionExpireInput,
  RetentionOperation,
  RetentionOverdueInput,
} from '@fixora/platform-retention';
import { isRecord } from '@fixora/shared-types';

import { type DeletionDeps, recordRetentionIntents } from './deletion-operations.js';
import { deletionRepository } from '../../infrastructure/repositories/deletion-repository.js';

/**
 * The expiry operation of the retention class `diagnosis-raw-media` (FIX-DIAG-008; FD-14 statement
 * 5; ADR-0017), bound by `fixora-worker` when OD-0011-2 is answered and the class is activated by a
 * reviewed registry change (until then it is `deferred` and never run).
 *
 * It implements PHASE 1 ONLY: `expire` records a deletion intent (a tombstone) for each raw-media
 * asset whose case closed before the cutoff and returns `{ deleted }` as the count of INTENTS
 * RECORDED, never of objects deleted: no object and no row of personal data is touched here (lead
 * ruling Q-2; the registry README and the audit wording of this class say "intents recorded").
 * Hard deletion is the Trust & Risk-vetoed pass of `runHardDeletePass`. The window is the
 * registry's: the job passes the cutoff, and `oldestOverdue` derives when the oldest row became due
 * from the same `asOf - cutoff` interval, so no length lives here. Photos, key frames and other
 * derived media are never selected: they age out with the home record and go on account deletion.
 */
function assertTimes(input: unknown, where: string): asserts input is RetentionOverdueInput {
  if (
    !isRecord(input) ||
    !(input.asOf instanceof Date) ||
    !(input.cutoff instanceof Date) ||
    input.cutoff.getTime() > input.asOf.getTime()
  ) {
    throw new TypeError(`${where}: asOf and cutoff must be valid Dates, cutoff not after asOf`);
  }
}

export function createDiagnosisRawMediaRetention(deps: DeletionDeps): RetentionOperation {
  const repository = deps.repository ?? deletionRepository;
  return Object.freeze({
    async expire(tx: Transaction, input: RetentionExpireInput) {
      const where = 'DIAGNOSIS_RAW_MEDIA_RETENTION.expire';
      assertTimes(input, where);
      const { recorded } = await recordRetentionIntents(deps, tx, {
        actor: input.actor,
        cutoff: input.cutoff,
        batchSize: input.batchSize,
        requestedAt: input.asOf,
      });
      return Object.freeze({ deleted: recorded });
    },
    async oldestOverdue(tx: Transaction, input: RetentionOverdueInput) {
      assertTimes(input, 'DIAGNOSIS_RAW_MEDIA_RETENTION.oldestOverdue');
      const closedAt = await repository.oldestExpiredClosedAt(tx, input.cutoff);
      if (closedAt === null) return null;
      // due = closed + window, and window = asOf - cutoff as the job applied it
      return new Date(closedAt.getTime() + (input.asOf.getTime() - input.cutoff.getTime()));
    },
  });
}
