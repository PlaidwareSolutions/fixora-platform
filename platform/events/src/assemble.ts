import { type ContractFinding, EventContractsError } from './errors.js';
import { readRegistry } from './registry.js';
import { type SchemaCompiler, createSchemaCompiler } from './schema.js';
import type {
  EventContracts,
  EventIdentity,
  EventTypeContracts,
  RegisteredContract,
} from './types.js';
import { validateEvent } from './validate.js';

/**
 * Where the contract documents come from. `loadEventContracts` reads files under
 * `contracts/events`; `createFixtureEventContracts` serves objects from memory. Both resolve
 * relative paths named by the registry and may throw for a missing or unreadable document; the
 * assembler turns that into a finding.
 */
export interface ContractSources {
  /** Parsed `registry.json`. */
  readonly registry: unknown;
  /** Parsed `registry.schema.json`. */
  readonly registrySchema: unknown;
  /** Reads and parses the JSON document at a registry-relative path. */
  readonly read: (relativePath: string) => unknown;
}

/**
 * Every segment starts with a letter, so `.`, `..`, hidden files and absolute paths never match: the
 * pattern itself is the traversal guard.
 */
const RELATIVE_FILE = /^[a-z][a-z0-9_.-]*(?:\/[a-z][a-z0-9_.-]*)*\.json$/;

/** A registry-relative path is plain, relative, inside the directory and names a JSON file. */
export function isContractPath(path: string): boolean {
  return RELATIVE_FILE.test(path);
}

function asObject(value: unknown): object | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
}

/**
 * Builds the contracts from their documents: validates the registry against its schema and its
 * rules, compiles the envelope and every registered payload schema, reads every examples file and
 * validates each example with the full validator. Any finding throws `EventContractsError` with all
 * findings; the returned object is frozen.
 */
export function assembleEventContracts(
  sources: ContractSources,
  compiler: SchemaCompiler = createSchemaCompiler(),
): EventContracts {
  const findings: ContractFinding[] = [];
  const finding = (code: ContractFinding['code'], path: string, message: string): void => {
    findings.push({ code, path, message });
  };

  const registrySchema = asObject(sources.registrySchema);
  if (registrySchema === undefined) {
    finding('EVT_SCHEMA_INVALID', 'registry.schema.json', 'not a schema object');
    throw new EventContractsError(findings);
  }
  let validateRegistry;
  try {
    validateRegistry = compiler.compile(registrySchema);
  } catch (error) {
    finding('EVT_SCHEMA_INVALID', 'registry.schema.json', describe(error));
    throw new EventContractsError(findings);
  }
  const registryIssues = validateRegistry(sources.registry);
  if (registryIssues.length > 0) {
    for (const issue of registryIssues) {
      finding('EVT_REGISTRY_SHAPE', `registry.json#${issue.path}`, `fails ${issue.keyword}`);
    }
    throw new EventContractsError(findings);
  }
  const { document, findings: registryFindings } = readRegistry(sources.registry);
  findings.push(...registryFindings);
  if (document === undefined) throw new EventContractsError(findings);

  const envelopeSchema = readObject(sources, document.envelope.schema, finding);
  let validateEnvelope;
  if (envelopeSchema !== undefined) {
    try {
      validateEnvelope = compiler.compile(envelopeSchema);
    } catch (error) {
      finding('EVT_SCHEMA_INVALID', document.envelope.schema, describe(error));
    }
  }
  if (validateEnvelope === undefined) throw new EventContractsError(findings);

  const byType = new Map<
    string,
    { identity: EventIdentity; versions: Map<number, RegisteredContract> }
  >();
  for (const entry of document.events) {
    const existing = byType.get(entry.eventType) ?? {
      identity: { constant: entry.constant, eventType: entry.eventType, owner: entry.owner },
      versions: new Map(),
    };
    byType.set(entry.eventType, existing);
    if (entry.status !== 'registered') continue;
    const schemaPath = entry.payloadSchema ?? '';
    const examplesPath = entry.examples ?? '';
    const payloadSchema = readObject(sources, schemaPath, finding);
    let validatePayload;
    if (payloadSchema !== undefined) {
      try {
        validatePayload = compiler.compile(payloadSchema);
      } catch (error) {
        finding('EVT_SCHEMA_INVALID', schemaPath, describe(error));
      }
    }
    const examples = readExamples(sources, examplesPath, finding);
    if (validatePayload === undefined || examples === undefined) continue;
    existing.versions.set(entry.version, Object.freeze({ entry, validatePayload, examples }));
  }
  if (findings.length > 0) throw new EventContractsError(findings);

  const frozen = new Map<string, EventTypeContracts>();
  let registeredCount = 0;
  for (const [type, value] of byType) {
    registeredCount += value.versions.size;
    frozen.set(type, Object.freeze({ identity: value.identity, versions: value.versions }));
  }
  const contracts: EventContracts = Object.freeze({
    registry: document,
    validateEnvelope,
    byType: frozen,
    registeredCount,
  });

  // Every canonical example must pass the full validator, including the cross-field rules.
  for (const value of frozen.values()) {
    for (const contract of value.versions.values()) {
      contract.examples.forEach((example, index) => {
        const where = `${contract.entry.examples ?? ''}#/${String(index)}`;
        const named = asObject(example) as Record<string, unknown> | undefined;
        if (
          named?.event_type !== contract.entry.eventType ||
          named.event_version !== contract.entry.version
        ) {
          finding(
            'EVT_EXAMPLE_INVALID',
            where,
            `must be an example of ${contract.entry.eventType} version ${String(contract.entry.version)}`,
          );
          return;
        }
        const result = validateEvent(contracts, example);
        if (!result.ok) {
          finding(
            'EVT_EXAMPLE_INVALID',
            where,
            result.issues.map((issue) => `${issue.code} at ${issue.path || '/'}`).join(', '),
          );
        }
      });
    }
  }
  if (findings.length > 0) throw new EventContractsError(findings);
  return contracts;
}

type Finding = (code: ContractFinding['code'], path: string, message: string) => void;

/** Reads a registry-relative JSON document, turning a bad path or a reader failure into a finding. */
function readDocument(sources: ContractSources, path: string, finding: Finding): unknown {
  if (!isContractPath(path)) {
    finding(
      'EVT_PATH_ESCAPES',
      path,
      'must be a plain relative JSON file path inside contracts/events',
    );
    return undefined;
  }
  try {
    return sources.read(path);
  } catch (error) {
    finding(errorCode(error), path, describe(error));
    return undefined;
  }
}

function readObject(sources: ContractSources, path: string, finding: Finding): object | undefined {
  const value = readDocument(sources, path, finding);
  if (value === undefined) return undefined;
  const object = asObject(value);
  if (object === undefined) finding('EVT_SCHEMA_INVALID', path, 'not a schema object');
  return object;
}

function readExamples(
  sources: ContractSources,
  path: string,
  finding: Finding,
): readonly unknown[] | undefined {
  const value = readDocument(sources, path, finding);
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    finding('EVT_EXAMPLES_INVALID', path, 'must be a non-empty array of envelopes');
    return undefined;
  }
  const examples: unknown[] = value;
  return Object.freeze([...examples]);
}

/** A thrown reader error is a JSON failure when it says so, otherwise an unreadable file. */
function errorCode(error: unknown): ContractFinding['code'] {
  return error instanceof SyntaxError ? 'EVT_FILE_INVALID_JSON' : 'EVT_FILE_UNREADABLE';
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
