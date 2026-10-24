/**
 * Reads the contract tree from disk (FIX-EVT-001). Only the given roots are read: the catalog
 * file, the domain directories (for owners) and the files below the contracts root. A symbolic
 * link (the catalog file, a root contract file or anything below the contracts root) is refused
 * before it is opened rather than followed, so no file outside those roots is ever read. Every
 * schema is a reviewed repository file; nothing is fetched.
 */
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';

import { type ContractDocument, type ContractFile, buildEventContracts } from './check.js';
import type { EventContractFinding } from './errors.js';
import type { EventContracts } from './validate.js';
import { YamlSubsetError, parseYamlSubset } from './yaml-subset.js';

/** The documentation catalog, relative to the repository root (level 1). */
export const CATALOG_PATH = 'docs/05-platform/canonical-event-registry.yaml';
/** The contracts tree, relative to the repository root (level 2). */
export const CONTRACTS_PATH = 'contracts/events';
export const DOMAINS_PATH = 'domains';

export const REGISTRY_FILE = 'registry.yaml';
export const REGISTRY_SCHEMA_FILE = 'registry.schema.json';
export const ENVELOPE_SCHEMA_FILE = 'envelope.v1.schema.json';

const ROOT_FILES = new Set([REGISTRY_FILE, REGISTRY_SCHEMA_FILE, ENVELOPE_SCHEMA_FILE]);

export interface EventContractPaths {
  /** The contracts tree, normally `<repository>/contracts/events`. */
  readonly contractsRoot: string;
  /** The documentation catalog, normally `<repository>/docs/05-platform/canonical-event-registry.yaml`. */
  readonly catalogPath: string;
  /** The domain directories, normally `<repository>/domains`. */
  readonly domainsRoot: string;
  /** Base of the paths findings name; the current directory when absent. */
  readonly displayRoot?: string;
}

/** The standard locations inside a repository checkout. */
export function eventContractPaths(repositoryRoot: string): Required<EventContractPaths> {
  const root = resolve(repositoryRoot);
  return {
    contractsRoot: join(root, CONTRACTS_PATH),
    catalogPath: join(root, CATALOG_PATH),
    domainsRoot: join(root, DOMAINS_PATH),
    displayRoot: root,
  };
}

const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;

/** `O_NOFOLLOW` where the platform has it (not on Windows, where the identity check below holds). */
const NO_FOLLOW: number = (constants as Partial<typeof constants>).O_NOFOLLOW ?? 0;

type FileRead =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'link' }
  | { readonly kind: 'unreadable' };

/**
 * Reads a regular file without following a link: the path is checked with `lstat` before it is
 * opened, opened with `O_NOFOLLOW` where available, and the opened handle must be the same regular
 * file that was checked (device and inode), so a link swapped in between is refused, not read.
 */
async function readRegularFile(absolute: string): Promise<FileRead> {
  let checked;
  try {
    checked = await lstat(absolute);
  } catch {
    return { kind: 'unreadable' };
  }
  if (checked.isSymbolicLink()) return { kind: 'link' };
  if (!checked.isFile()) return { kind: 'unreadable' };
  let handle;
  try {
    handle = await open(absolute, constants.O_RDONLY | NO_FOLLOW);
  } catch (error) {
    return errorCode(error) === 'ELOOP' ? { kind: 'link' } : { kind: 'unreadable' };
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== checked.dev || opened.ino !== checked.ino) {
      return { kind: 'link' };
    }
    return { kind: 'text', text: await handle.readFile('utf8') };
  } catch {
    return { kind: 'unreadable' };
  } finally {
    await handle.close();
  }
}

const LINK_BELOW_ROOT = 'symbolic links are not followed below the contracts root';

/**
 * Loads both registry levels, the envelope schema and every payload schema once, runs every rule,
 * compiles every validator and returns frozen contracts. Any finding throws `EventContractsError`
 * with all findings.
 */
export async function loadEventContracts(paths: EventContractPaths): Promise<EventContracts> {
  const displayRoot = resolve(paths.displayRoot ?? process.cwd());
  const display = (absolute: string): string =>
    relative(displayRoot, absolute).split(sep).join('/') || '.';
  const findings: EventContractFinding[] = [];
  const unreadable = (absolute: string, what: string): void => {
    findings.push({
      code: 'EVT_INPUT_UNREADABLE',
      path: display(absolute),
      message: `${what} cannot be read`,
    });
  };

  /** A link is refused before it is opened; `belowRoot` names the contracts-root rule. */
  const readText = async (
    absolute: string,
    what: string,
    belowRoot: boolean,
  ): Promise<string | undefined> => {
    const read = await readRegularFile(absolute);
    if (read.kind === 'text') return read.text;
    if (read.kind === 'unreadable') {
      unreadable(absolute, what);
    } else if (belowRoot) {
      findings.push({
        code: 'EVT_SCHEMA_INVALID',
        path: display(absolute),
        message: LINK_BELOW_ROOT,
      });
    } else {
      unreadable(absolute, `${what} (a regular file, not a symbolic link)`);
    }
    return undefined;
  };

  const readYaml = async (
    absolute: string,
    what: string,
    code: 'EVT_CATALOG_INVALID' | 'EVT_REGISTRY_INVALID',
  ): Promise<ContractDocument> => {
    const path = display(absolute);
    const text = await readText(absolute, what, code === 'EVT_REGISTRY_INVALID');
    if (text === undefined) return { path, document: undefined };
    try {
      return { path, document: parseYamlSubset(text) };
    } catch (error) {
      findings.push({
        code,
        path,
        message: error instanceof YamlSubsetError ? error.message : 'not readable YAML',
      });
      return { path, document: undefined };
    }
  };

  const readSchema = async (absolute: string, what: string): Promise<ContractDocument> => {
    const path = display(absolute);
    const text = await readText(absolute, what, true);
    if (text === undefined) return { path, document: undefined };
    try {
      return { path, document: JSON.parse(text) as unknown };
    } catch {
      findings.push({ code: 'EVT_SCHEMA_INVALID', path, message: 'not valid JSON' });
      return { path, document: undefined };
    }
  };

  const contractsRoot = resolve(paths.contractsRoot);
  const contractsPath = display(contractsRoot);

  const catalog = await readYaml(
    resolve(paths.catalogPath),
    'the documentation catalog',
    'EVT_CATALOG_INVALID',
  );
  const domains = await readDomains(resolve(paths.domainsRoot), () => {
    unreadable(resolve(paths.domainsRoot), 'the domains directory');
  });

  let rootIsDirectory = false;
  try {
    const stats = await lstat(contractsRoot);
    rootIsDirectory = stats.isDirectory() && !stats.isSymbolicLink();
  } catch {
    // reported below
  }
  const files = new Map<string, ContractFile>();
  let registry: ContractDocument = {
    path: `${contractsPath}/${REGISTRY_FILE}`,
    document: undefined,
  };
  let registrySchema: ContractDocument = {
    path: `${contractsPath}/${REGISTRY_SCHEMA_FILE}`,
    document: undefined,
  };
  let envelopeSchema: ContractDocument = {
    path: `${contractsPath}/${ENVELOPE_SCHEMA_FILE}`,
    document: undefined,
  };
  if (!rootIsDirectory) {
    unreadable(contractsRoot, 'the contracts directory (a real directory, not a link)');
  } else {
    registry = await readYaml(
      join(contractsRoot, REGISTRY_FILE),
      'the contracts registry',
      'EVT_REGISTRY_INVALID',
    );
    registrySchema = await readSchema(
      join(contractsRoot, REGISTRY_SCHEMA_FILE),
      'the registry schema',
    );
    envelopeSchema = await readSchema(
      join(contractsRoot, ENVELOPE_SCHEMA_FILE),
      'the envelope schema',
    );
    await walkContracts(contractsRoot, '', files, (relativePath) => {
      findings.push({
        code: 'EVT_SCHEMA_INVALID',
        path: `${contractsPath}/${relativePath}`,
        message: LINK_BELOW_ROOT,
      });
    });
  }

  return buildEventContracts({
    catalog,
    domains,
    registry,
    registrySchema,
    envelopeSchema,
    contractsPath,
    files,
    findings,
  });
}

/** Directories of `domainsRoot` that carry a `manifest.yaml`. */
async function readDomains(domainsRoot: string, onUnreadable: () => void): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(domainsRoot, { withFileTypes: true });
  } catch {
    onUnreadable();
    return [];
  }
  const domains: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const manifest = await lstat(join(domainsRoot, entry.name, 'manifest.yaml'));
      if (manifest.isFile()) domains.push(entry.name);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
  }
  return domains.sort();
}

/**
 * Collects every file below the contracts root except the three root contract files, which the
 * loader has already read (or refused) itself.
 */
async function walkContracts(
  directory: string,
  prefix: string,
  files: Map<string, ContractFile>,
  onLink: (relativePath: string) => void,
): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (prefix === '' && ROOT_FILES.has(entry.name)) continue;
    const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const absolute = join(directory, entry.name);
    if (entry.isSymbolicLink() || (await lstat(absolute)).isSymbolicLink()) {
      onLink(relativePath);
      continue;
    }
    if (entry.isDirectory()) {
      await walkContracts(absolute, relativePath, files, onLink);
      continue;
    }
    if (!entry.name.endsWith('.json')) {
      files.set(relativePath, { kind: 'other' });
      continue;
    }
    const read = await readRegularFile(absolute);
    if (read.kind === 'link') {
      onLink(relativePath);
      continue;
    }
    let document: unknown;
    try {
      document = read.kind === 'text' ? (JSON.parse(read.text) as unknown) : undefined;
    } catch {
      // reported below as not readable JSON
    }
    files.set(
      relativePath,
      document === undefined
        ? { kind: 'invalid', reason: 'not readable JSON' }
        : { kind: 'json', document },
    );
  }
}
