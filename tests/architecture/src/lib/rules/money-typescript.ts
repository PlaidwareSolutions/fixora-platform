import ts from 'typescript';

import type { ScanResult } from '../scan.js';
import type { SourceFile } from '../source-files.js';
import { type Violation, violation } from '../violation.js';
import { lineOf, parseModule } from './policy-modules.js';

/**
 * The two TypeScript money rules of ADR-0018 M-15 (FIX-COM-001 review M4). Both are lexical guards
 * over hand-written source, test and test-support files included; neither is proof, and review
 * remains required.
 *
 * `ARCH_MONEY_NUMBER_FIELD`: under `apps/*\/src`, `domains/*\/src`, `platform/*\/src` and
 * `packages/*\/src`, a property, parameter or variable whose name has `amount`, `price` or `fee` as a
 * camelCase or snake_case word segment, or ends in `Minor` or `_minor`, is not annotated `number`
 * (alone, in a union or as an array element). It is `Money`, or at a wire boundary the wire types
 * of `@fixora/money` (`MoneyWire`, `WireInteger`) that M-8 converts. Generated code
 * (`contracts/generated/`, `packages/api-client/src/generated/`) is exempt (M-7).
 *
 * `ARCH_MONEY_FLOAT_ARITHMETIC`: in the same places but outside `packages/money/src`, no
 * `parseFloat`, `Number.parseFloat`, `Math.round`, `Math.floor` or `Math.ceil` is applied to, no
 * `.toFixed` is called on, and no division `/` (or `/=`) has an operand that reads, a value named
 * `*_minor` or `*Minor` (an `amount_minor` wire field or a `*_minor` column, as an identifier, a
 * property access or a string-keyed element access).
 *
 * The governed allowlist names each other exemption with ADR-0018 as its source. Its only entries
 * are the AI provider cost values of M-18: internal vendor spend in whole micro-US-dollars and the
 * committed vendor price list, never customer money.
 */
export const GOVERNED = /^(?:apps|domains|platform|packages)\/[^/]+\/src\//;
const GENERATED = /^(?:contracts\/generated\/|packages\/api-client\/src\/generated\/)/;
const MONEY_PACKAGE = 'packages/money/src/';

export interface MoneyAllowlistEntry {
  readonly rule: 'ARCH_MONEY_NUMBER_FIELD' | 'ARCH_MONEY_FLOAT_ARITHMETIC';
  /** Repository-relative file. */
  readonly path: string;
  /** The exempt name in that file. */
  readonly name: string;
  readonly source: 'ADR-0018 M-18';
}

/**
 * ADR-0018 M-18: the AI cost values (whole micro-US-dollars, rounded up, never customer money) and
 * the committed vendor price list. Nothing else may be added without a decision that says so. Today
 * none of them trips a rule, because each keeps its unit in its name (`MicroUsd`,
 * `PerMillionTokens`) as M-18 asks; the entries stay so a rename into a money word is a reviewed
 * exemption, not a silent one. The suite checks that every entry names a declaration in its file.
 */
export const MONEY_ALLOWLIST: readonly MoneyAllowlistEntry[] = Object.freeze(
  (
    [
      ['apps/ai-worker/src/analysis/ports.ts', 'costMicroUsd'],
      ['apps/ai-worker/src/analysis/real-provider/controlled-run.ts', 'costMicroUsd'],
      ['apps/ai-worker/src/analysis/real-provider/prices.ts', 'costMicroUsd'],
      ['apps/ai-worker/src/analysis/real-provider/prices.ts', 'inputPerMillionTokens'],
      ['apps/ai-worker/src/analysis/real-provider/prices.ts', 'outputPerMillionTokens'],
      // FIX-DIAG-013 step 3: label reading's own copy of the same price list
      ['apps/api/src/label-reading/prices.ts', 'labelCostMicroUsd'],
      ['apps/api/src/label-reading/prices.ts', 'inputPerMillionTokens'],
      ['apps/api/src/label-reading/prices.ts', 'outputPerMillionTokens'],
    ] as const
  ).flatMap(([path, name]) =>
    (['ARCH_MONEY_NUMBER_FIELD', 'ARCH_MONEY_FLOAT_ARITHMETIC'] as const).map((rule) =>
      Object.freeze({ rule, path, name, source: 'ADR-0018 M-18' as const }),
    ),
  ),
);

/** The lower-case words of a camelCase or snake_case name. */
export function wordsOf(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .split(/[_$]+/)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase());
}

const MONEY_WORDS: ReadonlySet<string> = new Set(['amount', 'price', 'fee']);

export function isMoneyName(name: string): boolean {
  return (
    name.endsWith('Minor') ||
    name.endsWith('_minor') ||
    wordsOf(name).some((word) => MONEY_WORDS.has(word))
  );
}

const isMinorName = (name: string): boolean => name.endsWith('Minor') || name.endsWith('_minor');

/** Whether a type annotation is `number`, a union containing it, or an array of it. */
function hasNumber(type: ts.TypeNode): boolean {
  if (type.kind === ts.SyntaxKind.NumberKeyword) return true;
  if (ts.isUnionTypeNode(type)) return type.types.some(hasNumber);
  if (ts.isParenthesizedTypeNode(type)) return hasNumber(type.type);
  if (ts.isArrayTypeNode(type)) return hasNumber(type.elementType);
  if (ts.isTypeOperatorNode(type)) return hasNumber(type.type);
  return false;
}

function declaredName(name: ts.Node): string | undefined {
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  return undefined;
}

/** Each money-named declaration annotated `number` in one module: `[line, name]`. */
export function numberMoneyFields(source: ts.SourceFile): [number, string][] {
  const found: [number, string][] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isPropertySignature(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isVariableDeclaration(node)) &&
      node.type !== undefined
    ) {
      const name = declaredName(node.name);
      if (name !== undefined && isMoneyName(name) && hasNumber(node.type)) {
        found.push([lineOf(source, node), name]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The `*_minor` or `*Minor` name an expression reads, searching its whole subtree. */
function minorRead(node: ts.Node): string | undefined {
  let found: string | undefined;
  const visit = (child: ts.Node): void => {
    if (found !== undefined) return;
    if (ts.isIdentifier(child) && isMinorName(child.text)) found = child.text;
    else if (
      ts.isElementAccessExpression(child) &&
      ts.isStringLiteralLike(child.argumentExpression) &&
      isMinorName(child.argumentExpression.text)
    ) {
      found = child.argumentExpression.text;
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

const FLOAT_CALLS: ReadonlySet<string> = new Set([
  'parseFloat',
  'Number.parseFloat',
  'Math.round',
  'Math.floor',
  'Math.ceil',
]);

/** Each float operation on a minor-unit value in one module: `[line, operation, name]`. */
export function floatMoneyArithmetic(source: ts.SourceFile): [number, string, string][] {
  const found: [number, string, string][] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source).replace(/\s+/g, '');
      if (FLOAT_CALLS.has(callee)) {
        for (const argument of node.arguments) {
          const name = minorRead(argument);
          if (name !== undefined) found.push([lineOf(source, node), callee, name]);
        }
      } else if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'toFixed'
      ) {
        const name = minorRead(node.expression.expression);
        if (name !== undefined) found.push([lineOf(source, node), 'toFixed', name]);
      }
    } else if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.SlashToken ||
        node.operatorToken.kind === ts.SyntaxKind.SlashEqualsToken)
    ) {
      const name = minorRead(node.left) ?? minorRead(node.right);
      if (name !== undefined) found.push([lineOf(source, node), 'division', name]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function governed(scan: ScanResult): SourceFile[] {
  return scan.files.filter((file) => GOVERNED.test(file.path) && !GENERATED.test(file.path));
}

const allowed = (
  allowlist: readonly MoneyAllowlistEntry[],
  rule: MoneyAllowlistEntry['rule'],
  path: string,
  name: string,
): boolean =>
  allowlist.some((entry) => entry.rule === rule && entry.path === path && entry.name === name);

export function moneyNumberFieldRule(
  scan: ScanResult,
  allowlist: readonly MoneyAllowlistEntry[] = MONEY_ALLOWLIST,
): Violation[] {
  const violations: Violation[] = [];
  for (const file of governed(scan)) {
    const source = parseModule(file, violations);
    if (source === undefined) continue;
    for (const [line, name] of numberMoneyFields(source)) {
      if (allowed(allowlist, 'ARCH_MONEY_NUMBER_FIELD', file.path, name)) continue;
      violations.push(
        violation(
          'ARCH_MONEY_NUMBER_FIELD',
          `"${name}" is a money name annotated number (ADR-0018 M-1, M-15): an amount is the Money value of @fixora/money, or MoneyWire / WireInteger at a wire boundary`,
          { path: file.path, line, specifier: name },
        ),
      );
    }
  }
  return violations;
}

export function moneyFloatArithmeticRule(
  scan: ScanResult,
  allowlist: readonly MoneyAllowlistEntry[] = MONEY_ALLOWLIST,
): Violation[] {
  const violations: Violation[] = [];
  for (const file of governed(scan)) {
    if (file.path.startsWith(MONEY_PACKAGE)) continue;
    const source = parseModule(file, violations);
    if (source === undefined) continue;
    for (const [line, operation, name] of floatMoneyArithmetic(source)) {
      if (allowed(allowlist, 'ARCH_MONEY_FLOAT_ARITHMETIC', file.path, name)) continue;
      violations.push(
        violation(
          'ARCH_MONEY_FLOAT_ARITHMETIC',
          `${operation} applied to the minor-unit value "${name}" (ADR-0018 M-11, M-15): arithmetic and rounding on amounts happen only in @fixora/money, with a named mode`,
          { path: file.path, line, specifier: name },
        ),
      );
    }
  }
  return violations;
}
