import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  IGNORED_DIRECTORIES,
  type PackageKind,
  WEB_CLIENT_PRESET,
  WORKSPACE_DIRECTORIES,
} from './constants.js';
import { compareStrings, errorMessage, isRecord } from './util.js';

export interface WorkspacePackage {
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
  /** True for a deployable that extends the Next.js preset: a browser-facing client. */
  readonly webClient: boolean;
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
  let webClient = false;
  const tsconfigPath = join(absolute, 'tsconfig.json');
  if (kind === 'app' && existsSync(tsconfigPath)) {
    try {
      const tsconfig = readJson(tsconfigPath);
      webClient = isRecord(tsconfig) && tsconfig.extends === WEB_CLIENT_PRESET;
    } catch (error) {
      problems.push({
        path: `${dir}/tsconfig.json`,
        message: `tsconfig.json cannot be read: ${errorMessage(error)}`,
      });
      return null;
    }
  }
  return {
    dir,
    absolute,
    kind,
    name: manifest.name,
    exportsSubpaths: exportsSubpathsOf(manifest.exports),
    webClient,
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
    const entries = readdirSync(parent, { withFileTypes: true }).sort((left, right) =>
      compareStrings(left.name, right.name),
    );
    for (const entry of entries) {
      if (!entry.isDirectory() || IGNORED_DIRECTORIES.has(entry.name)) continue;
      if (!existsSync(join(parent, entry.name, 'package.json'))) continue;
      const pkg = readPackage(root, `${directory}/${entry.name}`, kind, problems);
      if (pkg !== null) packages.push(pkg);
    }
  }
  return { packages, problems };
}
