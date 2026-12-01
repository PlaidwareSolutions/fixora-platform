import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { OPERATIONS_SEARCH_KEY_REFUSED } from '../../domain/errors/operations-application-errors.js';
import { isRecord } from '../../domain/value-objects/checks.js';
import { type OperationsRuntime, type UserActor, requestInvalid } from '../commands/runtime.js';

/**
 * `SearchOperationalEntities` (FIX-OPSW-003 plan D-2 to D-6; OD-W8-06 A, OD-W8-19 A). The server
 * decides the key: a uuid is an identifier, an exact `local@domain` address is an email, and any
 * other text is refused. The lookups are a `SearchService` port the composition builds per request
 * from each domain's own staff read, so a kind is answered only to a caller who holds that kind's read
 * key. Search is derived and never authoritative (Constitution section 25): it answers identifiers
 * and status only. One audit row per accepted search, never the text.
 */

/** The kinds a search can answer (D-4); a service request and a property wait for G-OPSW-003-2. */
export const SEARCH_HIT_KINDS = Object.freeze([
  'OPS_CASE',
  'CUSTOMER',
  'WORK_ORDER',
  'PAYMENT',
] as const);
export type SearchHitKind = (typeof SEARCH_HIT_KINDS)[number];

/** One record a domain answered: its kind, identifier and status, nothing else (D-5). */
export interface SearchHit {
  readonly kind: SearchHitKind;
  readonly id: string;
  readonly status: string;
  /** A work order's service request, to open the dispatch workbench; null for every other kind. */
  readonly serviceRequestId: string | null;
}

/** The port (OD-W8-19 A): each domain answers its own lookup through its facade. */
export interface SearchService {
  /** The records of every kind the caller may read whose identifier this is. */
  readonly byIdentifier: (id: string) => Promise<readonly SearchHit[]>;
  /** The customers with this exact email; null when the caller may not search by email. */
  readonly byEmail: (email: string) => Promise<readonly SearchHit[] | null>;
}

export type SearchKey =
  | { readonly kind: 'identifier'; readonly value: string }
  | { readonly kind: 'email'; readonly value: string };

/** The longest text taken (an email's limit); longer text is refused as a malformed request. */
export const SEARCH_TEXT_MAX = 254;

const UUID_ANY_CASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
/** Review S-1: Identity refuses control characters in an address; so does the search, first. */
const CONTROL = /\p{Cc}/u;

function refused(key: 'unsupported' | 'email_not_permitted'): AppError {
  return new AppError(OPERATIONS_SEARCH_KEY_REFUSED, { details: { key } });
}

/** The body `{ query }`: one string of 1 to 254 characters once trimmed. */
export function readSearchText(body: unknown): string {
  if (!isRecord(body) || Object.keys(body).some((field) => field !== 'query')) {
    throw requestInvalid(['body']);
  }
  const raw = body.query;
  if (typeof raw !== 'string') throw requestInvalid(['query']);
  const text = raw.trim();
  if (text.length === 0 || text.length > SEARCH_TEXT_MAX) throw requestInvalid(['query']);
  return text;
}

/** D-2: the key the text is, or `OPERATIONS_SEARCH_KEY_REFUSED` (`unsupported`). */
export function classifySearchKey(text: string): SearchKey {
  if (UUID_ANY_CASE.test(text))
    return Object.freeze({ kind: 'identifier', value: text.toLowerCase() });
  if (EMAIL.test(text) && !CONTROL.test(text)) return Object.freeze({ kind: 'email', value: text });
  throw refused('unsupported');
}

export interface SearchHitView {
  readonly kind: SearchHitKind;
  readonly id: string;
  readonly status: string;
  readonly service_request_id: string | null;
}

export interface OperationalSearchResult {
  readonly key: SearchKey['kind'];
  readonly results: readonly SearchHitView[];
}

/** The lookups, outside any Operations transaction (each domain opens its own). */
export async function lookUp(
  service: SearchService,
  key: SearchKey,
): Promise<readonly SearchHit[]> {
  if (key.kind === 'identifier') return service.byIdentifier(key.value);
  const hits = await service.byEmail(key.value);
  if (hits === null) throw refused('email_not_permitted');
  return hits;
}

/** D-6: the audit row of an accepted search (the key kind and the hits per kind; never the text). */
export async function recordSearch(
  runtime: OperationsRuntime,
  tx: Transaction,
  viewer: UserActor,
  key: SearchKey,
  hits: readonly SearchHit[],
): Promise<OperationalSearchResult> {
  const perKind: Record<string, number> = {};
  for (const kind of SEARCH_HIT_KINDS) perKind[`${kind.toLowerCase()}_count`] = 0;
  for (const hit of hits) {
    const field = `${hit.kind.toLowerCase()}_count`;
    perKind[field] = (perKind[field] ?? 0) + 1;
  }
  await runtime.audit(tx, {
    actor: { type: 'user', id: viewer.userId },
    action: 'operations.search.performed',
    after: { key_kind: key.kind, result_count: hits.length, ...perKind },
  });
  return Object.freeze({
    key: key.kind,
    results: Object.freeze(
      hits.map((hit) =>
        Object.freeze({
          kind: hit.kind,
          id: hit.id,
          status: hit.status,
          service_request_id: hit.serviceRequestId,
        }),
      ),
    ),
  });
}
