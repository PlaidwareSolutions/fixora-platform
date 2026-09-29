/**
 * Constrained YAML reader for Fixora's machine-readable manifests (FIX-REPO-004).
 *
 * The workspace validator must read `domains/<domain>/manifest.yaml` and the canonical event
 * registry before any workspace package exists, so it cannot depend on a YAML library. This
 * reader accepts exactly the block-style subset those files use and fails closed on anything
 * else, rather than guessing:
 *
 *   - maps (`key: value`, `key:` followed by an indented block);
 *   - sequences of scalars or of flat maps (`- value`, `- key: value` with continuation lines);
 *   - plain, 'single-quoted' and "double-quoted" scalars; `[]` and `{}` as explicit empties;
 *   - `null`/`~`, `true`/`false` and integers as typed values; everything else is a string;
 *   - `#` comments and blank lines.
 *
 * Rejected with a `YamlSubsetError` naming the line: tabs, document markers, anchors, aliases,
 * tags, block scalars (`|`, `>`), non-empty flow collections, multi-line scalars, duplicate keys
 * and complex keys.
 */

export class YamlSubsetError extends Error {
  /** @param {string} message @param {number} line 1-based line number */
  constructor(message, line) {
    super(`line ${line}: ${message}`);
    this.name = 'YamlSubsetError';
    this.line = line;
  }
}

const KEY_PATTERN = /^([A-Za-z_][\w./-]*):(?:\s+(.*))?$/;
const RESERVED_START = /^[[{&*!|>%@`?,]/;

/** Removes a trailing `# comment` that sits outside quotes. */
function stripComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") i += 1;
        else quote = null;
      } else if (quote === '"' && ch === '\\') {
        i += 1;
      }
    } else if (ch === '"' || ch === "'") {
      if (i === 0 || /\s/.test(text[i - 1])) quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text.trimEnd();
}

function parseScalar(raw, line) {
  const text = raw.trim();
  if (text === '')
    throw new YamlSubsetError('empty value; use [] or {} for an explicit empty', line);
  if (text === '[]') return [];
  if (text === '{}') return {};
  if (text.startsWith("'")) {
    const body = text.slice(1, -1);
    if (!text.endsWith("'") || text.length < 2 || body.replaceAll("''", '').includes("'"))
      throw new YamlSubsetError('unterminated or malformed single-quoted scalar', line);
    return body.replaceAll("''", "'");
  }
  if (text.startsWith('"')) {
    if (!text.endsWith('"') || text.length < 2)
      throw new YamlSubsetError('unterminated double-quoted scalar', line);
    let out = '';
    const body = text.slice(1, -1);
    for (let i = 0; i < body.length; i += 1) {
      const ch = body[i];
      if (ch === '"')
        throw new YamlSubsetError('unescaped quote inside double-quoted scalar', line);
      if (ch !== '\\') {
        out += ch;
        continue;
      }
      const next = body[i + 1];
      i += 1;
      if (next === '"' || next === '\\' || next === '/') out += next;
      else if (next === 'n') out += '\n';
      else if (next === 't') out += '\t';
      else throw new YamlSubsetError(`unsupported escape \\${next ?? ''}`, line);
    }
    return out;
  }
  if (RESERVED_START.test(text))
    throw new YamlSubsetError(
      `unsupported syntax "${text[0]}" (flow collections, anchors, aliases, tags and block scalars are outside the subset)`,
      line,
    );
  if (text === 'null' || text === '~') return null;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^-?\d+$/.test(text)) return Number(text);
  return text;
}

/**
 * Parses `text` and returns the document value (a map or a sequence).
 * @param {string} text
 */
export function parseYamlSubset(text) {
  const lines = [];
  const raw = text.split(/\r?\n/);
  for (let i = 0; i < raw.length; i += 1) {
    const number = i + 1;
    if (raw[i].includes('\t')) throw new YamlSubsetError('tabs are not allowed', number);
    const content = stripComment(raw[i]);
    if (!content.trim()) continue;
    const indent = content.length - content.trimStart().length;
    const body = content.trim();
    if (body === '---' || body === '...')
      throw new YamlSubsetError('document markers are outside the subset', number);
    lines.push({ indent, body, number });
  }
  if (lines.length === 0) throw new YamlSubsetError('document is empty', 1);

  let position = 0;

  function parseNode(indent) {
    const first = lines[position];
    if (first.body === '-' || first.body.startsWith('- ')) return parseSequence(indent);
    if (KEY_PATTERN.test(first.body)) return parseMap(indent);
    throw new YamlSubsetError(
      `expected "key: value" or "- item", found "${first.body}"`,
      first.number,
    );
  }

  function parseMap(indent) {
    const result = {};
    while (position < lines.length && lines[position].indent === indent) {
      const line = lines[position];
      if (line.body === '-' || line.body.startsWith('- ')) break;
      const match = KEY_PATTERN.exec(line.body);
      if (!match)
        throw new YamlSubsetError(`expected "key: value", found "${line.body}"`, line.number);
      const [, key, value] = match;
      if (Object.hasOwn(result, key))
        throw new YamlSubsetError(`duplicate key "${key}"`, line.number);
      position += 1;
      const next = lines[position];
      if (value !== undefined) {
        if (next && next.indent > indent)
          throw new YamlSubsetError(
            `"${key}" has both an inline value and a nested block (multi-line scalars are outside the subset)`,
            next.number,
          );
        result[key] = parseScalar(value, line.number);
        continue;
      }
      if (!next || next.indent < indent)
        throw new YamlSubsetError(
          `"${key}" has no value; use [] or {} for an explicit empty`,
          line.number,
        );
      if (next.indent === indent) {
        if (!(next.body === '-' || next.body.startsWith('- ')))
          throw new YamlSubsetError(
            `"${key}" has no value; use [] or {} for an explicit empty`,
            line.number,
          );
        result[key] = parseSequence(indent);
      } else {
        result[key] = parseNode(next.indent);
      }
    }
    if (position < lines.length && lines[position].indent > indent) {
      const stray = lines[position];
      throw new YamlSubsetError(`unexpected indentation before "${stray.body}"`, stray.number);
    }
    return result;
  }

  function parseSequence(indent) {
    const result = [];
    while (position < lines.length && lines[position].indent === indent) {
      const line = lines[position];
      if (!(line.body === '-' || line.body.startsWith('- '))) break;
      const item = line.body === '-' ? '' : line.body.slice(2).trimStart();
      const itemIndent = indent + (line.body.length - item.length);
      position += 1;
      const next = lines[position];
      if (item === '') {
        if (!next || next.indent <= indent)
          throw new YamlSubsetError('empty sequence item', line.number);
        result.push(parseNode(next.indent));
        continue;
      }
      if (KEY_PATTERN.test(item)) {
        // A flat map that starts on the dash line: re-read the item as a map line at the
        // indentation of its content, so continuation lines attach to the same map.
        position -= 1;
        lines[position] = { indent: itemIndent, body: item, number: line.number };
        result.push(parseMap(itemIndent));
        continue;
      }
      if (next && next.indent > indent)
        throw new YamlSubsetError(
          'multi-line scalars and nested blocks after a scalar item are outside the subset',
          next.number,
        );
      result.push(parseScalar(item, line.number));
    }
    if (position < lines.length && lines[position].indent > indent) {
      const stray = lines[position];
      throw new YamlSubsetError(`unexpected indentation before "${stray.body}"`, stray.number);
    }
    return result;
  }

  const value = parseNode(lines[0].indent);
  if (position < lines.length) {
    const stray = lines[position];
    throw new YamlSubsetError(`unexpected content "${stray.body}"`, stray.number);
  }
  return value;
}
