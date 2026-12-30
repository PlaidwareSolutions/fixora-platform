import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * A stand-alone link is a 44 px box, a link inside a sentence is not. The style sheet cannot tell them
 * apart (`:only-child` ignores text), so the second kind says `in-text`. The same test as the homeowner
 * app's (FIX-HO-020, plan G-HO-020-6), over this app.
 */
const SRC = fileURLToPath(new URL('..', import.meta.url));
const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))
  .map((f) => join(SRC, f));

/** Words beside the link: text, or a value shown as text; `cond ? <a/> : null` draws elements, not words. */
function isWords(node: ts.JsxChild): boolean {
  if (ts.isJsxText(node)) return node.text.trim() !== '';
  if (!ts.isJsxExpression(node) || node.expression === undefined) return false;
  const value = node.expression;
  if (ts.isStringLiteralLike(value)) return value.text.trim() !== '';
  return !ts.isConditionalExpression(value) && !ts.isBinaryExpression(value);
}

/** The elements a child can draw: itself, or either branch of a condition. */
function drawn(node: ts.Node): (ts.JsxOpeningElement | ts.JsxSelfClosingElement)[] {
  if (ts.isJsxElement(node)) return [node.openingElement];
  if (ts.isJsxSelfClosingElement(node)) return [node];
  if (ts.isJsxFragment(node)) return node.children.flatMap(drawn);
  if (ts.isJsxExpression(node)) return node.expression === undefined ? [] : drawn(node.expression);
  if (ts.isParenthesizedExpression(node)) return drawn(node.expression);
  if (ts.isConditionalExpression(node)) return [...drawn(node.whenTrue), ...drawn(node.whenFalse)];
  if (ts.isBinaryExpression(node)) return drawn(node.right);
  return [];
}

/** `cond ? <a/> : null` and `cond && <a/>`: beside them, a link can be the only element. */
function isSometimes(node: ts.JsxChild): boolean {
  if (!ts.isJsxExpression(node) || node.expression === undefined) return false;
  const value = node.expression;
  return ts.isConditionalExpression(value)
    ? value.whenFalse.kind === ts.SyntaxKind.NullKeyword
    : ts.isBinaryExpression(value);
}

/** The components of this file that draw nothing but one link, and whether that link is marked. */
function linkComponents(source: ts.SourceFile): Map<string, boolean> {
  const found = new Map<string, boolean>();
  for (const statement of source.statements) {
    if (!ts.isFunctionDeclaration(statement) || statement.name === undefined) continue;
    const last = statement.body?.statements.at(-1);
    if (last === undefined || !ts.isReturnStatement(last) || last.expression === undefined)
      continue;
    const [only, ...more] = drawn(last.expression);
    if (only === undefined || more.length > 0 || !isLink(only)) continue;
    found.set(statement.name.text, isMarked(only));
  }
  return found;
}

const isLink = (el: ts.JsxOpeningElement | ts.JsxSelfClosingElement) =>
  ['Link', 'a'].includes(el.tagName.getText());
const isMarked = (el: ts.JsxOpeningElement | ts.JsxSelfClosingElement) =>
  /className="(?:[^"]* )?in-text(?: [^"]*)?"|(?:^|\s)inText(?:\s|$)/.test(el.attributes.getText());

/** Links that are the only element of their p, li, th or td and have words beside them. */
function inSentences(file: string, text: string): { where: string; marked: boolean }[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { where: string; marked: boolean }[] = [];
  const wrappers = linkComponents(source);
  const visit = (node: ts.Node): void => {
    if (
      ts.isJsxElement(node) &&
      ['p', 'li', 'th', 'td'].includes(node.openingElement.tagName.getText())
    ) {
      // without what is drawn only sometimes, when something else is always there
      const always = node.children.filter((child) => !isSometimes(child)).flatMap(drawn);
      const elements = always.length > 0 ? always : node.children.flatMap(drawn);
      const [only] = elements;
      if (
        elements.length === 1 &&
        only !== undefined &&
        (isLink(only) || wrappers.has(only.tagName.getText())) &&
        node.children.some(isWords)
      ) {
        // named by its words: a line number would change with every edit above it
        const words = ts.isJsxElement(only.parent)
          ? only.parent.children.map((child) => child.getText()).join('')
          : only.getText();
        found.push({
          where: `${file.replace(SRC, '')}: ${words.trim().replace(/\s+/g, ' ')}`,
          marked: isMarked(only) || wrappers.get(only.tagName.getText()) === true,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Links that follow a sentence as an action of their own: they stay a box, on purpose. */
const ACTIONS: readonly string[] = [
  'components/incidents/incident-list.tsx: Open the new incident {shortRef(opened)}',
  'components/payments/payment-list.tsx: Open company {shortRef(settledCompany)}',
  'components/queues/incident-notice.tsx: Look in the Safety queue',
  'components/queues/safety-answer-notice.tsx: Look in the AI review queue',
];

describe('links inside a sentence', () => {
  it('are all marked in-text, but for the actions listed here', () => {
    const links = files.flatMap((f) => inSentences(f, readFileSync(f, 'utf8')));
    expect(links.length).toBeGreaterThan(0);
    expect(links.filter((l) => !l.marked).map((l) => l.where)).toEqual(ACTIONS);
  });

  it('are told apart from a link that stands alone', () => {
    const marks = (jsx: string) => inSentences('x.tsx', `const x = ${jsx};`).map((l) => l.marked);
    expect(marks('<p>New here? <Link href="/a">Join</Link></p>')).toEqual([false]);
    expect(marks('<p>New here? <Link className="in-text" href="/a">Join</Link></p>')).toEqual([
      true,
    ]);
    expect(marks('<p><Link href="/a">Join</Link></p>')).toEqual([]);
    expect(
      marks('<p><Link href="/a">A</Link> now {on ? <Link href="/b">B</Link> : null}</p>'),
    ).toEqual([false]);
  });
});
