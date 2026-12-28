import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * FIX-HO-020 (plan G-HO-020-6): a stand-alone link is a 44 px box, a link inside a sentence is not. The
 * style sheet cannot tell them apart (`:only-child` ignores text), so the second kind says `in-text`.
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
      const elements = node.children.flatMap(drawn);
      const [only] = elements;
      if (
        elements.length === 1 &&
        only !== undefined &&
        (isLink(only) || wrappers.has(only.tagName.getText())) &&
        node.children.some(isWords)
      ) {
        const line = source.getLineAndCharacterOfPosition(only.getStart()).line + 1;
        found.push({
          where: `${file.replace(SRC, '')}:${String(line)}`,
          marked: isMarked(only) || wrappers.get(only.tagName.getText()) === true,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('links inside a sentence', () => {
  it('are all marked in-text, so they flow with their words', () => {
    const links = files.flatMap((f) => inSentences(f, readFileSync(f, 'utf8')));
    expect(links.length).toBeGreaterThanOrEqual(12);
    expect(links.filter((l) => !l.marked).map((l) => l.where)).toEqual([]);
  });

  it('are told apart from a link that stands alone', () => {
    const marks = (jsx: string) => inSentences('x.tsx', `const x = ${jsx};`).map((l) => l.marked);
    expect(marks('<p>New here? <Link href="/a">Join</Link></p>')).toEqual([false]);
    expect(marks('<p>New here? <Link className="in-text" href="/a">Join</Link></p>')).toEqual([
      true,
    ]);
    expect(marks('<p><Link href="/a">Join</Link></p>')).toEqual([]);
    expect(marks('<p>{on ? <Link href="/b">B</Link> : null}<Link href="/a">A</Link></p>')).toEqual(
      [],
    );
  });

  it('are found behind a condition and behind a component of the same file', () => {
    const marks = (text: string) => inSentences('x.tsx', text).map((l) => l.marked);
    expect(marks('const x = <p>{words} {on ? <Link href="/a">A</Link> : null}</p>;')).toEqual([
      false,
    ]);
    const help = 'function Help() { return (<Link href="/a">A</Link>); }';
    expect(marks(`${help} const x = <p>Words <Help /></p>;`)).toEqual([false]);
    expect(marks(`${help} const x = <p>Words <Help inText /></p>;`)).toEqual([true]);
    expect(marks(`${help} const x = <p><Help /></p>;`)).toEqual([]);
  });

  it('are left out of every rule that draws a link alone as a box', () => {
    const theme = '../../../../packages/design-system/theme.css';
    // `:where` keeps the weight of the rule, so an app's own list rules still win
    const rules = ['./globals.css', theme].flatMap(
      (f) =>
        readFileSync(new URL(f, import.meta.url), 'utf8').match(
          /^.*\b(?:p|li|th|td) > a:only-child.*$/gm,
        ) ?? [],
    );
    expect(rules).toHaveLength(8);
    expect(rules.filter((rule) => !/:not\([^)]*\.in-text\)/.test(rule))).toEqual([]);
  });
});
