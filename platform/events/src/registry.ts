/**
 * Level 2, the schema-backed contracts registry `contracts/events/registry.yaml` (FIX-EVT-001;
 * Canonical Event Catalog section 24; founder decision D3): only REGISTERED events, each with the
 * eight Catalog 24 fields. Status is derived, never stored: an identity listed here is
 * REGISTERED, a cataloged identity that is not is PENDING.
 */
import type { ValidateFunction } from 'ajv/dist/2020.js';

import { type CatalogEntry, deriveEventType } from './catalog.js';
import type { EventContractFinding } from './errors.js';
import { mapSchemaErrors, runValidator } from './schema.js';

export type PiiClassification = 'PUBLIC' | 'INTERNAL' | 'CONFIDENTIAL' | 'RESTRICTED';

/** The governed placeholder while founder decision FD-14 (retention) is open. */
export const RETENTION_PLACEHOLDER = 'unresolved:FD-14';

export interface RegistryEntry {
  readonly event_type: string;
  readonly constant: string;
  readonly owner: string;
  readonly version: number;
  /** Relative to `contracts/events`. */
  readonly schema_path: string;
  readonly description: string;
  readonly pii_classification: PiiClassification;
  readonly retention_class: typeof RETENTION_PLACEHOLDER;
}

/** `<owner>/<constant in lower case>.v<version>.schema.json`. */
export function expectedSchemaPath(owner: string, constant: string, version: number): string {
  return `${owner}/${constant.toLowerCase()}.v${String(version)}.schema.json`;
}

/** The canonical examples file beside a payload schema. */
export function examplesPathFor(schemaPath: string): string {
  return schemaPath.replace(/\.schema\.json$/, '.examples.json');
}

export interface RegistryCheck {
  /** Entries that pass every rule. */
  readonly entries: readonly RegistryEntry[];
  /** Every entry that passes the registry schema, valid or not: its files are not orphans. */
  readonly listed: readonly RegistryEntry[];
  /** False when the document fails the registry schema, so no entry can be trusted. */
  readonly readable: boolean;
  readonly findings: readonly EventContractFinding[];
}

/**
 * Checks the parsed registry: its schema (`registry.schema.json`, every field required and
 * non-empty, the Data Architecture 9 classifications, the FD-14 placeholder), the derived
 * `event_type` and `schema_path`, uniqueness of `(event_type, version)` and `(constant, version)`,
 * and the subset rule: every identity is an entry of the documentation catalog.
 */
export function checkRegistry(
  document: unknown,
  validateShape: ValidateFunction,
  catalog: readonly CatalogEntry[],
  path: string,
): RegistryCheck {
  const findings: EventContractFinding[] = [];
  if (!runValidator(validateShape, document)) {
    const mapped = mapSchemaErrors(validateShape.errors);
    for (const issue of mapped.length > 0 ? mapped : [{ path: '', keyword: 'schema' }]) {
      findings.push({
        code: 'EVT_REGISTRY_INVALID',
        path: `${path}#${issue.path}`,
        message: `fails registry.schema.json (keyword "${issue.keyword}")`,
      });
    }
    return { entries: [], listed: [], readable: false, findings };
  }
  const events = (document as { events: RegistryEntry[] }).events;
  const catalogKeys = new Set(
    catalog.map((entry) =>
      [entry.constant, entry.event_type, entry.owner, String(entry.version)].join('\u0000'),
    ),
  );

  const entries: RegistryEntry[] = [];
  const byType = new Set<string>();
  const byConstant = new Set<string>();
  events.forEach((entry, index) => {
    const pointer = `${path}#/events/${String(index)}`;
    const before = findings.length;
    const invalid = (message: string): void => {
      findings.push({ code: 'EVT_REGISTRY_INVALID', path: pointer, message });
    };
    const derived = deriveEventType(entry.owner, entry.constant);
    if (entry.event_type !== derived) {
      invalid(`"event_type" must be the owner-derived name "${derived}"`);
    }
    const schemaPath = expectedSchemaPath(entry.owner, entry.constant, entry.version);
    if (entry.schema_path !== schemaPath) invalid(`"schema_path" must be "${schemaPath}"`);
    const typeKey = `${entry.event_type}@${String(entry.version)}`;
    const constantKey = `${entry.constant}@${String(entry.version)}`;
    if (byType.has(typeKey)) {
      invalid(`duplicate entry: ${entry.event_type} v${String(entry.version)}`);
    }
    if (byConstant.has(constantKey)) {
      invalid(`duplicate entry: ${entry.constant} v${String(entry.version)}`);
    }
    byType.add(typeKey);
    byConstant.add(constantKey);
    const identity = [entry.constant, entry.event_type, entry.owner, String(entry.version)].join(
      '\u0000',
    );
    if (!catalogKeys.has(identity)) {
      findings.push({
        code: 'EVT_REGISTRY_NOT_IN_CATALOG',
        path: pointer,
        message: `identity (${entry.constant}, ${entry.event_type}, ${entry.owner}, v${String(entry.version)}) is not an entry of the documentation catalog; registered events are a subset of the catalog`,
      });
    }
    if (findings.length === before) entries.push(Object.freeze({ ...entry }));
  });
  return { entries, listed: events, readable: true, findings };
}
