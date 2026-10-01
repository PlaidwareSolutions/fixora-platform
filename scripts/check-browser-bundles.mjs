#!/usr/bin/env node
/**
 * FIX-SEC-001 browser-bundle inspection: post-build defence in depth.
 *
 * After `pnpm build`, inspects the browser output of every web client (`apps/<client>/.next/static`,
 * the files Next.js serves to browsers) and rejects any server-only configuration key name, any
 * `NEXT_PUBLIC_` build-time key, and any governed credential-pattern material. Zero third-party
 * dependencies. Runs as a separate root command, `pnpm bundles:check`, never inside `pnpm lint`.
 *
 *   node scripts/check-browser-bundles.mjs [--root <dir>] [--client <dir>]... [--json]
 *
 * The forbidden key set is the union of a closed baseline, tied to the existing configuration
 * contracts, and the keys the committed templates name, minus `PUBLIC_*` keys (which may reach a
 * browser) and `NODE_ENV` (which Next.js substitutes itself and which is not a secret). The
 * baseline protects the known server-only names even when a template omits them.
 *
 * Findings name a path, a stable code and a key or pattern name; never file content. A client
 * without browser build output fails closed (`BUNDLE_OUTPUT_MISSING`, exit 2), never passes.
 *
 * Exit codes: 0 clean, 1 findings, 2 output missing, unreadable or usage error.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  BUILD_TIME_PREFIX,
  CONTENT_PATTERNS,
  PUBLIC_PREFIX,
  TEMPLATE_BASENAME,
  looksBinary,
  templateKeys,
} from './secret-patterns.mjs';
import { APPROVED_DEPLOYABLES } from './validate-workspace.mjs';

export const REQUIREMENT = 'FIX-SEC-001';

/** Stable finding codes of the bundle inspection. */
export const BUNDLE_CODES = Object.freeze([
  /** A server-only configuration key name appears in browser output. */
  'BUNDLE_SERVER_KEY',
  /** A `NEXT_PUBLIC_` build-time key appears in browser output. */
  'BUNDLE_BUILD_TIME_KEY',
  /** Governed credential-pattern material appears in browser output. */
  'BUNDLE_CREDENTIAL_MATERIAL',
  /** A web client has no browser build output to inspect. */
  'BUNDLE_OUTPUT_MISSING',
  /** A build output file could not be read. */
  'BUNDLE_SCAN_FAILED',
]);

/**
 * Server-only keys protected whatever the templates name: the server runtime section of
 * `@fixora/platform-config` (FIX-PLAT-001) and the database section of `@fixora/platform-database`
 * (FIX-DATA-001). Kept small and tied to existing configuration contracts; later sections are
 * added by the requirements that declare them.
 */
export const BASELINE_SERVER_KEYS = Object.freeze([
  'APP_ENV',
  'SERVICE_NAME',
  'SERVICE_VERSION',
  'DATABASE_URL',
]);

/** Keys never checked: Next.js substitutes `NODE_ENV` itself and it is not a secret. */
export const EXCLUDED_KEYS = Object.freeze(['NODE_ENV']);

/** Where Next.js writes the files it serves to browsers, relative to a client directory. */
export const STATIC_OUTPUT = join('.next', 'static');

/** The directories of the approved web clients, from the validator's deployable table. */
export function webClientDirs() {
  return APPROVED_DEPLOYABLES.filter((app) => app.kind === 'web').map((app) => `apps/${app.dir}`);
}

/** The forbidden key names for one client: baseline plus templates, minus public and excluded keys. */
export function serverKeysFor(root, clientDir) {
  const keys = new Set(BASELINE_SERVER_KEYS);
  for (const template of [
    join(root, TEMPLATE_BASENAME),
    join(root, clientDir, TEMPLATE_BASENAME),
  ]) {
    if (!existsSync(template)) continue;
    for (const key of templateKeys(readFileSync(template, 'utf8'))) keys.add(key);
  }
  return [...keys]
    .filter((key) => !key.startsWith(PUBLIC_PREFIX) && !EXCLUDED_KEYS.includes(key))
    .sort();
}

/** A key as a whole word: `APP_ENV` inside `PUBLIC_APP_ENV` does not count. */
function keyPattern(key) {
  return new RegExp(`(?<![A-Za-z0-9_])${key}(?![A-Za-z0-9_])`);
}

const BUILD_TIME_PATTERN = new RegExp(`(?<![A-Za-z0-9_])${BUILD_TIME_PREFIX}`);

/** Findings for the text of one build output file; the text never leaves this function. */
export function inspectText(path, text, keys) {
  const findings = [];
  for (const key of keys) {
    if (keyPattern(key).test(text)) findings.push({ code: 'BUNDLE_SERVER_KEY', path, name: key });
  }
  if (BUILD_TIME_PATTERN.test(text)) {
    findings.push({ code: 'BUNDLE_BUILD_TIME_KEY', path, name: BUILD_TIME_PREFIX });
  }
  for (const { name, pattern } of CONTENT_PATTERNS) {
    if (pattern.test(text)) findings.push({ code: 'BUNDLE_CREDENTIAL_MATERIAL', path, name });
  }
  return findings;
}

function listFiles(dir, out) {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const entry of entries) {
    const absolute = join(dir, entry.name);
    if (entry.isDirectory()) listFiles(absolute, out);
    else if (entry.isFile()) out.push(absolute);
  }
  return out;
}

const toPosix = (path) => path.split(sep).join('/');

/** Inspects one client's browser output. */
export function inspectClient(root, clientDir) {
  const staticDir = join(root, clientDir, STATIC_OUTPUT);
  const outputPath = toPosix(join(clientDir, STATIC_OUTPUT));
  if (!existsSync(staticDir)) {
    return {
      client: clientDir,
      files: 0,
      binarySkipped: 0,
      keys: [],
      findings: [
        {
          code: 'BUNDLE_OUTPUT_MISSING',
          path: outputPath,
          name: 'browser build output is missing; run pnpm build first',
        },
      ],
    };
  }
  const keys = serverKeysFor(root, clientDir);
  const findings = [];
  let binary = 0;
  const files = listFiles(staticDir, []);
  for (const absolute of files) {
    const path = toPosix(relative(root, absolute));
    let buffer;
    try {
      buffer = readFileSync(absolute);
    } catch (error) {
      const code = error && typeof error.code === 'string' ? error.code : 'unreadable';
      findings.push({ code: 'BUNDLE_SCAN_FAILED', path, name: `file unreadable (${code})` });
      continue;
    }
    if (looksBinary(buffer)) {
      binary += 1;
      continue;
    }
    findings.push(...inspectText(path, buffer.toString('utf8'), keys));
  }
  return { client: clientDir, files: files.length, binarySkipped: binary, keys, findings };
}

/** Inspects every approved web client, or the `clients` given. */
export function inspectBundles({ root: rootInput, clients }) {
  const root = resolve(rootInput);
  const dirs = clients && clients.length > 0 ? clients : webClientDirs();
  const results = dirs.map((dir) => inspectClient(root, dir));
  const findings = results.flatMap((entry) => entry.findings);
  const failed = findings.some(
    (finding) => finding.code === 'BUNDLE_OUTPUT_MISSING' || finding.code === 'BUNDLE_SCAN_FAILED',
  );
  return {
    requirement: REQUIREMENT,
    root,
    ok: findings.length === 0,
    failed,
    baseline: [...BASELINE_SERVER_KEYS],
    clients: results,
    findings,
  };
}

/** `CODE [path] name`: the only shape a finding is ever printed in. */
export function formatFinding(finding) {
  return `${finding.code} [${finding.path}] ${finding.name}`;
}

function usage() {
  return [
    `${REQUIREMENT} browser-bundle inspection`,
    '',
    'Usage: node scripts/check-browser-bundles.mjs [--root <dir>] [--client <dir>]... [--json]',
    '',
    '  --root <dir>    repository root (default: current directory)',
    '  --client <dir>  inspect only this client directory, relative to the root; repeatable',
    '  --json          print the full result as JSON instead of human-readable lines',
    '  --help          show this message',
    '',
    'Run after pnpm build; a client without .next/static fails closed.',
  ].join('\n');
}

export function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: 'string', default: process.cwd() },
      client: { type: 'string', multiple: true, default: [] },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(usage());
    return 0;
  }

  const outcome = inspectBundles({ root: values.root, clients: values.client });
  if (values.json) {
    console.log(JSON.stringify(outcome, null, 2));
  } else {
    for (const finding of outcome.findings) {
      console.error(`${REQUIREMENT} FAIL ${formatFinding(finding)}`);
    }
    if (outcome.ok) {
      const files = outcome.clients.reduce((sum, entry) => sum + entry.files, 0);
      const binary = outcome.clients.reduce((sum, entry) => sum + entry.binarySkipped, 0);
      console.log(
        `${REQUIREMENT} OK browser build output of ${outcome.clients.length} web client(s) carries no server-only key name, build-time key or governed credential material (${files} files, ${binary} binary skipped)`,
      );
    } else if (outcome.failed) {
      console.error(`${REQUIREMENT} FAIL browser build output could not be inspected completely`);
    } else {
      console.error(
        `${REQUIREMENT} FAIL ${outcome.findings.length} finding(s) in browser build output`,
      );
    }
  }
  if (outcome.ok) return 0;
  return outcome.failed ? 2 : 1;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`${REQUIREMENT} ERROR ${error.message}`);
    console.error(usage());
    process.exitCode = 2;
  }
}
