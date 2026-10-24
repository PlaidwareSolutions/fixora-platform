/**
 * Constrained YAML reader for the event registries (FIX-EVT-001): a TypeScript port of
 * `scripts/manifest-yaml.mjs` (FIX-REPO-004), so `@fixora/platform-events` reads the documentation
 * catalog and `contracts/events/registry.yaml` with exactly the rules the workspace validator uses
 * and adds no YAML dependency. It accepts the same block-style subset and fails closed on anything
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
 * and complex keys. Keys are stored as own data properties, so a `__proto__` key cannot reach a
 * prototype. Unlike the script it ports, a message names the line and the rule only and never
 * echoes a key, value or line of the input (at most the one reserved character that was refused),
 * so input content cannot reach findings, errors or CLI output.
 */

export type YamlValue =
  null | boolean | number | string | YamlValue[] | { [key: string]: YamlValue };

export class YamlSubsetError extends Error {
  override readonly name = 'YamlSubsetError';
  /** 1-based line number. */
  readonly line: number;

  constructor(message: string, line: number) {
    super(`line ${String(line)}: ${message}`);
    this.line = line;
  }
}

interface Line {
  readonly indent: number;
  readonly body: string;
  readonly number: number;
}

const KEY_PATTERN = /^([A-Za-z_][\w./-]*):(?:\s+(.*))?$/;
const RESERVED_START = /^[[{&*!|>%@`?,]/;
const WHITESPACE = /\s/;

/** Removes a trailing `# comment` that sits outside quotes. */
function stripComment(text: string): string {
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    const previous = i === 0 ? '' : text.charAt(i - 1);
    if (quote !== null) {
      if (ch === quote) {
        if (quote === "'" && text.charAt(i + 1) === "'") i += 1;
        else quote = null;
      } else if (quote === '"' && ch === '\\') {
        i += 1;
      }
    } else if (ch === '"' || ch === "'") {
      if (i === 0 || WHITESPACE.test(previous)) quote = ch;
    } else if (ch === '#' && (i === 0 || WHITESPACE.test(previous))) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text.trimEnd();
}

function parseScalar(raw: string, line: number): YamlValue {
  const text = raw.trim();
  if (text === '') {
    throw new YamlSubsetError('empty value; use [] or {} for an explicit empty', line);
  }
  if (text === '[]') return [];
  if (text === '{}') return {};
  if (text.startsWith("'")) {
    const body = text.slice(1, -1);
    if (!text.endsWith("'") || text.length < 2 || body.replaceAll("''", '').includes("'")) {
      throw new YamlSubsetError('unterminated or malformed single-quoted scalar', line);
    }
    return body.replaceAll("''", "'");
  }
  if (text.startsWith('"')) {
    if (!text.endsWith('"') || text.length < 2) {
      throw new YamlSubsetError('unterminated double-quoted scalar', line);
    }
    let out = '';
    const body = text.slice(1, -1);
    for (let i = 0; i < body.length; i += 1) {
      const ch = body.charAt(i);
      if (ch === '"') {
        throw new YamlSubsetError('unescaped quote inside double-quoted scalar', line);
      }
      if (ch !== '\\') {
        out += ch;
        continue;
      }
      const next = body.charAt(i + 1);
      i += 1;
      if (next === '"' || next === '\\' || next === '/') out += next;
      else if (next === 'n') out += '\n';
      else if (next === 't') out += '\t';
      else throw new YamlSubsetError('unsupported escape sequence', line);
    }
    return out;
  }
  if (RESERVED_START.test(text)) {
    throw new YamlSubsetError(
      `unsupported syntax "${text.charAt(0)}" (flow collections, anchors, aliases, tags and block scalars are outside the subset)`,
      line,
    );
  }
  if (text === 'null' || text === '~') return null;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^-?\d+$/.test(text)) return Number(text);
  return text;
}

const isSequenceLine = (body: string): boolean => body === '-' || body.startsWith('- ');

/** Parses `text` and returns the document value (a map or a sequence). */
export function parseYamlSubset(text: string): YamlValue {
  const lines: Line[] = [];
  const raw = text.split(/\r?\n/);
  for (let i = 0; i < raw.length; i += 1) {
    const number = i + 1;
    const source = raw[i] ?? '';
    if (source.includes('\t')) throw new YamlSubsetError('tabs are not allowed', number);
    const content = stripComment(source);
    if (!content.trim()) continue;
    const indent = content.length - content.trimStart().length;
    const body = content.trim();
    if (body === '---' || body === '...') {
      throw new YamlSubsetError('document markers are outside the subset', number);
    }
    lines.push({ indent, body, number });
  }
  const firstLine = lines[0];
  if (firstLine === undefined) throw new YamlSubsetError('document is empty', 1);

  let position = 0;
  const at = (index: number): Line | undefined => lines[index];

  function parseNode(indent: number): YamlValue {
    const first = at(position);
    if (first === undefined) throw new YamlSubsetError('unexpected end of document', 1);
    if (isSequenceLine(first.body)) return parseSequence(indent);
    if (KEY_PATTERN.test(first.body)) return parseMap(indent);
    throw new YamlSubsetError('expected "key: value" or "- item"', first.number);
  }

  function parseMap(indent: number): Record<string, YamlValue> {
    const result: Record<string, YamlValue> = {};
    for (let line = at(position); line?.indent === indent; line = at(position)) {
      if (isSequenceLine(line.body)) break;
      const match = KEY_PATTERN.exec(line.body);
      const key = match?.[1];
      if (match === null || key === undefined) {
        throw new YamlSubsetError('expected "key: value"', line.number);
      }
      const value = match[2];
      if (Object.hasOwn(result, key)) {
        throw new YamlSubsetError('duplicate key', line.number);
      }
      position += 1;
      const next = at(position);
      let item: YamlValue;
      if (value !== undefined) {
        if (next !== undefined && next.indent > indent) {
          throw new YamlSubsetError(
            'a key has both an inline value and a nested block (multi-line scalars are outside the subset)',
            next.number,
          );
        }
        item = parseScalar(value, line.number);
      } else {
        if (next === undefined || next.indent < indent) {
          throw new YamlSubsetError(
            'a key has no value; use [] or {} for an explicit empty',
            line.number,
          );
        }
        if (next.indent === indent) {
          if (!isSequenceLine(next.body)) {
            throw new YamlSubsetError(
              'a key has no value; use [] or {} for an explicit empty',
              line.number,
            );
          }
          item = parseSequence(indent);
        } else {
          item = parseNode(next.indent);
        }
      }
      Object.defineProperty(result, key, {
        value: item,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    const stray = at(position);
    if (stray !== undefined && stray.indent > indent) {
      throw new YamlSubsetError('unexpected indentation', stray.number);
    }
    return result;
  }

  function parseSequence(indent: number): YamlValue[] {
    const result: YamlValue[] = [];
    for (let line = at(position); line?.indent === indent; line = at(position)) {
      if (!isSequenceLine(line.body)) break;
      const item = line.body === '-' ? '' : line.body.slice(2).trimStart();
      const itemIndent = indent + (line.body.length - item.length);
      position += 1;
      const next = at(position);
      if (item === '') {
        if (next === undefined || next.indent <= indent) {
          throw new YamlSubsetError('empty sequence item', line.number);
        }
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
      if (next !== undefined && next.indent > indent) {
        throw new YamlSubsetError(
          'multi-line scalars and nested blocks after a scalar item are outside the subset',
          next.number,
        );
      }
      result.push(parseScalar(item, line.number));
    }
    const stray = at(position);
    if (stray !== undefined && stray.indent > indent) {
      throw new YamlSubsetError('unexpected indentation', stray.number);
    }
    return result;
  }

  const value = parseNode(firstLine.indent);
  const stray = at(position);
  if (stray !== undefined) {
    throw new YamlSubsetError('unexpected content', stray.number);
  }
  return value;
}
