import { AUTH_AUTHORIZER_UNAVAILABLE, AUTH_FORBIDDEN } from '@fixora/platform-auth';
import { AppError } from '@fixora/platform-errors';

import type { DiagnosticCase } from '../../domain/aggregates/model.js';
import type { DiagnosisRuntime } from './runtime.js';

/**
 * Whether a person is independent of a case, by the rule of OD-SVC-003-04 ("independent of the job"):
 * not the person who asked for it, and not an owner or member of the household of its home. An absent
 * port, a rejection or an answer that is no list is neither yes nor no (ADR-0011 S6): the retryable
 * `AUTH_AUTHORIZER_UNAVAILABLE`, and nothing is written.
 */
export async function isIndependentOfCase(
  runtime: DiagnosisRuntime,
  diagnosticCase: DiagnosticCase,
  userId: string,
): Promise<boolean> {
  if (diagnosticCase.userId === userId) return false;
  let properties: unknown;
  try {
    properties = await runtime.propertyAccess?.propertyIdsOfUser(userId);
  } catch (cause) {
    throw new AppError(AUTH_AUTHORIZER_UNAVAILABLE, { cause });
  }
  if (!Array.isArray(properties)) throw new AppError(AUTH_AUTHORIZER_UNAVAILABLE);
  return !properties.includes(diagnosticCase.propertyId);
}

/** The acting reviewer of every command that starts or decides a review; refused as one who may not. */
export async function requireIndependentReviewer(
  runtime: DiagnosisRuntime,
  diagnosticCase: DiagnosticCase,
  userId: string,
): Promise<void> {
  if (!(await isIndependentOfCase(runtime, diagnosticCase, userId))) {
    throw new AppError(AUTH_FORBIDDEN);
  }
}
