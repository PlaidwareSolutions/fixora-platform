import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Reads Intelligence specification section 5 and its dated amendments (test-only). The machine tests
 * derive their expectations from them, so an arrow or a state added to the specification fails the
 * tests until the machine handles it. The parser is FIX-GROW-003's (after FIX-ECO-003's), with the
 * one form the Intelligence `Projection` drawing uses: an INDENTED `->` line.
 */
const SPECIFICATION = fileURLToPath(
  new URL('../../../../../docs/04-domains/12-intelligence.md', import.meta.url),
);
const text = (): string => readFileSync(SPECIFICATION, 'utf8');

const STATE = /[A-Z][A-Z_]+/g;
export type MachineName = 'Projection' | 'Experiment' | 'Forecast';

/** A branch whose source the drawing does not fix: its possible sources and its target. */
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
    const label = /^(Projection|Experiment|Forecast):\s*$/.exec(line.trim());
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
 * The arrows of one machine's lines, as `FROM>TO`. `A / B` names alternatives, each a target.
 *  - A line starting with `\->` branches from the state of the line above that covers the
 *    backslash's column, starts just after it or ends just before it; between two states it is
 *    AMBIGUOUS with both neighbours as candidates (the FIX-ECO-003 rule).
 *  - A line starting with `->` at column 0 continues from the last target of the line above.
 *  - A line starting with `->` that is INDENTED is read two ways: by its column it branches from the
 *    state of the line above ending just before the arrow (`PENDING` in the projection drawing);
 *    by its syntax it continues from the last target (`CURRENT`). When the two differ, each target
 *    is reported AMBIGUOUS with both candidates, never guessed.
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
    const states = [...previous.matchAll(STATE)];
    if (trimmed.startsWith('\\->')) {
      const column = line.indexOf('\\');
      const sure =
        states.find((m) => m.index <= column && column < m.index + m[0].length) ??
        states.find((m) => m.index === column + 1) ??
        states.find((m) => m.index + m[0].length === column);
      if (sure !== undefined) {
        from = [sure[0]];
      } else {
        const beforeState = states.filter((m) => m.index + m[0].length <= column).at(-1);
        const afterState = states.find((m) => m.index > column);
        if (beforeState === undefined || afterState === undefined) {
          throw new Error(`no state near column ${String(column)}`);
        }
        branchCandidates = [beforeState[0], afterState[0]];
        from = [];
      }
      rest = trimmed.slice(3);
    } else if (trimmed.startsWith('->')) {
      const column = line.indexOf('-');
      if (column === 0) {
        from = tail;
      } else {
        const byColumn = states.filter((m) => m.index + m[0].length < column).at(-1)?.[0];
        if (byColumn === undefined) throw new Error(`no state before column ${String(column)}`);
        const bySyntax = tail;
        if (bySyntax.length === 1 && bySyntax[0] === byColumn) {
          from = [byColumn];
        } else {
          branchCandidates = [byColumn, ...bySyntax];
          from = [];
        }
      }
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
      if (drawn.ambiguous.length > 0) {
        throw new Error('an amendment must not draw an ambiguous branch');
      }
      for (const edge of drawn.edges) edges.add(edge);
    }
  }
  return [...edges];
}

/** Section 5's unambiguous arrows and the amendments' together. */
export function amendedSpecificationEdges(machine: MachineName): string[] {
  return [...new Set([...specificationDrawing(machine).edges, ...amendmentEdges(machine)])];
}
