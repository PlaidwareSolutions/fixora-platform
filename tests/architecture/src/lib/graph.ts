import { compareStrings } from './util.js';

export interface GraphEdge {
  readonly from: string;
  readonly to: string;
}

export interface Graph {
  readonly nodes: readonly string[];
  readonly edges: readonly GraphEdge[];
}

/**
 * Strongly connected components with more than one node (Tarjan), each sorted, in sorted order.
 * Self-loops and edges to nodes outside the graph are ignored.
 */
export function findCycles(graph: Graph): string[][] {
  const adjacency = new Map<string, Set<string>>();
  for (const node of graph.nodes) adjacency.set(node, new Set());
  for (const edge of graph.edges) {
    if (edge.from === edge.to || !adjacency.has(edge.to)) continue;
    adjacency.get(edge.from)?.add(edge.to);
  }

  let counter = 0;
  const indices = new Map<string, number>();
  const lowlinks = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];

  const strongConnect = (node: string): void => {
    indices.set(node, counter);
    lowlinks.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of adjacency.get(node) ?? []) {
      if (!indices.has(next)) {
        strongConnect(next);
        lowlinks.set(node, Math.min(lowlinks.get(node) ?? 0, lowlinks.get(next) ?? 0));
      } else if (onStack.has(next)) {
        lowlinks.set(node, Math.min(lowlinks.get(node) ?? 0, indices.get(next) ?? 0));
      }
    }
    if (lowlinks.get(node) === indices.get(node)) {
      const component: string[] = [];
      let member: string | undefined;
      do {
        member = stack.pop();
        if (member !== undefined) {
          onStack.delete(member);
          component.push(member);
        }
      } while (member !== undefined && member !== node);
      if (component.length > 1) cycles.push(component.sort(compareStrings));
    }
  };

  for (const node of [...adjacency.keys()].sort(compareStrings)) {
    if (!indices.has(node)) strongConnect(node);
  }
  return cycles.sort((left, right) => compareStrings(left[0] ?? '', right[0] ?? ''));
}
