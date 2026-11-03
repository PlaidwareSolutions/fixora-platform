import { readFileSync } from 'node:fs';
import ts from 'typescript';

import type { ScanResult } from '../scan.js';
import type { SourceFile } from '../source-files.js';
import { compareStrings } from '../util.js';
import { type Violation, violation } from '../violation.js';

/**
 * The seeded role keys (ADR-0012 R12) and household-role keys (R13, R20) of migration
 * `0007_identity-reference-data.sql`; the architecture suite holds these lists equal to that
 * migration's rows, so a new seed cannot slip past the facade rule.
 */
export const SEEDED_ROLE_KEYS: readonly string[] = Object.freeze(['homeowner', 'platform_admin']);
export const SEEDED_HOUSEHOLD_ROLE_KEYS: readonly string[] = Object.freeze(['member', 'owner']);

/** The package that exports `Transaction` (FIX-DATA-003). */
const DATABASE_PACKAGE = '@fixora/platform-database';
const FACADE = /^domains\/[^/]+\/src\/contracts\/public\.ts$/;

/** The source file a relative module specifier names: `./x.js` is `./x.ts` in the source tree. */
function sourceFor(
  absolute: string,
  files: ReadonlyMap<string, SourceFile>,
): SourceFile | undefined {
  const candidates = [
    absolute,
    absolute.replace(/\.js$/, '.ts'),
    absolute.replace(/\.mjs$/, '.mts'),
    absolute.replace(/\.js$/, '.tsx'),
    `${absolute}.ts`,
    `${absolute}/index.ts`,
  ];
  for (const candidate of candidates) {
    const file = files.get(candidate);
    if (file !== undefined) return file;
  }
  return undefined;
}

function parse(file: SourceFile): ts.SourceFile {
  return ts.createSourceFile(
    file.absolute,
    readFileSync(file.absolute, 'utf8'),
    ts.ScriptTarget.ESNext,
    true,
  );
}

/**
 * Every facade of the workspace with the modules it re-exports, transitively (`export ... from` a
 * relative path inside the same package): the modules whose surface another domain's adapter sees
 * (ADR-0011 T2; FIX-ID-002 D15).
 */
export function facadeModules(scan: ScanResult): Map<string, SourceFile[]> {
  const files = new Map(scan.files.map((file) => [file.absolute, file]));
  const reexports = new Map<string, SourceFile[]>();
  for (const edge of scan.edges) {
    if (edge.ref.form !== 'export-from' || edge.target.kind !== 'relative') continue;
    if (edge.target.pkg !== edge.file.pkg) continue; // a path outside the package is another rule's
    const target = sourceFor(edge.target.absolute, files);
    if (target === undefined) continue;
    const list = reexports.get(edge.file.path) ?? [];
    list.push(target);
    reexports.set(edge.file.path, list);
  }
  const result = new Map<string, SourceFile[]>();
  for (const facade of scan.files.filter((file) => FACADE.test(file.path))) {
    const seen = new Map<string, SourceFile>([[facade.path, facade]]);
    const queue = [facade];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      for (const target of reexports.get(next.path) ?? []) {
        if (seen.has(target.path)) continue;
        seen.set(target.path, target);
        queue.push(target);
      }
    }
    result.set(
      facade.path,
      [...seen.values()].sort((a, b) => compareStrings(a.path, b.path)),
    );
  }
  return result;
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function isDatabaseModule(node: ts.Expression | undefined): boolean {
  return (
    node !== undefined &&
    ts.isStringLiteralLike(node) &&
    (node.text === DATABASE_PACKAGE || node.text.startsWith(`${DATABASE_PACKAGE}/`))
  );
}

/** Each place a module takes `Transaction` from the database package, by line. */
function transactionReferences(source: ts.SourceFile): number[] {
  const lines: number[] = [];
  const named = (elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[]): boolean =>
    elements.some((element) => (element.propertyName ?? element.name).text === 'Transaction');
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isDatabaseModule(node.moduleSpecifier)) {
      const bindings = node.importClause?.namedBindings;
      // a namespace import reaches Transaction too, so it is refused like the named import
      if (bindings !== undefined && (ts.isNamespaceImport(bindings) || named(bindings.elements))) {
        lines.push(lineOf(source, node));
      }
    } else if (
      ts.isExportDeclaration(node) &&
      isDatabaseModule(node.moduleSpecifier) &&
      (node.exportClause === undefined ||
        ts.isNamespaceExport(node.exportClause) ||
        named(node.exportClause.elements))
    ) {
      lines.push(lineOf(source, node));
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      isDatabaseModule(node.argument.literal)
    ) {
      lines.push(lineOf(source, node));
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

/**
 * No facade takes or joins a caller's transaction (ADR-0011 T2; FIX-ID-002 D15, AC-11): a domain's
 * `src/contracts/public.ts`, and every module it re-exports, imports no `Transaction` from
 * `@fixora/platform-database` (named, renamed, through a namespace or an `import()` type) and
 * re-exports none. A facade reads or writes on its own connection.
 */
export function facadeTransactionRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const [facade, modules] of facadeModules(scan)) {
    for (const file of modules) {
      for (const line of transactionReferences(parse(file))) {
        violations.push(
          violation(
            'ARCH_FACADE_TRANSACTION',
            `${file.path === facade ? 'the facade' : `a module the facade ${facade} re-exports`} takes Transaction from ${DATABASE_PACKAGE}; a cross-domain facade never accepts or joins the caller's transaction (ADR-0011 T2)`,
            { path: file.path, line },
          ),
        );
      }
    }
  }
  return violations;
}

/** Whether a string literal is the name of a property, which the role-key rule does not check. */
function isPropertyName(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isEnumMember(parent)) &&
    parent.name === node
  );
}

/**
 * A facade exports no role key (ADR-0012 R10; FIX-ID-002 D15, AC-11): no string literal equal to a
 * seeded role key or household-role key appears in a value or type position of the facade or a
 * module it re-exports. Property names and identifiers are not checked, so a field named `owner`
 * is fine; the facade returns household roles as `string`, and the household-role enum of the
 * invitation contract lives in the OpenAPI document and the `./application` entry, outside this rule.
 */
export function facadeRoleKeyRule(scan: ScanResult): Violation[] {
  const keys = new Set([...SEEDED_ROLE_KEYS, ...SEEDED_HOUSEHOLD_ROLE_KEYS]);
  const violations: Violation[] = [];
  const checked = new Set<string>();
  for (const modules of facadeModules(scan).values()) {
    for (const file of modules) {
      if (checked.has(file.path)) continue;
      checked.add(file.path);
      const source = parse(file);
      const visit = (node: ts.Node): void => {
        if (
          (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
          keys.has(node.text) &&
          !isPropertyName(node) &&
          !ts.isImportDeclaration(node.parent) &&
          !ts.isExportDeclaration(node.parent)
        ) {
          violations.push(
            violation(
              'ARCH_FACADE_ROLE_KEY',
              `the facade surface names the role key "${node.text}"; a facade exports no role or household-role key (ADR-0012 R10): consumers ask for permissions, and household roles cross as opaque strings`,
              { path: file.path, line: lineOf(source, node) },
            ),
          );
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }
  return violations;
}
