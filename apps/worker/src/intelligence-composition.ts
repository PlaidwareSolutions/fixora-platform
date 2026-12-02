import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import {
  type CanonicalEventSource,
  DEFAULT_INTELLIGENCE_JOB_SETTINGS,
  type EvaluationConsentReader,
  type IntelligenceWorker,
  EVENT_COUNT_MINIMUM_GROUP_SIZE,
  MINIMUM_GROUP_SIZE,
  createIntelligenceWorker,
  validateIntelligenceJobSettings,
} from '@fixora/domain-intelligence/application';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import {
  type Outbox,
  readNewestRecordedEventOfTypes,
  readRecordedEventsOfTypes,
} from '@fixora/platform-outbox';

/**
 * The Intelligence side of `fixora-worker` (FIX-INT-004 plan D-6, D-8, D-15): the twenty consumers
 * and the two jobs over the worker's outbox.
 *
 * - **The consent reader** (OD-W9-14 A) is Customer & Identity's `getEffectiveConsent` (its public
 *   facade) on the DECISION pool (ADR-0011 P1), read live before every evaluation write, never
 *   cached. Only an account-scope `GRANTED` of `ai_training_evaluation` is `GRANTED`; `WITHDRAWN`
 *   and `NOT_GRANTED` are `NOT_GRANTED`; an answer that does not name the consent type exactly
 *   once, or any other status, throws, and Intelligence reads a throw as unverified (nothing is
 *   written, the delivery is retried).
 * - **The canonical event source** of the rebuild is the platform's replay read of recorded outbox
 *   rows, in the job's own transaction, so the head a completion is judged against is the one that
 *   transaction saw (invariant 6). It holds what the outbox still keeps (30 days after delivery,
 *   FD-14 statement 8; lead item G-INT-004-1).
 *
 * The job settings are engineering constants of this deployable (no worker variable), never a
 * founder, legal or commercial value. `MINIMUM_GROUP_SIZE` and `EVENT_COUNT_MINIMUM_GROUP_SIZE` are
 * the owner's 10 (OD-W9-15, G-INT-002-1); the worker serves no read, and they are passed so that this
 * composition reads as the API's does (an absent event-count minimum would withhold, fail closed).
 */
export const INTELLIGENCE_JOB_SETTINGS = validateIntelligenceJobSettings(
  DEFAULT_INTELLIGENCE_JOB_SETTINGS,
);

/** Customer & Identity's consent type of AI training and evaluation use (FD-14 statement 1). */
export const AI_TRAINING_EVALUATION_CONSENT = 'ai_training_evaluation';

export function createEvaluationConsentReader(identity: {
  getEffectiveConsent(userId: string): Promise<{
    readonly consents: readonly { readonly consentType: string; readonly status: string }[];
  }>;
}): EvaluationConsentReader {
  return async (subjectUserId) => {
    const view = await identity.getEffectiveConsent(subjectUserId);
    const found = view.consents.filter((c) => c.consentType === AI_TRAINING_EVALUATION_CONSENT);
    const status = found.length === 1 ? found[0]?.status : undefined;
    if (status === 'GRANTED') return 'GRANTED';
    if (status === 'WITHDRAWN' || status === 'NOT_GRANTED') return 'NOT_GRANTED';
    // never a value in the message: the consent of a person is not logged
    throw new Error('the evaluation consent read did not answer with a known status');
  };
}

const source: CanonicalEventSource = {
  readAfter: (tx, input) =>
    readRecordedEventsOfTypes(tx, {
      eventTypes: input.eventTypes,
      limit: input.limit,
      ...(input.after === null
        ? {}
        : { after: { occurredAt: input.after.occurredAt, eventId: input.after.sourceEventId } }),
    }),
  readNewest: async (tx, input) => {
    const newest = await readNewestRecordedEventOfTypes(tx, { eventTypes: input.eventTypes });
    return newest === undefined
      ? null
      : { sourceEventId: newest.eventId, occurredAt: newest.occurredAt };
  },
};
export const outboxEventSource: CanonicalEventSource = Object.freeze(source);

export function composeIntelligenceWorker(options: {
  readonly database: Database;
  readonly decisionDatabase: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly outbox: Outbox;
}): IntelligenceWorker {
  const identity = createCustomerIdentityFacade({ database: options.decisionDatabase });
  return createIntelligenceWorker({
    database: options.database,
    logger: options.logger,
    telemetry: options.telemetry,
    minimumGroupSize: MINIMUM_GROUP_SIZE,
    eventCountMinimumGroupSize: EVENT_COUNT_MINIMUM_GROUP_SIZE,
    outbox: options.outbox,
    evaluationConsent: createEvaluationConsentReader(identity),
    eventSource: outboxEventSource,
    jobs: INTELLIGENCE_JOB_SETTINGS,
  });
}
