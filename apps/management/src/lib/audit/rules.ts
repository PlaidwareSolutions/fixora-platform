import type { AuditEventListResponse } from '@fixora/api-client';

/**
 * The presentation rules of the audit history (FIX-MGMT-013 D-2, D-3, D-6). None of them decides:
 * the list read and the reveal authorise themselves and the server's refusal is shown. They hold the
 * filter to what the read accepts, so a person learns of a mistake before anything is sent, and they
 * say where a changed record is managed. Every entry is the server's (AC-2): nothing is computed
 * from a row but a link and the words for what the row recorded.
 */

export type AuditEvent = AuditEventListResponse['audit_events'][number];

/** The page key (FIX-PLAT-009, `platform_admin` only) is in `../access`; this is the reveal's. */
export const AUDIT_EVENT_REVEAL_PERMISSION = 'audit-event.reveal';

/**
 * The areas of administrative change the requirement names (markets, trades, policy versions, roles
 * and accounts), by the resource type their owners write (D-2). The list is a filter vocabulary, not
 * a rule: an entry of any other type is still listed under "Every area".
 */
export const AUDIT_AREAS = Object.freeze([
  { code: '', label: 'Every area' },
  { code: 'user', label: 'Accounts' },
  { code: 'role_assignment', label: 'Role assignments' },
  { code: 'role_change_request', label: 'Staff role changes' },
  { code: 'market', label: 'Markets' },
  { code: 'trade', label: 'Trades' },
  { code: 'skill', label: 'Skills' },
  { code: 'policy_version', label: 'Policy versions' },
  { code: 'audit_event', label: 'Audit reveals' },
] as const);

export type AuditArea = (typeof AUDIT_AREAS)[number]['code'];

/** What the list read is asked for: the area, the actor and the window (instants, ISO 8601). */
export interface AuditFilter {
  readonly area: AuditArea;
  readonly actorId: string;
  readonly from: string;
  readonly before: string;
}

export const NO_FILTER: AuditFilter = Object.freeze({
  area: '',
  actorId: '',
  from: '',
  before: '',
});

/** Nothing is filtered: a cleared form sends the same four empty fields as `NO_FILTER`. */
export const isUnfiltered = (filter: AuditFilter): boolean =>
  filter.area === '' && filter.actorId === '' && filter.from === '' && filter.before === '';

/** The filter as typed: the window in the browser's local time (`datetime-local`). */
export interface AuditFilterDraft {
  readonly area: AuditArea;
  readonly actorId: string;
  readonly fromLocal: string;
  readonly beforeLocal: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/;

export const isUuid = (value: string): boolean => UUID.test(value);

/** A `datetime-local` value as an instant, or undefined when it names no real moment. */
export function instantOf(local: string): string | undefined {
  if (!LOCAL.test(local)) return undefined;
  const date = new Date(local);
  if (!Number.isFinite(date.getTime())) return undefined;
  // a date that rolls over (30 February, 24:00) is refused, not moved to another day
  const [year, month, day, hour, minute] = local.split(/[-T:]/).map(Number);
  if (
    date.getFullYear() !== year ||
    date.getMonth() + 1 !== month ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return undefined;
  }
  return date.toISOString();
}

export type AuditFilterField = 'actorId' | 'fromLocal' | 'beforeLocal';

/** The problems of a typed filter, by field, in plain words; none when it can be sent. */
export function filterProblems(draft: AuditFilterDraft): Partial<Record<AuditFilterField, string>> {
  const problems: Partial<Record<AuditFilterField, string>> = {};
  const actor = draft.actorId.trim();
  if (actor !== '' && !isUuid(actor)) {
    problems.actorId = 'An account identifier has the form 8-4-4-4-12 hexadecimal characters.';
  }
  const from = draft.fromLocal === '' ? '' : instantOf(draft.fromLocal);
  const before = draft.beforeLocal === '' ? '' : instantOf(draft.beforeLocal);
  if (from === undefined) problems.fromLocal = 'Give a real date and time.';
  if (before === undefined) problems.beforeLocal = 'Give a real date and time.';
  if (
    from !== undefined &&
    before !== undefined &&
    from !== '' &&
    before !== '' &&
    !(new Date(from) < new Date(before))
  ) {
    problems.beforeLocal = 'The end must be later than the start.';
  }
  return problems;
}

/** The filter to send, or undefined while the draft has a problem. */
export function filterOf(draft: AuditFilterDraft): AuditFilter | undefined {
  if (Object.keys(filterProblems(draft)).length > 0) return undefined;
  return Object.freeze({
    area: draft.area,
    actorId: draft.actorId.trim().toLowerCase(),
    from: draft.fromLocal === '' ? '' : (instantOf(draft.fromLocal) ?? ''),
    before: draft.beforeLocal === '' ? '' : (instantOf(draft.beforeLocal) ?? ''),
  });
}

/**
 * Where the changed record is managed (D-3): an account on its own page; a market, a trade or skill
 * and a policy version on their area's page (those pages are addressed by list, not by this id).
 * Anything else has no page here: its identifier is shown without a link.
 */
export function recordLink(type: string | null, id: string | null): string | undefined {
  switch (type) {
    case 'user':
      return id === null ? undefined : `/manage/access/${id}`;
    case 'market':
      return '/manage/markets';
    case 'trade':
    case 'skill':
      return '/manage/trades';
    case 'policy_version':
      return '/manage/policies';
    default:
      return undefined;
  }
}

/** The account page of a person who acted, when the actor is a user with a shown identifier. */
export function actorLink(type: string | null, id: string | null): string | undefined {
  return type === 'user' && id !== null ? `/manage/access/${id}` : undefined;
}

/** The fields of a row the reveal can show, in plain words (D-4). */
export function recordedParts(event: AuditEvent): readonly string[] {
  const parts: string[] = [];
  if (event.reason_recorded) parts.push('a reason');
  if (event.before_recorded) parts.push('the state before');
  if (event.after_recorded) parts.push('the state after');
  return parts;
}

export const AREA_LABEL: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(AUDIT_AREAS.filter((area) => area.code !== '').map((a) => [a.code, a.label])),
);

/** A short form of an identifier for a table cell; the full one is the cell's title. */
export const shortId = (id: string): string => id.slice(0, 8);
