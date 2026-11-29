import ts from 'typescript';

import { DOMAIN_TEST_FILE_ALLOWLIST } from '../allowlist.js';
import { type ScanResult, edgeLocation } from '../scan.js';
import { type Violation, violation } from '../violation.js';
import { externalImportViolations } from './external-import.js';
import { lineOf, parseModule } from './policy-modules.js';

/** The integrations port package (FIX-ECO-006). */
export const INTEGRATIONS_PORT_DIR = 'platform/integrations';

/**
 * Source under `platform/integrations/src/` imports no third-party module (FIX-ECO-006 plan D-1,
 * D-14): the partner port, its transport and its fake are vendor-neutral, so no partner SDK can enter
 * the one package every partner call goes through. A test file may import the test runner only.
 */
export function integrationsVendorNeutralRule(scan: ScanResult): Violation[] {
  return externalImportViolations(scan, {
    code: 'ARCH_INTEGRATIONS_PORT_VENDOR_NEUTRAL',
    governs: (pkg) => pkg.dir === INTEGRATIONS_PORT_DIR,
    allowlist: new Set<string>(),
    testFileAllowlist: DOMAIN_TEST_FILE_ALLOWLIST,
    message: (name) =>
      `third-party module "${name}" in the integrations port package; a partner SDK belongs only in that partner's adapter (a later row), never in platform/integrations`,
  });
}

/** The Node.js built-ins that open a socket or resolve a name. */
const NETWORK_BUILTIN = /^(?:node:)?(?:http|https|http2|net|tls|dns|dns\/promises|dgram|module)$/;

/**
 * Network reach that needs no import (review R-4): the global HTTP and socket clients, and the two
 * ways to load a built-in without an import statement (`createRequire`, `process.getBuiltinModule`).
 */
export const NETWORK_GLOBALS: readonly string[] = Object.freeze([
  'fetch',
  'WebSocket',
  'EventSource',
  'XMLHttpRequest',
  'createRequire',
]);
/**
 * The global object under its four names (second review): any reference to one is refused, because
 * every evasion of the list above goes through it (`(0, globalThis).fetch`, `const g = globalThis`,
 * `Reflect.get(globalThis, 'fetch')`, `const { fetch: f } = globalThis`, `globalThis[k]`). `window`,
 * `self` and `global` are also ordinary local names (a time window), so they count as the global only
 * in a file that declares no binding of that name; `globalThis` is never exempt.
 */
const GLOBAL_ALIASES = new Set(['globalThis', 'window', 'self', 'global']);
const SHADOWABLE_ALIASES = new Set(['window', 'self', 'global']);
/** Code from a string can reach anything the rule refuses. */
const CODE_EVALUATORS = new Set(['eval', 'Function']);
/** Loaders on `process` that need no import. */
const PROCESS_LOADERS = new Set(['getBuiltinModule', 'binding', '_linkedBinding', 'dlopen']);

/** The two modules of the integrations package that may name a network built-in (plan D-6, D-15). */
export const INTEGRATIONS_NETWORK_MODULES: ReadonlySet<string> = new Set([
  'platform/integrations/src/transport/requester.ts',
  'platform/integrations/src/transport/resolver.ts',
]);

/** True for a file the rule governs: a domain's source, or the integrations source outside its two network modules. */
function governed(pkgDir: string, path: string): boolean {
  if (!path.startsWith(`${pkgDir}/src/`) || path.endsWith('.test.ts')) return false;
  if (pkgDir.startsWith('domains/')) return true;
  return (
    pkgDir === INTEGRATIONS_PORT_DIR &&
    !INTEGRATIONS_NETWORK_MODULES.has(path) &&
    !path.startsWith(`${pkgDir}/src/test-support/`)
  );
}

/** The name an identifier declares rather than references (a key, a member, a qualified tail). */
function isNameOnly(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isQualifiedName(parent) && parent.right === node) return true;
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  return ts.isBindingElement(parent) && parent.propertyName === node;
}

/** True inside a type (a type reference, `typeof x` in a type, an interface): never a runtime reach. */
function inTypePosition(node: ts.Node): boolean {
  // the root SourceFile has no parent at run time, whatever the declared type says
  let current = node.parent as ts.Node | undefined;
  while (current !== undefined) {
    if (
      ts.isTypeNode(current) ||
      ts.isInterfaceDeclaration(current) ||
      ts.isTypeAliasDeclaration(current)
    ) {
      return true;
    }
    if (ts.isStatement(current)) return false;
    current = current.parent;
  }
  return false;
}

/** Strips parentheses, `as`, `satisfies`, `<T>x`, `!` and the comma operator's left side. */
function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current)
    ) {
      current = current.expression;
    } else if (
      ts.isBinaryExpression(current) &&
      current.operatorToken.kind === ts.SyntaxKind.CommaToken
    ) {
      current = current.right;
    } else {
      return current;
    }
  }
}

/** Every name the file declares (variables, parameters, bindings, functions, classes, imports). */
function declaredNames(sourceFile: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isImportSpecifier(node) ||
        ts.isNamespaceImport(node) ||
        ts.isImportClause(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    ) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}

function networkReference(node: ts.Node, declared: ReadonlySet<string>): string | null {
  if (ts.isIdentifier(node)) {
    if (isNameOnly(node) || inTypePosition(node)) return null;
    if (NETWORK_GLOBALS.includes(node.text) || CODE_EVALUATORS.has(node.text)) return node.text;
    if (GLOBAL_ALIASES.has(node.text)) {
      return SHADOWABLE_ALIASES.has(node.text) && declared.has(node.text) ? null : node.text;
    }
    return null;
  }
  // loaders on process need no import: process.getBuiltinModule, also as (process as X)! or process['...']
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const object = unwrap(node.expression);
    if (!ts.isIdentifier(object) || object.text !== 'process' || declared.has('process'))
      return null;
    if (ts.isPropertyAccessExpression(node)) {
      return PROCESS_LOADERS.has(node.name.text) ? `process.${node.name.text}` : null;
    }
    const argument = unwrap(node.argumentExpression);
    if (!ts.isStringLiteralLike(argument)) return 'process[<computed>] (cannot be checked)';
    return PROCESS_LOADERS.has(argument.text) ? `process[${JSON.stringify(argument.text)}]` : null;
  }
  return null;
}

/**
 * No domain opens a socket or resolves a name, and inside `platform/integrations` only the requester
 * and the system resolver do (FIX-ECO-006 plan D-14): a call to a partner goes through the partner
 * port and the guarded transport, never a raw socket (Ecosystem specification section 6 invariant 1;
 * Constitution section 14). Import edges of the network built-ins and `node:module` count, and so do
 * the global clients and loaders that need no import (`fetch`, `WebSocket`, `EventSource`,
 * `XMLHttpRequest`, `createRequire`, `process.getBuiltinModule`, also through `globalThis`, `window`,
 * `self` or `global`; review R-4). Test files and the integrations test-support directory are not
 * governed (its loopback tests and its no-network guard need sockets).
 */
export function rawNetworkImportRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  const message = (what: string): string =>
    `reaches "${what}"; a partner is called only through the partner port and the guarded transport of ${INTEGRATIONS_PORT_DIR} (FIX-ECO-006)`;
  for (const edge of scan.edges) {
    if (edge.target.kind !== 'builtin' || !NETWORK_BUILTIN.test(edge.ref.specifier)) continue;
    if (!governed(edge.file.pkg.dir, edge.file.path)) continue;
    violations.push(
      violation('ARCH_RAW_NETWORK_IMPORT', message(edge.ref.specifier), edgeLocation(edge)),
    );
  }
  for (const file of scan.files) {
    if (!governed(file.pkg.dir, file.path)) continue;
    const sourceFile = parseModule(file, violations);
    if (sourceFile === undefined) continue;
    const declared = declaredNames(sourceFile);
    const visit = (node: ts.Node): void => {
      const reached = networkReference(node, declared);
      if (reached !== null) {
        violations.push(
          violation('ARCH_RAW_NETWORK_IMPORT', message(reached), {
            path: file.path,
            line: lineOf(sourceFile, node),
          }),
        );
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return violations;
}
