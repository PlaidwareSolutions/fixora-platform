import ts from 'typescript';

/**
 * Finds text a person can read that describes the build instead of the product (owner decision
 * 2026-12-26, placeholder wording): "not for release", "PLACEHOLDER", "Test version", a decision
 * number and the like. The one mark allowed is "(Placeholder)" at the end of a text.
 *
 * Lexical over the syntax tree, so comments never count. In a web client every JSX text and every
 * string with a space in it is taken as visible, except in an import, in a thrown error and in a
 * type. In server code only the `message` of an error and the named wording files are read
 * (`onlyMessages`), because descriptions, metrics and settings are for engineers. Limits: a text
 * put together from single words, or served by the database, is not seen.
 */
export interface WordingFinding {
  readonly line: number;
  readonly words: string;
  readonly text: string;
}

const MARK = /\s*\(Placeholder\)\s*$/;
const FORBIDDEN =
  /not[ _-]for[ _-](?:release|production)|not released|\btest version|real data|placeholder|interim|pending counsel|\bcounsel\b|\bfixtures?\b|\bgoverned\b|\brule R-\d+|\b(?:OD|FD|FIX)-[A-Z0-9]+/i;

/** The forbidden words of one text, or `undefined`. The mark counts only where the text ends. */
export function forbiddenWords(text: string): string | undefined {
  return FORBIDDEN.exec(text.replace(MARK, ''))?.[0];
}

/** Attributes whose value a person reads or hears even when it is a single word. */
const SPOKEN = /^(?:aria-label|aria-description|aria-roledescription|alt|title|placeholder|label)$/;

export function scanVisibleWording(
  file: string,
  source: string,
  { onlyMessages = false }: { readonly onlyMessages?: boolean } = {},
): WordingFinding[] {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found: WordingFinding[] = [];

  const check = (node: ts.Node, text: string): void => {
    const words = forbiddenWords(text);
    if (words === undefined) return;
    found.push({
      line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
      words,
      text: text.replace(/\s+/g, ' ').trim(),
    });
  };

  const visit = (node: ts.Node, reading: boolean): void => {
    if (
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isThrowStatement(node) ||
      ts.isTypeNode(node)
    ) {
      return;
    }
    let read = reading;
    if (ts.isPropertyAssignment(node) && node.name.getText(tree) === 'message') read = true;
    const spoken =
      ts.isStringLiteral(node) &&
      ts.isJsxAttribute(node.parent) &&
      SPOKEN.test(node.parent.name.getText(tree));
    if (read) {
      if (ts.isJsxText(node)) check(node, node.text);
      else if (
        ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)
      ) {
        if (spoken || /\s/.test(node.text.trim()) || node.text.startsWith(' ')) {
          check(node, node.text);
        }
      }
    }
    ts.forEachChild(node, (child) => {
      visit(child, read);
    });
  };
  visit(tree, !onlyMessages);
  return found;
}
