import { AppError, isAppError } from '@fixora/platform-errors';
import type { Logger } from '@fixora/platform-observability';

import type { Notification } from '../../domain/aggregates/model.js';
import { ENGAGEMENT_PORT_UNAVAILABLE } from '../../domain/errors/engagement-application-errors.js';
import type {
  ConsentBasis,
  ConsentFact,
  PreferenceFact,
} from '../../domain/state-machines/delivery-rules.js';
import { engagementLogContext } from '../../domain/value-objects/log-context.js';
import type { ContactFactsPort } from '../ports/contact-facts.js';

/**
 * The fact builder (FIX-ENG-002 plan D-5; the FIX-ENG-003 m3 hand-off; invariants 1 and 2). It reads
 * the recipient's current consent and preference for the notice's channel and topic through the
 * Customer & Identity port ONLY, at decision time, and never the Engagement projection: `sources.test`
 * holds that this module imports nothing but the port, the domain's own types and errors. Every
 * failure is the port being unavailable (ADR-0011 S6), never a pass; an answer this module does not
 * know is unknown (`null`), which the recheck refuses.
 */

export interface ContactFacts {
  readonly consent: ConsentFact;
  readonly preference: PreferenceFact;
}

/**
 * Customer & Identity's consent answer (review m1): `GRANTED` is a recorded consent; `NOT_REQUIRED`
 * is the in-app basis of OD-ENG-002-01 (no consent record is required or claimed); `NOT_GRANTED`
 * refuses; anything else is unknown, which refuses.
 */
const CONSENT: Readonly<
  Record<string, { readonly granted: boolean; readonly basis: ConsentBasis | null }>
> = Object.freeze({
  GRANTED: Object.freeze({ granted: true, basis: 'RECORDED_CONSENT' as const }),
  NOT_REQUIRED: Object.freeze({ granted: true, basis: 'NOT_REQUIRED' as const }),
  NOT_GRANTED: Object.freeze({ granted: false, basis: null }),
});
const PREFERENCE: Readonly<Record<string, boolean>> = Object.freeze({
  ENABLED: true,
  DISABLED: false,
});

/** The entry of a known answer; anything else (`UNDECIDED`, `NOT_SET`, garbage) is unknown. */
function known<T>(table: Readonly<Record<string, T>>, value: unknown): T | null {
  return typeof value === 'string' && Object.hasOwn(table, value) ? (table[value] ?? null) : null;
}

/** Where a port failure is logged (review m9): closed context only, never a person or wording. */
export interface FactsLog {
  readonly logger: Pick<Logger, 'warn'>;
  readonly operation: string;
}

export async function readContactFacts(
  port: ContactFactsPort | undefined,
  notification: Notification,
  topic: string,
  log?: FactsLog,
): Promise<ContactFacts> {
  if (port === undefined) throw new AppError(ENGAGEMENT_PORT_UNAVAILABLE);
  let answer: unknown;
  try {
    answer = await port.contactFacts({
      userId: notification.recipientUserId,
      channel: notification.channel,
      topic,
    });
  } catch (error) {
    // a failed read and the decision pool's bounded acquire wait both land here: nothing is sent;
    // one line with closed context, the cause kept on the thrown error for server-side diagnosis
    try {
      log?.logger.warn('engagement contact facts unavailable', {
        operation: log.operation,
        error_class: isAppError(error)
          ? error.code
          : error instanceof Error
            ? error.name
            : 'unknown',
        ...engagementLogContext('Notification', notification.id),
      });
    } catch {
      // logging never changes the answer
    }
    throw new AppError(ENGAGEMENT_PORT_UNAVAILABLE, { cause: error });
  }
  const record =
    typeof answer === 'object' && answer !== null ? (answer as Record<string, unknown>) : {};
  return Object.freeze({
    consent: Object.freeze({
      source: 'CUSTOMER_IDENTITY' as const,
      userId: notification.recipientUserId,
      channel: notification.channel,
      granted: known(CONSENT, record.consent)?.granted ?? null,
      basis: known(CONSENT, record.consent)?.basis ?? null,
    }),
    preference: Object.freeze({
      source: 'CUSTOMER_IDENTITY' as const,
      userId: notification.recipientUserId,
      channel: notification.channel,
      topic,
      enabled: known(PREFERENCE, record.preference),
    }),
  });
}

/**
 * FIX-ENG-004 D-6: whether the person can read in-app notices now (an `ACTIVE` account holding the
 * reader permission: Customer & Identity answers a granted basis for `in_app` and the topic,
 * OD-ENG-002-01). Read before a consumer creates a notice, so no notice is created for someone who
 * can never list it. The preference is NOT read here: it is the send's recheck. Every failure is the
 * port being unavailable (the delivery retries), never a pass.
 */
export async function canReadInApp(
  port: ContactFactsPort | undefined,
  userId: string,
  topic: string,
  log?: FactsLog,
): Promise<boolean> {
  if (port === undefined) throw new AppError(ENGAGEMENT_PORT_UNAVAILABLE);
  let answer: unknown;
  try {
    answer = await port.contactFacts({ userId, channel: 'IN_APP', topic });
  } catch (error) {
    try {
      log?.logger.warn('engagement contact facts unavailable', {
        operation: log.operation,
        error_class: isAppError(error)
          ? error.code
          : error instanceof Error
            ? error.name
            : 'unknown',
      });
    } catch {
      // logging never changes the answer
    }
    throw new AppError(ENGAGEMENT_PORT_UNAVAILABLE, { cause: error });
  }
  const record =
    typeof answer === 'object' && answer !== null ? (answer as Record<string, unknown>) : {};
  return known(CONSENT, record.consent)?.granted === true;
}
