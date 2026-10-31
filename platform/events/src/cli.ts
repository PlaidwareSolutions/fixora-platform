#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { EventContractsError, formatContractFinding } from './errors.js';
import { findRepositoryRoot, loadEventContracts } from './load.js';

/**
 * `events:validate` (FIX-EVT-001): validates the repository's `contracts/events` tree.
 *
 *   node dist/cli.js validate [--root <repository>]
 *
 * Exit 0 when every registered contract and example is valid, 1 when findings exist, 2 for a usage
 * error or an unreadable registry. Output names files, entries, codes and pointers, never contents.
 */
export interface CliIo {
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

export function main(argv: readonly string[], io: CliIo): number {
  let values: { root?: string };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: { root: { type: 'string' } },
      allowPositionals: true,
      strict: true,
    }));
  } catch (error) {
    io.error(`events:validate ERROR ${error instanceof Error ? error.message : 'usage'}`);
    return 2;
  }
  if (positionals.length !== 1 || positionals[0] !== 'validate') {
    io.error('events:validate ERROR usage: validate [--root <repository>]');
    return 2;
  }
  const root = values.root === undefined ? findRepositoryRoot(process.cwd()) : resolve(values.root);
  if (root === undefined) {
    io.error(
      'events:validate ERROR no repository root (pnpm-workspace.yaml) above the working directory',
    );
    return 2;
  }
  try {
    const contracts = loadEventContracts({ repositoryRoot: root });
    io.log(
      `events:validate OK ${String(contracts.registry.events.length)} catalogued event types, ${String(contracts.registeredCount)} registered contracts with valid examples, envelope v${String(contracts.registry.envelope.version)}`,
    );
    return 0;
  } catch (error) {
    if (error instanceof EventContractsError) {
      for (const finding of error.findings)
        io.error(`events:validate FAIL ${formatContractFinding(finding)}`);
      return 1;
    }
    io.error(
      `events:validate ERROR ${error instanceof Error ? error.message : 'unreadable contracts'}`,
    );
    return 2;
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2), {
    log: (line) => {
      process.stdout.write(`${line}\n`);
    },
    error: (line) => {
      process.stderr.write(`${line}\n`);
    },
  });
}
