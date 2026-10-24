/**
 * Level 1, the documentation catalog `docs/05-platform/canonical-event-registry.yaml` (FIX-EVT-001,
 * founder decision D3): every canonical identity, registered or PENDING. Its identifiers are
 * authoritative and owner-derived; this module checks them, it never renames one.
 */
import { isRecord } from '@fixora/shared-types';

import type { EventContractFinding } from './errors.js';

/** `fixora.<segment>.<fact>`, lower-case snake segments, no version suffix, no further dots. */
export const EVENT_TYPE_PATTERN =
  /^fixora\.[a-z][a-z0-9]*(_[a-z0-9]+)*\.[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
/** Catalog constants: upper-case snake case (Catalog section 4). */
export const CONSTANT_PATTERN = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
/** A domain directory name, as `domains/<dir>` and `metadata.producer` use it. */
export const DOMAIN_DIRECTORY_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** The only classification in use (Catalog section 11, "Business fact"). */
export const CATALOG_CLASSIFICATION = 'business_fact';

const CATALOG_KEYS = ['constant', 'event_type', 'owner', 'version', 'classification'] as const;

/**
 * The naming rule (D3 / D-3): the owning domain directory with `-` replaced by `_`, and the
 * constant in lower case. `customer-identity` + `CONSENT_GRANTED` gives
 * `fixora.customer_identity.consent_granted`.
 */
export function deriveEventType(owner: string, constant: string): string {
  return `fixora.${owner.replaceAll('-', '_')}.${constant.toLowerCase()}`;
}

export interface CatalogEntry {
  readonly constant: string;
  readonly event_type: string;
  readonly owner: string;
  readonly version: number;
  readonly classification: typeof CATALOG_CLASSIFICATION;
}

export interface CatalogCheck {
  readonly entries: readonly CatalogEntry[];
  readonly findings: readonly EventContractFinding[];
}

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1;

/**
 * Checks the parsed catalog document against the level-1 rules: `version: 1`, a non-empty
 * `events` list, exactly five keys per entry, constant grammar, an owner that is a domain directory
 * carrying a manifest, an integer version of at least 1, the `business_fact` classification, the
 * derived `event_type`, and unique `(constant, version)` and `(event_type, version)`.
 */
export function checkCatalog(
  document: unknown,
  domains: ReadonlySet<string>,
  path: string,
): CatalogCheck {
  const findings: EventContractFinding[] = [];
  const fail = (message: string, pointer = ''): void => {
    findings.push({
      code: 'EVT_CATALOG_INVALID',
      path: pointer === '' ? path : `${path}#${pointer}`,
      message,
    });
  };
  if (!isRecord(document)) {
    fail('the catalog must be a map with "version" and "events"');
    return { entries: [], findings };
  }
  for (const key of Object.keys(document)) {
    if (key !== 'version' && key !== 'events') fail(`unexpected top-level key "${key}"`);
  }
  if (document.version !== 1) fail('top-level "version" must be 1', '/version');
  const events = document.events;
  if (!Array.isArray(events) || events.length === 0) {
    fail('top-level "events" must be a non-empty list', '/events');
    return { entries: [], findings };
  }

  const entries: CatalogEntry[] = [];
  const byConstant = new Set<string>();
  const byType = new Set<string>();
  events.forEach((raw: unknown, index) => {
    const pointer = `/events/${String(index)}`;
    const before = findings.length;
    const entryFail = (message: string): void => {
      fail(message, pointer);
    };
    if (!isRecord(raw)) {
      entryFail('an entry must be a map');
      return;
    }
    const keys = Object.keys(raw);
    for (const key of CATALOG_KEYS) {
      if (!keys.includes(key)) entryFail(`missing key "${key}"`);
    }
    for (const key of keys) {
      if (!(CATALOG_KEYS as readonly string[]).includes(key)) entryFail(`unexpected key "${key}"`);
    }
    const { constant, event_type: eventType, owner, version, classification } = raw;
    if (typeof constant !== 'string' || !CONSTANT_PATTERN.test(constant)) {
      entryFail('"constant" must be upper-case snake case');
    }
    if (typeof owner !== 'string' || !domains.has(owner)) {
      entryFail('"owner" must be a domain directory under domains/ that carries a manifest.yaml');
    }
    if (!isPositiveInteger(version)) entryFail('"version" must be an integer of at least 1');
    if (classification !== CATALOG_CLASSIFICATION) {
      entryFail(`"classification" must be "${CATALOG_CLASSIFICATION}"`);
    }
    if (typeof eventType !== 'string' || !EVENT_TYPE_PATTERN.test(eventType)) {
      entryFail('"event_type" must match fixora.<segment>.<fact> in lower-case snake case');
    } else if (typeof owner === 'string' && typeof constant === 'string') {
      const expected = deriveEventType(owner, constant);
      if (eventType !== expected) {
        entryFail(
          `"event_type" must be the owner-derived name "${expected}" (owner directory with - replaced by _, constant in lower case)`,
        );
      }
    }
    if (findings.length > before) return;
    const entry = raw as unknown as CatalogEntry;
    const constantKey = `${entry.constant}@${String(entry.version)}`;
    const typeKey = `${entry.event_type}@${String(entry.version)}`;
    if (byConstant.has(constantKey)) {
      entryFail(`duplicate identity: constant ${entry.constant} v${String(entry.version)}`);
    }
    if (byType.has(typeKey)) {
      entryFail(`duplicate identity: event_type ${entry.event_type} v${String(entry.version)}`);
    }
    byConstant.add(constantKey);
    byType.add(typeKey);
    if (findings.length === before) {
      entries.push(
        Object.freeze({
          constant: entry.constant,
          event_type: entry.event_type,
          owner: entry.owner,
          version: entry.version,
          classification: CATALOG_CLASSIFICATION,
        }),
      );
    }
  });
  return { entries, findings };
}
