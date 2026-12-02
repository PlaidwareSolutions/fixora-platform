import type {
  CampaignRecipient,
  CampaignVersionContents,
  Segment,
} from '../../domain/aggregates/model.js';
import {
  AUTHORITATIVE_READ,
  type AudienceRead,
  type ContactRead,
  type FrequencyDecision,
} from '../../domain/state-machines/recipient-facts.js';
import type { GrowthPorts } from '../ports/ports.js';
import { FREQUENCY_POLICY_NAME } from '../ports/ports.js';
import type { GrowthActor } from './runtime.js';
import { actorRef } from './runtime.js';

/**
 * The facts a recipient decision reads, through the ports only (FIX-GROW-002 plan D-10 to D-12;
 * FIX-GROW-003 review m-1). THIS module is the only production source that builds a read with
 * `origin: 'OWNING_DOMAIN_READ'` (held by `application.test.ts`): it does so only from an answer a
 * port returned in this call. Every failure, every unknown shape and every attribute it cannot
 * check yields `undefined` (or an unknown marker), which the FIX-GROW-003 classifiers read as
 * unknown, so the recipient is SUPPRESSED (specification section 17; ADR-0011 S6). Nothing is
 * cached; each call reads current data.
 */

/** A frequency decision that could not be read: the classifier reads it as unknown. */
const UNKNOWN_DECISION = Object.freeze({ unknown: true });

/** Never let a port rejection escape: an unknown fact is a decision input, not an error. */
async function settle<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}

/**
 * Whether a port's answer is an object at all (FIX-GROW-005 review M-1): an adapter answering
 * `null`, a string or a number is unknown, like a rejection, and suppresses this recipient; it is
 * never a contract fault, which would pause the whole campaign.
 */
function isAnswer<T extends object>(value: T | null | undefined): value is T {
  return typeof value === 'object' && value !== null;
}

type Match = 'MATCH' | 'NO_MATCH' | 'UNKNOWN';

/**
 * Whether the recipient matches the version's audience (D-11). A region segment is matched through
 * Home Intelligence: the property is in that service region, the region is open and the property
 * is not archived; no property, an unknown property or a failed read is unknown. The marketing
 * consent and communication preference segments are matched by the contact read itself (consent
 * GRANTED and preference ENABLED are required of every recipient anyway). A gated attribute
 * (OD-W9-22) or any other is unknown. A version holding eligibility rules is unknown: no rule
 * vocabulary is decided (FIX-GROW-001 D-9). Any definite non-match is `NO_MATCH`; otherwise any
 * unknown leaves the read unknown.
 */
export async function readAudience(
  ports: GrowthPorts,
  recipient: CampaignRecipient,
  contents: CampaignVersionContents,
  segments: readonly Segment[],
  clock: () => Date,
): Promise<AudienceRead | undefined> {
  if (segments.length === 0 || contents.eligibilityRules.length > 0) return undefined;
  const results: Match[] = [];
  for (const segment of segments) {
    switch (segment.attribute) {
      case 'OPEN_SERVICE_REGION': {
        if (recipient.propertyId === null) {
          results.push('UNKNOWN');
          break;
        }
        const propertyId = recipient.propertyId;
        const facts = await settle(() => ports.region.readPropertyRegion(propertyId));
        if (
          !isAnswer(facts) ||
          typeof facts.archived !== 'boolean' ||
          typeof facts.regionOpen !== 'boolean'
        ) {
          results.push('UNKNOWN');
        } else {
          results.push(
            !facts.archived && facts.regionOpen && facts.serviceRegionId === segment.attributeValue
              ? 'MATCH'
              : 'NO_MATCH',
          );
        }
        break;
      }
      case 'MARKETING_CONSENT':
      case 'COMMUNICATION_PREFERENCE':
        results.push('MATCH');
        break;
      default:
        results.push('UNKNOWN');
    }
  }
  if (results.includes('NO_MATCH')) {
    return Object.freeze({ origin: AUTHORITATIVE_READ, readAt: clock(), matchesAudience: false });
  }
  if (results.includes('UNKNOWN')) return undefined;
  return Object.freeze({ origin: AUTHORITATIVE_READ, readAt: clock(), matchesAudience: true });
}

/** The Customer & Identity channel key of a communication preference segment value (`IN_APP`). */
const channelKey = (value: string | null): string | null =>
  value === null ? null : value.toLowerCase();

/**
 * The live consent, preference and suppression read (invariant 2; FD-14 statement 1; D-11). The
 * channels are the audience's communication preference segments: with none, no preference can be
 * read and the read is unknown (lead item G-GROW-002-1, until a campaign names its channel,
 * G-GROW-001-2). The consent must be the same on every channel read and every preference ENABLED;
 * `NOT_SET` is off (OD-W7-12 placeholder). Suppression is the version's suppression rules: none can
 * be written (no rule vocabulary), and a version holding one is unknown. `readAt` is taken after
 * the last answer.
 */
export async function readContact(
  ports: GrowthPorts,
  recipient: CampaignRecipient,
  contents: CampaignVersionContents,
  segments: readonly Segment[],
  clock: () => Date,
): Promise<ContactRead | undefined> {
  if (contents.suppressionRules.length > 0) return undefined;
  const channels = [
    ...new Set(
      segments
        .filter((s) => s.attribute === 'COMMUNICATION_PREFERENCE')
        .map((s) => channelKey(s.attributeValue)),
    ),
  ];
  if (channels.length === 0 || channels.includes(null)) return undefined;
  const consents = new Set<string>();
  let allowed = true;
  for (const channel of channels as string[]) {
    const facts = await settle(() =>
      ports.contact.readMarketingContact(recipient.recipientUserId, channel),
    );
    // The port is typed, but an adapter's answer is checked: any other shape is unknown, `null`
    // and a non-object included (FIX-GROW-005 review M-1: never a fault that pauses the campaign).
    if (!isAnswer(facts)) return undefined;
    const consent: unknown = facts.consent;
    const preference: unknown = facts.preference;
    if (consent !== 'GRANTED' && consent !== 'NOT_GRANTED') return undefined;
    if (preference !== 'ENABLED' && preference !== 'DISABLED' && preference !== 'NOT_SET') {
      return undefined;
    }
    consents.add(consent);
    if (preference !== 'ENABLED') allowed = false;
  }
  if (consents.size !== 1) return undefined;
  return Object.freeze({
    origin: AUTHORITATIVE_READ,
    readAt: clock(),
    marketingConsent: consents.has('GRANTED') ? 'GRANTED' : 'NOT_GRANTED',
    preference: allowed ? 'ALLOWED' : 'OPTED_OUT',
    suppressed: false,
  });
}

/** What the frequency evaluation answered, for the decision and the audit row (section 14). */
export interface FrequencyRead {
  /** The FIX-GROW-003 input: `undefined` (undecided), a decision, or an unknown marker. */
  readonly decision: FrequencyDecision | undefined | typeof UNKNOWN_DECISION;
  readonly record: {
    readonly policy_name: string;
    readonly policy_version: number | null;
    readonly decision: 'UNDECIDED' | 'PERMIT' | 'DENY' | 'UNKNOWN';
    readonly decision_id: string | null;
    readonly evaluated_at: string;
  };
}

/**
 * OD-W9-05: the promotional frequency policy through Trust & Risk (D-12). No active version or no
 * declared definition is `UNDECIDED` (the placeholder: suppressed, "frequency policy undecided"); a
 * failure or an unknown answer is `UNKNOWN` (suppressed too).
 */
export async function readFrequency(
  ports: GrowthPorts,
  recipient: CampaignRecipient,
  actor: GrowthActor,
  operationId: string,
  clock: () => Date,
): Promise<FrequencyRead> {
  const answer = await settle(() =>
    ports.frequency.evaluateFrequency({
      subject: { type: 'campaign_recipient', id: recipient.id },
      operationId,
      actor: actorRef(actor),
    }),
  );
  const evaluatedAt = clock().toISOString();
  if (answer?.kind === 'UNDECIDED') {
    return {
      decision: undefined,
      record: {
        policy_name: FREQUENCY_POLICY_NAME,
        policy_version: null,
        decision: 'UNDECIDED',
        decision_id: null,
        evaluated_at: evaluatedAt,
      },
    };
  }
  // The port is typed, but an adapter's answer is checked: any other decision is unknown.
  const decided: unknown = answer?.kind === 'DECIDED' ? answer.decision : undefined;
  if (
    answer?.kind === 'DECIDED' &&
    (decided === 'PERMIT' || decided === 'DENY') &&
    typeof answer.policyName === 'string' &&
    Number.isSafeInteger(answer.policyVersion) &&
    answer.policyVersion >= 1
  ) {
    return {
      decision: Object.freeze({
        policyName: answer.policyName,
        policyVersion: answer.policyVersion,
        decision: answer.decision,
      }),
      record: {
        policy_name: answer.policyName,
        policy_version: answer.policyVersion,
        decision: answer.decision,
        decision_id: answer.decisionId,
        evaluated_at: evaluatedAt,
      },
    };
  }
  return {
    decision: UNKNOWN_DECISION,
    record: {
      policy_name: FREQUENCY_POLICY_NAME,
      policy_version: null,
      decision: 'UNKNOWN',
      decision_id: null,
      evaluated_at: evaluatedAt,
    },
  };
}
