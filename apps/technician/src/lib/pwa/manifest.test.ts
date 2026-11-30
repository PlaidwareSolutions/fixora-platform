import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MANIFEST, THEME_COLOR } from './manifest';

/** The web app manifest (FIX-TECH-015 D1, the FIX-HO-018 T-MF-* tests; installability, Client Experience Standard section 9). */

const PUBLIC = join(__dirname, '../../../public');

function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(join(PUBLIC, path));
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe('the manifest', () => {
  it('has what the installable browsers require: names, standalone display, start url and scope (T-MF-1)', () => {
    expect(MANIFEST).toMatchObject({
      id: '/',
      name: 'Fixora Technician',
      short_name: 'Fixora Tech',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      theme_color: THEME_COLOR,
    });
  });

  it('lists a 192 and a 512 icon and a maskable one, each a real PNG of its stated size (T-MF-2)', () => {
    const icons = MANIFEST.icons ?? [];
    const sizes = icons.map((icon) => `${icon.sizes ?? ''}:${icon.purpose ?? 'any'}`);
    expect(sizes).toEqual(['192x192:any', '512x512:any', '512x512:maskable']);
    for (const icon of icons) {
      const [width, height] = (icon.sizes ?? '').split('x').map(Number);
      expect(pngSize(icon.src), icon.src).toEqual({ width, height });
    }
    expect(pngSize('/icons/apple-touch-icon.png')).toEqual({ width: 180, height: 180 });
  });

  it('asks for no permission and names no push or share target (push is Wave 7)', () => {
    const text = JSON.stringify(MANIFEST);
    for (const word of ['gcm_sender_id', 'share_target', 'protocol_handlers', 'permissions']) {
      expect(text).not.toContain(word);
    }
  });
});
