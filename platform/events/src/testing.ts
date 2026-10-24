/**
 * @fixora/platform-events/testing - in-memory contract trees for producer and consumer tests
 * (FIX-EVT-001). Test-only: runtime code never imports this entry (`ARCH_TESTING_ENTRY_IN_RUNTIME`).
 *
 * A fixture tree uses the repository's real envelope v1 and registry schemas, read from
 * `contractsRoot`, and an in-memory catalog and registry built from `events`. Every rule of
 * `loadEventContracts` applies, so a fixture can only be what a real registration could be. Use
 * visibly test-only identities, for example owner `fixture` (`fixora.fixture.*`).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { deriveEventType } from './catalog.js';
import {
  type ContractFile,
  type ContractTree,
  buildEventContracts,
  payloadSchemaId,
} from './check.js';
import { ENVELOPE_SCHEMA_FILE, REGISTRY_SCHEMA_FILE } from './load.js';
import {
  type PiiClassification,
  RETENTION_PLACEHOLDER,
  examplesPathFor,
  expectedSchemaPath,
} from './registry.js';
import { JSON_SCHEMA_DRAFT } from './schema.js';
import type { EventContracts } from './validate.js';

export interface FixtureEvent {
  /** Owning domain directory of the fixture, for example `fixture`. */
  readonly owner: string;
  /** Upper-case snake case, for example `THING_HAPPENED`. */
  readonly constant: string;
  /** Defaults to 1. */
  readonly version?: number;
  /**
   * The payload schema body. `$schema` and `$id` are filled in. Absent: the identity is cataloged
   * but PENDING.
   */
  readonly payloadSchema?: Readonly<Record<string, unknown>>;
  /** Full envelopes; required for a registered event, as for a real registration. */
  readonly examples?: readonly unknown[];
  readonly pii_classification?: PiiClassification;
  readonly description?: string;
}

export interface FixtureContractsOptions {
  /** The repository's `contracts/events`, for the real envelope and registry schemas. */
  readonly contractsRoot: string;
  readonly events: readonly FixtureEvent[];
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}

/** The in-memory tree `createFixtureEventContracts` checks; exposed so tests can mutate it. */
export async function createFixtureContractTree(
  options: FixtureContractsOptions,
): Promise<ContractTree> {
  const catalogEvents = options.events.map((event) => ({
    constant: event.constant,
    event_type: deriveEventType(event.owner, event.constant),
    owner: event.owner,
    version: event.version ?? 1,
    classification: 'business_fact',
  }));
  const files = new Map<string, ContractFile>();
  const registryEvents = [];
  for (const event of options.events) {
    if (event.payloadSchema === undefined) continue;
    const version = event.version ?? 1;
    const eventType = deriveEventType(event.owner, event.constant);
    const schemaPath = expectedSchemaPath(event.owner, event.constant, version);
    registryEvents.push({
      event_type: eventType,
      constant: event.constant,
      owner: event.owner,
      version,
      schema_path: schemaPath,
      description: event.description ?? `Fixture event ${event.constant} (test only).`,
      pii_classification: event.pii_classification ?? 'INTERNAL',
      retention_class: RETENTION_PLACEHOLDER,
    });
    files.set(schemaPath, {
      kind: 'json',
      document: {
        $schema: JSON_SCHEMA_DRAFT,
        $id: payloadSchemaId(eventType, version),
        ...event.payloadSchema,
      },
    });
    if (event.examples !== undefined) {
      files.set(examplesPathFor(schemaPath), {
        kind: 'json',
        document: {
          examples: event.examples.map((example, index) => ({
            name: `fixture-example-${String(index + 1)}`,
            description: 'Fixture example (test only).',
            event: example,
          })),
        },
      });
    }
  }
  return {
    catalog: { path: 'fixture/catalog.yaml', document: { version: 1, events: catalogEvents } },
    domains: [...new Set(options.events.map((event) => event.owner))].sort(),
    registry: {
      path: 'fixture/contracts/registry.yaml',
      document: { version: 1, events: registryEvents },
    },
    registrySchema: {
      path: `fixture/contracts/${REGISTRY_SCHEMA_FILE}`,
      document: await readJson(join(options.contractsRoot, REGISTRY_SCHEMA_FILE)),
    },
    envelopeSchema: {
      path: `fixture/contracts/${ENVELOPE_SCHEMA_FILE}`,
      document: await readJson(join(options.contractsRoot, ENVELOPE_SCHEMA_FILE)),
    },
    contractsPath: 'fixture/contracts',
    files,
    findings: [],
  };
}

/**
 * Checked, frozen contracts for a fixture tree; throws `EventContractsError` like
 * `loadEventContracts` when the fixture breaks a rule.
 */
export async function createFixtureEventContracts(
  options: FixtureContractsOptions,
): Promise<EventContracts> {
  return buildEventContracts(await createFixtureContractTree(options));
}

export { buildEventContracts, type ContractFile, type ContractTree };
