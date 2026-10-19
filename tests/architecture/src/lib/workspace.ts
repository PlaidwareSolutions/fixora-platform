import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  IGNORED_DIRECTORIES,
  NODE_PRESET,
  type PackageKind,
  WEB_CLIENT_PRESET,
  WORKSPACE_DIRECTORIES,
} from './constants.js';
import { compareStrings, errorMessage, isRecord } from './util.js';

export interface WorkspacePackage {
  /** Unabridged metadata: strict provider graphs union every supported export condition. */
  readonly rawExports?: unknown;
  readonly manifestImports?: unknown;
  readonly scripts?: Readonly<Record<string, unknown>>;
  readonly bin?: unknown;
  /** Repository-relative directory, for example `domains/commerce`. */
  readonly dir: string;
  readonly absolute: string;
  readonly kind: PackageKind;
  readonly name: string;
  /**
   * Subpaths of the exports map: `''` for `"."`, `'events'` for `"./events"`. `null` when the
   * manifest declares no exports map at all.
   */
  readonly exportsSubpaths: ReadonlySet<string> | null;
  /**
   * Subpath to the target file the exports map names for it, for example `''` to
   * `./dist/index.js`; a subpath whose target cannot be read as a path is absent. `null` when the
   * manifest declares no exports map at all (FIX-SEC-001).
   */
  readonly exportsTargets: ReadonlyMap<string, string> | null;
  /** The `extends` value of `tsconfig.json` when it is a string; `null` without one. */
  readonly tsconfigPreset: string | null;
  /** True for a deployable that extends the Next.js preset: a browser-facing client. */
  readonly webClient: boolean;
  /** True for a package that extends the Node.js preset: server-only code (FIX-SEC-001). */
  readonly nodeOnly: boolean;
  /** Package names from every dependency field of package.json. */
  readonly dependencyNames: readonly string[];
}

export interface WorkspaceProblem {
  readonly path: string;
  readonly message: string;
}

export interface WorkspaceDiscovery {
  readonly packages: readonly WorkspacePackage[];
  /** Manifests that could not be read. The scan fails closed on any. */
  readonly problems: readonly WorkspaceProblem[];
}

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

/** The conditions whose target counts as the entry of a subpath, in order of preference. */
const ENTRY_CONDITIONS = ['default', 'import'] as const;

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

/** Normalises an `exports` field to the set of importable subpaths. */
export function exportsSubpathsOf(exports: unknown): ReadonlySet<string> | null {
  if (exports === undefined || exports === null) return null;
  if (typeof exports === 'string') return new Set(['']);
  if (!isRecord(exports)) return null;
  const subpaths = new Set<string>();
  for (const key of Object.keys(exports)) {
    if (key === '.') subpaths.add('');
    else if (key.startsWith('./')) subpaths.add(key.slice(2));
    // Condition keys at the top level ("import", "default") describe "." only.
    else subpaths.add('');
  }
  return subpaths;
}

/** The target path of one exports entry: a string, or its `default` or `import` condition. */
function entryTarget(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return null;
  for (const condition of ENTRY_CONDITIONS) {
    const target = value[condition];
    if (typeof target === 'string') return target;
  }
  return null;
}

/**
 * Normalises an `exports` field to the target each subpath resolves to. Only the shapes this
 * repository uses are read: a string, subpath keys with a string or a conditions object, or
 * top-level conditions describing `"."`. Anything else is left out, so a later lookup fails
 * closed rather than guessing (FIX-SEC-001).
 */
export function exportsTargetsOf(exports: unknown): ReadonlyMap<string, string> | null {
  if (exports === undefined || exports === null) return null;
  if (typeof exports === 'string') return new Map([['', exports]]);
  if (!isRecord(exports)) return null;
  const targets = new Map<string, string>();
  let subpathKeys = false;
  for (const [key, value] of Object.entries(exports)) {
    if (key !== '.' && !key.startsWith('./')) continue;
    subpathKeys = true;
    const target = entryTarget(value);
    if (target !== null) targets.set(key === '.' ? '' : key.slice(2), target);
  }
  if (!subpathKeys) {
    const target = entryTarget(exports);
    if (target !== null) targets.set('', target);
  }
  return targets;
}

function readPackage(
  root: string,
  dir: string,
  kind: PackageKind,
  problems: WorkspaceProblem[],
): WorkspacePackage | null {
  const absolute = join(root, dir);
  const manifestPath = `${dir}/package.json`;
  let manifest: unknown;
  try {
    manifest = readJson(join(absolute, 'package.json'));
  } catch (error) {
    problems.push({
      path: manifestPath,
      message: `package.json cannot be read: ${errorMessage(error)}`,
    });
    return null;
  }
  if (!isRecord(manifest) || typeof manifest.name !== 'string' || manifest.name.trim() === '') {
    problems.push({ path: manifestPath, message: 'package.json has no "name"' });
    return null;
  }
  const dependencyNames: string[] = [];
  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = manifest[field];
    if (isRecord(dependencies)) dependencyNames.push(...Object.keys(dependencies));
  }
  let tsconfigPreset: string | null = null;
  const tsconfigPath = join(absolute, 'tsconfig.json');
  if (existsSync(tsconfigPath)) {
    try {
      const tsconfig = readJson(tsconfigPath);
      if (isRecord(tsconfig) && typeof tsconfig.extends === 'string') {
        tsconfigPreset = tsconfig.extends;
      }
    } catch (error) {
      problems.push({
        path: `${dir}/tsconfig.json`,
        message: `tsconfig.json cannot be read: ${errorMessage(error)}`,
      });
      return null;
    }
  }
  return {
    rawExports: manifest.exports,
    manifestImports: manifest.imports,
    scripts: isRecord(manifest.scripts) ? manifest.scripts : {},
    bin: manifest.bin,
    dir,
    absolute,
    kind,
    name: manifest.name,
    exportsSubpaths: exportsSubpathsOf(manifest.exports),
    exportsTargets: exportsTargetsOf(manifest.exports),
    tsconfigPreset,
    webClient: kind === 'app' && tsconfigPreset === WEB_CLIENT_PRESET,
    nodeOnly: tsconfigPreset === NODE_PRESET,
    dependencyNames,
  };
}

/** Every workspace package: one level below the approved workspace directories, with a package.json. */
export function discoverWorkspace(root: string): WorkspaceDiscovery {
  const packages: WorkspacePackage[] = [];
  const problems: WorkspaceProblem[] = [];
  for (const [directory, kind] of Object.entries(WORKSPACE_DIRECTORIES)) {
    const parent = join(root, directory);
    if (!existsSync(parent)) continue;
    if (lstatSync(parent).isSymbolicLink()) {
      problems.push({ path: directory, message: 'workspace root symlink is unsupported' });
      continue;
    }
    let entries;
    try {
      entries = readdirSync(parent, { withFileTypes: true }).sort((left, right) =>
        compareStrings(left.name, right.name),
      );
    } catch (error) {
      problems.push({
        path: directory,
        message: `workspace directory cannot be enumerated: ${errorMessage(error)}`,
      });
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() && !IGNORED_DIRECTORIES.has(entry.name)) {
        problems.push({
          path: `${directory}/${entry.name}`,
          message: 'workspace package symlink is unsupported',
        });
        continue;
      }
      if (!entry.isDirectory() || IGNORED_DIRECTORIES.has(entry.name)) continue;
      try {
        if (!readdirSync(join(parent, entry.name)).includes('package.json')) continue;
      } catch (error) {
        problems.push({
          path: `${directory}/${entry.name}`,
          message: `workspace package cannot be enumerated: ${errorMessage(error)}`,
        });
        continue;
      }
      const pkg = readPackage(root, `${directory}/${entry.name}`, kind, problems);
      if (pkg !== null) packages.push(pkg);
    }
  }
  return { packages, problems };
}
