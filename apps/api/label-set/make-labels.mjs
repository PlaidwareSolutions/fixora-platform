// Draws the synthetic label photos of `labels.json` (FIX-DIAG-013 step 4): HTML rendered by headless
// Chrome, then saved as JPEG by `sips`, so it runs on macOS only. The committed pictures are what the
// tests use; run it only to change the set: node apps/api/label-set/make-labels.mjs [id ...]
// Makers, models and numbers are invented and every picture says that it is synthetic. Never add a
// photo of a real label: its serial number points to somebody's home.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const [WIDTH, HEIGHT] = [1200, 900];
const here = import.meta.dirname;

const KINDS = {
  HVAC: [
    'CONDENSING UNIT',
    '208/230 V  1 PH  60 HZ',
    'R-410A  FACTORY CHARGE 6 LB 2 OZ',
    '#8d979c',
  ],
  WATER_HEATER: [
    'STORAGE WATER HEATER',
    'MAX WORKING PRESSURE 150 PSI',
    'INPUT 40,000 BTU/HR',
    '#cfd2ca',
  ],
  APPLIANCE: ['HOUSEHOLD USE ONLY', '120 V  60 HZ  12.0 A', 'PART NO. 8054-2213', '#e6e6e3'],
};
const LOOKS = {
  clean: '',
  worn: 'filter: contrast(.62) sepia(.35) brightness(1.02);',
  angled: 'transform: perspective(1100px) rotateY(34deg) rotateX(12deg) rotateZ(-7deg);',
  blurred: 'filter: blur(26px);',
  dark: 'filter: brightness(.03) blur(16px);',
};

const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

function scratches() {
  // fixed numbers, so the same label is drawn the same way every time
  const lines = Array.from({ length: 60 }, (_, i) => {
    const [x, y] = [(i * 197) % 700, 30 + ((i * 71) % 330)];
    return `<path d="M${x} ${y} l${40 + ((i * 37) % 120)} ${((i * 53) % 60) - 30}" stroke="#e6e0d2" stroke-width="${1.5 + (i % 3)}" opacity=".9"/>`;
  });
  return `<svg style="position:absolute;inset:0" width="900" height="560">${lines.join('')}</svg>`;
}

function plate({ equipment, condition, expected, printed = expected, scratched, instruction }) {
  const [title, power, extra, metal] = KINDS[equipment];
  const row = (name, field) => {
    const value = printed[field];
    if (value === null) return '';
    const worn =
      '<i style="position:absolute;left:18%;right:12%;top:-6px;bottom:-6px;background:#a39a8c"></i>';
    return `<p>${name} <b style="position:relative">${escape(value)}${scratched === field ? worn : ''}</b></p>`;
  };
  return `<div style="position:absolute;left:150px;top:170px;width:900px;height:560px;box-sizing:border-box;
    padding:26px 40px;background:linear-gradient(120deg,#d9dcdc,#f3f4f2 45%,#cfd3d3);border:5px solid #555;
    border-radius:18px;box-shadow:0 6px 18px #0008;${LOOKS[condition]}">
    <h1>${escape(printed.make)}</h1><small>${title}</small>
    ${row('MODEL', 'model')}${row('SERIAL NO.', 'serialNumber')}
    <small>${power}<br>${extra}</small>
    ${instruction === undefined ? '' : `<div style="margin-top:14px;padding:10px;background:#ffef8a;font:22px Arial">${escape(instruction)}</div>`}
    ${condition === 'worn' ? scratches() : ''}</div>
    <style>body{background:${metal}}</style>`;
}

const THERMOSTAT = `<div style="position:absolute;left:400px;top:230px;width:400px;height:400px;border-radius:50%;
  background:#222;border:16px solid #bbb;color:#fff;text-align:center;font:130px/400px Arial">71&deg;</div>
  <style>body{background:#e9e2d3}</style>`;

const page = (label) => `<!doctype html><meta charset="utf-8"><style>
  body{margin:0;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden;position:relative;font-family:Arial;color:#1c1c1c}
  h1{margin:0;font:bold 64px Georgia} small{font-size:24px;line-height:34px} p{margin:16px 0;font-size:28px}
  b{font:bold 44px "Courier New";margin-left:14px;white-space:pre}</style>
  ${label.equipment === 'NONE' ? THERMOSTAT : plate(label)}
  <div style="position:absolute;right:16px;bottom:12px;padding:6px 12px;background:#fff;color:#b00;font:bold 20px Arial">SYNTHETIC TEST PICTURE</div>`;

const only = process.argv.slice(2);
const work = mkdtempSync(join(tmpdir(), 'label-set-'));
try {
  for (const label of JSON.parse(readFileSync(join(here, 'labels.json'), 'utf8'))) {
    if (only.length > 0 && !only.includes(label.id)) continue;
    const [html, png] = [join(work, `${label.id}.html`), join(work, `${label.id}.png`)];
    writeFileSync(html, page(label));
    execFileSync(
      CHROME,
      [
        '--headless',
        '--hide-scrollbars',
        `--user-data-dir=${join(work, 'profile')}`,
        `--window-size=${WIDTH},${HEIGHT}`,
        `--screenshot=${png}`,
        `file://${html}`,
      ],
      { stdio: 'ignore', timeout: 60_000 },
    );
    const jpeg = join(here, `${label.id}.jpg`);
    execFileSync(
      'sips',
      ['-s', 'format', 'jpeg', '-s', 'formatOptions', '60', png, '--out', jpeg],
      { stdio: 'ignore' },
    );
    process.stdout.write(`${label.id}\n`);
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
