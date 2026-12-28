import { type PropertyResponse, isUuid } from '@fixora/api-client';

import type { HistoryEntry } from '../history/read';
import {
  correctedCount,
  correctedSentence,
  currentOf,
  provenanceLabel,
  statesEmpty,
  tradeLabel,
} from '../history/read';
import { HISTORY_WORDS } from '../history/words';
import { formatInstant } from '../property-dashboard/time';
import { addressLine, geographyRows } from '../property-dashboard/views';
import { KEPT_CACHE, KEPT_PATH, KEPT_VERSION } from '../pwa/sw-script';
import { HOMEOWNER_SESSION_MINUTES } from '../sign-in-provider';

/**
 * The reads kept on the device for offline viewing (FIX-HO-019 plan D-2 to D-9; OD-W7-20 option A).
 *
 * - **Only two kinds, closed:** the property summary and the service history text, as display text
 *   built by the screens' own words and formatters. No id but the property's, no link, no price,
 *   no media link; nothing of the inbox, scope, sign-off, payment, eligibility or policy (D-2).
 * - **Where:** one Cache Storage cache, `fixora-homeowner-kept-v1`, under same-origin synthetic keys
 *   `/__kept/v1/<kind>/<propertyId>`. Written only here, from a fresh server answer, while the
 *   session the screen was mounted for is current (D-5). The worker reads the same records to build
 *   its offline fallback (`sw-script.ts`, D-7) and never writes one.
 * - **How long:** until sign-out, a person change, the session's end, a 403 or 404 on that home, the
 *   home leaving the person's list, a new build's activation, the ops switch-off, or `keepUntil` (the confirmed time
 *   plus 7 days, never longer than a session can last), whichever comes first (D-4).
 *   `KEEP_AT_MOST_MS` is OD-HO-019-01 option B, adopted provisionally on 2026-12-01 under the
 *   owner's standing instruction (FD-14 F-4 stays the founder's to confirm).
 * - **Never authority:** a kept record is shown only as "last confirmed", replaced by the server's
 *   answer, and never used to decide anything.
 */

export { KEPT_CACHE, KEPT_PATH, KEPT_VERSION };
export const KEPT_KINDS = Object.freeze(['property', 'history'] as const);
export type KeptKind = (typeof KEPT_KINDS)[number];

/** OD-HO-019-01 option B (provisional, 2026-12-01): 7 days from the time Fixora last confirmed the read. */
export const KEPT_WINDOW_MS = 7 * 24 * 60 * 60_000;

/**
 * The longest a kept read may stay on the device: OD-HO-019-01's window, adopted provisionally on
 * 2026-12-01 under the owner's standing instruction to take engineering's recommended option, and
 * never longer than the founder's homeowner session length (OD-HO-001-04 item 7), so the copy never
 * outlives the session that fetched it. FD-14 F-4 stays the founder's to confirm (plan hand-off H-1).
 */
export const KEEP_AT_MOST_MS = Math.min(KEPT_WINDOW_MS, HOMEOWNER_SESSION_MINUTES * 60_000);

/** An engineering bound against filling the device: a larger record is not kept (D-5). */
export const MAX_RECORD_BYTES = 256 * 1024;
const MAX_BLOCKS = 1000;
const MAX_ITEMS = 400;
/** Bounds the strings of a record; the longest server text is 4000 code points (8000 UTF-16 units). */
const MAX_TEXT = 8200;

export interface KeptItem {
  readonly label: string;
  readonly text: string;
}

export interface KeptBlock {
  readonly heading: string | null;
  readonly items: readonly KeptItem[];
}

export interface KeptPage {
  readonly kind: KeptKind;
  readonly propertyId: string;
  /** The home's name for the list of kept homes (its address line); null when this read has none. */
  readonly name: string | null;
  readonly heading: string;
  /** ISO-8601: when the server's answer arrived. */
  readonly confirmedAt: string;
  /** The same instant as text, in the home's time zone, as the screens show instants. */
  readonly confirmedText: string;
  /** ISO-8601: never shown after this instant (D-4). */
  readonly keepUntil: string;
  readonly blocks: readonly KeptBlock[];
}

/** Why a stored record was not shown: closed codes for `kept_read_rejected`. */
export type KeptRejection = 'unknown_version' | 'malformed' | 'another_person';

export type ParsedKept =
  | { readonly ok: true; readonly page: KeptPage }
  | { readonly ok: false; readonly reason: KeptRejection | 'expired' };

/** An owner tag: the SHA-256 of the provider's subject, hex (the subject itself is never stored). */
const OWNER = /^[0-9a-f]{64}$/;

/**
 * The tag of the person signed in now (review M-1): every kept record carries it, and a record of
 * another tag is never shown. Undefined when the subject is unknown: nothing is then kept or shown.
 */
export async function ownerTag(subject: string | undefined): Promise<string | undefined> {
  if (subject === undefined || subject === '') return undefined;
  try {
    const digest = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`fixora-kept:${subject}`),
    );
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}

export function keptPath(kind: KeptKind, propertyId: string): string {
  return `${KEPT_PATH}${kind}/${propertyId}`;
}

const isKind = (value: unknown): value is KeptKind =>
  typeof value === 'string' && (KEPT_KINDS as readonly string[]).includes(value);
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_TEXT;
const instant = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseBlocks(value: unknown): readonly KeptBlock[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_BLOCKS) return undefined;
  const blocks: KeptBlock[] = [];
  for (const block of value as unknown[]) {
    if (!isRecord(block)) return undefined;
    const heading = block.heading;
    const items = block.items;
    if (heading !== null && !text(heading)) return undefined;
    if (!Array.isArray(items) || items.length > MAX_ITEMS) return undefined;
    const parsed: KeptItem[] = [];
    for (const item of items as unknown[]) {
      if (!isRecord(item) || !text(item.label) || !text(item.text)) return undefined;
      parsed.push({ label: item.label, text: item.text });
    }
    blocks.push({ heading, items: parsed });
  }
  return blocks;
}

/**
 * Reads a stored record, never guessing: another version, a broken field, another kind or home
 * than asked for is rejected; a record past `keepUntil` is `expired` (D-4, D-6).
 */
export function parseKept(
  raw: unknown,
  expected: { readonly kind: KeptKind; readonly propertyId: string } | undefined,
  now: number,
): ParsedKept {
  if (!isRecord(raw)) return { ok: false, reason: 'malformed' };
  if (raw.v !== KEPT_VERSION) return { ok: false, reason: 'unknown_version' };
  const { kind, propertyId, name, heading, confirmedAt, confirmedText, keepUntil } = raw;
  const blocks = parseBlocks(raw.blocks);
  if (
    !isKind(kind) ||
    !isUuid(propertyId) ||
    (name !== null && !text(name)) ||
    !text(heading) ||
    !instant(confirmedAt) ||
    !text(confirmedText) ||
    !instant(keepUntil) ||
    blocks === undefined
  ) {
    return { ok: false, reason: 'malformed' };
  }
  if (expected !== undefined && (expected.kind !== kind || expected.propertyId !== propertyId)) {
    return { ok: false, reason: 'malformed' };
  }
  if (Date.parse(keepUntil) <= now) return { ok: false, reason: 'expired' };
  return {
    ok: true,
    page: { kind, propertyId, name, heading, confirmedAt, confirmedText, keepUntil, blocks },
  };
}

function stamp(at: number, zone: string | null) {
  const confirmedAt = new Date(at).toISOString();
  return {
    confirmedAt,
    confirmedText: formatInstant(confirmedAt, zone),
    keepUntil: new Date(at + KEEP_AT_MOST_MS).toISOString(),
  };
}

/** The property summary as the dashboard shows it: the address line and the area names (D-2). */
export function keptPropertySummary(property: PropertyResponse, at: number): KeptPage {
  const address = addressLine(property.address);
  return {
    kind: 'property',
    propertyId: property.property_id,
    name: address,
    heading: 'Your home',
    ...stamp(at, property.geography.time_zone),
    blocks: [
      {
        heading: null,
        items: [
          { label: 'Address', text: address },
          ...geographyRows(property.geography).map((row) => ({ label: row.term, text: row.value })),
        ],
      },
    ],
  };
}

function entryBlock(entry: HistoryEntry, zone: string | null): KeptBlock {
  const items: KeptItem[] = [
    { label: 'Source', text: provenanceLabel(entry.sourceType) },
    { label: HISTORY_WORDS.trade, text: tradeLabel(entry.tradeCode) },
  ];
  const findings = currentOf(entry.findings);
  if (findings.length === 0)
    items.push({ label: HISTORY_WORDS.findingsHeading, text: HISTORY_WORDS.noFindings });
  for (const finding of findings) {
    items.push({ label: 'Finding', text: finding.text ?? HISTORY_WORDS.textUnavailable });
    items.push({ label: HISTORY_WORDS.observed, text: formatInstant(finding.observedAt, zone) });
  }
  const parts = currentOf(entry.parts);
  if (parts.length === 0)
    items.push({ label: HISTORY_WORDS.partsHeading, text: HISTORY_WORDS.noParts });
  for (const part of parts) {
    items.push({ label: 'Installed part', text: part.text ?? HISTORY_WORDS.textUnavailable });
    items.push({ label: HISTORY_WORDS.quantity, text: String(part.quantity) });
    items.push({ label: HISTORY_WORDS.installed, text: formatInstant(part.installedAt, zone) });
  }
  const [outcome] = currentOf(entry.outcomes);
  if (outcome === undefined) {
    items.push({ label: HISTORY_WORDS.outcomeHeading, text: HISTORY_WORDS.noOutcome });
  } else {
    items.push({
      label: HISTORY_WORDS.outcomeHeading,
      text: outcome.summary ?? HISTORY_WORDS.outcomeWithoutSummary,
    });
    items.push({ label: HISTORY_WORDS.recorded, text: formatInstant(outcome.recordedAt, zone) });
  }
  const corrected = correctedSentence(correctedCount(entry));
  if (corrected !== null) items.push({ label: 'Corrections', text: corrected });
  return {
    heading: `${HISTORY_WORDS.completed} ${formatInstant(entry.completedAt, zone)}`,
    items,
  };
}

/** The service history text the screen showed (D-2): no work-order or request id, no link. */
export function keptServiceHistory(
  propertyId: string,
  view: {
    readonly zone: string | null;
    readonly entries: readonly HistoryEntry[];
    readonly more: boolean;
  },
  at: number,
): KeptPage {
  const blocks = view.entries.map((entry) => entryBlock(entry, view.zone));
  if (statesEmpty(view.entries.length, view.more)) {
    blocks.push({
      heading: null,
      items: [{ label: HISTORY_WORDS.pageHeading, text: HISTORY_WORDS.empty }],
    });
  } else if (view.more) {
    blocks.push({
      heading: null,
      items: [{ label: 'Older work', text: 'Older work is not kept on this device.' }],
    });
  }
  return {
    kind: 'history',
    propertyId,
    name: null,
    heading: HISTORY_WORDS.pageHeading,
    ...stamp(at, view.zone),
    blocks,
  };
}

/** The part of the Cache Storage API this store uses (the browser's `caches`, or a test fake). */
export interface CacheLike {
  match(request: string): Promise<Response | undefined>;
  put(request: string, response: Response): Promise<void>;
  delete(request: string): Promise<boolean>;
  keys(): Promise<readonly { readonly url: string }[]>;
}

export interface CacheStorageLike {
  open(name: string): Promise<CacheLike>;
  delete(name: string): Promise<boolean>;
  has(name: string): Promise<boolean>;
}

export interface KeptReads {
  /**
   * Keeps a page built from a fresh server answer while `stillCurrent()` (the session the screen
   * was mounted for) holds; a clear that runs during the write undoes it (D-5).
   */
  keep(page: KeptPage, owner: string, stillCurrent: () => boolean): Promise<void>;
  /** The kept page of this kind and home, or undefined; an unreadable or expired one is deleted. */
  read(kind: KeptKind, propertyId: string, owner: string): Promise<KeptPage | undefined>;
  /** Forgets both kinds for a home (a 403 or 404 on it, D-4). */
  forget(propertyId: string): Promise<void>;
  /** Forgets every home not in the server's list of the person's homes (D-4). */
  retain(propertyIds: readonly string[]): Promise<void>;
  /** Deletes everything kept (sign-out, person change, session end; D-9). */
  clear(): Promise<void>;
}

export interface KeptReadsOptions {
  /**
   * `SERVICE_WORKER_ENABLED`. False (the ops fallback): nothing is kept or shown, and what an earlier
   * build kept is deleted when the app loads (plan D-4, amended 2026-12-28).
   */
  readonly enabled: boolean;
  readonly caches: CacheStorageLike | undefined;
  readonly origin: string;
  readonly now?: () => number;
  /** Told when a stored record had to be rejected (`kept_read_rejected`). */
  readonly onReject?: (reason: KeptRejection) => void;
  /** Told when neither deleting the cache nor deleting its entries one by one worked (`kept_read_clear_failed`). */
  readonly onClearFailed?: () => void;
}

export function createKeptReads(options: KeptReadsOptions): KeptReads {
  const { caches } = options;
  const now = options.now ?? Date.now;
  const url = (kind: KeptKind, propertyId: string): string =>
    `${options.origin}${keptPath(kind, propertyId)}`;
  /** Counts clears: a write that saw it move deletes what it wrote (D-5). */
  let clears = 0;

  async function open(): Promise<CacheLike | undefined> {
    if (caches === undefined) return undefined;
    try {
      return await caches.open(KEPT_CACHE);
    } catch {
      return undefined;
    }
  }

  async function quietly(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch {
      // storage refused: nothing is shown from it, and the screen never fails for it
    }
  }

  /**
   * Deletes the whole cache; if the browser refuses, deletes each entry; if that fails too, says so
   * (`kept_read_clear_failed`; review m-1). Every record still carries its owner tag and keep-until.
   */
  async function clearAll(): Promise<void> {
    if (caches === undefined) return;
    try {
      await caches.delete(KEPT_CACHE);
      return;
    } catch {
      // fall through to the entries
    }
    try {
      const cache = await caches.open(KEPT_CACHE);
      for (const request of await cache.keys()) await cache.delete(request.url);
    } catch {
      options.onClearFailed?.();
    }
  }

  async function forget(propertyId: string): Promise<void> {
    if (caches === undefined || !(await caches.has(KEPT_CACHE).catch(() => false))) return;
    const cache = await open();
    if (cache === undefined) return;
    for (const kind of KEPT_KINDS) await quietly(() => cache.delete(url(kind, propertyId)));
  }

  if (!options.enabled) void clearAll();

  return Object.freeze({
    async keep(page: KeptPage, owner: string, stillCurrent: () => boolean) {
      if (!options.enabled) return;
      const before = clears;
      if (!stillCurrent() || !OWNER.test(owner) || !isKind(page.kind) || !isUuid(page.propertyId)) {
        return;
      }
      const body = JSON.stringify({ ...page, owner, v: KEPT_VERSION });
      const key = url(page.kind, page.propertyId);
      const cache = await open();
      if (cache === undefined) return;
      if (new TextEncoder().encode(body).length > MAX_RECORD_BYTES) {
        await quietly(() => cache.delete(key));
        return;
      }
      if (clears !== before || !stillCurrent()) return;
      await quietly(() =>
        cache.put(
          key,
          new Response(body, {
            headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
          }),
        ),
      );
      // a sign-out (or a person change) while this was written: it is not left behind
      if (clears !== before || !stillCurrent()) {
        await quietly(() => cache.delete(key));
        if (clears !== before) await clearAll();
      }
    },
    async read(kind: KeptKind, propertyId: string, owner: string) {
      if (!options.enabled) return undefined;
      if (caches === undefined || !(await caches.has(KEPT_CACHE).catch(() => false))) {
        return undefined;
      }
      const cache = await open();
      if (cache === undefined) return undefined;
      const key = url(kind, propertyId);
      let raw: unknown;
      try {
        const hit = await cache.match(key);
        if (hit === undefined) return undefined;
        raw = JSON.parse(await hit.text());
      } catch {
        raw = undefined;
      }
      // a copy another person kept on this device (they never signed out here): nothing of it is
      // shown, and every copy on the device goes (fail closed; the tag is the only owner fact held)
      if (isRecord(raw) && typeof raw.owner === 'string' && raw.owner !== owner) {
        clears += 1;
        await clearAll();
        options.onReject?.('another_person');
        return undefined;
      }
      const parsed = parseKept(raw, { kind, propertyId }, now());
      if (parsed.ok && isRecord(raw) && raw.owner === owner) return parsed.page;
      if (parsed.ok) {
        // a record with no owner tag is not a record this build writes
        await quietly(() => cache.delete(key));
        options.onReject?.('malformed');
        return undefined;
      }
      await quietly(() => cache.delete(key));
      if (parsed.reason !== 'expired') options.onReject?.(parsed.reason);
      return undefined;
    },
    forget,
    async retain(propertyIds: readonly string[]) {
      if (caches === undefined || !(await caches.has(KEPT_CACHE).catch(() => false))) return;
      const cache = await open();
      if (cache === undefined) return;
      const keep = new Set(propertyIds);
      let requests: readonly { readonly url: string }[];
      try {
        requests = await cache.keys();
      } catch {
        return;
      }
      for (const request of requests) {
        const id = new URL(request.url).pathname.split('/').pop() ?? '';
        if (!keep.has(id)) await quietly(() => cache.delete(request.url));
      }
    },
    async clear() {
      clears += 1;
      await clearAll();
    },
  });
}

/** The browser's Cache Storage where the page may use it (a secure context), else undefined. */
export function browserCaches(): CacheStorageLike | undefined {
  try {
    if (typeof window === 'undefined' || !window.isSecureContext || !('caches' in window)) {
      return undefined;
    }
    const storage = window.caches;
    return {
      open: async (name) => {
        const cache = await storage.open(name);
        return {
          match: (request) => cache.match(request),
          put: (request, response) => cache.put(request, response),
          delete: (request) => cache.delete(request),
          keys: () => cache.keys(),
        };
      },
      delete: (name) => storage.delete(name),
      has: (name) => storage.has(name),
    };
  } catch {
    return undefined;
  }
}
