import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

import type { ScanResult } from '../scan.js';
import type { SourceFile } from '../source-files.js';
import { compareStrings, errorMessage, isRecord } from '../util.js';
import { type Violation, violation } from '../violation.js';
import {
  POLICY_MODULE_DIRECTORY,
  isSibling,
  isTestModule,
  lineOf,
  parseModule,
  policyModules,
} from './policy-modules.js';

/**
 * `ARCH_POLICY_DEFINITION_SNAPSHOT` (ADR-0010 PE-17 and PE-25; FIX-RISK-002 decisions D14 and D17,
 * AC-03): the committed snapshot `contracts/schemas/policy-definitions.json` equals the code policy
 * definitions under `domains/*\/src/policies/`, and each definition's `contextSchema` equals its
 * committed `contracts/schemas/policy-context/<name>.schema.json`. A code change without a
 * snapshot change fails here; the history check `scripts/contracts/policy-definitions-history.test.mjs`
 * then refuses a snapshot change to an entry already on `origin/main`, so a definition is frozen
 * from its first merge.
 *
 * Extraction is static (the rule never imports or runs a module). A definition module is a
 * non-test module under `policies/` holding a `definePolicy(...)` call; it holds exactly one,
 * whose argument is an object literal with no spread, whose `name` and `owner` are string literals,
 * `parameters` an object literal of string literals and `reasons` an array of string literals
 * (`as const` and `satisfies` are looked through). The module exports `contextSchema` as
 * `export const contextSchema = <JSON literal>`. Anything else is reported as not statically
 * readable. An entry's `modules` lists the definition module and every sibling module it reaches
 * through relative imports, transitively, sorted by path, each with the SHA-256 of its bytes, so
 * logic in a helper is frozen with every definition that uses it.
 *
 * A definition is checked only where it lives in `policies/`, so the rule also reports any non-test
 * module elsewhere (outside `@fixora/platform-policy` itself) that imports or re-exports
 * `definePolicy` from `@fixora/platform-policy`, under any alias, or calls `definePolicy` or
 * `<namespace>.definePolicy`: such a policy would escape the snapshot, its context-schema file and
 * `ARCH_POLICY_PURITY`. The check is lexical, like the others.
 */
export const POLICY_DEFINITIONS_SNAPSHOT = 'contracts/schemas/policy-definitions.json';
export const POLICY_CONTEXT_DIRECTORY = 'contracts/schemas/policy-context';
export const POLICY_DEFINITIONS_SNAPSHOT_VERSION = 1;

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

export interface PolicyModuleHash {
  readonly path: string;
  readonly sha256: string;
}

export interface PolicySnapshotEntry {
  readonly name: string;
  readonly owner: string;
  readonly parameters: Readonly<Record<string, string>>;
  readonly reasons: readonly string[];
  readonly modules: readonly PolicyModuleHash[];
}

const ENTRY_KEYS = ['modules', 'name', 'owner', 'parameters', 'reasons'];

/** JSON text with object keys sorted at every depth: the comparison form. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).sort(compareStrings);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function propertyKey(name: ts.PropertyName): string | undefined {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  return undefined;
}

/** The JSON value of a literal expression, or `undefined` when it is not statically readable. */
export function literalJson(input: ts.Expression): Json | undefined {
  const node = unwrap(input);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand)
  ) {
    return -Number(node.operand.text);
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isArrayLiteralExpression(node)) {
    const items: Json[] = [];
    for (const element of node.elements) {
      if (ts.isSpreadElement(element) || ts.isOmittedExpression(element)) return undefined;
      const value = literalJson(element);
      if (value === undefined) return undefined;
      items.push(value);
    }
    return items;
  }
  if (ts.isObjectLiteralExpression(node)) {
    const result: Record<string, Json> = {};
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property)) return undefined;
      const key = propertyKey(property.name);
      if (key === undefined || Object.hasOwn(result, key)) return undefined;
      const value = literalJson(property.initializer);
      if (value === undefined) return undefined;
      result[key] = value;
    }
    return result;
  }
  return undefined;
}

const POLICY_PACKAGE = '@fixora/platform-policy';

function isPolicyPackage(specifier: string): boolean {
  return specifier === POLICY_PACKAGE || specifier.startsWith(`${POLICY_PACKAGE}/`);
}

/** Each `definePolicy` import, re-export or call in a module, in source order. */
function definePolicyUses(sourceFile: ts.SourceFile): { line: number; what: string }[] {
  const uses: { line: number; what: string }[] = [];
  const named = (
    elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>,
    what: string,
  ): void => {
    for (const element of elements) {
      if ((element.propertyName ?? element.name).text === 'definePolicy') {
        uses.push({ line: lineOf(sourceFile, element), what });
      }
    }
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      isPolicyPackage(node.moduleSpecifier.text)
    ) {
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        named(bindings.elements, 'imports definePolicy');
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      isPolicyPackage(node.moduleSpecifier.text)
    ) {
      if (node.exportClause === undefined) {
        uses.push({ line: lineOf(sourceFile, node), what: 're-exports definePolicy' });
      } else if (ts.isNamedExports(node.exportClause)) {
        named(node.exportClause.elements, 're-exports definePolicy');
      }
    } else if (isDefinePolicyCall(node)) {
      uses.push({ line: lineOf(sourceFile, node), what: 'calls definePolicy' });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return uses;
}

function isDefinePolicyCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  return (
    (ts.isIdentifier(callee) && callee.text === 'definePolicy') ||
    (ts.isPropertyAccessExpression(callee) && callee.name.text === 'definePolicy')
  );
}

interface Extracted {
  readonly name: string;
  readonly owner: string;
  readonly parameters: Readonly<Record<string, string>>;
  readonly reasons: readonly string[];
}

/** The four frozen fields of a `definePolicy` argument, or the reason they cannot be read. */
function readDefinition(call: ts.CallExpression): Extracted | string {
  const [first, ...rest] = call.arguments;
  if (first === undefined || rest.length > 0) return 'definePolicy takes exactly one argument';
  const argument = unwrap(first);
  if (!ts.isObjectLiteralExpression(argument)) {
    return 'the definePolicy argument is not an object literal';
  }
  const fields = new Map<string, ts.Expression>();
  for (const property of argument.properties) {
    if (ts.isSpreadAssignment(property)) return 'the definePolicy argument holds a spread';
    const key = propertyKey(property.name);
    if (key === undefined) return 'the definePolicy argument has a computed property name';
    if (ts.isPropertyAssignment(property)) fields.set(key, property.initializer);
    else if (['name', 'owner', 'parameters', 'reasons'].includes(key)) {
      return `"${key}" is not a plain property assignment`;
    }
  }
  const read = (key: string): Json | undefined => {
    const expression = fields.get(key);
    return expression === undefined ? undefined : literalJson(expression);
  };
  const name = read('name');
  const owner = read('owner');
  const parameters = read('parameters');
  const reasons = read('reasons');
  if (typeof name !== 'string') return '"name" is not a string literal';
  if (typeof owner !== 'string') return '"owner" is not a string literal';
  if (
    !isRecord(parameters) ||
    !Object.values(parameters).every((kind) => typeof kind === 'string')
  ) {
    return '"parameters" is not an object literal of string-literal kinds';
  }
  if (!Array.isArray(reasons) || !reasons.every((reason) => typeof reason === 'string')) {
    return '"reasons" is not an array of string literals';
  }
  return {
    name,
    owner,
    parameters: parameters as Record<string, string>,
    reasons,
  };
}

/** The initializer of `export const contextSchema = ...` at the top level, if any. */
function exportedContextSchema(sourceFile: ts.SourceFile): ts.Expression | undefined {
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const exported = statement.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    );
    if (exported !== true) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.name.text === 'contextSchema' &&
        declaration.initializer !== undefined
      ) {
        return declaration.initializer;
      }
    }
  }
  return undefined;
}

const RESOLUTION_SUFFIXES: readonly (readonly [RegExp, string])[] = [
  [/\.js$/, '.ts'],
  [/\.jsx$/, '.tsx'],
  [/\.mjs$/, '.mts'],
  [/\.cjs$/, '.cts'],
];

/** The scanned file a relative specifier lands on (a `.js` specifier stands for its `.ts` source). */
function resolveModule(
  absolute: string,
  byAbsolute: ReadonlyMap<string, SourceFile>,
): SourceFile | undefined {
  const candidates = [absolute, `${absolute}.ts`];
  for (const [pattern, replacement] of RESOLUTION_SUFFIXES) {
    if (pattern.test(absolute)) candidates.push(absolute.replace(pattern, replacement));
  }
  for (const candidate of candidates) {
    const file = byAbsolute.get(candidate);
    if (file !== undefined) return file;
  }
  return undefined;
}

function sha256(file: SourceFile): string {
  return createHash('sha256').update(readFileSync(file.absolute)).digest('hex');
}

/** Faults of the committed snapshot's shape, as messages; an empty list when it is well formed. */
export function snapshotShapeFaults(json: unknown): string[] {
  if (!isRecord(json)) return ['the snapshot is not a JSON object'];
  const faults: string[] = [];
  const keys = Object.keys(json).sort(compareStrings);
  if (canonicalJson(keys) !== canonicalJson(['entries', 'version'])) {
    faults.push('the snapshot has exactly the keys "version" and "entries"');
  }
  if (json.version !== POLICY_DEFINITIONS_SNAPSHOT_VERSION) {
    faults.push(`"version" is ${String(POLICY_DEFINITIONS_SNAPSHOT_VERSION)}`);
  }
  if (!Array.isArray(json.entries)) {
    faults.push('"entries" is an array');
    return faults;
  }
  json.entries.forEach((entry: unknown, index) => {
    const at = `entries[${String(index)}]`;
    if (!isRecord(entry)) {
      faults.push(`${at} is an object`);
      return;
    }
    if (canonicalJson(Object.keys(entry).sort(compareStrings)) !== canonicalJson(ENTRY_KEYS)) {
      faults.push(`${at} has exactly the keys ${ENTRY_KEYS.join(', ')}`);
    }
    const modules: unknown = entry.modules;
    if (
      typeof entry.name !== 'string' ||
      typeof entry.owner !== 'string' ||
      !isRecord(entry.parameters) ||
      !Object.values(entry.parameters).every((kind) => typeof kind === 'string') ||
      !Array.isArray(entry.reasons) ||
      !entry.reasons.every((reason: unknown) => typeof reason === 'string') ||
      !Array.isArray(modules) ||
      !modules.every(
        (module: unknown) =>
          isRecord(module) &&
          typeof module.path === 'string' &&
          typeof module.sha256 === 'string' &&
          Object.keys(module).length === 2,
      )
    ) {
      faults.push(
        `${at}: name and owner are strings, parameters an object of strings, reasons an array of strings, modules an array of { path, sha256 }`,
      );
    }
  });
  return faults;
}

function readJsonFile(root: string, path: string): { value: unknown } | { error: string } {
  try {
    return { value: JSON.parse(readFileSync(join(root, path), 'utf8')) as unknown };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

export function policyDefinitionSnapshotRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  const report = (message: string, path: string, line?: number): void => {
    violations.push(violation('ARCH_POLICY_DEFINITION_SNAPSHOT', message, { path, line }));
  };
  const byAbsolute = new Map(scan.files.map((file) => [file.absolute, file]));
  const edgesOf = new Map<string, typeof scan.edges>();
  for (const edge of scan.edges) {
    const list = edgesOf.get(edge.file.path) ?? [];
    edgesOf.set(edge.file.path, [...list, edge]);
  }

  /** The module and its sibling closure, sorted by path; `undefined` after reporting a gap. */
  const closureOf = (start: SourceFile): SourceFile[] | undefined => {
    const seen = new Map<string, SourceFile>([[start.path, start]]);
    const queue = [start];
    let complete = true;
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      for (const edge of edgesOf.get(file.path) ?? []) {
        if (edge.target.kind !== 'relative' || !isSibling(file, edge.target.absolute)) continue;
        const next = resolveModule(edge.target.absolute, byAbsolute);
        if (next === undefined) {
          report(
            `imports ${JSON.stringify(edge.ref.specifier)}, which is not a scanned source file, so the definition's module closure cannot be hashed`,
            file.path,
            edge.ref.line,
          );
          complete = false;
          continue;
        }
        if (!seen.has(next.path)) {
          seen.set(next.path, next);
          queue.push(next);
        }
      }
    }
    return complete
      ? [...seen.values()].sort((left, right) => compareStrings(left.path, right.path))
      : undefined;
  };

  const extracted = new Map<string, { entry: PolicySnapshotEntry; path: string }>();
  for (const file of policyModules(scan)) {
    const sourceFile = parseModule(file, violations);
    if (sourceFile === undefined) continue;
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (isDefinePolicyCall(node)) calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    if (calls.length === 0) continue;
    if (calls.length > 1) {
      report(
        `holds ${String(calls.length)} definePolicy calls; a definition module declares exactly one policy, with its contextSchema`,
        file.path,
        lineOf(sourceFile, calls[1] as ts.Node),
      );
      continue;
    }
    const [call] = calls;
    if (call === undefined) continue;
    const definition = readDefinition(call);
    if (typeof definition === 'string') {
      report(
        `the policy definition is not statically readable: ${definition}; the snapshot is checked without running the module (FIX-RISK-002 D17)`,
        file.path,
        lineOf(sourceFile, call),
      );
      continue;
    }
    const duplicate = extracted.get(definition.name);
    if (duplicate !== undefined) {
      report(
        `declares the policy ${definition.name}, already declared in ${duplicate.path}; a policy name is declared once`,
        file.path,
        lineOf(sourceFile, call),
      );
      continue;
    }
    const closure = closureOf(file);
    if (closure === undefined) continue;
    extracted.set(definition.name, {
      path: file.path,
      entry: {
        ...definition,
        modules: closure.map((module) => ({ path: module.path, sha256: sha256(module) })),
      },
    });

    const schemaPath = `${POLICY_CONTEXT_DIRECTORY}/${definition.name}.schema.json`;
    const schemaNode = exportedContextSchema(sourceFile);
    const schema = schemaNode === undefined ? undefined : literalJson(schemaNode);
    if (schema === undefined) {
      report(
        `does not export a statically readable contextSchema (export const contextSchema = <JSON literal>) for the policy ${definition.name} (ADR-0010 PE-25, FIX-RISK-002 D14)`,
        file.path,
      );
      continue;
    }
    const committed = readJsonFile(scan.root, schemaPath);
    if ('error' in committed) {
      report(
        `the contextSchema of ${definition.name} has no readable committed file ${schemaPath}: ${committed.error}`,
        file.path,
      );
    } else if (canonicalJson(committed.value) !== canonicalJson(schema)) {
      report(
        `the contextSchema of ${definition.name} differs from the committed ${schemaPath}; the schema enforced at run time and the file the PE-25 contract test checks are one`,
        file.path,
      );
    }
  }

  // Only a module importing the package can name `definePolicy`; a local re-export is reported
  // where it imports it.
  const importers = new Set(
    scan.edges.filter((edge) => isPolicyPackage(edge.ref.specifier)).map((edge) => edge.file.path),
  );
  const outside = scan.files
    .filter(
      (file) =>
        importers.has(file.path) &&
        !POLICY_MODULE_DIRECTORY.test(file.path) &&
        !isTestModule(file.path) &&
        file.pkg.name !== POLICY_PACKAGE,
    )
    .sort((left, right) => compareStrings(left.path, right.path));
  for (const file of outside) {
    const sourceFile = parseModule(file, violations);
    if (sourceFile === undefined) continue;
    for (const use of definePolicyUses(sourceFile)) {
      report(
        `${use.what} outside domains/*/src/policies/; a policy is declared only in a definition module there, so its snapshot entry, context schema and purity are checked (ADR-0010 PE-17, PE-23, PE-25)`,
        file.path,
        use.line,
      );
    }
  }

  const snapshot = readJsonFile(scan.root, POLICY_DEFINITIONS_SNAPSHOT);
  if ('error' in snapshot) {
    report(`the snapshot cannot be read: ${snapshot.error}`, POLICY_DEFINITIONS_SNAPSHOT);
    return violations;
  }
  const faults = snapshotShapeFaults(snapshot.value);
  if (faults.length > 0) {
    for (const fault of faults) report(`malformed snapshot: ${fault}`, POLICY_DEFINITIONS_SNAPSHOT);
    return violations;
  }
  const entries = (snapshot.value as { entries: PolicySnapshotEntry[] }).entries;
  const committed = new Map<string, PolicySnapshotEntry>();
  for (const entry of entries) {
    if (committed.has(entry.name)) {
      report(`the snapshot lists ${entry.name} twice`, POLICY_DEFINITIONS_SNAPSHOT);
    }
    committed.set(entry.name, entry);
  }

  for (const [name, { entry, path }] of extracted) {
    const stored = committed.get(name);
    if (stored === undefined) {
      report(
        `the policy ${name} has no snapshot entry; add ${canonicalJson(entry)} to ${POLICY_DEFINITIONS_SNAPSHOT}`,
        path,
      );
      continue;
    }
    for (const field of ['owner', 'parameters', 'reasons', 'modules'] as const) {
      if (canonicalJson(stored[field]) !== canonicalJson(entry[field])) {
        report(
          `the policy ${name} differs from its snapshot entry in "${field}": code ${canonicalJson(entry[field])}, snapshot ${canonicalJson(stored[field])}; a definition is frozen from its first merge to main (ADR-0010 PE-17): declare a new policy name instead`,
          path,
        );
      }
    }
  }
  for (const name of committed.keys()) {
    if (!extracted.has(name)) {
      report(
        `the snapshot entry ${name} has no definition under domains/*/src/policies/; a definition is never removed once merged (ADR-0010 PE-17)`,
        POLICY_DEFINITIONS_SNAPSHOT,
      );
    }
  }
  return violations;
}
