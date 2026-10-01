import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

import { createParseProgram } from '../imports.js';
import type { ScanResult } from '../scan.js';
import type { SourceFile } from '../source-files.js';
import { type Violation, violation } from '../violation.js';
import type { WorkspacePackage } from '../workspace.js';

/**
 * A static guard against recognisable literal foreign-schema SQL references in domain source
 * (FIX-DATA-003 approved decision S-10). It inspects string literals, no-substitution template
 * literals and the static text spans of template expressions under `domains/<domain>/src/` for a
 * SQL target form, a target keyword followed by a schema-qualified name, and reports the
 * reference when the schema is an approved schema other than the domain's own. `platform` is
 * foreign to every domain: platform tables are reached through the platform packages that take
 * the domain's transaction. The domain's own schema comes from `owns.schema` of its manifest, and
 * the rule fails closed when that cannot be read.
 *
 * It is not complete runtime cross-domain enforcement and does not claim to be: SQL assembled
 * from fragments or interpolated at runtime, a name consumed through `nextval` or another
 * function, and any indirect construct evade a lexical guard. Human review of every repository
 * remains required, and database-level enforcement through roles stays deferred.
 *
 * Architecture Constitution sections 3.2, 3.3 and 30; Data Architecture sections 4 and 29;
 * Initial Deployment Specification sections 7.3 and 35; Repository & Workspace Specification
 * section 14.
 */
export const PLATFORM_SCHEMA = 'platform';

/**
 * A SQL target keyword, whitespace, then `schema.name` with bare or double-quoted parts and no
 * whitespace around the dot (ordinary prose such as "update beta. Thanks" does not match).
 * Group 1 is the qualified name, group 2 the quoted schema, group 3 the bare schema.
 */
const TARGET_FORM =
  /\b(?:from|into|update|join|table|only|truncate|lock)\s+((?:"((?:[^"]|"")+)"|([A-Za-z_][A-Za-z0-9_$]*))\.(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*))/gi;

const OWNS_LINE = /^owns:\s*$/;
const SCHEMA_LINE = /^ {2}schema:\s*([a-z_][a-z0-9_]*)\s*$/;
const NESTED_LINE = /^ {2}\S/;

/** `owns.schema` of a block-style domain manifest, or `null` when it cannot be read safely. */
export function ownedSchemaOf(manifest: string): string | null {
  const lines = manifest.split(/\r?\n/);
  const start = lines.findIndex((line) => OWNS_LINE.test(line));
  if (start === -1) return null;
  let found: string | null = null;
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (!line.startsWith('  ')) break; // the owns block ended
    const match = SCHEMA_LINE.exec(line);
    if (match?.[1] !== undefined) {
      if (found !== null) return null; // two schema lines: ambiguous
      found = match[1];
    } else if (!NESTED_LINE.test(line) && !line.startsWith('    ')) {
      return null;
    }
  }
  return found;
}

export interface ForeignReference {
  /** The qualified name as written, for example `service.work_orders`. */
  readonly token: string;
  readonly schema: string;
}

/** Every recognisable foreign-schema target in one literal's text. */
export function foreignSchemaReferences(
  text: string,
  approved: ReadonlySet<string>,
  own: string,
): ForeignReference[] {
  const references: ForeignReference[] = [];
  for (const match of text.matchAll(TARGET_FORM)) {
    const token = match[1];
    if (token === undefined) continue;
    const schema =
      match[2] !== undefined ? match[2].replaceAll('""', '"') : (match[3] ?? '').toLowerCase();
    if (approved.has(schema) && schema !== own) references.push({ token, schema });
  }
  return references;
}

/** `import('x')` and `require('x')`: their first argument is a module specifier, never SQL. */
function isModuleLoaderCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  return (
    callee.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(callee) && callee.text === 'require')
  );
}

/** Declarations whose string literal is a module specifier, never SQL. */
function isModuleSpecifierDeclaration(node: ts.Node): boolean {
  return (
    ts.isImportDeclaration(node) ||
    ts.isExportDeclaration(node) ||
    ts.isImportEqualsDeclaration(node) ||
    ts.isImportTypeNode(node)
  );
}

function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) return node.text;
  return null;
}

function manifestSchema(pkg: WorkspacePackage): string | null {
  let text: string;
  try {
    text = readFileSync(join(pkg.absolute, 'manifest.yaml'), 'utf8');
  } catch {
    return null;
  }
  return ownedSchemaOf(text);
}

export function domainForeignSchemaReferenceRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  const domains = scan.packages.filter((pkg) => pkg.kind === 'domain');
  const owned = new Map<WorkspacePackage, string>();
  for (const pkg of domains) {
    const schema = manifestSchema(pkg);
    if (schema === null) {
      violations.push(
        violation(
          'ARCH_SCAN_FAILED',
          `the owning schema of ${pkg.name} could not be read from owns.schema of its manifest, so the foreign-schema rule cannot determine ownership`,
          { path: `${pkg.dir}/manifest.yaml` },
        ),
      );
      continue;
    }
    owned.set(pkg, schema);
  }
  const approved: ReadonlySet<string> = new Set([...owned.values(), PLATFORM_SCHEMA]);

  for (const [pkg, own] of owned) {
    const files: SourceFile[] = scan.files.filter(
      (file) => file.pkg === pkg && file.path.startsWith(`${pkg.dir}/src/`),
    );
    if (files.length === 0) continue;
    const program = createParseProgram(files.map((file) => file.absolute));
    for (const file of files) {
      const sourceFile = program.getSourceFile(file.absolute);
      if (sourceFile === undefined) {
        violations.push(
          violation('ARCH_SCAN_FAILED', 'file was not parsed by the TypeScript compiler', {
            path: file.path,
          }),
        );
        continue;
      }
      const visit = (node: ts.Node): void => {
        if (isModuleSpecifierDeclaration(node)) return;
        if (isModuleLoaderCall(node)) {
          for (const argument of node.arguments.slice(1)) visit(argument);
          return;
        }
        const text = literalText(node);
        if (text !== null) {
          const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
          for (const reference of foreignSchemaReferences(text, approved, own)) {
            violations.push(
              violation(
                'ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE',
                `domain ${pkg.name} (schema "${own}") references the schema "${reference.schema}" in SQL; a domain reads and writes only its own schema, reaches platform tables through the platform packages that take its transaction, and reaches another domain only through its public interface or canonical events`,
                { path: file.path, line, specifier: reference.token },
              ),
            );
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
  }
  return violations;
}
