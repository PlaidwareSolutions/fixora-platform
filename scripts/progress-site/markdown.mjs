/**
 * Fixora progress-report Markdown renderer (governance tooling, see README.md).
 *
 * This is NOT a general-purpose Markdown implementation. It renders exactly the grammar that
 * docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md uses, plus two inexpensive additions (fenced
 * code blocks and ordered lists), and fails closed on everything else: an unsupported construct
 * raises SITE_UNSUPPORTED_MARKDOWN with the source line, so the published site never silently
 * approximates the report. Zero dependencies.
 *
 * Block grammar (blank lines separate blocks; a table must be preceded by a blank line):
 *   # to ####        ATX headings, levels 1 to 4
 *   ---              thematic break (never directly under text, which would be a setext heading)
 *   <!-- ... -->     HTML comment starting at column 0: consumed, never emitted
 *   | a | b |        GFM pipe table: header row, delimiter row, body rows; `\|` is a literal pipe
 *   - item           bullet list, one level, tight
 *   1. item          ordered list, one level, tight
 *   ```lang          fenced code block
 *   text             paragraph; consecutive lines join
 * Inline grammar: `code`, **strong**, plain text. `&`, `<`, `>` and `"` are always escaped.
 */

export const UNSUPPORTED = 'SITE_UNSUPPORTED_MARKDOWN';
export const TABLE_MALFORMED = 'SITE_TABLE_MALFORMED';

export class MarkdownError extends Error {
  constructor(code, message, line) {
    super(message);
    this.name = 'MarkdownError';
    this.code = code;
    this.line = line;
  }
}

const unsupported = (message, line) => new MarkdownError(UNSUPPORTED, message, line);
const malformed = (message, line) => new MarkdownError(TABLE_MALFORMED, message, line);

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const CODE_SPAN = /`([^`\n]+)`/g;
const STRONG = /\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*/g;
const HARD_BREAK = / {2,}$/;

/** Inline constructs outside the grammar, checked on text with code spans removed. */
const INLINE_REJECTIONS = [
  [/!\[/, 'image syntax (![...]) is not supported'],
  [/\]\(/, 'link syntax ([text](url)) is not supported'],
  [/^\[[^\]]+\]:/m, 'link reference definitions are not supported'],
  [/<[A-Za-z/!?]/, 'raw HTML and autolinks (<...>) are not supported'],
  [/\\[!-/:-@[-`{-~]/, 'backslash escapes are not supported'],
  [
    /&(?:[A-Za-z][A-Za-z0-9]*|#\d+|#[xX][0-9A-Fa-f]+);/,
    'HTML entities are not supported; write the character itself',
  ],
  [/~~/, 'strikethrough (~~) is not supported'],
];

/** Throws when `text` (one inline run) uses anything outside the inline grammar. */
export function checkInline(text, line) {
  const bare = text.replace(CODE_SPAN, ' ');
  if (bare.includes('`')) throw unsupported('unbalanced code span (`)', line);
  for (const [pattern, message] of INLINE_REJECTIONS) {
    if (pattern.test(bare)) throw unsupported(message, line);
  }
  const plain = bare.replace(STRONG, ' ');
  if (plain.includes('*')) {
    throw unsupported('emphasis with * is not supported (only **strong** is)', line);
  }
  if (/(^|[\s(["'])_(?=\S)/.test(plain) || /(?<=\S)_(?=[\s)\]"'.,;:!?]|$)/.test(plain)) {
    throw unsupported('emphasis with _ is not supported', line);
  }
}

function strong(segment) {
  return escapeHtml(segment).replace(STRONG, '<strong>$1</strong>');
}

/** Renders one inline run (heading text, paragraph, list item, table cell) to HTML. */
export function renderInline(text, line) {
  checkInline(text, line);
  let html = '';
  let last = 0;
  for (const match of text.matchAll(CODE_SPAN)) {
    html += strong(text.slice(last, match.index));
    html += `<code>${escapeHtml(match[1])}</code>`;
    last = match.index + match[0].length;
  }
  return html + strong(text.slice(last));
}

const HEADING = /^(#{1,6})(?:\s+(.*?))?\s*$/;
const FENCE = /^```(.*)$/;
const FENCE_CLOSE = /^```\s*$/;
const HR = /^-{3,}\s*$/;
const BULLET = /^- (.*)$/;
const ORDERED = /^(\d+)\. (.*)$/;
/** Line starts that can never be paragraph text under this grammar (`**strong**` may start one). */
const RESERVED_START = /^(?:[#>|<+~-]|\*(?!\*)|\d+\. |```)/;

function splitCells(rawLine, line) {
  const trimmed = rawLine.trim();
  if (trimmed.length < 2 || !trimmed.startsWith('|') || !trimmed.endsWith('|')) {
    throw malformed('table rows must start and end with |', line);
  }
  const inner = trimmed.slice(1, -1);
  const cells = [];
  let current = '';
  for (let k = 0; k < inner.length; k += 1) {
    const ch = inner[k];
    if (ch === '\\' && inner[k + 1] === '|') {
      current += '|';
      k += 1;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Tokenizes report Markdown into block tokens. Every token carries its 1-based source `line`.
 * @returns {Array<{type: string, line: number}>}
 */
export function tokenize(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const tokens = [];
  let i = 0;
  let previous = 'blank'; // 'blank' | 'paragraph' | 'block'

  const rejectLine = (raw, line) => {
    if (/^\s/.test(raw)) {
      throw unsupported(
        'indented content (indented code, nested list or continuation line) is not supported',
        line,
      );
    }
    if (HARD_BREAK.test(raw)) {
      throw unsupported('hard line break (two trailing spaces) is not supported', line);
    }
  };

  while (i < lines.length) {
    const raw = lines[i];
    const line = i + 1;
    if (raw.trim() === '') {
      previous = 'blank';
      i += 1;
      continue;
    }
    rejectLine(raw, line);

    if (raw.startsWith('<!--')) {
      const buffer = [];
      let closed = false;
      while (i < lines.length) {
        const current = lines[i];
        buffer.push(current);
        i += 1;
        if (current.includes('-->')) {
          if (!/-->\s*$/.test(current)) {
            throw unsupported('content after --> on the same line is not supported', i);
          }
          closed = true;
          break;
        }
      }
      if (!closed) throw unsupported('unclosed HTML comment', line);
      tokens.push({ type: 'comment', text: buffer.join('\n'), line });
      previous = 'block';
      continue;
    }
    if (raw.startsWith('<')) throw unsupported('raw HTML blocks are not supported', line);

    if (raw.startsWith('#')) {
      const match = HEADING.exec(raw);
      if (!match || !match[2]) {
        throw unsupported('heading marker must be followed by a space and text', line);
      }
      if (match[1].length > 4)
        throw unsupported('headings deeper than level 4 are not supported', line);
      checkInline(match[2], line);
      tokens.push({ type: 'heading', depth: match[1].length, text: match[2], line });
      previous = 'block';
      i += 1;
      continue;
    }

    if (HR.test(raw)) {
      if (previous === 'paragraph') {
        throw unsupported(
          'setext heading (--- directly under text) is not supported; put a blank line before a thematic break',
          line,
        );
      }
      tokens.push({ type: 'hr', line });
      previous = 'block';
      i += 1;
      continue;
    }
    if (/^(?:\*{3,}|_{3,})\s*$/.test(raw)) {
      throw unsupported('thematic breaks must be written as ---', line);
    }

    if (raw.startsWith('```')) {
      const info = FENCE.exec(raw)[1].trim();
      if (info && !/^[\w.+-]+$/.test(info)) {
        throw unsupported('code fence info string must be a simple language name', line);
      }
      const body = [];
      i += 1;
      while (i < lines.length && !FENCE_CLOSE.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      if (i >= lines.length) throw unsupported('unclosed fenced code block', line);
      i += 1;
      tokens.push({ type: 'code', lang: info, text: body.join('\n'), line });
      previous = 'block';
      continue;
    }
    if (raw.startsWith('~~~')) throw unsupported('fenced code must use ```', line);
    if (raw.startsWith('>')) throw unsupported('blockquotes are not supported', line);

    if (raw.startsWith('|')) {
      if (previous === 'paragraph')
        throw unsupported('a table must be preceded by a blank line', line);
      const header = splitCells(raw, line);
      i += 1;
      if (i >= lines.length || !lines[i].startsWith('|')) {
        throw malformed('table header must be followed by a delimiter row', line);
      }
      const delimiter = splitCells(lines[i], i + 1);
      if (delimiter.length !== header.length) {
        throw malformed(
          `delimiter row has ${delimiter.length} cells, header has ${header.length}`,
          i + 1,
        );
      }
      const align = delimiter.map((cell, column) => {
        const match = /^(:?)-+(:?)$/.exec(cell);
        if (!match) {
          throw malformed(
            `delimiter cell ${column + 1} must look like --- or :---: (found "${cell}")`,
            i + 1,
          );
        }
        if (match[1] && match[2]) return 'center';
        if (match[2]) return 'right';
        if (match[1]) return 'left';
        return null;
      });
      i += 1;
      const rows = [];
      while (i < lines.length && lines[i].trim() !== '') {
        if (!lines[i].startsWith('|'))
          throw malformed('a table must be followed by a blank line', i + 1);
        rejectLine(lines[i], i + 1);
        const cells = splitCells(lines[i], i + 1);
        if (cells.length !== header.length) {
          throw malformed(`row has ${cells.length} cells, header has ${header.length}`, i + 1);
        }
        rows.push({ cells, line: i + 1 });
        i += 1;
      }
      for (const cell of header) checkInline(cell, line);
      for (const row of rows) for (const cell of row.cells) checkInline(cell, row.line);
      tokens.push({ type: 'table', header, align, rows, line });
      previous = 'block';
      continue;
    }

    if (/^[*+] /.test(raw)) throw unsupported('bullet list items must start with "- "', line);
    if (BULLET.test(raw) || ORDERED.test(raw)) {
      const ordered = ORDERED.test(raw);
      const pattern = ordered ? ORDERED : BULLET;
      const start = ordered ? Number(ORDERED.exec(raw)[1]) : 1;
      // CommonMark lets a bullet list, or an ordered list starting at 1, interrupt a paragraph.
      if (previous === 'paragraph' && ordered && start !== 1) {
        throw unsupported(
          'an ordered list that does not start at 1 must be preceded by a blank line',
          line,
        );
      }
      const items = [];
      while (i < lines.length && lines[i].trim() !== '') {
        const match = pattern.exec(lines[i]);
        if (!match) {
          if (BULLET.test(lines[i]) || ORDERED.test(lines[i])) {
            throw unsupported('mixed list markers in one list are not supported', i + 1);
          }
          if (/^\s/.test(lines[i])) {
            throw unsupported('nested lists and continuation lines are not supported', i + 1);
          }
          throw unsupported('a list must be followed by a blank line', i + 1);
        }
        rejectLine(lines[i], i + 1);
        const itemText = ordered ? match[2] : match[1];
        checkInline(itemText, i + 1);
        items.push({ text: itemText.trimEnd(), line: i + 1 });
        i += 1;
      }
      let next = i;
      while (next < lines.length && lines[next].trim() === '') next += 1;
      if (next < lines.length && next > i && pattern.test(lines[next])) {
        throw unsupported(
          'loose lists (items separated by blank lines) are not supported',
          next + 1,
        );
      }
      tokens.push({ type: 'list', ordered, start, items, line });
      previous = 'block';
      continue;
    }

    if (RESERVED_START.test(raw)) {
      throw unsupported(`line starts with "${raw[0]}" but is not a recognised block`, line);
    }

    const parts = [];
    while (i < lines.length && lines[i].trim() !== '' && !RESERVED_START.test(lines[i])) {
      rejectLine(lines[i], i + 1);
      parts.push(lines[i].trimEnd());
      i += 1;
    }
    const paragraph = parts.join('\n');
    checkInline(paragraph, line);
    tokens.push({ type: 'paragraph', text: paragraph, line });
    previous = 'paragraph';
  }
  return tokens;
}

/**
 * Renders a table token. Hooks let the site decorate cells (badges, bars) and wrap tables
 * without the renderer knowing about presentation:
 *   cell({ text, html, row, column, header, line }) -> html | undefined
 *   caption(token) -> { id, html } | undefined
 *   table(html, token) -> html
 */
export function renderTable(token, hooks = {}) {
  const alignClass = (column) =>
    token.align[column] ? ` class="align-${token.align[column]}"` : '';
  const head = token.header
    .map(
      (text, column) =>
        `<th scope="col"${alignClass(column)}>${renderInline(text, token.line)}</th>`,
    )
    .join('');
  const body = token.rows
    .map((row, rowIndex) => {
      const cells = row.cells.map((text, column) => {
        const html = renderInline(text, row.line);
        const decorated =
          hooks.cell?.({
            text,
            html,
            row: rowIndex,
            column,
            header: token.header[column],
            line: row.line,
          }) ?? html;
        return `<td${alignClass(column)}>${decorated}</td>`;
      });
      return `<tr>${cells.join('')}</tr>`;
    })
    .join('\n');
  const caption = hooks.caption?.(token);
  const captionHtml = caption ? `<caption id="${caption.id}">${caption.html}</caption>` : '';
  const table = `<table>${captionHtml}<thead><tr>${head}</tr></thead><tbody>\n${body}\n</tbody></table>`;
  return hooks.table ? hooks.table(table, token) : table;
}

/** Renders one block token; comments render to the empty string. */
export function renderToken(token, hooks = {}) {
  switch (token.type) {
    case 'comment':
      return '';
    case 'hr':
      return '<hr>';
    case 'heading': {
      const attributes = hooks.headingAttributes?.(token) ?? '';
      return `<h${token.depth}${attributes}>${renderInline(token.text, token.line)}</h${token.depth}>`;
    }
    case 'paragraph':
      return `<p>${renderInline(token.text, token.line)}</p>`;
    case 'code': {
      const language = token.lang ? ` class="language-${escapeHtml(token.lang)}"` : '';
      return `<pre><code${language}>${escapeHtml(token.text)}</code></pre>`;
    }
    case 'list': {
      const tag = token.ordered ? 'ol' : 'ul';
      const start = token.ordered && token.start !== 1 ? ` start="${token.start}"` : '';
      const items = token.items.map((item) => `<li>${renderInline(item.text, item.line)}</li>`);
      return `<${tag}${start}>\n${items.join('\n')}\n</${tag}>`;
    }
    case 'table':
      return renderTable(token, hooks);
    default:
      throw new Error(`unknown token type "${token.type}"`);
  }
}

/** Renders a token list to HTML, one block per line, comments omitted. */
export function renderTokens(tokens, hooks = {}) {
  return tokens
    .map((token) => renderToken(token, hooks))
    .filter(Boolean)
    .join('\n');
}

/** Renders a whole Markdown document; convenience for tests and callers without hooks. */
export function renderMarkdown(text, hooks = {}) {
  return renderTokens(tokenize(text), hooks);
}
