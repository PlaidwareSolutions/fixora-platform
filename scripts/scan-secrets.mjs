#!/usr/bin/env node
/**
 * FIX-SEC-001 tracked-file secret scanner.
 *
 * Scans every file in the git index (tracked and staged files, the set a commit would carry)
 * against the governed secret-leakage patterns of `secret-patterns.mjs`, the environment-template
 * rules, and the file-name rules for environment and key files. Zero third-party dependencies;
 * git is invoked on the command line. Runs as the second step of `pnpm lint`.
 *
 *   node scripts/scan-secrets.mjs [--root <dir>] [--json]
 *
 * Findings name a path, a line number, a stable code and a pattern name. They never contain the
 * matched value, the offending line or any file content, so the scanner's own output is safe to
 * paste into a review. Representative, not exhaustive: a clean run means that no tracked material
 * matches the governed patterns, nothing more. Git history is not scanned.
 *
 * Fails closed: when git is unavailable, the index cannot be listed or a tracked file cannot be
 * read, the result is `SECRET_SCAN_FAILED` and exit code 2, never a pass.
 *
 * Exit codes: 0 clean, 1 findings, 2 the scan could not see everything or usage error.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  CONTENT_PATTERNS,
  SECRET_CODES,
  contentFindings,
  isKeyFile,
  isTemplateFile,
  isTrackedEnvFile,
  looksBinary,
  templateLineFinding,
} from './secret-patterns.mjs';

export const REQUIREMENT = 'FIX-SEC-001';

/** The one claim a clean run supports. */
export const CLEAN_MESSAGE = 'no tracked material matches the governed secret-leakage patterns';

/**
 * The files git would commit: the index, as NUL-separated paths. Staged additions are included;
 * untracked and ignored files are not. Throws when git cannot answer.
 */
export function listIndexedFiles(root) {
  const out = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\0').filter((path) => path !== '');
}

/** Findings for a path by its name alone; content is not consulted. */
export function scanPath(path) {
  const findings = [];
  if (isTrackedEnvFile(path)) {
    findings.push({ code: 'SECRET_ENV_FILE_TRACKED', path, name: 'environment file' });
  }
  if (isKeyFile(path)) {
    findings.push({ code: 'SECRET_KEY_FILE_TRACKED', path, name: 'key or certificate file' });
  }
  return findings;
}

/** Findings for the text of one file, line by line; the text never leaves this function. */
export function scanContent(path, text) {
  const findings = [];
  const template = isTemplateFile(path);
  text.split(/\r?\n/).forEach((line, index) => {
    const lineNumber = index + 1;
    if (template) {
      const finding = templateLineFinding(line);
      if (finding !== null) findings.push({ ...finding, path, line: lineNumber });
    }
    for (const finding of contentFindings(line)) {
      findings.push({ ...finding, path, line: lineNumber });
    }
  });
  return findings;
}

/**
 * Scans the git index of `root`. The result lists every finding, the number of files seen and the
 * number of binary files whose content was skipped. `ok` is true only when nothing was found and
 * nothing failed.
 */
export function scanIndex(rootInput) {
  const root = resolve(rootInput);
  const findings = [];
  let paths;
  try {
    paths = listIndexedFiles(root);
  } catch (error) {
    findings.push({
      code: 'SECRET_SCAN_FAILED',
      path: '.',
      name: `git index unavailable (${describeError(error)})`,
    });
    return result(root, findings, 0, 0);
  }

  let binary = 0;
  for (const path of paths) {
    findings.push(...scanPath(path));
    let buffer;
    try {
      buffer = readFileSync(join(root, path));
    } catch (error) {
      findings.push({
        code: 'SECRET_SCAN_FAILED',
        path,
        name: `tracked file unreadable (${describeError(error)})`,
      });
      continue;
    }
    if (looksBinary(buffer)) {
      binary += 1;
      continue;
    }
    findings.push(...scanContent(path, buffer.toString('utf8')));
  }
  return result(root, findings, paths.length, binary);
}

function describeError(error) {
  const code = error && typeof error.code === 'string' ? error.code : null;
  if (code === 'ENOENT') return 'ENOENT';
  const message = error instanceof Error ? error.message : String(error);
  // Only the first line, and never a file's content: git prints its own diagnostics here.
  return message.split('\n')[0].slice(0, 200);
}

function result(root, findings, files, binary) {
  const failed = findings.some((finding) => finding.code === 'SECRET_SCAN_FAILED');
  return {
    requirement: REQUIREMENT,
    root,
    ok: findings.length === 0,
    failed,
    files,
    binarySkipped: binary,
    patterns: CONTENT_PATTERNS.length,
    codes: [...SECRET_CODES],
    findings,
  };
}

/** `CODE [path:line] name`: the only shape a finding is ever printed in. */
export function formatFinding(finding) {
  const where = finding.line === undefined ? finding.path : `${finding.path}:${finding.line}`;
  return `${finding.code} [${where}] ${finding.name}`;
}

function usage() {
  return [
    `${REQUIREMENT} tracked-file secret scanner`,
    '',
    'Usage: node scripts/scan-secrets.mjs [--root <dir>] [--json]',
    '',
    '  --root <dir>  repository root whose git index is scanned (default: current directory)',
    '  --json        print the full result as JSON instead of human-readable lines',
    '  --help        show this message',
  ].join('\n');
}

export function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: 'string', default: process.cwd() },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(usage());
    return 0;
  }

  const outcome = scanIndex(values.root);
  if (values.json) {
    console.log(JSON.stringify(outcome, null, 2));
  } else {
    for (const finding of outcome.findings) {
      console.error(`${REQUIREMENT} FAIL ${formatFinding(finding)}`);
    }
    if (outcome.ok) {
      console.log(
        `${REQUIREMENT} OK ${CLEAN_MESSAGE} (${outcome.files} indexed files, ${outcome.binarySkipped} binary skipped, ${outcome.patterns} content patterns)`,
      );
    } else if (outcome.failed) {
      console.error(
        `${REQUIREMENT} FAIL the scan could not see every tracked file in ${outcome.root}`,
      );
    } else {
      console.error(`${REQUIREMENT} FAIL ${outcome.findings.length} finding(s) in ${outcome.root}`);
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
