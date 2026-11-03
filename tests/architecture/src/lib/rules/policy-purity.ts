import ts from 'typescript';

import type { ScanResult } from '../scan.js';
import { type Violation, violation } from '../violation.js';
import { isSibling, lineOf, parseModule, policyModules } from './policy-modules.js';

/**
 * `ARCH_POLICY_PURITY` (ADR-0010 PE-23 and Verification; FIX-RISK-002 decision D15, AC-14): a code
 * policy is a pure function of its context snapshot and its version's values, so every non-test
 * module under `domains/*\/src/policies/`
 *
 * - references none of the ambient sources of time, chance or environment: `Date`, `Math.random`,
 *   `crypto`, `performance` and `process`, whether bare, through a global object (`globalThis`,
 *   `global`, `self`, `window`, by property or by literal element access), as `Math['random']` or
 *   by destructuring `random` from `Math`; a computed element access on a global object cannot be
 *   checked and is reported too;
 * - imports only the root entries of `@fixora/platform-policy` and `@fixora/shared-types` and
 *   sibling modules in the same `policies/` directory (type-only imports included, like every
 *   import rule).
 *
 * The check is lexical. A name used as a property name (`input.process`), an object key or a
 * member declaration is not a reference and passes; a type annotation naming `Date` is reported,
 * conservatively. Anything assembled at run time evades it; human review remains required.
 */
export const POLICY_FORBIDDEN_GLOBALS: readonly string[] = Object.freeze([
  'Date',
  'crypto',
  'performance',
  'process',
]);

/** The workspace packages a policy module may import, root entry only. */
export const POLICY_ALLOWED_PACKAGES: readonly string[] = Object.freeze([
  '@fixora/platform-policy',
  '@fixora/shared-types',
]);

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'global', 'self', 'window']);

function isGlobalObject(node: ts.Expression): boolean {
  return ts.isIdentifier(node) && GLOBAL_OBJECTS.has(node.text);
}

/** `Math`, or `Math` reached through a global object. */
function isMath(node: ts.Expression): boolean {
  if (ts.isIdentifier(node)) return node.text === 'Math';
  if (ts.isPropertyAccessExpression(node)) {
    return isGlobalObject(node.expression) && node.name.text === 'Math';
  }
  if (ts.isElementAccessExpression(node)) {
    return (
      isGlobalObject(node.expression) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === 'Math'
    );
  }
  return false;
}

/** The name an identifier node declares rather than references: a key, a member or a qualified tail. */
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
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  return ts.isBindingElement(parent) && parent.propertyName === node;
}

/** What the node reaches that PE-23 forbids, or `null`. */
function forbiddenReference(node: ts.Node): string | null {
  if (ts.isIdentifier(node)) {
    return POLICY_FORBIDDEN_GLOBALS.includes(node.text) && !isNameOnly(node) ? node.text : null;
  }
  if (ts.isPropertyAccessExpression(node)) {
    if (isGlobalObject(node.expression) && POLICY_FORBIDDEN_GLOBALS.includes(node.name.text)) {
      return `${node.expression.getText()}.${node.name.text}`;
    }
    if (node.name.text === 'random' && isMath(node.expression)) return 'Math.random';
    return null;
  }
  if (ts.isElementAccessExpression(node)) {
    const argument = node.argumentExpression;
    if (ts.isStringLiteralLike(argument)) {
      if (isGlobalObject(node.expression) && POLICY_FORBIDDEN_GLOBALS.includes(argument.text)) {
        return `${node.expression.getText()}[${JSON.stringify(argument.text)}]`;
      }
      if (argument.text === 'random' && isMath(node.expression)) return 'Math.random';
      return null;
    }
    return isGlobalObject(node.expression)
      ? `${node.expression.getText()}[<computed>] (cannot be checked)`
      : null;
  }
  if (ts.isVariableDeclaration(node)) {
    if (
      node.initializer !== undefined &&
      isMath(node.initializer) &&
      ts.isObjectBindingPattern(node.name) &&
      node.name.elements.some((element) => {
        const property = element.propertyName ?? element.name;
        return ts.isIdentifier(property) && property.text === 'random';
      })
    ) {
      return 'Math.random';
    }
  }
  return null;
}

export function policyPurityRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  const modules = policyModules(scan);
  const paths = new Set(modules.map((file) => file.path));

  for (const edge of scan.edges) {
    if (!paths.has(edge.file.path)) continue;
    const { target } = edge;
    const allowed =
      (target.kind === 'workspace' &&
        target.subpath === '' &&
        POLICY_ALLOWED_PACKAGES.includes(target.pkg.name)) ||
      (target.kind === 'relative' && isSibling(edge.file, target.absolute));
    if (allowed) continue;
    violations.push(
      violation(
        'ARCH_POLICY_PURITY',
        `a policy module imports only ${POLICY_ALLOWED_PACKAGES.join(' and ')} (root entries) and sibling modules in its policies/ directory (ADR-0010 PE-23)`,
        { path: edge.file.path, line: edge.ref.line, specifier: edge.ref.specifier },
      ),
    );
  }

  for (const file of modules) {
    const sourceFile = parseModule(file, violations);
    if (sourceFile === undefined) continue;
    const visit = (node: ts.Node): void => {
      const found = forbiddenReference(node);
      if (found !== null) {
        violations.push(
          violation(
            'ARCH_POLICY_PURITY',
            `a policy module references ${found}; a policy is a pure function of its context snapshot and version values and reads no clock, randomness, crypto, timer or process (ADR-0010 PE-23)`,
            { path: file.path, line: lineOf(sourceFile, node) },
          ),
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return violations;
}
