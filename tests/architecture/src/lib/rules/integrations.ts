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
const GLOBAL_OBJECTS = new Set(['globalThis', 'window', 'self', 'global', 'process']);
const REACHED_THROUGH_GLOBAL = new Set([...NETWORK_GLOBALS, 'getBuiltinModule', 'require']);

/** The two modules of the integrations package that may name a network built-in (plan D-6, D-15). */
export const INTEGRATIONS_NETWORK_MODULES: ReadonlySet<string> = new Set([
  'platform/integrations/src/transport/requester.ts',
  'platform/integrations/src/transport/resolver.ts',
]);

/**
 * No domain opens a socket or resolves a name, and inside `platform/integrations` only the requester
 * and the system resolver do (FIX-ECO-006 plan D-14): a call to a partner goes through the partner
 * port and the guarded transport, never a raw socket (Ecosystem specification section 6 invariant 1;
 * Constitution section 14). Test files of the integrations package may (its loopback tests do).
 */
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
      ts.isMethodSignature(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  return ts.isBindingElement(parent) && parent.propertyName === node;
}

function networkReference(node: ts.Node): string | null {
  if (ts.isIdentifier(node)) {
    return NETWORK_GLOBALS.includes(node.text) && !isNameOnly(node) ? node.text : null;
  }
  if (ts.isPropertyAccessExpression(node)) {
    const object = node.expression;
    if (
      ts.isIdentifier(object) &&
      GLOBAL_OBJECTS.has(object.text) &&
      REACHED_THROUGH_GLOBAL.has(node.name.text)
    ) {
      return `${object.text}.${node.name.text}`;
    }
    return null;
  }
  if (ts.isElementAccessExpression(node)) {
    const object = node.expression;
    if (!ts.isIdentifier(object) || !GLOBAL_OBJECTS.has(object.text)) return null;
    const argument = node.argumentExpression;
    if (!ts.isStringLiteralLike(argument)) return `${object.text}[<computed>] (cannot be checked)`;
    return REACHED_THROUGH_GLOBAL.has(argument.text)
      ? `${object.text}[${JSON.stringify(argument.text)}]`
      : null;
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
    const visit = (node: ts.Node): void => {
      const reached = networkReference(node);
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
