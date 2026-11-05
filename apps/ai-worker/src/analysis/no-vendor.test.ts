import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/**
 * FIX-DIAG-007 AC-05 (FIX-DIAG-004 AC-07): CI passes on the fake provider only and no AI vendor name
 * appears in the source of the orchestrator or of the domain it drives. A real adapter (Part 2) is
 * the only place a vendor may be named, and it does not exist. The list below is data for the scan,
 * and this file is the one place that holds it, so it is excluded; the scan is proved on a planted
 * name so a scan that always passes cannot pass.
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
        scanned += 1;
        const found = vendorIn(readFileSync(file, 'utf8'));
        if (found !== undefined) offenders.push(`${file}: ${found}`);
      }
    }
    // the scan really read the source (a wrong path would scan nothing and pass)
    expect(scanned).toBeGreaterThan(50);
    expect(offenders).toEqual([]);
  });
});
