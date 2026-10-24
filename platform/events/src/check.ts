/**
 * The contract-tree check (FIX-EVT-001, plan section 1.12): runs every level-1 and level-2 rule on
 * an already-read tree, compiles every schema once and seals the result. Pure apart from the
 * compilation: the loader (`load.ts`) and the testing entry supply the tree, so the rules are
 * identical for the repository, for CI and for fixture trees.
 */
import type { ValidateFunction } from 'ajv/dist/2020.js';

import { isRecord } from '@fixora/shared-types';

import { type CatalogEntry, checkCatalog } from './catalog.js';
import { type EventContractFinding, EventContractsError } from './errors.js';
import { type RegistryEntry, checkRegistry, examplesPathFor } from './registry.js';
import { compileSchema, createSchemaEvaluator, preflightSchema } from './schema.js';
import { type EventContracts, createEventValidator, sealEventContracts } from './validate.js';

export const ENVELOPE_SCHEMA_ID = 'urn:fixora:events:envelope:v1';
export const REGISTRY_SCHEMA_ID = 'urn:fixora:events:registry:v1';

/** `$id` of a registered payload schema. */
export function payloadSchemaId(eventType: string, version: number): string {
  return `urn:fixora:events:${eventType}:v${String(version)}`;
}

/** A parsed input document and the repository-relative path findings name it by. */
export interface ContractDocument {
  readonly path: string;
  readonly document: unknown;
}

/** A file below the contracts root other than the registry and the two root schemas. */
export type ContractFile =
  | { readonly kind: 'json'; readonly document: unknown }
  | { readonly kind: 'invalid'; readonly reason: string }
  | { readonly kind: 'other' };

export interface ContractTree {
  /** Level 1: `docs/05-platform/canonical-event-registry.yaml`, parsed. */
  readonly catalog: ContractDocument;
  /** Domain directories that carry a `manifest.yaml`. */
  readonly domains: readonly string[];
  /** Level 2: `contracts/events/registry.yaml`, parsed. */
  readonly registry: ContractDocument;
  readonly registrySchema: ContractDocument;
  readonly envelopeSchema: ContractDocument;
  /** Repository-relative path of the contracts root, for example `contracts/events`. */
  readonly contractsPath: string;
  /** Every other file below the contracts root, keyed by its path relative to that root. */
  readonly files: ReadonlyMap<string, ContractFile>;
  /** Findings already made while reading (unreadable inputs, syntax errors, symbolic links). */
  readonly findings: readonly EventContractFinding[];
}

/** Documentation files that may sit anywhere in the contracts tree. */
const DOCUMENTATION_FILE = /(^|\/)README\.md$/;

interface CompiledPayload {
  readonly entry: RegistryEntry;
  readonly payload: ValidateFunction;
}

function isClosedObjectSchema(schema: Record<string, unknown>): boolean {
  return schema.type === 'object' && schema.additionalProperties === false;
}

/**
 * Runs every rule and returns the sealed contracts, or throws one `EventContractsError` listing
 * every finding: a broken tree is never partly usable.
 */
export function buildEventContracts(tree: ContractTree): EventContracts {
  const findings: EventContractFinding[] = [...tree.findings];
  const ajv = createSchemaEvaluator();
  const at = (relative: string): string => `${tree.contractsPath}/${relative}`;

  const compileContract = (
    source: ContractDocument,
    expectedId: string,
    closed: boolean,
  ): ValidateFunction | undefined => {
    if (source.document === undefined) return undefined; // unreadable, already reported
    const problems = preflightSchema(source.document, expectedId);
    if (
      problems.length === 0 &&
      closed &&
      !(isRecord(source.document) && isClosedObjectSchema(source.document))
    ) {
      problems.push({
        pointer: '',
        message: 'must declare "type": "object" and "additionalProperties": false',
      });
    }
    for (const problem of problems) {
      findings.push({
        code: 'EVT_SCHEMA_INVALID',
        path: `${source.path}#${problem.pointer}`,
        message: problem.message,
      });
    }
    if (problems.length > 0) return undefined;
    const compiled = compileSchema(ajv, source.document as Record<string, unknown>);
    if (!compiled.ok) {
      findings.push({
        code: 'EVT_SCHEMA_INVALID',
        path: source.path,
        message: `not a strict JSON Schema 2020-12 schema: ${compiled.reason}`,
      });
      return undefined;
    }
    return compiled.validate;
  };

  // Level 1: the documentation catalog (an unreadable one is already reported).
  let catalog: readonly CatalogEntry[] = [];
  if (tree.catalog.document !== undefined) {
    const catalogCheck = checkCatalog(
      tree.catalog.document,
      new Set(tree.domains),
      tree.catalog.path,
    );
    findings.push(...catalogCheck.findings);
    catalog = catalogCheck.entries;
  }

  // The two root schemas.
  const envelope = compileContract(tree.envelopeSchema, ENVELOPE_SCHEMA_ID, true);
  const registryShape = compileContract(tree.registrySchema, REGISTRY_SCHEMA_ID, true);

  // Level 2: the contracts registry, its payload schemas and canonical examples.
  const claimed = new Set<string>();
  const compiled: CompiledPayload[] = [];
  const examplesByEntry = new Map<RegistryEntry, { path: string; events: unknown[] }>();
  // Without a readable catalog and registry (already reported) the subset and orphan rules have
  // nothing to compare against, so they are not run.
  let registryReadable = false;
  if (
    registryShape !== undefined &&
    tree.registry.document !== undefined &&
    tree.catalog.document !== undefined
  ) {
    const registryCheck = checkRegistry(
      tree.registry.document,
      registryShape,
      catalog,
      tree.registry.path,
    );
    registryReadable = registryCheck.readable;
    findings.push(...registryCheck.findings);
    for (const entry of registryCheck.listed) {
      claimed.add(entry.schema_path);
      claimed.add(examplesPathFor(entry.schema_path));
    }
    for (const entry of registryCheck.entries) {
      const examplesPath = examplesPathFor(entry.schema_path);
      const schemaFile = tree.files.get(entry.schema_path);
      let payload: ValidateFunction | undefined;
      if (schemaFile?.kind !== 'json') {
        findings.push({
          code: 'EVT_SCHEMA_INVALID',
          path: at(entry.schema_path),
          message:
            schemaFile?.kind === 'invalid'
              ? schemaFile.reason
              : `the payload schema of ${entry.event_type} v${String(entry.version)} is missing`,
        });
      } else {
        payload = compileContract(
          { path: at(entry.schema_path), document: schemaFile.document },
          payloadSchemaId(entry.event_type, entry.version),
          true,
        );
      }

      const examples = readExamples(tree.files.get(examplesPath), at(examplesPath), findings);
      if (payload !== undefined) {
        compiled.push({ entry, payload });
        if (examples !== undefined) {
          examplesByEntry.set(entry, { path: at(examplesPath), events: examples });
        }
      }
    }
  }

  // Every schema or examples file belongs to exactly one registry entry (Constitution 30).
  for (const [relative, file] of registryReadable ? tree.files : []) {
    if (claimed.has(relative) || DOCUMENTATION_FILE.test(relative)) continue;
    findings.push({
      code: 'EVT_SCHEMA_UNREGISTERED',
      path: at(relative),
      message:
        file.kind === 'other'
          ? 'only registered *.schema.json and *.examples.json files and README.md belong in the contracts tree'
          : 'this contract file belongs to no entry of contracts/events/registry.yaml; register the event or remove the file',
    });
  }

  if (envelope === undefined) throw new EventContractsError(findings);
  const contracts = sealEventContracts({ catalog, registered: compiled, envelope });

  // Canonical examples are full envelopes that must pass validation as their own event.
  const validator = createEventValidator(contracts);
  for (const [entry, examples] of examplesByEntry) {
    examples.events.forEach((event, index) => {
      const pointer = `${examples.path}#/examples/${String(index)}/event`;
      const result = validator.validateEvent(event);
      if (!result.ok) {
        for (const issue of result.issues) {
          findings.push({
            code: 'EVT_EXAMPLE_INVALID',
            path: `${pointer}${issue.path}`,
            message: `canonical example fails validation: ${issue.code} (keyword "${issue.keyword}")`,
          });
        }
      } else if (
        result.event.event_type !== entry.event_type ||
        result.event.event_version !== entry.version
      ) {
        findings.push({
          code: 'EVT_EXAMPLE_INVALID',
          path: pointer,
          message: `a canonical example of ${entry.event_type} v${String(entry.version)} must be that event`,
        });
      }
    });
  }

  if (findings.length > 0) throw new EventContractsError(findings);
  return contracts;
}

const EXAMPLE_KEYS: readonly string[] = ['name', 'description', 'event'];

/**
 * Reads `{ "examples": [{ "name", "description", "event" }] }`: at least one example, unique
 * non-blank names, a non-blank description. Returns the events, or `undefined` after recording
 * findings.
 */
function readExamples(
  file: ContractFile | undefined,
  path: string,
  findings: EventContractFinding[],
): unknown[] | undefined {
  const invalid = (message: string, pointer = ''): void => {
    findings.push({
      code: 'EVT_EXAMPLE_INVALID',
      path: pointer === '' ? path : `${path}#${pointer}`,
      message,
    });
  };
  if (file?.kind !== 'json') {
    invalid(file?.kind === 'invalid' ? file.reason : 'the canonical examples file is missing');
    return undefined;
  }
  const document = file.document;
  if (
    !isRecord(document) ||
    Object.keys(document).some((key) => key !== 'examples') ||
    !Array.isArray(document.examples) ||
    document.examples.length === 0
  ) {
    invalid('must be { "examples": [...] } with at least one example');
    return undefined;
  }
  const before = findings.length;
  const names = new Set<string>();
  const events: unknown[] = [];
  document.examples.forEach((example: unknown, index) => {
    const pointer = `/examples/${String(index)}`;
    if (
      !isRecord(example) ||
      Object.keys(example).some((key) => !EXAMPLE_KEYS.includes(key)) ||
      !EXAMPLE_KEYS.every((key) => Object.hasOwn(example, key))
    ) {
      invalid('an example has exactly "name", "description" and "event"', pointer);
      return;
    }
    const { name, description, event } = example;
    if (typeof name !== 'string' || name.trim() === '' || names.has(name)) {
      invalid('"name" must be a unique non-blank string', `${pointer}/name`);
    } else {
      names.add(name);
    }
    if (typeof description !== 'string' || description.trim() === '') {
      invalid('"description" must be a non-blank string', `${pointer}/description`);
    }
    events.push(event);
  });
  return findings.length > before ? undefined : events;
}
