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

const opening = (node: ts.JsxChild) =>
  ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;

/** Words beside the link: text, or a value shown as text; `cond ? <a/> : null` draws elements, not words. */
function isWords(node: ts.JsxChild): boolean {
  if (ts.isJsxText(node)) return node.text.trim() !== '';
  if (!ts.isJsxExpression(node) || node.expression === undefined) return false;
  const value = node.expression;
  if (ts.isStringLiteralLike(value)) return value.text.trim() !== '';
  return !ts.isConditionalExpression(value) && !ts.isBinaryExpression(value);
}

/** Links that are the only element of their p, li, th or td and have words beside them. */
function inSentences(file: string, text: string): { where: string; marked: boolean }[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { where: string; marked: boolean }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isJsxElement(node) &&
      ['p', 'li', 'th', 'td'].includes(node.openingElement.tagName.getText())
    ) {
      const elements = node.children.map(opening).filter((el) => el !== undefined);
      const [only] = elements;
      if (
        elements.length === 1 &&
        only !== undefined &&
        ['Link', 'a'].includes(only.tagName.getText()) &&
        node.children.some(isWords)
      ) {
        const line = source.getLineAndCharacterOfPosition(only.getStart()).line + 1;
        found.push({
          where: `${file.replace(SRC, '')}:${String(line)}`,
          marked: /className="(?:[^"]* )?in-text(?: [^"]*)?"/.test(only.attributes.getText()),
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
    expect(links.length).toBeGreaterThanOrEqual(9);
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
