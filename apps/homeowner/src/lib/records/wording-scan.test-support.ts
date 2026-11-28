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
 * - (b) The word "warranty" appears only in the approved list `lib/records/words.ts`.
 * An id-like literal (lowercase, no space: a client state such as `session_expired`, a form key) is
 * a key rather than words a person reads, and no rule reads it; a single lowercase shown word is the
 * accepted blind spot.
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

const SHOWN_ATTRIBUTES = new Set(['aria-label', 'title', 'placeholder', 'alt', 'label']);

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
  /** Lowercase with no space: a key or an id rather than words a person reads. */
  readonly idLike: boolean;
}

const ID_LIKE = /^[a-z0-9_:./#?=&${}-]*$/;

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

/** Whether a JSX attribute's string is shown to a person (a label), or only an id or a class. */
function inHiddenAttribute(node: ts.Node): boolean {
  const parent = node.parent;
  if (!ts.isJsxAttribute(parent)) return false;
  const name = parent.name.getText();
  return !SHOWN_ATTRIBUTES.has(name);
}

/** The shown text of one module, and the hidden attribute values (still held to rule a). */
export function shownText(file: string): {
  readonly shown: readonly ShownText[];
  readonly hidden: readonly string[];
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
  const add = (text: string): void => {
    if (text.trim() === '') return;
    shown.push({ text, idLike: ID_LIKE.test(text) });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (isModuleSpecifier(node) || isOperationId(node)) {
        // a module path or a contract operation name
      } else if (inHiddenAttribute(node)) {
        hidden.push(node.text);
      } else {
        add(node.text);
      }
    } else if (ts.isTemplateExpression(node)) {
      add(node.head.text);
      for (const span of node.templateSpans) add(span.literal.text);
    } else if (ts.isJsxText(node)) {
      add(node.getText());
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { shown, hidden };
}

export interface Violation {
  readonly file: string;
  readonly rule: 'a' | 'b' | 'c';
  readonly text: string;
}

/** Every violation of rules a, b and c in the given modules (`records` true for the record roots). */
export function violations(files: readonly string[], records: boolean): Violation[] {
  const found: Violation[] = [];
  for (const file of files) {
    const { shown, hidden } = shownText(file);
    // an id-like literal (`session_expired`, a test id) is a key, not words; a hidden attribute's
    // value is held to rule a all the same
    const read = [...shown.filter((s) => !s.idLike).map((s) => s.text), ...hidden];
    for (const text of read) {
      if (FORBIDDEN.some((pattern) => pattern.test(text))) found.push({ file, rule: 'a', text });
    }
    if (file !== APPROVED_LIST) {
      for (const item of shown) {
        if (!item.idLike && RESTRICTED.test(item.text)) {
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
