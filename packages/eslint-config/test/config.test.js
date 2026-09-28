import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

async function lintFixture(name, pattern = 'src/**/*.ts') {
  const eslint = new ESLint({ cwd: join(here, 'fixtures', name) });
  const results = await eslint.lintFiles([pattern]);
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

  test('clean React code passes the next preset', async () => {
    expect(await lintFixture('next-clean', 'src/**/*.tsx')).toEqual([]);
  });

  test('a conditional hook and a raw img element are reported by the next preset', async () => {
    const messages = await lintFixture('next-violation', 'src/**/*.tsx');
    const hooks = messages.find((message) => message.ruleId === 'react-hooks/rules-of-hooks');
    expect(hooks?.severity).toBe(2);
    const img = messages.find((message) => message.ruleId === '@next/next/no-img-element');
    expect(img?.severity).toBe(1);
  });
});
