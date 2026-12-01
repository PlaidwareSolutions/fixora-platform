import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Reads Ecosystem specification section 5 and its dated amendments (test-only). The machine tests
 * derive their expectations from them, so an arrow or a state added to the specification fails the
 * tests until the machine handles it.
 */
const SPECIFICATION = fileURLToPath(
  new URL('../../../../../docs/04-domains/13-ecosystem.md', import.meta.url),
);
const text = (): string => readFileSync(SPECIFICATION, 'utf8');

const STATE = /[A-Z][A-Z_]+/g;
export type MachineName = 'Integration' | 'WebhookDelivery';

/** A branch drawn under no single state: its possible sources and its target (A-1). */
export interface AmbiguousBranch {
  readonly candidates: readonly string[];
  readonly to: string;
}

export interface DrawnEdges {
  readonly edges: readonly string[];
  readonly ambiguous: readonly AmbiguousBranch[];
}

/** The `Name:` blocks of one fenced `text` block. */
function machineBlocks(block: string): Map<string, string> {
  const blocks = new Map<string, string>();
  let name: string | undefined;
  for (const line of block.split('\n')) {
    const label = /^(Integration|WebhookDelivery):\s*$/.exec(line.trim());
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
 * The arrows of one machine's lines, as `FROM>TO`. A line starting with `->` continues from the last
 * target of the line above. A line starting with `\->` branches from a state of the line above: the
 * state covering the backslash's column, the one starting just after it, or the one ending just
 * before it (`SENT\` in the delivery drawing). A backslash under none of these, between two states,
 * is reported as AMBIGUOUS with both neighbours as candidates (the `FAILED` branch of the
 * integration drawing, outline A-1), never guessed.
 */
export function edgesOf(lines: string): DrawnEdges {
  const edges = new Set<string>();
  const ambiguous: AmbiguousBranch[] = [];
  let previous = '';
  let tail: string[] = [];
  for (const line of lines.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let from: string[];
    let rest: string;
    let branchCandidates: string[] | undefined;
    if (trimmed.startsWith('\\->')) {
      const column = line.indexOf('\\');
      const states = [...previous.matchAll(STATE)];
      const sure =
        states.find((m) => m.index <= column && column < m.index + m[0].length) ??
        states.find((m) => m.index === column + 1) ??
        states.find((m) => m.index + m[0].length === column);
      if (sure !== undefined) {
        from = [sure[0]];
      } else {
        const before = states.filter((m) => m.index + m[0].length <= column).at(-1);
        const after = states.find((m) => m.index > column);
        if (before === undefined || after === undefined) {
          throw new Error(`no state near column ${String(column)}`);
        }
        branchCandidates = [before[0], after[0]];
        from = [];
      }
      rest = trimmed.slice(3);
    } else if (trimmed.startsWith('->')) {
      from = tail;
      rest = trimmed.slice(2);
    } else {
      from = [];
      rest = trimmed;
    }
    let first = true;
    for (const segment of rest.split('->')) {
      const targets = segment.match(STATE) ?? [];
      if (first && branchCandidates !== undefined) {
        for (const t of targets) ambiguous.push({ candidates: branchCandidates, to: t });
      }
      for (const f of from) for (const t of targets) edges.add(`${f}>${t}`);
      from = targets;
      first = false;
    }
    tail = from;
    previous = line;
  }
  return { edges: [...edges], ambiguous };
}

/** What section 5 draws for one machine. */
export function specificationDrawing(machine: MachineName): DrawnEdges {
  const all = text();
  const section = all.slice(
    all.indexOf('# 5. State Machines'),
    all.indexOf('# 6. Non-Negotiable Invariants'),
  );
  const block = section.slice(section.indexOf('```text') + 7, section.lastIndexOf('```'));
  return edgesOf(machineBlocks(block).get(machine) ?? '');
}

/** The arrows the dated amendments add for one machine (every `text` block of an amendment). */
export function amendmentEdges(machine: MachineName): string[] {
  const edges = new Set<string>();
  for (const part of text().split(/^(?=# )/m)) {
    if (!/^# Amendment \d{4}-\d{2}-\d{2}: /.test(part)) continue;
    for (const match of part.matchAll(/```text\n([\s\S]*?)```/g)) {
      const drawn = edgesOf(machineBlocks(match[1] ?? '').get(machine) ?? '');
      if (drawn.ambiguous.length > 0)
        throw new Error('an amendment must not draw an ambiguous branch');
      for (const edge of drawn.edges) edges.add(edge);
    }
  }
  return [...edges];
}

/** Section 5's unambiguous arrows and the amendments' together. */
export function amendedSpecificationEdges(machine: MachineName): string[] {
  return [...new Set([...specificationDrawing(machine).edges, ...amendmentEdges(machine)])];
}
