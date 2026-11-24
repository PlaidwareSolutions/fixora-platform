import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/checks.js';
import { analysisRepository } from '../../infrastructure/repositories/analysis-repository.js';
import { applicationRepository } from '../../infrastructure/repositories/application-repository.js';
import { diagnosticCaseRepository } from '../../infrastructure/repositories/case-repository.js';
import { resultRepository } from '../../infrastructure/repositories/result-repository.js';
import { humanReviewRepository } from '../../infrastructure/repositories/review-repository.js';
import { stopRecordedIn } from './diagnosis-queries.js';
import { resultTradeCode } from './dto.js';

/**
 * What a booking needs from Diagnosis (FIX-DIAG-010 review items 2 and 3; ADR-0011 S4, P1): the
 * case's status and the bookable trade of its published result, for a case **of the property the
 * caller is authorised on**. Built by the API composition over the decision pool, so a booking
 * handler that holds its request connection never waits on its own pool. Each call reads in one
 * transaction of the handle it is given; it calls no other domain (P2).
 *
 * `undefined` for an unknown case, a case of another property and a malformed id alike, decided
 * before any result row is read: the result of a case the caller may not see is never read. The
 * trade follows the household's result read exactly (`GetPreliminaryResult`, A-46, A-52): only a
 * `CUSTOMER_DECISION` case, with a recommendation and no recorded stop, has one, and only when the
 * named reviewer gave it one (`resultTradeCode`).
 */
export interface BookingFacts {
  readonly status: string;
  readonly tradeCode: string | null;
}

export interface DiagnosisBookingReader {
  bookingFacts(caseId: string, propertyId: string): Promise<BookingFacts | undefined>;
}

const AWAITING_DECISION = 'CUSTOMER_DECISION';

export function createDiagnosisBookingReader(options: {
  readonly database: Database;
}): DiagnosisBookingReader {
  if (!isRecord(options) || !isRecord(options.database)) {
    throw new TypeError('createDiagnosisBookingReader: options.database must be a Database');
  }
  const { database } = options;
  if (typeof database.transaction !== 'function') {
    throw new TypeError('createDiagnosisBookingReader: options.database must be a Database');
  }
  return Object.freeze({
    bookingFacts(caseId: string, propertyId: string) {
      if (!isUuid(caseId) || !isUuid(propertyId)) return Promise.resolve(undefined);
      return database.transaction(async (tx) => {
        const aggregate = await diagnosticCaseRepository.loadCase(tx, caseId);
        // the property check comes first: nothing more is read of a case the caller may not see
        if (aggregate?.case.propertyId !== propertyId) return undefined;
        const { status } = aggregate.case;
        if (status !== AWAITING_DECISION) return Object.freeze({ status, tradeCode: null });
        const repositories = {
          analyses: analysisRepository,
          reviews: humanReviewRepository,
          app: applicationRepository,
        };
        if (await stopRecordedIn(repositories, tx, caseId)) {
          return Object.freeze({ status, tradeCode: null });
        }
        const recommendations = await resultRepository.listRecommendations(tx, caseId);
        return Object.freeze({ status, tradeCode: resultTradeCode(recommendations) });
      });
    },
  });
}
