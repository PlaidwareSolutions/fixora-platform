import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { EventContractsError, formatEventContractFinding } from './errors.js';
import { eventContractPaths, loadEventContracts } from './load.js';

/**
 * The command-line entry behind `pnpm events:validate` (FIX-EVT-001): `node dist/cli.js validate
 * [--root <repository>] [--json]`. Checks the documentation catalog, the contracts registry, the
 * envelope and every registered payload schema and canonical example. Exit codes: 0 clean,
 * 1 findings, 2 usage or an input that cannot be read. Findings name a code, a path and a message,
 * never file contents. Internal to the package; nothing here is exported from the entry point.
 */
export const USAGE = [
  'usage: fixora-events validate [--root <repository>] [--json]',
  '  validate          check the event catalog, contracts registry, schemas and canonical examples',
  '  --root <dir>      repository root (default: the checkout containing this package)',
  '  --json            print one JSON document { ok, findings, summary } to standard output',
];

export interface CliIo {
  /** One line of ordinary output. */
  readonly stdout: (line: string) => void;
  /** One line of diagnostic output. */
  readonly stderr: (line: string) => void;
}

/** `platform/events/dist/cli.js` (or `src/cli.ts` under test) lives three levels below the root. */
const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

interface Parsed {
  readonly root: string;
  readonly json: boolean;
}

function parse(argv: readonly string[], io: CliIo): Parsed | null {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: { root: { type: 'string' }, json: { type: 'boolean', default: false } },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    io.stderr(`fixora-events: ${error instanceof Error ? error.message : 'invalid arguments'}`);
    for (const line of USAGE) io.stderr(line);
    return null;
  }
  const [command, ...rest] = parsed.positionals;
  if (command !== 'validate' || rest.length > 0) {
    for (const line of USAGE) io.stderr(line);
    return null;
  }
  return { root: resolve(parsed.values.root ?? DEFAULT_ROOT), json: parsed.values.json };
}

/** Runs one command; returns the exit code and never throws for a command's own failure. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const parsed = parse(argv, io);
  if (parsed === null) return 2;
  try {
    const contracts = await loadEventContracts(eventContractPaths(parsed.root));
    const { summary } = contracts;
    if (parsed.json) {
      io.stdout(JSON.stringify({ ok: true, findings: [], summary }));
    } else {
      io.stdout(
        `events:validate OK: ${String(summary.cataloged)} cataloged, ${String(summary.registered)} registered, ${String(summary.pending)} pending`,
      );
    }
    return 0;
  } catch (error) {
    if (!(error instanceof EventContractsError)) {
      io.stderr('fixora-events: unexpected failure while reading the event contracts');
      return 2;
    }
    const findings = error.findings;
    if (parsed.json) {
      io.stdout(JSON.stringify({ ok: false, findings }));
    } else {
      for (const finding of findings) io.stderr(formatEventContractFinding(finding));
      const noun = findings.length === 1 ? 'finding' : 'findings';
      io.stderr(`events:validate FAIL: ${String(findings.length)} ${noun}`);
    }
    return findings.some((finding) => finding.code === 'EVT_INPUT_UNREADABLE') ? 2 : 1;
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const io: CliIo = {
    stdout: (line) => {
      process.stdout.write(`${line}\n`);
    },
    stderr: (line) => {
      process.stderr.write(`${line}\n`);
    },
  };
  runCli(process.argv.slice(2), io).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      io.stderr('fixora-events: unexpected failure');
      process.exitCode = 2;
    },
  );
}
