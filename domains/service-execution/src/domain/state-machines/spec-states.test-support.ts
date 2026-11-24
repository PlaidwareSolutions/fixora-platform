import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Reads specification section 5 itself (test-only). The machine tests derive their expectations from
 * it, so an arrow or a state added to the specification fails them until the machine handles it.
 */
const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(`../../../../../${path}`, import.meta.url)), 'utf8');

function section5(path: string, next: string): string {
  const text = read(path);
  return text.slice(text.indexOf('# 5. State Machines'), text.indexOf(next));
}

const STATE = /[A-Z][A-Z_]+/g;

/**
 * Every arrow of the Service Execution section 5 code block, as `FROM>TO`. A line starting with `->`
 * continues the chain above; a line starting with `\->` branches from the state of the line above
 * whose text covers the backslash's column; `A/B` is a choice of targets.
 */
export function specificationEdges(): string[] {
  const section = section5('docs/04-domains/06-service-execution.md', '# 6. Non-Negotiable');
  const block = section.slice(section.indexOf('```text') + 7, section.lastIndexOf('```'));
  return [...edgesOf(block)];
}

/**
 * The arrows the dated amendments add to section 5 (FIX-SVC-002: OD-SVC-003-01 option N): every
 * `text` block inside a `# Amendment YYYY-MM-DD: ...` section, parsed like section 5's own block.
 * The machine tests read the union, so an amendment arrow is held equal to the table as well.
 */
export function amendmentEdges(): string[] {
  const text = read('docs/04-domains/06-service-execution.md');
  const edges = new Set<string>();
  for (const part of text.split(/^(?=# )/m)) {
    if (!/^# Amendment \d{4}-\d{2}-\d{2}: /.test(part)) continue;
    for (const match of part.matchAll(/```text\n([\s\S]*?)```/g)) {
      for (const edge of edgesOf(match[1] ?? '')) edges.add(edge);
    }
  }
  return [...edges];
}

/** Section 5's arrows and the amendments' arrows together: the work-order machine's source. */
export function amendedSpecificationEdges(): string[] {
  return [...new Set([...specificationEdges(), ...amendmentEdges()])];
}

/**
 * The arrows of one `text` block, as `FROM>TO`. A line starting with `->` continues the chain above;
 * a line starting with `\->` branches from the state of the line above whose text covers the
 * backslash's column; `A/B` is a choice of states on either side of an arrow.
 */
function edgesOf(block: string): Set<string> {
  const edges = new Set<string>();
  let previous = '';
  let tail: string[] = [];
  for (const line of block.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.endsWith(':')) continue;
    let from: string[];
    let rest: string;
    if (trimmed.startsWith('\\->')) {
      const column = line.indexOf('\\');
      const covering = [...previous.matchAll(STATE)].find(
        (m) => m.index <= column && column < m.index + m[0].length,
      );
      if (covering === undefined) throw new Error(`no state above column ${String(column)}`);
      from = [covering[0]];
      rest = trimmed.slice(3);
    } else if (trimmed.startsWith('->')) {
      from = tail;
      rest = trimmed.slice(2);
    } else {
      from = [];
      rest = trimmed;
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

/** The state names of one Fulfillment machine (decision D-3 reads the appointment states). */
export function fulfillmentStates(machine: 'Appointment'): string[] {
  const section = section5(
    'docs/04-domains/05-marketplace-fulfillment.md',
    '# 6. Non-Negotiable Invariants',
  );
  const start = section.indexOf(`${machine}:`);
  const next = section.slice(start + machine.length + 1);
  const end = next.search(/\n\n|```/);
  const block = next.slice(0, end === -1 ? undefined : end);
  return [...new Set(block.match(STATE) ?? [])];
}
