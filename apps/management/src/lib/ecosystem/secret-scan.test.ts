import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FORWARDED_OPERATION_IDS } from '../server/forwarded-operations';

/**
 * FIX-MGMT-009 D-6 (AC-2): no secret reaches this screen. Three blunt checks: no response schema of
 * an operation the screen calls has a field named like a secret or a credential's name (the server
 * holds this too, FIX-ECO-005); no source of the screen has an input for one; and the screen's
 * sources call no logger but the redacting reporter. The browser test plants a canary in a response
 * and asserts it never reaches the page, the console or the reports.
 */
const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const SRC = join(import.meta.dirname, '..', '..');
const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

/** Field names that would carry a secret, or the name of the variable that holds one. */
export const SECRET_FIELD =
  /secret|token|password|passphrase|key_value|signing_key|variable_name|credential_value|private_key/i;

const ROUTES = FORWARDED_OPERATION_IDS.slice(FORWARDED_OPERATION_IDS.indexOf('listPartners'));

/** The schema block of `name` under `components.schemas`. */
function schema(name: string): string {
  const at = contract.indexOf(`\n    ${name}:\n`);
  expect(at, name).toBeGreaterThan(-1);
  const next = contract.slice(at + 1).search(/\n {4}[A-Za-z0-9]+:\n/);
  return contract.slice(at + 1, next === -1 ? undefined : at + 1 + next);
}

/** Every schema a response of `operationId` reaches, by `$ref`, transitively. */
function responseSchemas(operationId: string): Set<string> {
  const at = contract.indexOf(`      operationId: ${operationId}\n`);
  const block = contract.slice(at, contract.indexOf('\n  /api/', at));
  const responses = block.slice(block.indexOf('      responses:'));
  const ok = responses.slice(0, responses.search(/\n {8}'?[45]\d\d'?:/));
  const seen = new Set<string>();
  const queue = [...ok.matchAll(/#\/components\/schemas\/([A-Za-z0-9]+)/g)].map((m) => m[1] ?? '');
  while (queue.length > 0) {
    const name = queue.shift() ?? '';
    if (seen.has(name) || name === 'ResponseMeta') continue;
    seen.add(name);
    for (const m of schema(name).matchAll(/#\/components\/schemas\/([A-Za-z0-9]+)/g)) {
      queue.push(m[1] ?? '');
    }
  }
  return seen;
}

/** The property names of a schema block (block style and flow style). */
function fields(block: string): string[] {
  return [...block.matchAll(/^ {6,}([a-z_]+):/gm)].map((m) => m[1] ?? '');
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const SCREEN = [
  ...files(join(SRC, 'lib', 'ecosystem')),
  ...files(join(SRC, 'components', 'ecosystem')),
].map((path) => ({ path, text: readFileSync(path, 'utf8') }));

describe('no secret reaches the partners screen (FIX-MGMT-009 D-6, AC-2)', () => {
  it('no response of a called operation has a field named like a secret or a variable name', () => {
    const offending: string[] = [];
    for (const id of ROUTES) {
      const reached = responseSchemas(id);
      expect(reached.size, id).toBeGreaterThan(0);
      for (const name of reached) {
        for (const field of fields(schema(name))) {
          if (SECRET_FIELD.test(field)) offending.push(`${id}: ${name}.${field}`);
        }
      }
    }
    expect(offending).toEqual([]);
  });

  it('the scan itself catches a secret-named field (break-by-hand guard)', () => {
    expect(SECRET_FIELD.test('signing_secret')).toBe(true);
    expect(SECRET_FIELD.test('variable_name')).toBe(true);
    expect(SECRET_FIELD.test('webhook_endpoint_id')).toBe(false);
  });

  it('the screen has no password or secret input, and no field named for a secret value', () => {
    expect(SCREEN.length).toBeGreaterThan(4);
    for (const { path, text } of SCREEN) {
      expect(text, path).not.toMatch(/type="password"|type=\{?'password'/);
      expect(text, path).not.toMatch(
        /label=\{?[`'"][^`'"]*\b(secret value|the secret|password)\b/i,
      );
    }
  });

  it('the screen logs nothing itself: the redacting reporter is the only output', () => {
    for (const { path, text } of SCREEN) {
      expect(text, path).not.toMatch(
        /console\.|navigator\.sendBeacon|reporter\.report\(\{[^}]*(url|variable|reason)/,
      );
    }
  });
});
