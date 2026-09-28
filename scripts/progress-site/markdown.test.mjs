/**
 * Tests for the Fixora progress-report Markdown renderer: every supported construct renders to
 * the expected HTML, escaping is unconditional, and every construct outside the grammar fails
 * closed with SITE_UNSUPPORTED_MARKDOWN (or SITE_TABLE_MALFORMED) and the offending source line.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MarkdownError,
  TABLE_MALFORMED,
  UNSUPPORTED,
  escapeHtml,
  renderInline,
  renderMarkdown,
  renderTable,
  tokenize,
} from './markdown.mjs';

function rejects(markdown, code, line, fragment) {
  assert.throws(
    () => tokenize(markdown),
    (error) => {
      assert.ok(error instanceof MarkdownError, `expected MarkdownError, got ${error}`);
      assert.equal(error.code, code);
      assert.equal(error.line, line, `line for: ${error.message}`);
      if (fragment) assert.match(error.message, fragment);
      return true;
    },
  );
}

describe('supported grammar renders to semantic HTML', () => {
  test('headings levels 1 to 4 with inline formatting', () => {
    assert.equal(
      renderMarkdown('# Title\n\n## Two `x`\n\n### Three\n\n#### Four'),
      '<h1>Title</h1>\n<h2>Two <code>x</code></h2>\n<h3>Three</h3>\n<h4>Four</h4>',
    );
  });

  test('paragraphs join consecutive lines and may start with strong text', () => {
    assert.equal(
      renderMarkdown('one\ntwo\n\n**Bold:** three'),
      '<p>one\ntwo</p>\n<p><strong>Bold:</strong> three</p>',
    );
  });

  test('inline strong and code; code spans protect their contents', () => {
    assert.equal(
      renderInline('a **b c** `**d**` e', 1),
      'a <strong>b c</strong> <code>**d**</code> e',
    );
    assert.equal(
      renderInline('`a | b` and `<x>`', 1),
      '<code>a | b</code> and <code>&lt;x&gt;</code>',
    );
  });

  test('HTML special characters are always escaped', () => {
    assert.equal(escapeHtml('& < > "'), '&amp; &lt; &gt; &quot;');
    assert.equal(
      renderMarkdown('Trust & Risk: 3 > 2, "quoted"'),
      '<p>Trust &amp; Risk: 3 &gt; 2, &quot;quoted&quot;</p>',
    );
  });

  test('thematic break, bullet list, ordered list with start, fenced code', () => {
    assert.equal(renderMarkdown('---'), '<hr>');
    assert.equal(
      renderMarkdown('- a\n- **b**'),
      '<ul>\n<li>a</li>\n<li><strong>b</strong></li>\n</ul>',
    );
    assert.equal(renderMarkdown('3. a\n4. b'), '<ol start="3">\n<li>a</li>\n<li>b</li>\n</ol>');
    assert.equal(renderMarkdown('1. a'), '<ol>\n<li>a</li>\n</ol>');
    assert.equal(
      renderMarkdown('```text\nnode x.mjs <a>\n\n  indented ok\n```'),
      '<pre><code class="language-text">node x.mjs &lt;a&gt;\n\n  indented ok</code></pre>',
    );
    assert.equal(renderMarkdown('```\nplain\n```'), '<pre><code>plain</code></pre>');
  });

  test('a bullet list may interrupt a paragraph, as CommonMark allows', () => {
    assert.equal(
      renderMarkdown('**Risks.**\n- one\n- two'),
      '<p><strong>Risks.</strong></p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>',
    );
  });

  test('pipe tables with alignment, empty header cells and escaped pipes', () => {
    const [token] = tokenize('| Report identity | |\n|---:|:-:|\n| a \\| b | `c` |');
    assert.equal(token.type, 'table');
    assert.deepEqual(token.header, ['Report identity', '']);
    assert.deepEqual(token.align, ['right', 'center']);
    assert.deepEqual(token.rows[0].cells, ['a | b', '`c`']);
    assert.equal(
      renderTable(token),
      '<table><thead><tr><th scope="col" class="align-right">Report identity</th><th scope="col" class="align-center"></th></tr></thead><tbody>\n<tr><td class="align-right">a | b</td><td class="align-center"><code>c</code></td></tr>\n</tbody></table>',
    );
  });

  test('table hooks decorate cells, add captions and wrap the table', () => {
    const [token] = tokenize('| Item | Status |\n|---|---|\n| x | DONE |');
    const html = renderTable(token, {
      cell: ({ text, header, column, row, line }) =>
        header === 'Status' ? `[${text}:${column}:${row}:${line}]` : undefined,
      caption: () => ({ id: 'cap', html: 'Caption' }),
      table: (table) => `<div>${table}</div>`,
    });
    assert.equal(
      html,
      '<div><table><caption id="cap">Caption</caption><thead><tr><th scope="col">Item</th><th scope="col">Status</th></tr></thead><tbody>\n<tr><td>x</td><td>[DONE:1:0:3]</td></tr>\n</tbody></table></div>',
    );
  });

  test('HTML comments are tokenized with their line and never rendered', () => {
    const tokens = tokenize('a\n\n<!-- progress-metrics\nmain_sha: x\n-->\n\nb');
    assert.deepEqual(
      tokens.map((token) => [token.type, token.line]),
      [
        ['paragraph', 1],
        ['comment', 3],
        ['paragraph', 7],
      ],
    );
    assert.equal(renderMarkdown('<!-- hidden -->\n\ntext'), '<p>text</p>');
  });

  test('CRLF input tokenizes like LF input', () => {
    assert.equal(renderMarkdown('# A\r\n\r\ntext\r\n'), renderMarkdown('# A\n\ntext\n'));
  });

  test('rendering is deterministic', () => {
    const source = '# T\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- x\n';
    assert.equal(renderMarkdown(source), renderMarkdown(source));
  });
});

describe('unsupported constructs fail closed with the source line', () => {
  const cases = [
    ['link', 'ok\n\nsee [docs](docs/x.md)', 3, /link syntax/],
    ['image', 'ok\n\n![alt](x.png)', 3, /image syntax/],
    ['reference definition', '[x]: docs/y.md', 1, /link reference/],
    ['raw HTML', 'text <b>bold</b>', 1, /raw HTML/],
    ['raw HTML block', '<div>x</div>', 1, /raw HTML/],
    ['autolink', 'see <https://example.test>', 1, /raw HTML and autolinks/],
    ['blockquote', '> quoted', 1, /blockquote/],
    ['nested list', '- a\n  - b', 2, /nested lists/],
    ['indented code', 'p\n\n    code', 3, /indented content/],
    ['setext heading', 'Title\n---', 2, /setext/],
    ['level 5 heading', '##### deep', 1, /deeper than level 4/],
    ['heading without space', '#tag', 1, /followed by a space/],
    ['asterisk bullet', '* item', 1, /must start with "- "/],
    ['single-asterisk emphasis', 'a *b* c', 1, /emphasis with \*/],
    ['unbalanced strong', 'a **b c', 1, /emphasis with \*/],
    ['underscore emphasis', 'a _b_ c', 1, /emphasis with _/],
    ['HTML entity', 'a &amp; b', 1, /HTML entities/],
    ['backslash escape', 'a \\* b', 1, /backslash escapes/],
    ['hard line break', 'a  \nb', 1, /hard line break/],
    ['strikethrough', 'a ~~gone~~ b', 1, /strikethrough/],
    ['table after paragraph', 'text\n| a |\n|---|', 2, /preceded by a blank line/],
    ['unclosed fence', '```\ncode', 1, /unclosed fenced/],
    ['tilde fence', '~~~\ncode\n~~~', 1, /must use ```/],
    ['loose list', '- a\n\n- b', 3, /loose lists/],
    ['mixed markers', '- a\n1. b', 2, /mixed list markers/],
    ['text after list', '- a\ntext', 2, /followed by a blank line/],
    ['ordered list not from 1 after paragraph', 'text\n2. b', 2, /does not start at 1/],
    ['unclosed comment', '<!-- open', 1, /unclosed HTML comment/],
    ['trailing content after comment', '<!-- a --> b', 1, /content after -->/],
    ['unbalanced code span', 'a `b', 1, /unbalanced code span/],
    ['reserved line start', '-ish', 1, /not a recognised block/],
    ['star-star-star break', '***', 1, /written as ---/],
    ['intraword underscore is fine but trailing is not', 'snake_case ok_', 1, /emphasis with _/],
  ];
  for (const [name, markdown, line, fragment] of cases) {
    test(name, () => rejects(markdown, UNSUPPORTED, line, fragment));
  }

  test('intraword underscores and code with underscores are accepted', () => {
    assert.equal(
      renderMarkdown('snake_case and `wave_0_done`'),
      '<p>snake_case and <code>wave_0_done</code></p>',
    );
  });
});

describe('malformed tables fail closed with SITE_TABLE_MALFORMED', () => {
  const cases = [
    ['missing delimiter row', '| a |\ntext', 1, /delimiter row/],
    ['delimiter cell count', '| a | b |\n|---|', 2, /delimiter row has 1 cells/],
    ['bad delimiter cell', '| a |\n| x |', 2, /must look like ---/],
    ['row cell count', '| a | b |\n|---|---|\n| only |', 3, /row has 1 cells/],
    ['row without closing pipe', '| a |\n|---|\n| x', 3, /start and end with \|/],
    ['text directly after table', '| a |\n|---|\n| x |\nafter', 4, /followed by a blank line/],
  ];
  for (const [name, markdown, line, fragment] of cases) {
    test(name, () => rejects(markdown, TABLE_MALFORMED, line, fragment));
  }
});
