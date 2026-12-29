import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';

import { withoutRandomIds } from './leak-check.js';

const CODE = '856186';
/** Random identifiers that hold the code's digits by chance, at the start and at the end. */
const UUID = `${CODE}f2-0c1d-4e2f-9a3b-4c5d6e7f8a9b`;
const UUID_END = `0b8c0b1e-6c2a-4c55-8a43-5f1f0a${CODE}`;

describe('withoutRandomIds', () => {
  test.each([
    ['a log line', `{"correlation_id":"${UUID}","status":200}`],
    ['a header', `x-correlation-id: ${UUID_END}`],
    ['a URL path', `https://app.example.test/requests/${UUID}/quote`],
    ['a URL query', `https://app.example.test/?id=${UUID_END}&next=1`],
    ['a percent-encoded value', `state=%7B%22id%22%3A%22${UUID}%22%7D`],
    ['a prefixed key', `key: otp-${UUID}`],
    ['two in a row', `${UUID},${UUID_END}`],
  ])('digits of a random identifier are no leak: %s', (_where, text) => {
    expect(text).toContain(CODE);
    expect(withoutRandomIds(text)).not.toContain(CODE);
  });

  test('every identifier randomUUID makes is taken out whole', () => {
    for (let i = 0; i < 1_000; i += 1) expect(withoutRandomIds(randomUUID())).toBe('<id>');
  });

  // each text also carries identifiers that hold the digits, so the masking has run
  test.each([
    ['a JSON value', `{"id":"${UUID}","code":"${CODE}"}`],
    ['a JSON number', `{"id":"${UUID}","code":${CODE}}`],
    ['a sentence', `${UUID} the code ${CODE} was refused`],
    ['a URL query', `https://app.example.test/verify?id=${UUID}&code=${CODE}`],
    ['a URL path', `https://app.example.test/verify/${CODE}/${UUID}`],
    ['a header', `x-correlation-id: ${UUID}\nx-code: ${CODE}`],
    ['a cookie', `session=${UUID}; code=${CODE}`],
    ['a percent-encoded value', `state=%22${UUID}%22%2C%22${CODE}%22`],
    ['a longer digit run', `${UUID} 17${CODE}004`],
    ['a longer word', `${UUID} code${CODE}x`],
    ['a hexadecimal digest', `${UUID} ab${CODE}`.padEnd(100, 'c')],
    ['directly before an identifier', `${CODE}${UUID_END}`],
    ['directly after an identifier', `${UUID}${CODE}`],
    ['joined to an identifier by a hyphen, before', `${CODE}-${UUID}`],
    ['joined to an identifier by a hyphen, after', `${UUID}-${CODE}`],
    ['between two identifiers', `${UUID}${CODE}${UUID_END}`],
    ['a part of an identifier only', UUID.slice(0, 13)],
    ['an identifier of another version', UUID.replace('-4e2f-', '-7e2f-')],
    ['an identifier of no known variant', UUID.replace('-9a3b-', '-0a3b-')],
    ['an identifier cut short', UUID.slice(0, -1)],
    ['an identifier with a digit too many', `${UUID}0`],
    ['an identifier with a digit too many in front', `0${UUID}`],
    ['an identifier without its hyphens', UUID.replaceAll('-', '')],
    ['an identifier in upper case', UUID.toUpperCase()],
  ])('a planted code is still found: %s', (_where, text) => {
    expect(withoutRandomIds(text)).toContain(CODE);
  });
});
