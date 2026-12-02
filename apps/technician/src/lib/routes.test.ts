import { describe, expect, it } from 'vitest';

import {
  briefPath,
  completePath,
  findingsPath,
  evidencePath,
  partsPath,
  tasksPath,
  scopeChangePath,
  scopePath,
  visitTimePath,
} from './routes';

const ID = '99999999-9999-4999-8999-999999999999';

describe('briefPath (FIX-TECH-006): never throws, only ever a UUID path segment', () => {
  it('a valid UUID gives the route', () => {
    expect(briefPath(ID)).toBe(`/jobs/${ID}/brief`);
    expect(briefPath(ID.toUpperCase())).toBe(`/jobs/${ID.toUpperCase()}/brief`);
  });
  it.each([
    ['a lone high surrogate', 'a\uD800'],
    ['a lone low surrogate', 'a\uDC00'],
    ['a dot-dot segment', '..'],
    ['empty', ''],
    ['a UUID with a suffix', `${ID}/x`],
    ['a UUID with a newline', `${ID}\n`],
    ['markup', '<b>'],
  ])('%s: no link, no throw', (_n, value) => {
    expect(() => briefPath(value)).not.toThrow();
    expect(briefPath(value)).toBeUndefined();
  });
});

describe('visitTimePath (FIX-TECH-020 D-1): the same guard as the brief link', () => {
  it('a valid UUID gives the route', () => {
    expect(visitTimePath(ID)).toBe(`/jobs/${ID}/visit-time`);
  });
  it.each([['a\uD800'], ['..'], [''], [`${ID}/x`], ['<b>']])('%j: no link, no throw', (value) => {
    expect(() => visitTimePath(value)).not.toThrow();
    expect(visitTimePath(value)).toBeUndefined();
  });
});

describe('findingsPath (FIX-TECH-007 D-1): the same guard as the brief link', () => {
  it('a valid UUID gives the route', () => {
    expect(findingsPath(ID)).toBe(`/jobs/${ID}/findings`);
  });
  it.each([['a\uD800'], ['..'], [''], [`${ID}/x`], ['<b>']])('%j: no link, no throw', (value) => {
    expect(() => findingsPath(value)).not.toThrow();
    expect(findingsPath(value)).toBeUndefined();
  });
});

describe('scopePath (FIX-TECH-008 D-1): the same guard as the brief link', () => {
  it('a valid UUID gives the route', () => {
    expect(scopePath(ID)).toBe(`/jobs/${ID}/scope`);
  });
  it.each([['a\uD800'], ['..'], [''], [`${ID}/x`], ['<b>']])('%j: no link, no throw', (value) => {
    expect(() => scopePath(value)).not.toThrow();
    expect(scopePath(value)).toBeUndefined();
  });
});

describe('scopeChangePath (FIX-TECH-009 D-1): the same guard as the brief link', () => {
  it('a valid UUID gives the route', () => {
    expect(scopeChangePath(ID)).toBe(`/jobs/${ID}/scope-change`);
  });
  it.each([['a\uD800'], ['..'], [''], [`${ID}/x`], ['<b>']])('%j: no link, no throw', (value) => {
    expect(() => scopeChangePath(value)).not.toThrow();
    expect(scopeChangePath(value)).toBeUndefined();
  });
});

describe('partsPath (FIX-TECH-011 D-1): the same guard as the brief link', () => {
  it('a valid UUID gives the route', () => {
    expect(partsPath(ID)).toBe(`/jobs/${ID}/parts`);
  });
  it.each([['a\uD800'], ['..'], [''], [`${ID}/x`], ['<b>']])('%j: no link, no throw', (value) => {
    expect(() => partsPath(value)).not.toThrow();
    expect(partsPath(value)).toBeUndefined();
  });
});

describe('tasksPath (FIX-TECH-022 D-1): the same guard as the brief link', () => {
  it('a valid UUID gives the route', () => {
    expect(tasksPath(ID)).toBe(`/jobs/${ID}/tasks`);
  });
  it.each([['a\uD800'], ['..'], [''], [`${ID}/x`], ['<b>']])('%j: no link, no throw', (value) => {
    expect(() => tasksPath(value)).not.toThrow();
    expect(tasksPath(value)).toBeUndefined();
  });
});

describe('evidencePath (FIX-TECH-010 D-1): the same guard as the brief link', () => {
  it('a valid UUID gives the route', () => {
    expect(evidencePath(ID)).toBe(`/jobs/${ID}/evidence`);
  });
  it.each([['a\uD800'], ['..'], [''], [`${ID}/x`], ['<b>']])('%j: no link, no throw', (value) => {
    expect(() => evidencePath(value)).not.toThrow();
    expect(evidencePath(value)).toBeUndefined();
  });
});

describe('completePath (FIX-TECH-012 D-1): the same guard as the brief link', () => {
  it('a valid UUID gives the route', () => {
    expect(completePath(ID)).toBe(`/jobs/${ID}/complete`);
  });
  it.each([['a\uD800'], ['..'], [''], [`${ID}/x`], ['<b>']])('%j: no link, no throw', (value) => {
    expect(() => completePath(value)).not.toThrow();
    expect(completePath(value)).toBeUndefined();
  });
});
