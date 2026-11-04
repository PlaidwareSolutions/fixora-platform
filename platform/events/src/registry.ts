import type { EventRegistrationStatus } from '@fixora/event-types';
import { isRecord } from '@fixora/shared-types';

import type { ContractFinding } from './errors.js';

/** The naming rule of Catalog section 4 as applied by FIX-EVT-001 (decision D4). */
export const EVENT_TYPE_PATTERN =
  /^fixora\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/** `fixora.<owner with - as _>.<constant in lower case>`. */
export function expectedEventType(owner: string, constant: string): string {
  return `fixora.${owner.replaceAll('-', '_')}.${constant.toLowerCase()}`;
}

export interface RegistryEntry {
  readonly constant: string;
  readonly eventType: string;
  readonly owner: string;
  readonly version: number;
  readonly classification: string;
  readonly status: EventRegistrationStatus;
  /** Relative to contracts/events; present exactly when `status` is `registered`. */
  readonly payloadSchema?: string;
  readonly examples?: string;
  /**
   * Canonical Event Catalog section 24 metadata (FIX-HOME-004 D9), present exactly when `status` is
   * `registered`: the Data Architecture section 9 classification of the payload's personal data,
   * and the FIX-DATA-007 retention class the stored event belongs to.
   */
  readonly piiClassification?: string;
  readonly retentionClass?: string;
}

export interface RegistryDocument {
  readonly version: 1;
  readonly envelope: { readonly version: 1; readonly schema: string };
  readonly events: readonly RegistryEntry[];
}

/**
 * Reads a registry document that already satisfies `registry.schema.json` and applies the rules
 * the schema cannot express: unique (constant, version) and (event type, version) pairs, so a new
 * version of an event is a new entry, the naming rule against the owner, and the file convention
 * `<owner>/<fact>.v<n>.schema.json` and `.examples.json` for a registered entry. Findings, never exceptions; the caller decides whether any finding is fatal (it is).
 */
export function readRegistry(value: unknown): {
  readonly document: RegistryDocument | undefined;
  readonly findings: readonly ContractFinding[];
} {
  const findings: ContractFinding[] = [];
  if (!isRecord(value) || !Array.isArray(value.events)) {
    return {
      document: undefined,
      findings: [
        { code: 'EVT_REGISTRY_SHAPE', path: 'registry.json', message: 'not a registry document' },
      ],
    };
  }
  const constants = new Set<string>();
  const types = new Set<string>();
  const events: RegistryEntry[] = [];
  value.events.forEach((raw: unknown, index) => {
    const where = `registry.json#/events/${String(index)}`;
    if (!isRecord(raw)) {
      findings.push({ code: 'EVT_REGISTRY_SHAPE', path: where, message: 'entry is not an object' });
      return;
    }
    const constant = String(raw.constant);
    const eventType = String(raw.event_type);
    const owner = String(raw.owner);
    const version = Number(raw.version);
    const constantKey = `${constant}@${String(version)}`;
    const typeKey = `${eventType}@${String(version)}`;
    if (constants.has(constantKey)) {
      findings.push({
        code: 'EVT_REGISTRY_DUPLICATE',
        path: where,
        message: `constant ${constant} version ${String(version)} is declared more than once`,
      });
    }
    if (types.has(typeKey)) {
      findings.push({
        code: 'EVT_REGISTRY_DUPLICATE',
        path: where,
        message: `event type ${eventType} version ${String(version)} is declared more than once`,
      });
    }
    constants.add(constantKey);
    types.add(typeKey);
    const expected = expectedEventType(owner, constant);
    if (eventType !== expected || !EVENT_TYPE_PATTERN.test(eventType)) {
      findings.push({
        code: 'EVT_REGISTRY_NAMING',
        path: where,
        message: `event type ${eventType} must be ${expected} (owner ${owner}, constant ${constant})`,
      });
    }
    if (raw.status === 'registered') {
      const stem = `${owner}/${constant.toLowerCase()}.v${String(version)}`;
      for (const [key, suffix] of [
        ['payload_schema', 'schema'],
        ['examples', 'examples'],
      ] as const) {
        const expectedPath = `${stem}.${suffix}.json`;
        if (raw[key] !== expectedPath) {
          findings.push({
            code: 'EVT_REGISTRY_NAMING',
            path: where,
            message: `${key} of a registered entry must be ${expectedPath}`,
          });
        }
      }
    }
    const entry: RegistryEntry = {
      constant,
      eventType,
      owner,
      version,
      classification: String(raw.classification),
      status: raw.status === 'registered' ? 'registered' : 'pending',
      ...(typeof raw.payload_schema === 'string' ? { payloadSchema: raw.payload_schema } : {}),
      ...(typeof raw.examples === 'string' ? { examples: raw.examples } : {}),
      ...(typeof raw.pii_classification === 'string'
        ? { piiClassification: raw.pii_classification }
        : {}),
      ...(typeof raw.retention_class === 'string' ? { retentionClass: raw.retention_class } : {}),
    };
    events.push(Object.freeze(entry));
  });
  const envelope = isRecord(value.envelope) ? value.envelope : {};
  const document: RegistryDocument = Object.freeze({
    version: 1,
    envelope: Object.freeze({ version: 1, schema: String(envelope.schema) }),
    events: Object.freeze(events),
  });
  return { document, findings };
}
