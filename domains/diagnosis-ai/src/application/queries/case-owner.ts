import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/checks.js';
import { diagnosticCaseRepository } from '../../infrastructure/repositories/case-repository.js';

/**
 * Who a diagnostic case belongs to (FIX-ENG-004 plan D-7; ADR-0011 S2, S4, P1): the user who opened
 * the case, for Engagement's `DiagnosticCaseOwner` port (operation `GetDiagnosticCase`), so the
 * `DIAGNOSTIC_RESULT_READY` notice goes to that person and to nobody else. Built by the worker
 * composition over the decision pool; each call reads one case in one transaction of the handle it
 * is given and calls no other domain (P2). It returns the user id only: no status, result, media or
 * household. `undefined` for an unknown case and a malformed id alike.
 */
export interface DiagnosisCaseOwnerReader {
  caseOwner(caseId: string): Promise<string | undefined>;
}

export function createDiagnosisCaseOwnerReader(options: {
  readonly database: Pick<Database, 'transaction'>;
}): DiagnosisCaseOwnerReader {
  if (
    !isRecord(options) ||
    !isRecord(options.database) ||
    typeof options.database.transaction !== 'function'
  ) {
    throw new TypeError('createDiagnosisCaseOwnerReader: options.database must be a Database');
  }
  const { database } = options;
  return Object.freeze({
    caseOwner(caseId: string) {
      if (!isUuid(caseId)) return Promise.resolve(undefined);
      return database.transaction(async (tx) => {
        const aggregate = await diagnosticCaseRepository.loadCase(tx, caseId);
        return aggregate?.case.userId;
      });
    },
  });
}
