// WCAG 2.2 AA contrast audit for the declared light-theme palette pairs.
// Usage: node scripts/audit-contrast.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const manifestPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'contrast-manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const minimums = { text: 4.5, large_text: 3, ui: 3, decorative: 0 };

function parseHex(hex) {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(String(hex).trim());
  if (!m) throw new Error(`invalid color: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
}
function luminance(rgb) {
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function resolve(key) {
  if (!(key in manifest.palette)) throw new Error(`palette key not found: ${key}`);
  return parseHex(manifest.palette[key]);
}

let failed = 0;
console.log(`Contrast audit: ${manifest.name}`);
for (const pair of manifest.pairs) {
  const ratio = contrast(resolve(pair.fg), resolve(pair.bg));
  const min = minimums[pair.role];
  if (min === undefined) throw new Error(`unknown role: ${pair.role}`);
  const pass = ratio >= min;
  if (!pass) failed += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${ratio.toFixed(2).padStart(5)}:1 | >= ${min.toFixed(1)} | ${pair.role.padEnd(10)} | ${pair.label}`);
}
console.log(`${manifest.pairs.length} pairs, ${failed} failed`);
process.exit(failed ? 1 : 0);
