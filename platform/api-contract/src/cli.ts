#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { ApiContractError, formatContractFinding } from './errors.js';
import { findRepositoryRoot, loadApiContract, writeGeneratedArtefacts } from './load.js';

/**
 * The two commands of the OpenAPI pipeline (FIX-API-002):
 *
 *   node dist/cli.js validate [--root <repository>] [--baseline <git ref>] [--no-baseline]
 *   node dist/cli.js generate [--root <repository>]
 *
 * `validate` exits 0 when the document is valid, its generated artefacts are current and it breaks
 * nothing in the last accepted contract (`origin/main` unless `--baseline` names another reference;
 * `--no-baseline` skips that comparison, for a checkout without the reference); 1 when findings
 * exist; 2 for a usage error or an unreadable repository. `generate` rewrites the artefacts under
 * `contracts/generated/api` from a valid document and exits 0, listing what changed; 1 when the
 * document itself is invalid. Output names files, pointers and codes, never contents.
 */
export interface CliIo {
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

export function main(argv: readonly string[], io: CliIo): number {
  let values: { root?: string; baseline?: string; 'no-baseline'?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: {
        root: { type: 'string' },
        baseline: { type: 'string' },
        'no-baseline': { type: 'boolean' },
      },
      allowPositionals: true,
      strict: true,
    }));
  } catch (error) {
    io.error(`contracts ERROR ${error instanceof Error ? error.message : 'usage'}`);
    return 2;
  }
  const command = positionals[0];
  if (positionals.length !== 1 || (command !== 'validate' && command !== 'generate')) {
    io.error(
      'contracts ERROR usage: validate [--root <repository>] [--baseline <ref>] [--no-baseline] | generate [--root <repository>]',
    );
    return 2;
  }
  const root = values.root === undefined ? findRepositoryRoot(process.cwd()) : resolve(values.root);
  if (root === undefined) {
    io.error(
      `contracts:${command} ERROR no repository root (pnpm-workspace.yaml) above the working directory`,
    );
    return 2;
  }
  try {
    if (command === 'generate') {
      const changed = writeGeneratedArtefacts(root);
      io.log(
        changed.length === 0
          ? 'contracts:generate OK every generated artefact was already current'
          : `contracts:generate OK wrote ${changed.join(', ')}`,
      );
      return 0;
    }
    const baseline = values['no-baseline'] === true ? false : values.baseline;
    const contract = loadApiContract({
      repositoryRoot: root,
      ...(baseline === undefined ? {} : { baseline }),
    });
    io.log(
      `contracts:validate OK ${String(contract.operations.length)} operation(s), contract version ${contract.info.version}, generated artefacts current, baseline ${contract.baseline}`,
    );
    return 0;
  } catch (error) {
    if (error instanceof ApiContractError) {
      for (const finding of error.findings)
        io.error(`contracts:${command} FAIL ${formatContractFinding(finding)}`);
      return 1;
    }
    io.error(
      `contracts:${command} ERROR ${error instanceof Error ? error.message : 'unreadable repository'}`,
    );
    return 2;
  }
}

/** True when this module is the process entry, also when reached through a symlink. */
function isEntry(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry()) {
  process.exitCode = main(process.argv.slice(2), {
    log: (line) => {
      process.stdout.write(`${line}\n`);
    },
    error: (line) => {
      process.stderr.write(`${line}\n`);
    },
  });
}
