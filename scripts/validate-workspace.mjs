#!/usr/bin/env node
/**
 * FIX-REPO-001 workspace validator.
 *
 * Validates the monorepo structure and toolchain pins against the Repository & Workspace
 * Specification (docs/06-build/repository-workspace-specification.md) and the approved layout.
 * It is intentionally dependency-free so it can run before any workspace package exists.
 *
 *   node scripts/validate-workspace.mjs [--root <dir>] [--json]
 *
 * Exit codes: 0 valid, 1 findings, 2 usage or unexpected error.
 * Every finding carries a stable machine-readable code (see scripts/README.md).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const REQUIREMENT = 'FIX-REPO-001';

/** Only these globs may appear in pnpm-workspace.yaml (specification section 2). */
export const APPROVED_WORKSPACE_GLOBS = Object.freeze([
  'apps/*',
  'domains/*',
  'platform/*',
  'packages/*',
  'contracts/*',
  'tests/*',
]);

/** Top-level directories that must exist (specification section 2). */
export const REQUIRED_TOP_LEVEL_DIRS = Object.freeze([
  'apps',
  'domains',
  'platform',
  'contracts',
  'packages',
  'docs',
  'tests',
  'scripts',
]);

export const REQUIRED_ROOT_FILES = Object.freeze([
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'turbo.json',
  '.nvmrc',
  '.gitignore',
]);

/**
 * Root command contract (specification section 9) restricted to the commands FIX-REPO-001
 * implements. Commands owned by later requirements (db:migrate, db:validate,
 * contracts:validate, events:validate) are added to this list by those requirements.
 */
export const REQUIRED_ROOT_SCRIPTS = Object.freeze([
  'lint',
  'format',
  'format:check',
  'typecheck',
  'test',
  'test:architecture',
  'test:integration',
  'test:contract',
  'test:e2e',
  'build',
  'dev',
  'workspace:validate',
  'workspace:test',
]);

export const REQUIRED_PNPM_SETTINGS = Object.freeze({ engineStrict: 'true', saveExact: 'true' });

/** Environment files must never be committed; templates must stay committable. */
export const REQUIRED_GITIGNORE_PATTERNS = Object.freeze(['.env', '.env.*', '!.env.example']);

export const PACKAGE_SCOPE = '@fixora/';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.turbo',
  'dist',
  'build',
  'coverage',
  '.next',
]);
const EXACT_VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const PNPM_EXACT_PIN = /^pnpm@\d+\.\d+\.\d+$/;

function readText(root, rel) {
  return readFileSync(join(root, rel), 'utf8');
}

function readJson(root, rel) {
  return JSON.parse(readText(root, rel));
}

function isDir(path) {
  return existsSync(path) && statSync(path).isDirectory();
}

/**
 * Minimal reader for pnpm-workspace.yaml: the `packages:` block list and top-level scalar
 * settings. It deliberately supports only the shape this repository uses.
 */
export function parseWorkspaceYaml(text) {
  const packages = [];
  const settings = {};
  let inPackages = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trimEnd();
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages && /^\s+-\s+/.test(line)) {
      packages.push(line.replace(/^\s+-\s+/, '').replace(/^["']|["']$/g, ''));
      continue;
    }
    inPackages = false;
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (match) settings[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
  return { packages, settings };
}

/** Yields repository-relative paths of every package.json below `dir`, skipping ignored dirs. */
function* walkPackageJsons(root, dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) yield* walkPackageJsons(root, full);
    } else if (entry.name === 'package.json') {
      yield full
        .slice(root.length + 1)
        .split('\\')
        .join('/');
    }
  }
}

/**
 * Validate the workspace rooted at `rootInput`.
 * @returns {{ requirement: string, ok: boolean, root: string, rules: number,
 *            packages: string[], findings: {code: string, message: string, path?: string}[],
 *            context: {node: string, platform: string} }}
 */
export function validateWorkspace(rootInput) {
  const root = resolve(rootInput);
  const findings = [];
  const packages = [];
  let rules = 0;
  const fail = (code, message, path) => {
    findings.push(path ? { code, message, path } : { code, message });
  };

  // Rule: required root files exist.
  rules += 1;
  for (const file of REQUIRED_ROOT_FILES) {
    if (!existsSync(join(root, file)))
      fail('REPO_ROOT_FILE_MISSING', 'required root file is missing', file);
  }

  // Rule: required top-level directories exist.
  rules += 1;
  for (const dir of REQUIRED_TOP_LEVEL_DIRS) {
    if (!isDir(join(root, dir)))
      fail('REPO_TOP_LEVEL_DIR_MISSING', 'required top-level directory is missing', dir);
  }

  let pkg = null;
  if (existsSync(join(root, 'package.json'))) {
    try {
      pkg = readJson(root, 'package.json');
    } catch (error) {
      fail(
        'REPO_ROOT_FILE_INVALID',
        `package.json is not valid JSON: ${error.message}`,
        'package.json',
      );
    }
  }

  let turbo = null;
  if (existsSync(join(root, 'turbo.json'))) {
    try {
      turbo = readJson(root, 'turbo.json');
    } catch (error) {
      fail(
        'REPO_ROOT_FILE_INVALID',
        `turbo.json is not valid JSON: ${error.message}`,
        'turbo.json',
      );
    }
  }

  if (pkg) {
    // Rule: the root is private and never publishable.
    rules += 1;
    if (pkg.private !== true) {
      fail('REPO_ROOT_NOT_PRIVATE', 'root package.json must set "private": true', 'package.json');
    }

    // Rule: pnpm is pinned to an exact version.
    rules += 1;
    if (typeof pkg.packageManager !== 'string' || !PNPM_EXACT_PIN.test(pkg.packageManager)) {
      fail(
        'REPO_PACKAGE_MANAGER_PIN',
        `packageManager must be an exact pin of the form pnpm@x.y.z (found ${JSON.stringify(pkg.packageManager)})`,
        'package.json',
      );
    }

    // Rule: Node is pinned once in .nvmrc and mirrored exactly by engines and devEngines.
    rules += 1;
    if (existsSync(join(root, '.nvmrc'))) {
      const nvmrc = readText(root, '.nvmrc').trim();
      const version = EXACT_VERSION.exec(nvmrc);
      if (!version) {
        fail(
          'REPO_NODE_PIN',
          `.nvmrc must contain an exact Node version x.y.z (found ${JSON.stringify(nvmrc)})`,
          '.nvmrc',
        );
      } else {
        const expectedRange = `>=${nvmrc} <${Number(version[1]) + 1}`;
        const engines = pkg.engines?.node;
        if (engines !== expectedRange) {
          fail(
            'REPO_NODE_PIN',
            `engines.node must be ${JSON.stringify(expectedRange)} to match .nvmrc (found ${JSON.stringify(engines)})`,
            'package.json',
          );
        }
        const runtime = pkg.devEngines?.runtime;
        const runtimeOk =
          runtime &&
          runtime.name === 'node' &&
          runtime.version === nvmrc &&
          runtime.onFail === 'download';
        if (!runtimeOk) {
          fail(
            'REPO_NODE_PIN',
            `devEngines.runtime must be { "name": "node", "version": "${nvmrc}", "onFail": "download" } to match .nvmrc`,
            'package.json',
          );
        }
      }
    }

    // Rule: the root command contract is present.
    rules += 1;
    const scripts = pkg.scripts ?? {};
    for (const name of REQUIRED_ROOT_SCRIPTS) {
      if (typeof scripts[name] !== 'string' || !scripts[name].trim()) {
        fail(
          'REPO_ROOT_SCRIPT_MISSING',
          `root script "${name}" from the root command contract is missing`,
          'package.json',
        );
      }
    }

    // Rule: every root script that delegates to Turborepo names a task turbo.json defines.
    if (turbo) {
      rules += 1;
      const tasks = turbo.tasks ?? {};
      for (const [name, command] of Object.entries(scripts)) {
        for (const match of String(command).matchAll(/\bturbo run ([\w:.-]+)/g)) {
          if (!Object.hasOwn(tasks, match[1])) {
            fail(
              'REPO_TURBO_TASK_MISSING',
              `root script "${name}" runs turbo task "${match[1]}" which turbo.json does not define`,
              'turbo.json',
            );
          }
        }
      }
    }
  }

  if (existsSync(join(root, 'pnpm-workspace.yaml'))) {
    const { packages: globs, settings } = parseWorkspaceYaml(readText(root, 'pnpm-workspace.yaml'));

    // Rule: workspace globs are exactly the approved set.
    rules += 1;
    const expected = [...APPROVED_WORKSPACE_GLOBS].sort();
    const actual = [...globs].sort();
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      fail(
        'REPO_WORKSPACE_GLOBS',
        `pnpm-workspace.yaml packages must be exactly [${APPROVED_WORKSPACE_GLOBS.join(', ')}] (found [${globs.join(', ')}])`,
        'pnpm-workspace.yaml',
      );
    }

    // Rule: strict, exact dependency settings are on.
    rules += 1;
    for (const [key, value] of Object.entries(REQUIRED_PNPM_SETTINGS)) {
      if (settings[key] !== value) {
        fail(
          'REPO_PNPM_SETTING',
          `pnpm-workspace.yaml must set ${key}: ${value} (found ${JSON.stringify(settings[key])})`,
          'pnpm-workspace.yaml',
        );
      }
    }
  }

  if (existsSync(join(root, '.gitignore'))) {
    // Rule: environment files are ignored, templates are not.
    rules += 1;
    const lines = new Set(
      readText(root, '.gitignore')
        .split(/\r?\n/)
        .map((line) => line.trim()),
    );
    for (const pattern of REQUIRED_GITIGNORE_PATTERNS) {
      if (!lines.has(pattern))
        fail(
          'REPO_GITIGNORE_PATTERN_MISSING',
          `.gitignore must contain the pattern "${pattern}"`,
          '.gitignore',
        );
    }
  }

  // Rule: every package.json lives exactly at <approved-dir>/<name>/package.json and uses the scope.
  rules += 1;
  const approvedDirs = [...new Set(APPROVED_WORKSPACE_GLOBS.map((glob) => glob.split('/')[0]))];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name)) continue;
    const top = entry.name;
    const topPath = join(root, top);

    if (!approvedDirs.includes(top)) {
      for (const nested of walkPackageJsons(root, topPath)) {
        fail(
          'REPO_PACKAGE_OUTSIDE_WORKSPACE',
          `package.json found outside the approved workspace directories [${approvedDirs.join(', ')}]`,
          nested,
        );
      }
      continue;
    }

    if (existsSync(join(topPath, 'package.json'))) {
      fail(
        'REPO_PACKAGE_OUTSIDE_WORKSPACE',
        `package.json may not sit directly in ${top}/; workspace packages live at ${top}/<name>/package.json`,
        `${top}/package.json`,
      );
    }

    for (const child of readdirSync(topPath, { withFileTypes: true })) {
      if (!child.isDirectory() || IGNORED_DIRS.has(child.name)) continue;
      const rel = `${top}/${child.name}`;
      const pkgDir = join(topPath, child.name);
      if (!existsSync(join(pkgDir, 'package.json'))) {
        for (const nested of walkPackageJsons(root, pkgDir)) {
          fail(
            'REPO_PACKAGE_OUTSIDE_WORKSPACE',
            `package.json found at an unsupported depth; workspace packages live exactly at ${top}/<name>/package.json`,
            nested,
          );
        }
        continue;
      }
      packages.push(rel);
      try {
        const workspacePkg = readJson(root, `${rel}/package.json`);
        if (typeof workspacePkg.name !== 'string' || !workspacePkg.name) {
          fail(
            'REPO_PACKAGE_NAME_MISSING',
            'workspace package has no "name"',
            `${rel}/package.json`,
          );
        } else if (!workspacePkg.name.startsWith(PACKAGE_SCOPE)) {
          fail(
            'REPO_PACKAGE_SCOPE',
            `workspace package name "${workspacePkg.name}" must use the ${PACKAGE_SCOPE} scope`,
            `${rel}/package.json`,
          );
        }
      } catch (error) {
        fail(
          'REPO_PACKAGE_JSON_INVALID',
          `package.json is not valid JSON: ${error.message}`,
          `${rel}/package.json`,
        );
      }
    }
  }

  return {
    requirement: REQUIREMENT,
    ok: findings.length === 0,
    root,
    rules,
    packages: packages.sort(),
    findings,
    context: { node: process.version, platform: process.platform },
  };
}

function usage() {
  return [
    `${REQUIREMENT} workspace validator`,
    '',
    'Usage: node scripts/validate-workspace.mjs [--root <dir>] [--json]',
    '',
    '  --root <dir>  repository root to validate (default: current directory)',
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

  const result = validateWorkspace(values.root);
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const finding of result.findings) {
      const where = finding.path ? `[${finding.path}] ` : '';
      console.error(`${REQUIREMENT} FAIL ${finding.code} ${where}${finding.message}`);
    }
    if (result.ok) {
      console.log(
        `${REQUIREMENT} OK workspace structure valid (${result.rules} rules, ${result.packages.length} workspace packages, node ${result.context.node})`,
      );
    } else {
      console.error(`${REQUIREMENT} FAIL ${result.findings.length} finding(s) in ${result.root}`);
    }
  }
  return result.ok ? 0 : 1;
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
