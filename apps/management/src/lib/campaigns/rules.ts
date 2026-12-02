import type {
  GrowthAudience,
  GrowthCampaignResponse,
  GrowthSegmentResponse,
} from '@fixora/api-client';

/**
 * The rules of the campaign screens (FIX-MGMT-010 plan D-4 to D-9), as pure functions. Everything
 * here is presentation: the server (FIX-GROW-002, FIX-GROW-003) decides every command again. One
 * campaign type exists (OD-W9-04 (i)); a segment names one attribute of the closed allowlist
 * (OD-W9-07), two of which stay refused until counsel answers (OD-W9-22); a second staff member
 * approves every send (OD-W9-06).
 */

export const CAMPAIGN_DRAFT_PERMISSION = 'campaign.draft';
export const CAMPAIGN_APPROVE_PERMISSION = 'campaign.approve';
export const CAMPAIGN_RUN_PERMISSION = 'campaign.run';

/** The one decided campaign type: shown, never chosen (D-4). */
export const CAMPAIGN_TYPE = 'SEASONAL_MAINTENANCE_REMINDER';
const TYPE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  [CAMPAIGN_TYPE]: 'Seasonal maintenance reminder',
});
/** A type in words; a type this screen does not know is shown as the server names it. */
export const typeWords = (type: string): string =>
  Object.hasOwn(TYPE_WORDS, type) ? (TYPE_WORDS[type] ?? type) : type;

export const CAMPAIGN_STATES = [
  'DRAFT',
  'VALIDATED',
  'SCHEDULED',
  'RUNNING',
  'PAUSED',
  'COMPLETED',
  'CANCELLED',
] as const;
export type CampaignState = (typeof CAMPAIGN_STATES)[number];
const STATE_WORDS: Readonly<Record<CampaignState, string>> = Object.freeze({
  DRAFT: 'Draft',
  VALIDATED: 'Validated, waiting for a second person to approve',
  SCHEDULED: 'Approved and scheduled',
  RUNNING: 'Running',
  PAUSED: 'Paused',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
});
export const stateWords = (state: string): string =>
  Object.hasOwn(STATE_WORDS, state) ? STATE_WORDS[state as CampaignState] : state;

export const RECIPIENT_STATES = [
  'CANDIDATE',
  'ELIGIBLE',
  'SEND_REQUESTED',
  'SENT',
  'CONVERTED',
  'SUPPRESSED',
  'INELIGIBLE',
  'FAILED',
] as const;
export const RECIPIENT_WORDS: Readonly<Record<(typeof RECIPIENT_STATES)[number], string>> =
  Object.freeze({
    CANDIDATE: 'Waiting to be checked',
    ELIGIBLE: 'Passed the checks',
    SEND_REQUESTED: 'Send requested',
    SENT: 'Sent',
    CONVERTED: 'Acted on it',
    SUPPRESSED: 'Held back (no consent, a preference or the frequency limit)',
    INELIGIBLE: 'Not eligible',
    FAILED: 'Failed',
  });

// audiences (D-5) ---------------------------------------------------------------------------------

/** The attributes a criterion may use today (OD-W9-07); the screen offers these and no other. */
export const OPEN_ATTRIBUTES = [
  'OPEN_SERVICE_REGION',
  'MARKETING_CONSENT',
  'COMMUNICATION_PREFERENCE',
] as const;
export type OpenAttribute = (typeof OPEN_ATTRIBUTES)[number];
/** On the founder's list but refused until counsel answers (OD-W9-22): named, never offered. */
export const GATED_ATTRIBUTES = ['EQUIPMENT_TYPE', 'PAST_SERVICE'] as const;

const ATTRIBUTE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  OPEN_SERVICE_REGION: 'Home in an open service region',
  MARKETING_CONSENT: 'Has given marketing consent',
  COMMUNICATION_PREFERENCE: 'Accepts this channel',
  EQUIPMENT_TYPE: 'Equipment type',
  PAST_SERVICE: 'Past service',
});
export const attributeWords = (attribute: string): string =>
  Object.hasOwn(ATTRIBUTE_WORDS, attribute) ? (ATTRIBUTE_WORDS[attribute] ?? attribute) : attribute;

/** Marketing consent carries no value: the person must hold the consent. */
export const takesValue = (attribute: string): boolean => attribute !== 'MARKETING_CONSENT';

export const VALUE_HINT: Readonly<Record<OpenAttribute, string>> = Object.freeze({
  OPEN_SERVICE_REGION: 'The service region’s identifier, from the Markets screen.',
  MARKETING_CONSENT: 'No value: the person must hold a current marketing consent.',
  COMMUNICATION_PREFERENCE: 'A channel code in capitals, for example IN_APP.',
});

/** One criterion in words. */
export function segmentText(
  segment: Pick<GrowthSegmentResponse, 'attribute' | 'attribute_value'>,
): string {
  const words = attributeWords(segment.attribute);
  return segment.attribute_value === null ? words : `${words}: ${segment.attribute_value}`;
}

export const MAX_NAME_LENGTH = 200;
export const MAX_REASON_LENGTH = 1000;
const CONTROL = /\p{Cc}/u;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function reasonProblem(reason: string): string | undefined {
  if (reason.trim() === '') return 'Give a reason.';
  if (reason.length > MAX_REASON_LENGTH) return `At most ${String(MAX_REASON_LENGTH)} characters.`;
  if (CONTROL.test(reason)) return 'One line, with no control characters.';
  return undefined;
}

export function nameProblem(name: string): string | undefined {
  if (name.trim() === '') return 'Give a name.';
  if (Array.from(name).length > MAX_NAME_LENGTH) {
    return `At most ${String(MAX_NAME_LENGTH)} characters.`;
  }
  if (CONTROL.test(name)) return 'One line, with no control characters.';
  return undefined;
}

/**
 * A criterion's value as the server checks it: a code in capitals or a lowercase identifier, never
 * free text, so no name, address or email can be stored as a criterion; none for marketing consent.
 */
export function valueProblem(attribute: string, value: string): string | undefined {
  if (!takesValue(attribute)) return value === '' ? undefined : 'This criterion takes no value.';
  if (CODE.test(value) || UUID.test(value)) return undefined;
  return 'A code in capitals (letters, digits and _) or a lowercase identifier. No free text.';
}

/** The audiences a criterion can still be added to: those no campaign version names. */
export const openAudiences = (audiences: readonly GrowthAudience[]): readonly GrowthAudience[] =>
  audiences.filter((audience) => !audience.in_use);

/** The audiences a version can name: validation needs at least one criterion. */
export const usableAudiences = (audiences: readonly GrowthAudience[]): readonly GrowthAudience[] =>
  audiences.filter((audience) => audience.segments.length > 0);

// one campaign (D-6 to D-9) -----------------------------------------------------------------------

type Campaign = Pick<
  GrowthCampaignResponse,
  'state' | 'versions' | 'created_by_user_id' | 'validated_by_user_id' | 'validated_version_id'
>;

/** The newest version: the one a draft is validated as. */
export function latestVersion(
  campaign: Pick<GrowthCampaignResponse, 'versions'>,
): GrowthCampaignResponse['versions'][number] | undefined {
  return campaign.versions.reduce<GrowthCampaignResponse['versions'][number] | undefined>(
    (latest, version) =>
      latest === undefined || version.version_number > latest.version_number ? version : latest,
    undefined,
  );
}

export interface CampaignActions {
  readonly addVersion: boolean;
  readonly validate: boolean;
  readonly approve: boolean;
  readonly start: boolean;
  readonly pause: boolean;
  readonly complete: boolean;
}

/**
 * The commands the server accepts from a state (the FIX-GROW-003 machine): a draft takes a version
 * and is validated; a validated campaign is approved and scheduled; a scheduled one starts; a
 * running one is paused or completed; a paused one is completed. Nothing leaves a completed or
 * cancelled campaign, and nothing here returns a validated campaign to draft (G-GROW-002-4).
 */
export function actionsFor(campaign: Pick<Campaign, 'state' | 'versions'>): CampaignActions {
  const { state } = campaign;
  return {
    addVersion: state === 'DRAFT',
    validate: state === 'DRAFT' && campaign.versions.length > 0,
    approve: state === 'VALIDATED',
    start: state === 'SCHEDULED',
    pause: state === 'RUNNING',
    complete: state === 'RUNNING' || state === 'PAUSED',
  };
}

/**
 * Whether the approval is offered to this person (OD-W9-06; D-8): never to the campaign's creator
 * or to the person who validated it, both of whom the server refuses. The server also refuses
 * whoever wrote the version, its audience or one of its criteria, whom the campaign's record does
 * not name (`GROWTH_APPROVER_IS_DRAFTER`). Presentation only.
 */
export function mayApprove(
  campaign: Pick<Campaign, 'created_by_user_id' | 'validated_by_user_id'>,
  me: string | undefined,
): boolean {
  if (me === undefined) return false;
  return me !== campaign.created_by_user_id && me !== campaign.validated_by_user_id;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The instant of a run from a UTC date and time, as the server takes it (RFC 3339); undefined
 * when either is not a real date or time.
 */
export function instantOf(date: string, time: string): string | undefined {
  if (!DATE.test(date) || !TIME.test(time)) return undefined;
  const instant = new Date(`${date}T${time}:00.000Z`);
  if (Number.isNaN(instant.getTime())) return undefined;
  // a day that does not exist (30 February) rolls over: refuse it
  return instant.toISOString().startsWith(date) ? instant.toISOString() : undefined;
}

/** Why a run cannot be scheduled for this date and time: the server refuses a past instant. */
export function scheduleProblem(date: string, time: string, now: Date): string | undefined {
  const instant = instantOf(date, time);
  if (instant === undefined) return 'Give a date and a time, both in UTC.';
  if (new Date(instant).getTime() <= now.getTime()) return 'The run must be in the future.';
  return undefined;
}

/** A short form of an identifier for display; the full one stays in its title. */
export const shortId = (id: string): string => id.slice(0, 8);
