import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { type ContractSources, assembleEventContracts } from './assemble.js';
import type { EventContracts } from './types.js';

/** Where the contracts live, relative to the repository root. */
export const CONTRACTS_DIRECTORY = 'contracts/events';
export const REGISTRY_FILE = 'registry.json';
export const REGISTRY_SCHEMA_FILE = 'registry.schema.json';

export interface LoadOptions {
  /** The repository root (the directory holding `pnpm-workspace.yaml`). */
  readonly repositoryRoot: string;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** File-backed sources for `contracts/events` under a repository root. */
export function fileContractSources(repositoryRoot: string): ContractSources {
  const directory = resolve(repositoryRoot, CONTRACTS_DIRECTORY);
  return {
    registry: readJson(join(directory, REGISTRY_FILE)),
    registrySchema: readJson(join(directory, REGISTRY_SCHEMA_FILE)),
    read: (relativePath) => readJson(join(directory, relativePath)),
  };
}

/**
 * Loads `contracts/events` from disk, once, and returns the frozen contracts. Throws
 * `EventContractsError` with every finding when the tree is not fully valid, and the underlying
 * error when the registry itself cannot be read.
 */
export function loadEventContracts(options: LoadOptions): EventContracts {
  return assembleEventContracts(fileContractSources(options.repositoryRoot));
}

/**
 * The nearest ancestor of `start` that holds `pnpm-workspace.yaml`, or `undefined`. Lets the
 * command run from a package directory under Turborepo as well as from the root.
 */
export function findRepositoryRoot(start: string): string | undefined {
  let current = resolve(start);
  for (;;) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}
