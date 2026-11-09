import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/**
 * FIX-DIAG-007 AC-05 and AC-P2-01 (FIX-DIAG-004 AC-07): no AI vendor name appears in the source of
 * the orchestrator, the bootstrap, the ports or the domain they drive. The real adapter of Part 2
 * (ADR-0016) is the only place a vendor may be named: the directory `analysis/real-provider/`, and
 * nothing outside it (Constitution section 11 rule 6). The list below is data for the scan, and this
 * file is the one place that holds it, so it is excluded; the scan is proved on a planted name so a
 * scan that always passes cannot pass.
 */
const VENDORS = [
  'openai',
  'anthropic',
  'chatgpt',
  'gpt-4',
  'gemini',
  'vertex',
  'bedrock',
  'whisper',
  'deepgram',
  'assemblyai',
  'mistral',
  'cohere',
  'llama',
  'perplexity',
  'elevenlabs',
  'replicate',
  'huggingface',
];
/** The one directory the real adapter lives in; the only place a vendor may be named. */
const ADAPTER_DIR = join('analysis', 'real-provider');
/**
 * Tests outside the adapter directory that name the provider only as the **configuration value** of
 * `DIAGNOSIS_AI_PROVIDER` (a selection, a manifest check). Each is listed, so a new file naming a
 * vendor fails this scan until someone decides it belongs.
 */
const CONFIG_VALUE_TESTS = [
  join('src', 'bootstrap.test.ts'),
  join('src', 'analysis', 'not-switched-on.test.ts'),
];
const PATTERN = new RegExp(`(?<![a-z0-9])(${VENDORS.join('|')})(?![a-z0-9])`, 'i');

export function vendorIn(text: string): string | undefined {
  return PATTERN.exec(text)?.[1];
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx|json|yaml|yml)$/.test(entry.name) ? [path] : [];
  });
}

describe('no AI vendor is named (the fake provider is the only provider)', () => {
  test('the scan finds a planted name, in any case, and ignores a word that merely contains one', () => {
    expect(vendorIn('uses OpenAI for vision')).toBe('OpenAI');
    expect(vendorIn('import x from "anthropic"')).toBe('anthropic');
    expect(vendorIn('the llama-3 model')).toBe('llama');
    expect(vendorIn('a gemini_client')).toBe('gemini');
    expect(vendorIn('the cohered result, a replicated read')).toBeUndefined();
    expect(vendorIn('fixture-provider')).toBeUndefined();
  });

  test('no source file of the AI worker or of the Diagnosis domain names one', () => {
    const here = fileURLToPath(new URL('.', import.meta.url));
    const roots = [
      join(here, '..'),
      join(here, '..', '..', '..', '..', 'domains', 'diagnosis-ai', 'src'),
    ];
    const self = fileURLToPath(import.meta.url);
    const offenders: string[] = [];
    let scanned = 0;
    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        if (file === self) continue;
        if (file.includes(`${ADAPTER_DIR}/`)) continue;
        if (CONFIG_VALUE_TESTS.some((allowed) => file.endsWith(allowed))) continue;
        scanned += 1;
        const found = vendorIn(readFileSync(file, 'utf8'));
        if (found !== undefined) offenders.push(`${file}: ${found}`);
      }
    }
    // the scan really read the source (a wrong path would scan nothing and pass)
    expect(scanned).toBeGreaterThan(50);
    expect(offenders).toEqual([]);
  });

  test('each allowed test file exists and names the vendor as a configuration value only', () => {
    const here = fileURLToPath(new URL('.', import.meta.url));
    for (const allowed of CONFIG_VALUE_TESTS) {
      const text = readFileSync(join(here, '..', '..', allowed), 'utf8');
      expect(vendorIn(text), allowed).toBeDefined();
      // the value of the selector only: never an endpoint, a header or a model id
      expect(text, allowed).not.toMatch(/api\.\w+\.com|x-api-key|claude-/);
    }
  });

  test('the adapter directory is real: it names the vendor, so the exclusion hides something', () => {
    const here = fileURLToPath(new URL('.', import.meta.url));
    const named = sourceFiles(join(here, 'real-provider')).filter(
      (file) => vendorIn(readFileSync(file, 'utf8')) !== undefined,
    );
    expect(named.map((file) => file.slice(file.lastIndexOf('/') + 1))).toContain('anthropic.ts');
  });
});
