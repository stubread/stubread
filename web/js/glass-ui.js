// Liquid-glass panels: anything with [data-glass] bends what is behind it.
// Adapted from React Bits "GlassSurface" (github.com/DavidHDev/react-bits, MIT + Commons Clause, © David Haz):
// an SVG displacement map (red = x, blue = y gradients, calm centre) drives three feDisplacementMap passes,
// one per colour channel at slightly different scales, so the rim splits light like thick glass.
// Chromium only (backdrop-filter: url()). Elsewhere the CSS fallback is frosted blur + saturation.
const NS = 'http://www.w3.org/2000/svg';
const ua = navigator.userAgent;
const webkit = /AppleWebKit/.test(ua) && !/Chrome|Chromium|Edg\//.test(ua);
let svgOk = false;
if (!webkit && !/Firefox\//.test(ua)) { const s = document.createElement('div').style; s.backdropFilter = 'url(#lg-probe)'; svgOk = s.backdropFilter !== ''; }
if (svgOk) document.documentElement.classList.add('lg-svg');

let host = null, n = 0;
function hostSvg() {
  if (host) return host;
  host = document.createElementNS(NS, 'svg');
  host.setAttribute('aria-hidden', 'true'); host.setAttribute('width', '0'); host.setAttribute('height', '0');
  host.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
  document.body.append(host);
  return host;
}
function mapUrl(w, h, radius, edge, blur, id) {
  const e = Math.min(w, h) * edge;
  const svg = `<svg xmlns="${NS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs>
<linearGradient id="r${id}" x1="100%" y1="0%" x2="0%" y2="0%"><stop offset="0%" stop-color="#0000"/><stop offset="100%" stop-color="red"/></linearGradient>
<linearGradient id="b${id}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#0000"/><stop offset="100%" stop-color="blue"/></linearGradient>
<filter id="s${id}" filterUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${blur}"/></filter></defs>
<rect width="${w}" height="${h}" fill="black"/><rect width="${w}" height="${h}" rx="${radius}" fill="url(#r${id})"/>
<rect width="${w}" height="${h}" rx="${radius}" fill="url(#b${id})" style="mix-blend-mode:difference"/>
<rect x="${e}" y="${e}" width="${Math.max(0, w - e * 2)}" height="${Math.max(0, h - e * 2)}" rx="${radius}" fill="hsl(0 0% 50% / .93)" filter="url(#s${id})"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
function build(el) {
  const id = `lg${++n}`;
  const f = document.createElementNS(NS, 'filter');
  f.id = id; f.setAttribute('color-interpolation-filters', 'sRGB');
  ['x', 'y'].forEach((k) => f.setAttribute(k, '0%')); ['width', 'height'].forEach((k) => f.setAttribute(k, '100%'));
  const scale = +(el.dataset.glass || -150);
  f.innerHTML = `<feImage x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="map"/>
<feDisplacementMap in="SourceGraphic" in2="map" xChannelSelector="R" yChannelSelector="G" scale="${scale}" result="dr"/>
<feColorMatrix in="dr" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r"/>
<feDisplacementMap in="SourceGraphic" in2="map" xChannelSelector="R" yChannelSelector="G" scale="${scale + 10}" result="dg"/>
<feColorMatrix in="dg" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="g"/>
<feDisplacementMap in="SourceGraphic" in2="map" xChannelSelector="R" yChannelSelector="G" scale="${scale + 20}" result="db"/>
<feColorMatrix in="db" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="b"/>
<feBlend in="r" in2="g" mode="screen" result="rg"/><feBlend in="rg" in2="b" mode="screen" result="o"/><feGaussianBlur in="o" stdDeviation="0.7"/>`;
  hostSvg().append(f);
  const img = f.querySelector('feImage');
  const update = () => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    img.setAttribute('href', mapUrl(Math.round(r.width), Math.round(r.height), radius, 0.07, 11, id));
  };
  update();
  new ResizeObserver(update).observe(el);
  el.style.setProperty('--lg', `url(#${id})`);
}
export function glassify(root = document) {
  if (!svgOk) return;
  root.querySelectorAll('[data-glass]:not([data-glass-on])').forEach((el) => { el.dataset.glassOn = ''; build(el); });
}
export const glassSvg = () => svgOk;
