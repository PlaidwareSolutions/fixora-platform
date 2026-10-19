import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

import { SOURCE_EXTENSIONS } from './constants.js';
import { packageNameOf } from './resolve.js';
import { createParseProgram } from './imports.js';
import { PROVIDER_SDKS } from './provider-sdks.js';
import type { ProviderSdkRegistration } from './provider-sdks.js';
import { explicitTestFile, SCOPED_RUNTIME_PACKAGES } from './scoped-external-imports.js';
import type { ImportEdge, ScanResult } from './scan.js';
import type { SourceFile } from './source-files.js';
import { isRecord } from './util.js';
import { violation } from './violation.js';
import type { Location, Violation } from './violation.js';
import type { WorkspacePackage } from './workspace.js';

export interface ProviderGraphEdge {
  readonly edge: ImportEdge;
  readonly targets: readonly SourceFile[];
}
export interface ProviderGraph {
  readonly failures: readonly Violation[];
  readonly outgoing: ReadonlyMap<string, readonly ProviderGraphEdge[]>;
  readonly entries: ReadonlyMap<WorkspacePackage, ReadonlyMap<string, readonly SourceFile[]>>;
  readonly runtime: ReadonlySet<string>;
  readonly testingOnly: ReadonlySet<string>;
  readonly runtimeSeeds: readonly SourceFile[];
}

const CONDITIONS = new Set(['types', 'import', 'require', 'default', 'node', 'browser']);
const EMITTED: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx', '.js', '.jsx'],
  '.jsx': ['.tsx', '.jsx'],
  '.mjs': ['.mts', '.mjs'],
  '.cjs': ['.cts', '.cjs'],
};

/** A strict union of recognized branches. Null grants no access. No wildcard or custom condition. */
export function exportTargets(raw: unknown): ReadonlyMap<string, readonly string[]> {
  const branch = (value: unknown): string[] => {
    if (value === null) return [];
    if (typeof value === 'string') {
      if (!value.startsWith('./') || /[*?\\#]/.test(value) || value.split('/').includes('..'))
        throw new Error('malformed/escaping export target');
      return [value];
    }
    if (
      !isRecord(value) ||
      Object.keys(value).length === 0 ||
      Object.keys(value).some((key) => !CONDITIONS.has(key))
    )
      throw new Error('unsupported export branch/condition');
    return [...new Set(Object.values(value).flatMap(branch))];
  };
  if (raw === undefined || raw === null) return new Map();
  if (typeof raw === 'string') return new Map([['', branch(raw)]]);
  if (!isRecord(raw)) throw new Error('unsupported exports shape');
  const keys = Object.keys(raw);
  if (keys.length === 0) return new Map();
  if (keys.every((key) => CONDITIONS.has(key))) return new Map([['', branch(raw)]]);
  if (
    keys.some(
      (key) =>
        !(key === '.' || /^\.\/[a-zA-Z0-9._/-]+$/.test(key)) ||
        key.includes('*') ||
        key.split('/').includes('..'),
    )
  )
    throw new Error('unsupported/mixed export keys');
  return new Map(
    Object.entries(raw).map(([key, value]) => [key === '.' ? '' : key.slice(2), branch(value)]),
  );
}

/** Exactly one candidate, never first-match resolution. Assets are unsupported in required graphs. */
export function strictSource(absolute: string, files: ReadonlyMap<string, SourceFile>): SourceFile {
  const extension = extname(absolute);
  let candidates: readonly string[];
  if (extension === '')
    candidates = [
      ...SOURCE_EXTENSIONS.map((ext) => absolute + ext),
      ...SOURCE_EXTENSIONS.map((ext) => join(absolute, `index${ext}`)),
    ];
  else if (['.ts', '.tsx', '.mts', '.cts'].includes(extension)) candidates = [absolute];
  else {
    const mapped = EMITTED[extension];
    if (mapped === undefined) throw new Error('unsupported non-source module target');
    candidates = mapped.map((ext) => absolute.slice(0, -extension.length) + ext);
  }
  const matches = candidates.flatMap((candidate) => {
    const file = files.get(candidate);
    return file === undefined ? [] : [file];
  });
  if (matches.length !== 1)
    throw new Error(matches.length === 0 ? 'missing source target' : 'ambiguous source targets');
  const result = matches[0];
  if (result === undefined) throw new Error('missing source target');
  return result;
}

/** Visible loader escapes only: intentionally not whole-program JavaScript dataflow. */
export function unsupportedLoaders(
  source: ts.SourceFile,
): readonly { line: number; message: string }[] {
  const problems: { line: number; message: string }[] = [];
  const add = (node: ts.Node): void => {
    problems.push({
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      message: 'unsupported visible module loader or dynamic code execution',
    });
  };
  const visit = (node: ts.Node, parent?: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === 'createRequire') add(node);
    if (ts.isIdentifier(node) && node.text === 'require') {
      const directCall =
        parent !== undefined && ts.isCallExpression(parent) && parent.expression === node;
      const importEquals = parent !== undefined && ts.isExternalModuleReference(parent);
      if (!directCall && !importEquals) add(node);
    }
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'module'
    )
      add(node);
    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      ['require', 'createRequire'].includes(node.argumentExpression.text)
    )
      add(node);
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ['eval', 'Function'].includes(node.expression.text)
    )
      add(node);
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'Function'
    )
      add(node);
    ts.forEachChild(node, (child) => {
      visit(child, node);
    });
  };
  visit(source);
  return problems;
}

export function graphClosure(
  seeds: readonly SourceFile[],
  outgoing: ReadonlyMap<string, readonly ProviderGraphEdge[]>,
): Set<string> {
  const reached = new Set<string>();
  const queue = [...seeds];
  for (const file of queue) {
    if (reached.has(file.path)) continue;
    reached.add(file.path);
    for (const edge of outgoing.get(file.path) ?? []) queue.push(...edge.targets);
  }
  return reached;
}

const cache = new WeakMap<ScanResult, ProviderGraph>();
/** Strict source graph shared by the four new rules. Existing browser type erasure is unchanged. */
export function providerGraph(
  scan: ScanResult,
  registry: readonly ProviderSdkRegistration[] = PROVIDER_SDKS,
): ProviderGraph {
  const cached = registry === PROVIDER_SDKS ? cache.get(scan) : undefined;
  if (cached !== undefined) return cached;
  const failures: Violation[] = [];
  const fail = (message: string, location: Location = {}): void => {
    failures.push(violation('ARCH_SCAN_FAILED', `provider graph: ${message}`, location));
  };
  const files = new Map(scan.files.map((file) => [file.absolute, file]));
  const packageNames = new Set<string>();
  for (const pkg of scan.packages) {
    if (packageNames.has(pkg.name))
      fail('ambiguous duplicate workspace manifest name', { path: `${pkg.dir}/package.json` });
    packageNames.add(pkg.name);
  }
  const byPath = new Map(scan.files.map((file) => [file.path, file]));
  const casePaths = new Map<string, string>();
  for (const file of scan.files) {
    const lower = file.path.toLowerCase();
    if (casePaths.has(lower) && casePaths.get(lower) !== file.path)
      fail('case-only source ambiguity', { path: file.path });
    casePaths.set(lower, file.path);
  }
  const entries = new Map<WorkspacePackage, Map<string, readonly SourceFile[]>>();
  const parsedExports = new Map<WorkspacePackage, ReadonlyMap<string, readonly string[]>>();
  const rawExports = (pkg: WorkspacePackage): ReadonlyMap<string, readonly string[]> => {
    let result = parsedExports.get(pkg);
    if (result === undefined) {
      result = exportTargets(pkg.rawExports);
      parsedExports.set(pkg, result);
    }
    return result;
  };
  const entry = (pkg: WorkspacePackage, subpath: string): readonly SourceFile[] => {
    const existing = entries.get(pkg)?.get(subpath);
    if (existing !== undefined) return existing;
    const targets = rawExports(pkg).get(subpath);
    if (targets === undefined || targets.length === 0)
      throw new Error('unexported workspace subpath or no usable export target');
    const mapped = [
      ...new Set(
        targets.map((target) => {
          let source: string;
          if (target.startsWith('./dist/')) {
            source = `./src/${target.slice(7)}`.replace(/\.d\.(ts|mts|cts)$/, '.$1');
          } else if (
            target.startsWith('./src/') ||
            (pkg.dir === 'packages/eslint-config' && ['./index.js', './next.js'].includes(target))
          )
            source = target;
          else
            throw new Error('unsupported build layout; explicit reviewed source mapping required');
          const absolute = resolve(pkg.absolute, source);
          if (!absolute.startsWith(pkg.absolute + sep))
            throw new Error('export escapes owning package');
          const resolved = strictSource(absolute, files);
          if (
            SCOPED_RUNTIME_PACKAGES.includes(pkg.dir) &&
            !resolved.path.startsWith(`${pkg.dir}/src/`)
          )
            throw new Error('non-src runtime export requires owner review');
          return resolved;
        }),
      ),
    ];
    let map = entries.get(pkg);
    if (map === undefined) {
      map = new Map();
      entries.set(pkg, map);
    }
    map.set(subpath, mapped);
    return mapped;
  };
  const exportSeeds: SourceFile[] = [];
  const testingSeeds: SourceFile[] = [];
  for (const pkg of scan.packages) {
    if (
      pkg.kind === 'test' ||
      (pkg.dir === 'packages/tsconfig' &&
        !scan.files.some((file) => file.pkg === pkg && file.path.startsWith(`${pkg.dir}/src/`)))
    )
      continue; // JSON preset exports are configuration, not runtime modules.
    try {
      for (const subpath of rawExports(pkg).keys()) {
        const targets = rawExports(pkg).get(subpath);
        if (targets?.length === 0) continue;
        const source = entry(pkg, subpath);
        (subpath === 'testing' ? testingSeeds : exportSeeds).push(...source);
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : 'exports cannot be resolved', {
        path: `${pkg.dir}/package.json`,
      });
    }
  }

  const edges = new Map<string, ImportEdge[]>();
  for (const edge of scan.edges) {
    const own = edges.get(edge.file.path) ?? [];
    own.push(edge);
    edges.set(edge.file.path, own);
  }
  const outgoing = new Map<string, ProviderGraphEdge[]>();
  const initial = [
    ...exportSeeds,
    ...testingSeeds,
    ...scan.files.filter(
      (file) => !explicitTestFile(file) && file.path.startsWith(`${file.pkg.dir}/src/`),
    ),
  ];
  const program = createParseProgram(scan.files.map((file) => file.absolute));
  const checkedConfigs = new Set<WorkspacePackage>();
  const safeRead = (path: string): unknown => {
    const rel = relative(scan.root, path);
    if (rel.startsWith('..') || isAbsolute(rel))
      throw new Error('configuration path escapes repository');
    let current = scan.root;
    for (const part of rel.split(sep)) {
      current = join(current, part);
      if (lstatSync(current).isSymbolicLink())
        throw new Error('configuration symlink is unsupported');
    }
    const result = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8'));
    if (result.error !== undefined) throw new Error('configuration is not parseable');
    return result.config as unknown;
  };
  const readConfig = (path: string, active: Set<string>): void => {
    if (active.has(path)) throw new Error('cyclic tsconfig extends');
    active.add(path);
    const config = safeRead(path);
    if (!isRecord(config)) throw new Error('invalid tsconfig');
    const options = config.compilerOptions;
    if (
      isRecord(options) &&
      ['paths', 'baseUrl', 'customConditions'].some((key) => options[key] !== undefined)
    )
      throw new Error('unsupported inherited tsconfig alias/baseUrl/customConditions');
    if (config.extends !== undefined) {
      if (typeof config.extends !== 'string') throw new Error('unsupported tsconfig extends');
      let extended: string;
      if (config.extends.startsWith('.')) extended = resolve(dirname(path), config.extends);
      else {
        const preset = scan.packages.find(
          (pkg) =>
            config.extends === pkg.name ||
            (typeof config.extends === 'string' && config.extends.startsWith(`${pkg.name}/`)),
        );
        if (preset === undefined) throw new Error('unresolvable tsconfig preset');
        extended = resolve(preset.absolute, config.extends.slice(preset.name.length + 1));
      }
      readConfig(extended, active);
    }
    active.delete(path);
  };
  const checkConfig = (pkg: WorkspacePackage, requiredFile: SourceFile): void => {
    const configPath = join(pkg.absolute, 'tsconfig.json');
    if (
      !existsSync(configPath) &&
      (SCOPED_RUNTIME_PACKAGES.includes(pkg.dir) || /\.[cm]?tsx?$/.test(requiredFile.path))
    ) {
      fail('missing required tsconfig', { path: `${pkg.dir}/tsconfig.json` });
      return;
    }
    if (checkedConfigs.has(pkg)) return;
    checkedConfigs.add(pkg);
    try {
      if (pkg.manifestImports !== undefined)
        throw new Error('package imports aliases are unsupported');
      const path = join(pkg.absolute, 'tsconfig.json');
      if (existsSync(path)) readConfig(path, new Set());
      // Native JavaScript-only tooling may have no TypeScript configuration to inherit.
      if (SCOPED_RUNTIME_PACKAGES.includes(pkg.dir)) {
        const scripts: Record<string, unknown> = { ...pkg.scripts };
        if (pkg.bin !== undefined) scripts['manifest bin'] = pkg.bin;
        for (const command of Object.values(scripts)) {
          if (typeof command !== 'string') throw new Error('unsupported executable manifest entry');
          if (/^(?:tsc|vitest|eslint)(?:\s|$)/.test(command)) continue;
          const match = /^node (?:\.\/)?(dist\/[^\s]+|src\/[^\s]+)(?:\s+[a-z-]+)*$/.exec(command);
          if (match?.[1] === undefined)
            throw new Error('unrecognized executable entry requires owner review');
          const path = match[1].replace(/^dist\//, 'src/');
          initial.push(strictSource(resolve(pkg.absolute, path), files));
        }
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : 'configuration cannot be read', {
        path: `${pkg.dir}/tsconfig.json`,
      });
    }
  };
  const seen = new Set<string>();
  for (const file of initial) {
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    checkConfig(file.pkg, file);
    const source = program.getSourceFile(file.absolute);
    if (source === undefined) {
      fail('required file not parsed', { path: file.path });
      continue;
    }
    for (const problem of unsupportedLoaders(source))
      fail(problem.message, { path: file.path, line: problem.line });
    // Bundler aliases in required configs are unsupported. This is syntax-based, not vendor code analysis.
    for (const config of scan.files.filter(
      (candidate) =>
        candidate.pkg === file.pkg &&
        /(?:^|\/)(?:next|vite|webpack|rollup|esbuild)\.config\./.test(candidate.path),
    )) {
      const parsed = program.getSourceFile(config.absolute);
      if (parsed !== undefined) {
        const inspect = (node: ts.Node): void => {
          if (
            ts.isIdentifier(node) &&
            ['alias', 'resolveAlias', 'customConditions'].includes(node.text)
          )
            fail('unsupported bundler alias/custom conditions', { path: config.path });
          ts.forEachChild(node, inspect);
        };
        inspect(parsed);
      }
    }
    const own: ProviderGraphEdge[] = [];
    for (const edge of edges.get(file.path) ?? []) {
      const { target, ref } = edge;
      let targets: readonly SourceFile[] = [];
      try {
        if (
          ref.specifier.startsWith('#') ||
          /[?#]/.test(ref.specifier) ||
          (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(ref.specifier) && !ref.specifier.startsWith('node:'))
        )
          throw new Error('unsupported alias/URL/query/hash module');
        if (target.kind === 'relative') {
          if (!target.absolute.startsWith(scan.root + sep))
            throw new Error('module path escapes repository');
          targets = [strictSource(target.absolute, files)];
        } else if (target.kind === 'workspace') targets = entry(target.pkg, target.subpath);
        else if (target.kind === 'external') {
          const owner = scan.packages.find((pkg) => pkg.name === packageNameOf(ref.specifier));
          if (owner !== undefined)
            targets = entry(owner, ref.specifier.slice(owner.name.length).replace(/^\//, ''));
        } else if (target.kind === 'unknown-workspace')
          throw new Error('unknown workspace package');
      } catch (error) {
        fail(error instanceof Error ? error.message : 'required edge cannot be followed', {
          path: file.path,
          line: ref.line,
          specifier: ref.specifier,
        });
      }
      own.push({ edge, targets });
      initial.push(...targets);
    }
    outgoing.set(file.path, own);
  }
  const c = graphClosure(testingSeeds, outgoing);
  const explicit = new Set([
    ...scan.files.filter(explicitTestFile).map((file) => file.path),
    ...testingSeeds.map((file) => file.path),
  ]);
  const registered = registry
    .flatMap((sdk) => [...sdk.runtimeFiles, ...sdk.secretConfigFiles])
    .flatMap((path) => {
      const file = byPath.get(path);
      return file === undefined ? [] : [file];
    });
  const runtimeSeeds = [
    ...new Set([
      ...exportSeeds,
      ...registered,
      ...initial.filter(
        (file) =>
          !explicit.has(file.path) &&
          !c.has(file.path) &&
          file.path.startsWith(`${file.pkg.dir}/src/`),
      ),
    ]),
  ];
  const runtime = graphClosure(runtimeSeeds, outgoing);
  const testingOnly = new Set([...explicit, ...[...c].filter((path) => !runtime.has(path))]);
  const result = { failures, outgoing, entries, runtime, testingOnly, runtimeSeeds };
  if (registry === PROVIDER_SDKS) cache.set(scan, result);
  return result;
}

/** Shortest root-to-target witness, retaining the original importer, line and spelling. */
export function providerWitness(
  graph: ProviderGraph,
  seeds: readonly SourceFile[],
  forbidden: (file: SourceFile) => boolean,
): { file: SourceFile; trail: readonly ProviderGraphEdge[] } | undefined {
  const seen = new Set<string>();
  const queue = seeds.map((file) => ({ file, trail: [] as readonly ProviderGraphEdge[] }));
  for (const item of queue) {
    if (seen.has(item.file.path)) continue;
    seen.add(item.file.path);
    if (forbidden(item.file)) return item;
    for (const edge of graph.outgoing.get(item.file.path) ?? []) {
      for (const target of edge.targets) queue.push({ file: target, trail: [...item.trail, edge] });
    }
  }
  return undefined;
}
export function describeProviderTrail(
  root: string,
  trail: readonly ProviderGraphEdge[],
  target: string,
): string {
  return `${root} -> ${trail.map(({ edge }) => `${edge.file.path}:${String(edge.ref.line)} [${edge.ref.form} ${edge.ref.typeOnly ? 'type ' : ''}${edge.ref.specifier}]`).join(' -> ')} -> ${target}`;
}

export function exportSignature(source: ts.SourceFile): readonly string[] {
  return source.statements
    .flatMap((statement) => {
      if (!ts.isExportDeclaration(statement)) {
        const exported =
          ts.isExportAssignment(statement) ||
          (ts.canHaveModifiers(statement) &&
            ts
              .getModifiers(statement)
              ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true);
        return exported ? [`unsupported:${statement.getText(source)}`] : [];
      }
      if (
        statement.moduleSpecifier === undefined ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.exportClause === undefined ||
        !ts.isNamedExports(statement.exportClause)
      )
        return [`unsupported:${statement.getText(source)}`];
      const specifier = statement.moduleSpecifier.text;
      return statement.exportClause.elements.map(
        (element) =>
          `${element.name.text}:${element.propertyName?.text ?? element.name.text}:${String(statement.isTypeOnly || element.isTypeOnly)}:${specifier}`,
      );
    })
    .sort();
}
