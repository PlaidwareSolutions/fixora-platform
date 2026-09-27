import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

async function lintFixture(name) {
  const eslint = new ESLint({ cwd: join(here, 'fixtures', name) });
  const results = await eslint.lintFiles(['src/**/*.ts']);
  return results.flatMap((result) =>
    result.messages.map((message) => ({
      ruleId: message.ruleId,
      severity: message.severity,
      message: message.message,
    })),
  );
}

const ruleIds = (messages) => messages.map((message) => message.ruleId);

describe('@fixora/eslint-config', () => {
  test('clean, typed code passes the base preset', async () => {
    expect(await lintFixture('clean')).toEqual([]);
  });

  test("deep imports into another Fixora package's src or dist are rejected", async () => {
    const messages = await lintFixture('deep-import');
    const restricted = messages.filter((message) => message.ruleId === 'no-restricted-imports');
    expect(restricted).toHaveLength(2);
    expect(restricted.every((message) => message.severity === 2)).toBe(true);
    expect(restricted[0].message).toContain('public entry point');
  });

  test('console output and explicit any are rejected', async () => {
    const ids = ruleIds(await lintFixture('unsafe'));
    expect(ids).toContain('no-console');
    expect(ids).toContain('@typescript-eslint/no-explicit-any');
  });
});
