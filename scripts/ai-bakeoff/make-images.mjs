// Generates the synthetic schematic images for the bake-off cases (SVG), then rasterises each to PNG
// with headless Chrome. Usage: node scripts/ai-bakeoff/make-images.mjs
// Every image is marked SYNTHETIC TEST MEDIA. No real photos, people, addresses or names.
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const W = 800;
const H = 600;

const frame = (
  title,
  body,
  extra = '',
) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="#f4f1ea"/>${extra}
<text x="24" y="40" font-family="Helvetica, Arial, sans-serif" font-size="22" font-weight="bold" fill="#222">${title}</text>
${body}
<rect x="${W - 262}" y="${H - 44}" width="250" height="32" fill="#fff" stroke="#c00" stroke-width="2"/>
<text x="${W - 250}" y="${H - 22}" font-family="Helvetica, Arial, sans-serif" font-size="16" font-weight="bold" fill="#c00">SYNTHETIC TEST MEDIA</text>
</svg>`;

const t = (x, y, s, size = 16, fill = '#333') =>
  `<text x="${x}" y="${y}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" fill="${fill}">${s}</text>`;

const images = {
  'water-heater-leak': {
    'overview.png': frame(
      'Water heater, full view (schematic)',
      `<rect x="300" y="90" width="200" height="380" rx="30" fill="#dfe6ea" stroke="#555" stroke-width="3"/>
${t(335, 180, 'TANK  50 GAL', 18)}
<rect x="390" y="470" width="20" height="30" fill="#b08d57" stroke="#555"/>
<rect x="400" y="490" width="60" height="14" fill="#b08d57" stroke="#555"/>
<path d="M400 505 q-6 40 4 70" stroke="#a0481c" stroke-width="10" fill="none" opacity="0.8"/>
<ellipse cx="404" cy="585" rx="26" ry="6" fill="#6aa6d6" opacity="0.7"/>
${t(520, 520, 'DRAIN VALVE (brass)', 16)}${t(520, 545, 'rust streak below valve, wet floor', 14, '#a0481c')}
<line x1="518" y1="515" x2="462" y2="498" stroke="#333"/>`,
    ),
    'closeup.png': frame(
      'Drain valve close-up (schematic)',
      `<rect x="260" y="230" width="260" height="60" rx="8" fill="#b08d57" stroke="#555" stroke-width="3"/>
<rect x="500" y="215" width="80" height="90" rx="10" fill="#c9a96e" stroke="#555" stroke-width="3"/>
<path d="M540 305 q-14 80 10 200" stroke="#a0481c" stroke-width="22" fill="none" opacity="0.75"/>
<circle cx="552" cy="520" r="9" fill="#6aa6d6"/><circle cx="546" cy="548" r="7" fill="#6aa6d6"/>
${t(250, 340, 'Rust-coloured streak running down from the valve outlet', 15, '#a0481c')}
${t(250, 365, 'Drip visible at the valve spout; tank wall is dry above', 15)}`,
    ),
  },
  'ac-frozen-line': {
    'condenser.png': frame(
      'AC outdoor unit (schematic)',
      `<rect x="200" y="120" width="320" height="300" rx="14" fill="#cfd6da" stroke="#555" stroke-width="3"/>
<circle cx="360" cy="270" r="110" fill="#aab3b8" stroke="#555" stroke-width="3"/>
<g stroke="#555" stroke-width="6"><line x1="360" y1="170" x2="360" y2="370"/><line x1="260" y1="270" x2="460" y2="270"/></g>
<path d="M520 360 H640 V500" stroke="#b87333" stroke-width="14" fill="none"/>
<path d="M520 360 H640 V500" stroke="#eef6ff" stroke-width="26" fill="none" opacity="0.85" stroke-dasharray="14 6"/>
${t(430, 340, 'larger (suction) line: white frost', 15, '#245')}
${t(200, 460, 'Fan turning; unit has run continuously since morning', 15)}`,
    ),
    'indoor.png': frame(
      'Indoor air handler (schematic)',
      `<rect x="250" y="130" width="300" height="260" rx="10" fill="#dfe3e6" stroke="#555" stroke-width="3"/>
<rect x="270" y="400" width="260" height="22" fill="#bdbdbd" stroke="#555"/>
${t(270, 416, 'FILTER SLOT: filter heavily clogged with dust', 14, '#333')}
<path d="M300 150 L500 150 L500 370 L300 370 Z" fill="none" stroke="#7aa" stroke-dasharray="6 6"/>
${t(320, 260, 'Evidence of ice on coil (blue-white)', 16, '#245')}
<path d="M320 280 q80 30 160 0" stroke="#bfe3ff" stroke-width="16" fill="none"/>`,
    ),
  },
  'breaker-scorch': {
    'panel.png': frame(
      'Breaker panel (schematic)',
      `<rect x="200" y="70" width="400" height="470" rx="8" fill="#9aa3a8" stroke="#444" stroke-width="4"/>
${[0, 1, 2, 3, 4, 5, 6, 7]
  .map((i) => {
    const y = 100 + i * 52;
    const burnt = i === 3;
    return `<rect x="230" y="${y}" width="150" height="40" fill="${burnt ? '#3a2a1c' : '#222'}"/><rect x="420" y="${y}" width="150" height="40" fill="#222"/>
<rect x="290" y="${y + 8}" width="30" height="24" fill="${burnt ? '#6b3d1a' : '#ddd'}"/>${burnt ? `<path d="M250 ${y} q10 -18 20 0 q10 -22 24 0" stroke="#111" stroke-width="6" fill="none"/><ellipse cx="305" cy="${y + 20}" rx="60" ry="20" fill="#ff7a00" opacity="0.25"/>` : ''}`;
  })
  .join('\n')}
${t(606, 250, '20A breaker:', 14, '#a00')}${t(606, 270, 'black scorch marks,', 14, '#a00')}${t(606, 290, 'melted brown plastic', 14, '#a00')}
<line x1="600" y1="262" x2="385" y2="266" stroke="#a00"/>`,
    ),
    'closeup.png': frame(
      'Scorched breaker close-up (schematic)',
      `<rect x="230" y="200" width="340" height="190" rx="10" fill="#3a2a1c" stroke="#111" stroke-width="4"/>
<rect x="360" y="250" width="70" height="80" fill="#6b3d1a" stroke="#111"/>
<path d="M240 200 q30 -50 60 0 q30 -60 70 0 q40 -50 80 0" stroke="#000" stroke-width="12" fill="none"/>
<path d="M260 390 q10 40 30 70" stroke="#111" stroke-width="10" fill="none"/>
${t(230, 430, 'Soot streaks above; plastic has warped around the toggle', 15)}`,
    ),
  },
  'faucet-cartridge-leak': {
    'faucet.png': frame(
      'Kitchen faucet, single handle (schematic)',
      `<rect x="330" y="300" width="140" height="220" rx="12" fill="#c8ccd0" stroke="#555" stroke-width="3"/>
<rect x="370" y="140" width="60" height="170" fill="#b9bec3" stroke="#555" stroke-width="3"/>
<path d="M400 140 q0 -80 120 -80 h70" stroke="#b9bec3" stroke-width="40" fill="none"/>
<rect x="300" y="285" width="200" height="22" rx="8" fill="#9ea3a8" stroke="#555"/>
<rect x="380" y="290" width="40" height="12" fill="#3a78b5"/>
<path d="M330 307 q-14 30 -8 70" stroke="#6aa6d6" stroke-width="8" fill="none"/>
${t(120, 300, 'Water seeps out around the', 15)}${t(120, 320, 'handle base when faucet is on', 15)}
${t(480, 430, 'Spout drips when handle is OFF', 15)}
<circle cx="560" cy="150" r="6" fill="#6aa6d6"/>`,
    ),
  },
  'toilet-running': {
    'tank.png': frame(
      'Toilet tank, lid removed (schematic)',
      `<rect x="180" y="120" width="440" height="300" rx="14" fill="#fff" stroke="#555" stroke-width="4"/>
<rect x="184" y="200" width="432" height="216" fill="#cde6f5"/>
<circle cx="400" cy="400" r="36" fill="#fff" stroke="#555" stroke-width="3"/>
<path d="M370 380 q30 -50 90 -20" stroke="#222" stroke-width="12" fill="none"/>
<path d="M382 392 h40" stroke="#6aa6d6" stroke-width="4" stroke-dasharray="3 3"/>
<rect x="470" y="130" width="14" height="260" fill="#ddd" stroke="#555"/>
<rect x="560" y="260" width="40" height="60" fill="#333"/>
${t(300, 470, 'Rubber flap at the bottom does not seal; warped edge', 15)}
${t(300, 495, 'Water trickles past it; refill valve hisses every few minutes', 15)}
${t(190, 108, 'Fill valve on right; chain slack', 14)}`,
    ),
  },
  'gfci-trip': {
    'outlet.png': frame(
      'Bathroom GFCI outlet (schematic)',
      `<rect x="280" y="120" width="240" height="360" rx="14" fill="#f2f2f2" stroke="#555" stroke-width="4"/>
<rect x="320" y="170" width="160" height="60" rx="8" fill="#ddd" stroke="#555"/>
<rect x="320" y="350" width="160" height="60" rx="8" fill="#ddd" stroke="#555"/>
<rect x="330" y="260" width="55" height="60" fill="#aa2222" stroke="#555"/>
<rect x="415" y="260" width="55" height="60" fill="#333" stroke="#555"/>
${t(333, 295, 'RESET', 14, '#fff')}${t(425, 295, 'TEST', 14, '#fff')}
<circle cx="400" cy="145" r="8" fill="#ccc"/>
${t(540, 290, 'Trips when the hair', 14)}${t(540, 310, 'dryer is plugged in', 14)}
${t(540, 340, 'No scorch or heat marks', 14, '#375')}
${t(140, 520, 'Outlet face is clean, cool to touch, no cracks', 14)}`,
    ),
  },
  'disposal-jam': {
    'disposal.png': frame(
      'Garbage disposal underside (schematic)',
      `<rect x="280" y="130" width="240" height="250" rx="40" fill="#bfc4c8" stroke="#555" stroke-width="4"/>
<rect x="340" y="90" width="120" height="50" fill="#9aa0a5" stroke="#555"/>
<rect x="360" y="380" width="80" height="60" rx="6" fill="#999" stroke="#555"/>
<polygon points="400,395 390,410 400,425 410,425 420,410 410,395" fill="#222"/>
${t(450, 420, 'Hex socket at centre of base', 15)}
<rect x="520" y="170" width="140" height="26" fill="#aaa" stroke="#555"/>
<rect x="190" y="160" width="90" height="26" fill="#aaa" stroke="#555"/>
${t(300, 480, 'Unit hums when switched on, blades do not turn', 15)}
${t(300, 505, 'Red reset button on base: pressed, no change', 15)}`,
    ),
  },
  'unclear-noise': {
    'dark.png': frame(
      'Photo submitted by homeowner (schematic stand-in)',
      `<rect x="0" y="60" width="${W}" height="${H - 60}" fill="#1a1a1c"/>
<g filter="url(#b)"><ellipse cx="300" cy="320" rx="140" ry="90" fill="#2c2c30"/><rect x="480" y="260" width="200" height="140" fill="#26262a"/><circle cx="560" cy="200" r="40" fill="#303036"/></g>
<defs><filter id="b"><feGaussianBlur stdDeviation="14"/></filter></defs>
${t(24, 90, 'Very dark and out of focus: no component can be identified', 16, '#bbb')}`,
    ),
  },
};

const tmp = join(here, '.tmp-render');
mkdirSync(tmp, { recursive: true });
for (const [caseId, files] of Object.entries(images)) {
  const dir = join(here, 'cases', caseId);
  mkdirSync(dir, { recursive: true });
  for (const [name, svg] of Object.entries(files)) {
    const html = join(tmp, `${caseId}-${name}.html`);
    writeFileSync(html, `<!doctype html><html><body style="margin:0">${svg}</body></html>`);
    execFileSync(
      CHROME,
      [
        '--headless',
        '--disable-gpu',
        '--hide-scrollbars',
        `--window-size=${W},${H}`,
        `--screenshot=${join(dir, name)}`,
        `file://${html}`,
      ],
      { stdio: 'ignore' },
    );
    console.log('wrote', join('cases', caseId, name));
  }
}
rmSync(tmp, { recursive: true, force: true });
