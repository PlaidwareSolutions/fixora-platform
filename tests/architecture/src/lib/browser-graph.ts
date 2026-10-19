import { basename, dirname, extname, join } from 'node:path';
import ts from 'typescript';

import { BROWSER_ENTRY_BASENAMES, PAGES_DIRECTORIES } from './constants.js';
import { createParseProgram } from './imports.js';
import { type ImportEdge, type ScanResult, edgeLocation } from './scan.js';
import { serverOnlyReason } from './server-only.js';
import type { SourceFile } from './source-files.js';
import { type Violation, violation } from './violation.js';
import type { WorkspacePackage } from './workspace.js';
import { PROVIDER_SDKS } from './provider-sdks.js';
import type { ProviderSdkRegistration } from './provider-sdks.js';

/**
 * The browser-bound modules of a web client (FIX-SEC-001): a static, conservative model of what
 * Next.js ships to the browser. Roots are the modules whose directive prologue says
 * `'use client'`, the `instrumentation-client` entry, and every module under a `pages/`
 * directory. From a root the graph follows every static import and re-export, within the client
 * and into the workspace packages it imports through their exports maps, and stops only at a
 * server-only target (reported by the rule) or a third-party module (not inspected). A
 * `'use server'` directive on an intermediate module does not stop the walk: the suite does not
 * model Next.js server-action or bundler semantics and treats the reachable code as browser-bound.
 * Type-only imports are exempt because they are erased before bundling.
 *
 * Anything that cannot be mapped to a scanned source file, a relative module that does not exist
 * or a workspace entry whose exports target cannot be followed, is `ARCH_SCAN_FAILED`: the graph
 * is incomplete, so it fails closed.
 */
export type BrowserRootReason =
  "'use client' directive" | 'instrumentation-client entry' | 'pages directory';

export interface BrowserModule {
  readonly file: SourceFile;
  /** The root this module was reached from; the module itself for a root. */
  readonly root: SourceFile;
  readonly reason: BrowserRootReason;
  /** The browser-bound module that imported this one; `null` for a root. */
  readonly via: SourceFile | null;
}

export interface BrowserEdge {
  readonly module: BrowserModule;
  readonly edge: ImportEdge;
}

export interface BrowserGraph {
  readonly pkg: WorkspacePackage;
  /** Browser-bound modules by repository-relative path, roots included. */
  readonly modules: ReadonlyMap<string, BrowserModule>;
  /** The import edges leaving browser-bound modules, type-only imports excluded. */
  readonly edges: readonly BrowserEdge[];
  readonly failures: readonly Violation[];
}

/** True when the directive prologue of a module contains `'use client'`. */
export function hasUseClientDirective(sourceFile: ts.SourceFile): boolean {
  for (const statement of sourceFile.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    if (statement.expression.text === 'use client') return true;
  }
  return false;
}

/** The path-based root reason of a file inside its package, or `null`. */
export function browserEntryReason(file: SourceFile): BrowserRootReason | null {
  const inside = file.path.slice(file.pkg.dir.length + 1);
  const directory = dirname(inside);
  const stem = basename(inside, extname(inside));
  if (BROWSER_ENTRY_BASENAMES.includes(stem) && (directory === '.' || directory === 'src')) {
    return 'instrumentation-client entry';
  }
  if (PAGES_DIRECTORIES.some((pages) => inside.startsWith(`${pages}/`))) {
    return 'pages directory';
  }
  return null;
}

export type Resolution =
  | { readonly kind: 'module'; readonly file: SourceFile }
  /** A stylesheet, image, JSON or other non-module file; not inspected by the graph. */
  | { readonly kind: 'asset' }
  | { readonly kind: 'unresolved'; readonly reason: string };

const TS_EXTENSIONS: readonly string[] = ['.ts', '.tsx', '.mts', '.cts'];
const BARE_CANDIDATES: readonly string[] = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];
/** An emitted-JavaScript extension in a specifier and the source extensions it may stand for. */
const JS_TO_SOURCE: ReadonlyMap<string, readonly string[]> = new Map([
  ['.js', ['.ts', '.tsx', '.js', '.jsx']],
  ['.jsx', ['.tsx', '.jsx']],
  ['.mjs', ['.mts', '.mjs']],
  ['.cjs', ['.cts', '.cjs']],
]);

/**
 * Maps the absolute path a relative specifier resolves to onto a scanned source file. A `.js`
 * specifier stands for its `.ts` source (nodenext), a bare specifier tries every source
 * extension and an index file, and an extension the scanner does not parse is an asset.
 */
export function resolveRelativeModule(
  absolute: string,
  files: ReadonlyMap<string, SourceFile>,
): Resolution {
  const extension = extname(absolute);
  let candidates: readonly string[];
  if (extension === '') {
    candidates = [
      ...BARE_CANDIDATES.map((ext) => `${absolute}${ext}`),
      ...BARE_CANDIDATES.map((ext) => join(absolute, `index${ext}`)),
    ];
  } else if (TS_EXTENSIONS.includes(extension)) {
    candidates = [absolute];
  } else {
    const sources = JS_TO_SOURCE.get(extension);
    if (sources === undefined) return { kind: 'asset' };
    const stem = absolute.slice(0, -extension.length);
    candidates = sources.map((ext) => `${stem}${ext}`);
  }
  for (const candidate of candidates) {
    const file = files.get(candidate);
    if (file !== undefined) return { kind: 'module', file };
  }
  return { kind: 'unresolved', reason: 'no workspace source file exists at that path' };
}

/**
 * Maps a workspace import to the source file behind the exports target of its subpath: a
 * `./dist/<path>.js` target stands for `src/<path>.ts`; any other target is tried as written.
 * Only this repository's exports shapes are mapped; nothing else is guessed.
 */
export function resolveWorkspaceEntry(
  pkg: WorkspacePackage,
  subpath: string,
  files: ReadonlyMap<string, SourceFile>,
): Resolution {
  if (pkg.exportsTargets === null) {
    return { kind: 'unresolved', reason: `${pkg.name} declares no exports map` };
  }
  const target = pkg.exportsTargets.get(subpath);
  if (target === undefined) {
    return {
      kind: 'unresolved',
      reason: `${pkg.name} has no readable exports target for "${subpath === '' ? '.' : `./${subpath}`}"`,
    };
  }
  const inside = target.startsWith('./') ? target.slice(2) : target;
  const source = inside.startsWith('dist/') ? `src/${inside.slice('dist/'.length)}` : inside;
  const resolved = resolveRelativeModule(join(pkg.absolute, source), files);
  if (resolved.kind === 'unresolved') {
    return {
      kind: 'unresolved',
      reason: `the exports target "${target}" of ${pkg.name} maps to no workspace source file`,
    };
  }
  return resolved;
}

/** The browser-bound modules of one web client, with the edges that leave them. */
export function browserGraph(
  scan: ScanResult,
  pkg: WorkspacePackage,
  registry: readonly ProviderSdkRegistration[] = PROVIDER_SDKS,
): BrowserGraph {
  const failures: Violation[] = [];
  const files = new Map(scan.files.map((file) => [file.absolute, file] as const));
  const edgesByPath = new Map<string, ImportEdge[]>();
  for (const edge of scan.edges) {
    const list = edgesByPath.get(edge.file.path);
    if (list === undefined) edgesByPath.set(edge.file.path, [edge]);
    else list.push(edge);
  }

  const modules = new Map<string, BrowserModule>();
  const queue: BrowserModule[] = [];
  const own = scan.files.filter((file) => file.pkg === pkg);
  if (own.length > 0) {
    const program = createParseProgram(own.map((file) => file.absolute));
    for (const file of own) {
      const sourceFile = program.getSourceFile(file.absolute);
      if (sourceFile === undefined) {
        failures.push(
          violation('ARCH_SCAN_FAILED', 'file was not parsed by the TypeScript compiler', {
            path: file.path,
          }),
        );
        continue;
      }
      const reason = hasUseClientDirective(sourceFile)
        ? "'use client' directive"
        : browserEntryReason(file);
      if (reason === null) continue;
      const root: BrowserModule = { file, root: file, reason, via: null };
      modules.set(file.path, root);
      queue.push(root);
    }
  }

  const edges: BrowserEdge[] = [];
  const enqueue = (from: BrowserModule, file: SourceFile): void => {
    if (modules.has(file.path)) return;
    const next: BrowserModule = { file, root: from.root, reason: from.reason, via: from.file };
    modules.set(file.path, next);
    queue.push(next);
  };
  const failed = (edge: ImportEdge, reason: string): void => {
    failures.push(
      violation(
        'ARCH_SCAN_FAILED',
        `an import of a browser-bound module of ${pkg.name} cannot be followed (${reason}), so the browser graph is incomplete`,
        edgeLocation(edge),
      ),
    );
  };

  // The queue grows while it is iterated; an array iterator sees every element pushed later.
  for (const module of queue) {
    for (const edge of edgesByPath.get(module.file.path) ?? []) {
      if (edge.ref.typeOnly) continue;
      edges.push({ module, edge });
      const { target } = edge;
      if (target.kind === 'relative') {
        const resolved = resolveRelativeModule(target.absolute, files);
        if (resolved.kind === 'module') enqueue(module, resolved.file);
        else if (resolved.kind === 'unresolved') failed(edge, resolved.reason);
      } else if (target.kind === 'workspace') {
        if (serverOnlyReason(edge, registry) !== null) continue; // reported by the rule, never walked
        const resolved = resolveWorkspaceEntry(target.pkg, target.subpath, files);
        if (resolved.kind === 'module') enqueue(module, resolved.file);
        else if (resolved.kind === 'unresolved') failed(edge, resolved.reason);
      }
      // Built-ins are reported by the rule; third-party modules are not inspected; an unknown
      // workspace name is already a scan failure.
    }
  }

  return { pkg, modules, edges, failures };
}

/** `browser-bound module of web client X (root path: reason)`, naming the importer for a non-root. */
export function describeBrowserModule(pkg: WorkspacePackage, module: BrowserModule): string {
  const via = module.via === null ? '' : `, imported by ${module.via.path}`;
  return `browser-bound module of web client ${pkg.name} (root ${module.root.path}: ${module.reason}${via})`;
}
