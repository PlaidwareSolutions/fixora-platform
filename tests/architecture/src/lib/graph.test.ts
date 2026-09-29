import { describe, expect, test } from 'vitest';

import { findCycles } from './graph.js';

const edge = (from: string, to: string) => ({ from, to });

describe('findCycles', () => {
  test('an acyclic chain has no cycle', () => {
    expect(findCycles({ nodes: ['a', 'b', 'c'], edges: [edge('a', 'b'), edge('b', 'c')] })).toEqual(
      [],
    );
  });

  test('a two-node cycle is found once, sorted', () => {
    expect(findCycles({ nodes: ['b', 'a'], edges: [edge('b', 'a'), edge('a', 'b')] })).toEqual([
      ['a', 'b'],
    ]);
  });

  test('a three-node cycle is one component', () => {
    expect(
      findCycles({
        nodes: ['a', 'b', 'c', 'd'],
        edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'a'), edge('c', 'd')],
      }),
    ).toEqual([['a', 'b', 'c']]);
  });

  test('self-loops and edges to unknown nodes are ignored', () => {
    expect(findCycles({ nodes: ['a'], edges: [edge('a', 'a'), edge('a', 'zzz')] })).toEqual([]);
  });

  test('separate cycles are reported separately, in sorted order', () => {
    expect(
      findCycles({
        nodes: ['x', 'y', 'a', 'b'],
        edges: [edge('x', 'y'), edge('y', 'x'), edge('a', 'b'), edge('b', 'a')],
      }),
    ).toEqual([
      ['a', 'b'],
      ['x', 'y'],
    ]);
  });
});
