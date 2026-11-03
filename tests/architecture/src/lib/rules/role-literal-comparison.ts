import ts from 'typescript';

import type { ScanResult } from '../scan.js';
import type { SourceFile } from '../source-files.js';
import { type Violation, violation } from '../violation.js';
import { lineOf, parseModule } from './policy-modules.js';

/**
 * `ARCH_ROLE_LITERAL_COMPARISON` (ADR-0012 R10 and Verification; FIX-ID-005 decision D11, AC-11):
 * role and household-role keys are data that only the Customer & Identity `Authorizer` maps to
 * permissions (R19). Outside `domains/customer-identity`, no module under `apps/*\/src` or
 * `domains/*\/src` compares a member named `role`, `roles`, `householdRole` or `household_role`
 * with a string literal:
 *
 * - `===`, `!==`, `==` or `!=` with such a name (an identifier or the last part of a property or
 *   element access) on one side and a string literal on the other;
 * - `<name>.includes('<literal>')`, `'<literal>'.includes(<name>)` and
 *   `['<literal>', ...].includes(<name>)` (review R3);
 * - any of these with the name under `as`, `satisfies`, `<T>` or `!` (review R3);
 * - `switch (<name>)` with a string-literal `case`.
 *
 * Exactly the scope the ADR names, test and test-support files included: a test that compares a
 * deployment-manifest role uses a named constant. It is a static guard like
 * `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`, not proof: a key compared through a variable, a lookup
 * table or a regular expression evades it, and review remains required. A property name, an object
 * key, a type literal or an assignment (`role: 'owner'` as data) is not a comparison and passes.
 */
export const ROLE_MEMBER_NAMES: readonly string[] = Object.freeze([
  'role',
  'roles',
  'householdRole',
  'household_role',
]);

const OWNER_DOMAIN_PREFIX = 'domains/customer-identity/';
const GOVERNED = /^(?:apps|domains)\/[^/]+\/src\//;

/**
 * The expression under parentheses, `as`, `satisfies`, `<T>` assertions and `!` (review R3): a
 * cast changes the type, never the comparison.
 */
function unwrap(node: ts.Expression): ts.Expression {
  let inner = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(inner) ||
      ts.isAsExpression(inner) ||
      ts.isSatisfiesExpression(inner) ||
      ts.isTypeAssertionExpression(inner) ||
      ts.isNonNullExpression(inner)
    ) {
      inner = inner.expression;
    } else {
      return inner;
    }
  }
}

/** The role-member name an expression refers to, or `undefined`. */
function roleMemberName(node: ts.Expression): string | undefined {
  const inner = unwrap(node);
  if (ts.isIdentifier(inner) && ROLE_MEMBER_NAMES.includes(inner.text)) return inner.text;
  if (ts.isPropertyAccessExpression(inner) && ROLE_MEMBER_NAMES.includes(inner.name.text)) {
    return inner.name.text;
  }
  if (
    ts.isElementAccessExpression(inner) &&
    ts.isStringLiteralLike(inner.argumentExpression) &&
    ROLE_MEMBER_NAMES.includes(inner.argumentExpression.text)
  ) {
    return inner.argumentExpression.text;
  }
  return undefined;
}

function isStringLiteral(node: ts.Expression): boolean {
  return ts.isStringLiteralLike(unwrap(node));
}

/** A string literal, or a non-empty array literal of string literals only (review R3). */
function isLiteralSet(node: ts.Expression): boolean {
  const inner = unwrap(node);
  if (ts.isStringLiteralLike(inner)) return true;
  return (
    ts.isArrayLiteralExpression(inner) &&
    inner.elements.length > 0 &&
    inner.elements.every((element) => isStringLiteral(element))
  );
}

const COMPARISONS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/** Each comparison of a role member with a string literal in one module: `[line, name, form]`. */
export function roleLiteralComparisons(source: ts.SourceFile): [number, string, string][] {
  const found: [number, string, string][] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && COMPARISONS.has(node.operatorToken.kind)) {
      const left = roleMemberName(node.left);
      const right = roleMemberName(node.right);
      if (left !== undefined && isStringLiteral(node.right)) {
        found.push([lineOf(source, node), left, node.operatorToken.getText(source)]);
      } else if (right !== undefined && isStringLiteral(node.left)) {
        found.push([lineOf(source, node), right, node.operatorToken.getText(source)]);
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'includes' &&
      node.arguments.length === 1
    ) {
      const receiver = roleMemberName(node.expression.expression);
      const argument = node.arguments[0];
      if (argument !== undefined) {
        if (receiver !== undefined && isStringLiteral(argument)) {
          found.push([lineOf(source, node), receiver, 'includes']);
        } else {
          const named = roleMemberName(argument);
          if (named !== undefined && isLiteralSet(node.expression.expression)) {
            found.push([lineOf(source, node), named, 'includes']);
          }
        }
      }
    } else if (ts.isSwitchStatement(node)) {
      const name = roleMemberName(node.expression);
      if (name !== undefined) {
        for (const clause of node.caseBlock.clauses) {
          if (ts.isCaseClause(clause) && isStringLiteral(clause.expression)) {
            found.push([lineOf(source, clause), name, 'case']);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The governed modules: every source file under `apps/*\/src` or `domains/*\/src` outside the owner. */
export function governedModules(scan: ScanResult): SourceFile[] {
  return scan.files.filter(
    (file) => GOVERNED.test(file.path) && !file.path.startsWith(OWNER_DOMAIN_PREFIX),
  );
}

export function roleLiteralComparisonRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const file of governedModules(scan)) {
    const source = parseModule(file, violations);
    if (source === undefined) continue;
    for (const [line, name, form] of roleLiteralComparisons(source)) {
      violations.push(
        violation(
          'ARCH_ROLE_LITERAL_COMPARISON',
          `${file.pkg.name} compares the member "${name}" with a string literal (${form}); role and household-role keys are data that only the Customer & Identity Authorizer maps to permissions (ADR-0012 R10, R19): authorise a declared permission instead`,
          { path: file.path, line },
        ),
      );
    }
  }
  return violations;
}
