// Stubread mark: five glass petals shaped like ticket stubs (round notches at the tip corners) around an amber core.
// The glass version comes from web/img/src/logo-final.jpg (Gemini); this file draws the same shape as a vector,
// so it stays sharp from a 16 px favicon up. Run: node tools/make-logo.mjs  (then tools/ui-gate/icons.cjs + glass PNGs)
import { writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
// one petal pointing up, centre at 0,0 (32-unit box, radius 13.5 at the tip)
const PETAL = 'M-1.3-3.3L-4.5-8.8L-4.5-12.3A1.2 1.2 0 0 0-3.3-13.5L3.3-13.5A1.2 1.2 0 0 0 4.5-12.3L4.5-8.8L1.3-3.3Z';
const INNER = 'M-1.5-5.6L-3.4-8.9L-3.4-11.6L3.4-11.6L3.4-8.9L1.5-5.6Z';

export function markSvg({ id = 'm', bg = false, bevel = true, stroke = 0.9 } = {}) {
  const petals = [0, 72, 144, 216, 288].map((a) => `<g transform="rotate(${a})"><path d="${PETAL}" fill="url(#${id}f)" stroke="url(#${id}s)" stroke-width="${stroke}" stroke-linejoin="round"/>${bevel ? `<path d="${INNER}" fill="none" stroke="#c9b8ff" stroke-opacity=".55" stroke-width=".45" stroke-linejoin="round"/>` : ''}</g>`).join('');
  return `<defs><linearGradient id="${id}f" x1="0" y1="-14" x2="0" y2="-3" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#b9a4ff" stop-opacity=".34"/><stop offset="1" stop-color="#6a3cf0" stop-opacity=".55"/></linearGradient>`
    + `<linearGradient id="${id}s" x1="-6" y1="-14" x2="6" y2="-3" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#f3eeff"/><stop offset=".6" stop-color="#b59bff"/><stop offset="1" stop-color="#7d55ff"/></linearGradient>`
    + `<radialGradient id="${id}c"><stop offset="0" stop-color="#fff3d1"/><stop offset=".45" stop-color="#ffc94d"/><stop offset="1" stop-color="#ff9e1a"/></radialGradient>`
    + `<radialGradient id="${id}g"><stop offset="0" stop-color="#ffb829" stop-opacity=".55"/><stop offset="1" stop-color="#ffb829" stop-opacity="0"/></radialGradient></defs>`
    + (bg ? '<rect width="32" height="32" rx="8" fill="#07050f"/>' : '')
    + `<g transform="translate(16 16.4) scale(.95)">${petals}<circle r="5.2" fill="url(#${id}g)"/><circle r="2.7" fill="url(#${id}c)"/></g>`;
}

const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${inner}</svg>\n`;
writeFileSync(join(root, 'web/img/mark.svg'), svg(markSvg({ id: 'm' })));
writeFileSync(join(root, 'web/favicon.svg'), svg(markSvg({ id: 'f', bg: true, bevel: false, stroke: 1.2 })));

// the inline <symbol id="i-mark"> in index.html
const p = join(root, 'web/index.html');
let html = readFileSync(p, 'utf8');
html = html.replace(/<symbol id="i-mark" viewBox="0 0 32 32">[\s\S]*?<\/symbol>/, `<symbol id="i-mark" viewBox="0 0 32 32">${markSvg({ id: 'mk' })}</symbol>`);
writeFileSync(p, html);
console.log('mark.svg, favicon.svg, #i-mark written');
