import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Reads Commerce specification section 5 itself (test-only). The machine tests derive their
 * expectations from it, so an arrow or a state added to the specification fails them until the
 * machine handles it (FIX-COM-003 decision D-3).
 */
const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(`../../../../../${path}`, import.meta.url)), 'utf8');

const SPEC = 'docs/04-domains/07-commerce.md';
/** The specification is one document in two files: older amendments stand in the second one. */
const AMENDMENTS_PART_1 = 'docs/04-domains/07-commerce-amendments-1.md';

const isAmendment = (part: string): boolean => /^# Amendment \d{4}-\d{2}-\d{2}: /.test(part);
const amendmentsOf = (path: string): string[] =>
  read(path)
    .split(/^(?=# )/m)
    .filter(isAmendment);
const amendments = (): string[] => [...amendmentsOf(SPEC), ...amendmentsOf(AMENDMENTS_PART_1)];

const MOVED = /^In force, text unchanged, in \[[^\]]+\]\(07-commerce-amendments-1\.md#(\S+)\)\.$/m;
const headingOf = (part: string): string => part.slice(2, part.indexOf('\n'));

/** The amendments the first file only links to, and the ones the second file holds, in order. */
export function movedAmendments(): {
  linked: { heading: string; anchor: string }[];
  held: string[];
} {
  return {
    linked: amendmentsOf(SPEC).flatMap((part) => {
      const anchor = MOVED.exec(part)?.[1];
      return anchor === undefined ? [] : [{ heading: headingOf(part), anchor }];
    }),
    held: amendmentsOf(AMENDMENTS_PART_1).map(headingOf),
  };
}
const STATE = /[A-Z][A-Z_]+/g;

function section5Block(): string {
  const text = read(SPEC);
  const section = text.slice(
    text.indexOf('# 5. State Machines'),
    text.indexOf('# 6. Non-Negotiable Invariants'),
  );
  return section.slice(section.indexOf('```text') + 7, section.lastIndexOf('```'));
}

/** The arrows of one machine of section 5 (`Payment:` or `Payout:`), as `FROM>TO`. */
export function specificationEdges(machine: 'Payment' | 'Payout'): string[] {
  const block = section5Block();
  const start = block.indexOf(`${machine}:`);
  const end = machine === 'Payment' ? block.indexOf('Payout:') : block.length;
  return [...edgesOf(block.slice(start + machine.length + 1, end))];
}

/**
 * The arrows the dated amendments add (every `text` block inside a `# Amendment YYYY-MM-DD: ...`
 * section), parsed like section 5's own block. FIX-COM-003 adds none.
 */
export function amendmentEdges(): string[] {
  const edges = new Set<string>();
  for (const part of amendments()) {
    for (const match of part.matchAll(/```text\n([\s\S]*?)```/g)) {
      for (const edge of edgesOf(match[1] ?? '')) edges.add(edge);
    }
  }
  return [...edges];
}

/**
 * The arrows of one `text` block, read as drawn (decision D-3):
 *  - a line's own arrows chain (`A -> B -> C`); a line starting with `->` at column 0 continues the
 *    chain of the line above;
 *  - a line starting with `\->` branches from the state of the line above whose text covers the
 *    backslash's column;
 *  - an indented line starting with `->` branches from the state that precedes the arrow standing
 *    at the same column on the line above (`CAPTURED -> X` over `         -> DISPUTED`).
 */
export function edgesOf(block: string): Set<string> {
  const edges = new Set<string>();
  let previous = '';
  let tail: string[] = [];
  for (const line of block.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.endsWith(':')) continue;
    let from: string[] = [];
    let rest = trimmed;
    const column = line.length - line.trimStart().length;
    if (trimmed.startsWith('\\->')) {
      const covering = [...previous.matchAll(STATE)].find(
        (m) => m.index <= column && column < m.index + m[0].length,
      );
      if (covering === undefined) throw new Error(`no state above column ${String(column)}`);
      from = [covering[0]];
      rest = trimmed.slice(3);
    } else if (trimmed.startsWith('->') && column === 0) {
      from = tail;
      rest = trimmed.slice(2);
    } else if (trimmed.startsWith('->')) {
      if (previous.slice(column, column + 2) !== '->') {
        throw new Error(`no arrow above column ${String(column)}`);
      }
      const before = [...previous.slice(0, column).matchAll(STATE)].at(-1);
      if (before === undefined) throw new Error(`no state before column ${String(column)}`);
      from = [before[0]];
      rest = trimmed.slice(2);
    }
    for (const segment of rest.split('->')) {
      const targets = segment.match(STATE) ?? [];
      for (const f of from) for (const t of targets) edges.add(`${f}>${t}`);
      from = targets;
    }
    tail = from;
    previous = line;
  }
  return edges;
}

/** The section 7 command names (the manifest transcribes them; the specification is the source). */
export function section7Commands(): string[] {
  const text = read(SPEC);
  const section = text.slice(text.indexOf('# 7. Command Contract'), text.indexOf('# 8. Query'));
  return [...section.matchAll(/^\| `([A-Za-z]+)` \|/gm)].map((m) => m[1] ?? '');
}

/**
 * The commands the dated amendments add to section 7 (each `**Section 7: \`Name\`` bullet inside a
 * `# Amendment YYYY-MM-DD: ...` section).
 */
export function amendmentCommands(): string[] {
  const names = new Set<string>();
  for (const part of amendments()) {
    for (const match of part.matchAll(
      /\*\*Section 7(?:: |, Command contract\.\*\* )`([A-Za-z]+)`/g,
    ))
      names.add(match[1] ?? '');
  }
  return [...names];
}

/** The Service Execution work-order states (invariant 4: no Commerce rule names one). */
export function workOrderStates(): string[] {
  const text = read('docs/04-domains/06-service-execution.md');
  const section = text.slice(
    text.indexOf('# 5. State Machines'),
    text.indexOf('# 6. Non-Negotiable'),
  );
  const block = section.slice(section.indexOf('```text') + 7, section.lastIndexOf('```'));
  return [...new Set(block.match(STATE) ?? [])];
}
