import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import ts from 'typescript';

/**
 * The wording scan against the approved list (FIX-HO-016 plan D-3), which replaces the FIX-HO-003
 * AC-10 no-warranty-wording scan (never removed: the FIX-HO-003 roots are still scanned, by the same
 * rules). Each module is parsed with the TypeScript compiler and its SHOWN text is collected:
 * string literals (except module specifiers and the operation id given to `api.call`), template
 * parts, JSX text and the shown JSX attributes. Comments and identifiers are not shown, so they are
 * not read.
 *
 * - (a) FORBIDDEN everywhere, the approved list included: coverage, claim, insurance, expiry, due,
 *   reminder, schedule, eligibility and guarantee words (FD-13 statements 2 and 3; OD-W7-05,
 *   OD-W7-10), and the FIX-HO-003 tokens document, manual and photo (FD-14 F-4).
 * - (b) The word "warranty" appears only in the approved list `lib/records/words.ts`. A plain
 *   string literal outside JSX that reads like a key (the record kind, a form key) is exempt.
 * - Rule (a) exempts only the named keys of `ALLOWED_KEYS`, and only as plain literals outside JSX.
 *   JSX text, shown attributes and literals inside a JSX expression container are never exempt
 *   (review M-2: `<dt>coverage</dt>` and `title={x ? 'overdue' : 'ok'}` are read).
 * - Identifiers of the FIX-HO-003 roots are scanned for `coverage`, `warrantyExp` and `expir`
 *   (`identifierViolations`, standing in for the old raw-text scan).
 * - (c) In the record modules, nothing reads as the caller's own entry (FIX-HOME-009 H-1).
 */

const SRC = resolve(import.meta.dirname, '../..');

export const APPROVED_LIST = resolve(SRC, 'lib/records/words.ts');

/** The FIX-HO-003 roots and the FIX-HO-016 roots. */
export const PROPERTY_ROOTS = [
  resolve(SRC, 'lib/property-dashboard'),
  resolve(SRC, 'components/property'),
  resolve(SRC, 'app/property'),
];
export const RECORD_ROOTS = [
  resolve(SRC, 'lib/records'),
  resolve(SRC, 'components/records'),
  resolve(SRC, 'app/maintenance'),
];

export const FORBIDDEN: readonly RegExp[] = [
  /\bcover(?:s|ed|age|ing)?\b/i,
  /\buncovered\b/i,
  /\bclaim/i,
  /insur/i,
  /expir/i,
  /\bdue\b/i,
  /overdue/i,
  /remind/i,
  /schedul/i,
  /eligib/i,
  /guarant/i,
  /document/i,
  /manual/i,
  /photo/i,
];

export const RESTRICTED = /warrant/i;

export const NOT_OWN: readonly RegExp[] = [
  /\byou entered\b/i,
  /provided by you/i,
  /\byour entry\b/i,
  /\byour own\b/i,
  /\bentered by you\b/i,
];

const SHOWN_ATTRIBUTES = new Set([
  'aria-label',
  'aria-description',
  'aria-roledescription',
  'aria-valuetext',
  'aria-placeholder',
  'title',
  'placeholder',
  'alt',
  'label',
  'heading',
  'empty',
  'addLabel',
]);

export function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test(?:-support)?\.tsx?$/.test(entry.name)
      ? [full]
      : [];
  });
}

export interface ShownText {
  readonly text: string;
  /**
   * A plain string literal outside JSX that reads like a key (lowercase, no space): only such a
   * literal may be exempt (review M-2). JSX text, a shown attribute and anything inside a JSX
   * expression container are never exempt.
   */
  readonly plainKey: boolean;
}

const ID_LIKE = /^[a-z0-9_:./#?=&-]*$/;

/**
 * The real keys rule (a) would otherwise match, each named (review M-2): a client state of the
 * shared failure mapping, and the pending-wait schedule option of the FIX-HO-003 gated read. Only a
 * plain string literal outside JSX may use this list.
 */
export const ALLOWED_KEYS: ReadonlySet<string> = new Set(['session_expired', 'schedule']);

/**
 * Identifiers of the FIX-HO-003 roots the raw-token scan allows (review M-2, standing in for the
 * old raw-text scan): `expiredLoad` is the revalidating load's flag for a session that ended during a
 * load, and `isExpiredAnswer` the shared helper that reads a refused credential; neither is wording.
 */
export const ALLOWED_IDENTIFIERS: ReadonlySet<string> = new Set(['expiredLoad', 'isExpiredAnswer']);

/** The raw-token scan over identifiers (review M-2). */
export const IDENTIFIER_TOKENS = /coverage|warrantyexp|expir/i;

function isModuleSpecifier(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isCallExpression(parent) && parent.expression.kind === ts.SyntaxKind.ImportKeyword)
  );
}

/** The operation id of `api.call('<id>', ...)`: a contract name, not shown text. */
function isOperationId(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isCallExpression(parent) &&
    parent.arguments[0] === node &&
    ts.isPropertyAccessExpression(parent.expression) &&
    parent.expression.name.text === 'call'
  );
}

type Place = 'plain' | 'shown' | 'hidden';

/**
 * Where a literal sits: as (or inside the expression of) a JSX attribute whose name is not shown
 * (an id, a class, a test id: `hidden`); as a shown attribute, inside any other JSX expression
 * container, or as JSX text (`shown`); anywhere else (`plain`).
 */
function placeOf(node: ts.Node): Place {
  for (let at: ts.Node = node.parent; !ts.isSourceFile(at); at = at.parent) {
    if (ts.isJsxAttribute(at)) {
      return SHOWN_ATTRIBUTES.has(at.name.getText()) ? 'shown' : 'hidden';
    }
    if (ts.isJsxExpression(at)) {
      const owner = at.parent;
      if (ts.isJsxAttribute(owner)) {
        return SHOWN_ATTRIBUTES.has(owner.name.getText()) ? 'shown' : 'hidden';
      }
      return 'shown';
    }
    if (ts.isJsxElement(at) || ts.isJsxSelfClosingElement(at) || ts.isJsxFragment(at)) {
      return 'shown';
    }
  }
  return 'plain';
}

/** The text of one module: shown or plain text, hidden attribute values (held to rule a), identifiers. */
export function shownText(file: string): {
  readonly shown: readonly ShownText[];
  readonly hidden: readonly string[];
  readonly identifiers: readonly string[];
} {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const shown: ShownText[] = [];
  const hidden: string[] = [];
  const identifiers: string[] = [];
  const add = (text: string, place: Place): void => {
    if (text.trim() === '') return;
    if (place === 'hidden') hidden.push(text);
    else shown.push({ text, plainKey: place === 'plain' && ID_LIKE.test(text) });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!isModuleSpecifier(node) && !isOperationId(node)) add(node.text, placeOf(node));
    } else if (ts.isTemplateExpression(node)) {
      const place = placeOf(node);
      add(node.head.text, place);
      for (const span of node.templateSpans) add(span.literal.text, place);
    } else if (ts.isJsxText(node)) {
      add(node.getText(), 'shown');
    } else if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      identifiers.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { shown, hidden, identifiers };
}

export interface Violation {
  readonly file: string;
  readonly rule: 'a' | 'b' | 'c' | 'identifier';
  readonly text: string;
}

/** Every violation of rules a, b and c in the given modules (`records` true for the record roots). */
export function violations(files: readonly string[], records: boolean): Violation[] {
  const found: Violation[] = [];
  for (const file of files) {
    const { shown, hidden } = shownText(file);
    // rule a reads everything shown, every hidden attribute value and every plain literal; only a
    // plain key on the named allowlist is not read (review M-2)
    const read = [
      ...shown.filter((s) => !(s.plainKey && ALLOWED_KEYS.has(s.text))).map((s) => s.text),
      ...hidden,
    ];
    for (const text of read) {
      // a key's separators read as spaces, so `coverage_state` is the word "coverage"
      const words = text.replace(/[_-]/g, ' ');
      if (FORBIDDEN.some((pattern) => pattern.test(words))) found.push({ file, rule: 'a', text });
    }
    if (file !== APPROVED_LIST) {
      // a plain key (the record kind `warranty`, a form key) is not wording; nothing else is exempt
      for (const item of shown) {
        if (!item.plainKey && RESTRICTED.test(item.text)) {
          found.push({ file, rule: 'b', text: item.text });
        }
      }
    }
    if (records) {
      for (const item of shown) {
        if (NOT_OWN.some((pattern) => pattern.test(item.text))) {
          found.push({ file, rule: 'c', text: item.text });
        }
      }
    }
  }
  return found;
}

/** The raw-token scan of identifiers (review M-2), for the FIX-HO-003 roots. */
export function identifierViolations(files: readonly string[]): Violation[] {
  const found: Violation[] = [];
  for (const file of files) {
    for (const name of shownText(file).identifiers) {
      if (IDENTIFIER_TOKENS.test(name) && !ALLOWED_IDENTIFIERS.has(name)) {
        found.push({ file, rule: 'identifier', text: name });
      }
    }
  }
  return found;
}
