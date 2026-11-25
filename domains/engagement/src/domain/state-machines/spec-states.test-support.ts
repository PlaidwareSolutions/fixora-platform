import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Reads Engagement specification section 5 and its dated amendments (test-only). The machine tests
 * derive their expectations from them, so an arrow or a state added to the specification fails the
 * tests until the machine handles it.
 */
const SPECIFICATION = fileURLToPath(
  new URL('../../../../../docs/04-domains/09-engagement.md', import.meta.url),
);
const text = (): string => readFileSync(SPECIFICATION, 'utf8');

const STATE = /[A-Z][A-Z_]+/g;
export type MachineName = 'Notification' | 'Review' | 'Referral';

/** The `Name:` blocks of one fenced `text` block. */
function machineBlocks(block: string): Map<string, string> {
  const blocks = new Map<string, string>();
  let name: string | undefined;
  for (const line of block.split('\n')) {
    const label = /^(Notification|Review|Referral):\s*$/.exec(line.trim());
    if (label !== null) {
      name = label[1];
      blocks.set(name ?? '', '');
    } else if (name !== undefined) {
      blocks.set(name, `${blocks.get(name) ?? ''}${line}\n`);
    }
  }
  return blocks;
}

/**
 * The arrows of one machine's lines, as `FROM>TO`. A line starting with `->` continues the chain
 * above; a line starting with `\->` branches from a state of the line above: the state covering the
 * backslash's column, or else the one starting just after it (section 5 draws the failure branch one
 * column left of `SENT`, which the requirement reads as `SENT -> FAILED`); `A/B` is a choice of
 * targets. Lower-case words ("where applicable") are not states.
 */
export function edgesOf(lines: string): Set<string> {
  const edges = new Set<string>();
  let previous = '';
  let tail: string[] = [];
  for (const line of lines.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let from: string[];
    let rest: string;
    if (trimmed.startsWith('\\->')) {
      const column = line.indexOf('\\');
      const states = [...previous.matchAll(STATE)];
      const covering =
        states.find((m) => m.index <= column && column < m.index + m[0].length) ??
        states.find((m) => m.index === column + 1);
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

/** The arrows section 5 draws for one machine. */
export function specificationEdges(machine: MachineName): string[] {
  const all = text();
  const section = all.slice(
    all.indexOf('# 5. State Machines'),
    all.indexOf('# 6. Non-Negotiable Invariants'),
  );
  const block = section.slice(section.indexOf('```text') + 7, section.lastIndexOf('```'));
  return [...edgesOf(machineBlocks(block).get(machine) ?? '')];
}

/** The arrows the dated amendments add for one machine (every `text` block of an amendment). */
export function amendmentEdges(machine: MachineName): string[] {
  const edges = new Set<string>();
  for (const part of text().split(/^(?=# )/m)) {
    if (!/^# Amendment \d{4}-\d{2}-\d{2}: /.test(part)) continue;
    for (const match of part.matchAll(/```text\n([\s\S]*?)```/g)) {
      for (const edge of edgesOf(machineBlocks(match[1] ?? '').get(machine) ?? '')) {
        edges.add(edge);
      }
    }
  }
  return [...edges];
}

/** Section 5's arrows and the amendments' together. */
export function amendedSpecificationEdges(machine: MachineName): string[] {
  return [...new Set([...specificationEdges(machine), ...amendmentEdges(machine)])];
}
