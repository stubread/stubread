// Liquid-glass scene (WebGL 1). One full-bleed canvas draws:
//   - the glass flower (a generated still) — re-shaped by the receipt's fingerprint: rotation, petal twist
//     and lobes all come from the hash, so the same facts always give the same flower;
//   - the headline, drawn from the DOM layout so a glass lens can bend it;
//   - a liquid lens that follows the pointer (or drifts on its own), refracting what is under it with
//     chromatic dispersion, a fresnel rim and a specular highlight; it stretches with speed like a drop.
// Colour carries meaning: the flower's core glint is amber when someone can still change the token,
// teal when no controller was found. Nothing else in the scene is amber.
// A new receipt melts the flower and lets it set again in its new shape (jelly settle).
// Paused off-screen and in hidden tabs; one still frame under reduced motion; DPR capped.
import { seedFrom } from '/js/bloom.js';

const VS = `attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }`;
const FS = `precision highp float;
uniform vec2 uRes; uniform vec2 uCss; uniform float uDpr; uniform float uT;
uniform sampler2D uFlower; uniform sampler2D uText; uniform float uHasText;
uniform vec4 uFR; uniform vec4 uSeed; uniform vec4 uGSeed; uniform float uGhost;
uniform float uMelt; uniform float uJelly; uniform vec3 uGlint; uniform float uGlow;
uniform vec3 uLens; uniform vec2 uVel; uniform float uLensOn; uniform float uBloom;
float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x), f.y); }
vec3 flower(vec2 p, vec4 s, float melt, float jelly){
  vec2 q = (p - uFR.xy) / uFR.zw;              // -0.5..0.5 across the flower box
  q.x *= uFR.z / uFR.w;                         // square space for the polar warp
  float r = length(q), a = atan(q.y, q.x);
  // Bud ↔ bloom (scroll): the whole flower is folded into an upward cone, petals drawn in and twisted shut.
  float b = clamp(uBloom, 0.0, 1.0), cl = 1.0 - b;
  float up = a + 1.5708; up = atan(sin(up), cos(up));
  float ain = up / mix(0.2, 1.0, b * b * (3.0 - 2.0 * b));
  float fold = 1.0 - smoothstep(2.5, 3.1416, abs(ain));
  if (fold <= 0.0) return vec3(0.0);
  a = ain - 1.5708 + cl * 1.4 * r;
  r /= mix(0.5, 1.0, b);
  r += cl * 0.05 * (1.0 - smoothstep(0.0, 0.3, r));
  a += (s.x - 0.5) * 1.3 + (s.y - 0.5) * 2.4 * r;                      // turn + twist
  float k = 2.0 + floor(s.w * 3.0);
  float lobe = 1.0 + (s.z - 0.5) * 0.42 * cos(a * k + s.y * 6.2831);     // lobes
  r /= mix(1.0, lobe, smoothstep(0.04, 0.32, r));
  r /= 1.0 + jelly * 0.07;
  q = vec2(cos(a), sin(a)) * r;
  float t = uT * 0.22;
  q += (vec2(vn(q*5.0 + t), vn(q*5.0 + 9.7 - t)) - 0.5) * (0.010 + melt * 0.09);
  q.y -= melt * melt * 0.22 * smoothstep(0.02, 0.4, r) * (0.55 + vn(vec2(q.x * 11.0, 2.0)));
  q.x /= uFR.z / uFR.w;
  vec2 uv = q + 0.5;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec3(0.0);
  vec3 c = texture2D(uFlower, uv).rgb;
  float warm = clamp((c.r - c.b) * 2.6, 0.0, 1.0) * (1.0 - smoothstep(0.0, 0.16, length((uv - vec2(0.522, 0.402)) * vec2(1.33, 1.0))));
  float l = dot(c, vec3(0.3, 0.55, 0.15));
  c = mix(c, uGlint * (0.35 + l * 1.5), warm);
  c += uGlint * uGlow * 0.5 * (1.0 - smoothstep(0.0, 0.12, length((uv - vec2(0.522, 0.402)) * vec2(1.33, 1.0))));
  return c * (1.0 - melt * 0.4) * fold * (0.75 + 0.25 * b);
}
vec3 scene(vec2 p){
  vec2 fc = uFR.xy;
  float d = length((p - fc) / uFR.w);
  vec3 col = vec3(0.012, 0.010, 0.022) + vec3(0.20, 0.12, 0.55) * 0.16 * exp(-d * d * 2.2);
  if (uGhost > 0.0) { vec3 g = flower(p, uGSeed, 0.0, 0.0); col += vec3(dot(g, vec3(0.33))) * vec3(0.7, 0.68, 0.9) * uGhost; }
  col += flower(p, uSeed, uMelt, uJelly);
  if (uHasText > 0.5) { float tx = texture2D(uText, p / uCss).a; col = mix(col, vec3(1.0), tx); }
  return col;
}
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uDpr;
  vec3 col = scene(p);
  if (uLensOn > 0.001) {
    vec2 d = p - uLens.xy;
    float sp = length(uVel); vec2 dir = sp > 0.01 ? uVel / sp : vec2(1.0, 0.0);
    float st = clamp(sp * 0.0016, 0.0, 0.32);
    vec2 dd = vec2(dot(d, dir) / (1.0 + st), dot(d, vec2(-dir.y, dir.x)) * (1.0 + st * 0.45));
    float ang = atan(dd.y, dd.x);
    float R = uLens.z * (1.0 + 0.035 * sin(ang * 3.0 + uT * 1.7) + 0.025 * sin(ang * 5.0 - uT * 1.1)) * uLensOn;
    float dist = length(dd) / R;
    if (dist < 1.0) {
      float h = sqrt(1.0 - dist * dist);
      vec2 n = d / R;
      // a clear magnifier: 1.18x in the middle, bending harder only at the rim, so the words stay readable
      vec2 base = uLens.xy + d * 0.85;
      vec2 off = -n * pow(1.0 - h, 1.6) * R * 0.34;
      vec3 c;
      c.r = scene(base + off).r;
      c.g = scene(base + off * 1.025).g;
      c.b = scene(base + off * 1.05).b;
      // the glass body itself: a faint violet tint and an inner caustic, so it reads as glass even over empty space
      c += vec3(0.02, 0.018, 0.04) + vec3(0.16, 0.12, 0.36) * 0.18 * smoothstep(0.2, 1.0, dot(n, normalize(vec2(0.6, 0.8))) * 0.5 + 0.5) * (1.0 - h * 0.6);
      float fres = pow(1.0 - h, 3.0);
      c += fres * 0.22 * vec3(0.78, 0.74, 1.0);
      vec3 N = normalize(vec3(n, h * 1.2));
      c += pow(max(dot(N, normalize(vec3(-0.45, -0.6, 0.65))), 0.0), 80.0) * 0.6;
      c += pow(max(dot(N, normalize(vec3(0.5, 0.55, 0.65))), 0.0), 26.0) * 0.18 * vec3(0.7, 0.6, 1.0);
      float edge = 1.0 - smoothstep(1.0 - 1.6 / R, 1.0, dist);
      col = mix(col, c, edge);
    } else {
      col *= 1.0 - 0.1 * (1.0 - smoothstep(1.0, 1.12, dist)) * uLensOn;
    }
  }
  col += (h21(gl_FragCoord.xy + fract(uT)) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const seed4 = (fp) => { const r = mulberry32(seedFrom(fp)); return [r(), r(), r(), r()]; };
const AMBER = [1.0, 0.72, 0.16], TEAL = [0.12, 0.68, 0.57];
// amber only when the verdict says someone can still change it (an owner with no powers stays teal)
const canChange = (r) => (r?.verdict?.tone ? r.verdict.tone === 'flag' : !!r?.controllers?.length);
const easeIn = (t) => t * t * t;
const imgCache = new Map();
function loadImg(src) {
  if (!imgCache.has(src)) imgCache.set(src, new Promise((res, rej) => { const i = new Image(); i.decoding = 'async'; i.onload = () => res(i); i.onerror = rej; i.src = src; }));
  return imgCache.get(src);
}

export class GlassScene {
  /**
   * @param canvas  the <canvas>, sized by CSS
   * @param opts.src flower image url · opts.lens true = pointer lens · opts.text = <h1> whose words are drawn
   *        opts.box(w,h) → [cx, cy, width] flower box in canvas CSS px · opts.reduced · opts.ghost (outline of the last shape)
   */
  constructor(canvas, { src, lens = false, text = null, box, reduced = false, dprMax = 1.6 } = {}) {
    this.c = canvas; this.reduced = reduced; this.lensWanted = lens; this.textEl = text; this.box = box; this.dprMax = dprMax;
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, premultipliedAlpha: false, powerPreference: 'high-performance' });
    this.ok = !!gl; if (!gl) return;
    this.gl = gl;
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    const pr = gl.createProgram();
    try { gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); } catch (e) { console.warn('glass shader', e); this.ok = false; return; }
    gl.linkProgram(pr); gl.useProgram(pr); this.pr = pr;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = {};
    for (const n of ['uRes', 'uCss', 'uDpr', 'uT', 'uFlower', 'uText', 'uHasText', 'uFR', 'uSeed', 'uGSeed', 'uGhost', 'uMelt', 'uJelly', 'uGlint', 'uGlow', 'uLens', 'uVel', 'uLensOn', 'uBloom']) this.u[n] = gl.getUniformLocation(pr, n);
    this.texF = this.tex(0); this.texT = this.tex(1);
    gl.uniform1i(this.u.uFlower, 0); gl.uniform1i(this.u.uText, 1);
    this.seed = seed4('0'); this.gseed = this.seed; this.ghost = 0; this.glint = AMBER.slice(); this.glintTo = AMBER;
    this.melt = 0; this.jelly = 0; this.glow = 0; this.anim = null;
    // scroll bloom: opens as the canvas reaches the middle of the screen, closes into a bud as it leaves
    this.bloom = reduced ? 1 : 0; this.bloomV = 0;
    if (!reduced) addEventListener('scroll', () => this.kick(), { passive: true });
    this.lens = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, r: 120, on: 0, onTo: 0, auto: true, last: 0 }; // shown only while a real pointer moves
    this.t0 = performance.now(); this.visible = true; this.running = false; this.ready = false;
    if (text) { this.tc = document.createElement('canvas'); this.tctx = this.tc.getContext('2d'); }
    this.resize();
    new ResizeObserver(() => { this.resize(); this.kick(); }).observe(canvas);
    new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; if (this.visible) this.start(); }, { rootMargin: '80px' }).observe(canvas);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.start(); });
    if (lens && !reduced) this.bindPointer();
    loadImg(src).then((img) => {
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texF);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
      this.ready = true; this.kick();
      canvas.classList.add('on');
      // the DOM headline fades out only now, while the canvas copy fades in: the title is never invisible
      if (this.hasText) this.textEl.classList.add('gltext');
    }).catch(() => {});
    if (text) { document.fonts?.ready.then(() => { this.drawText(); this.kick(); }); }
  }
  tex(unit) {
    const gl = this.gl, t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return t;
  }
  resize() {
    const r = this.c.getBoundingClientRect();
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.dpr = Math.min(devicePixelRatio || 1, this.dprMax);
    this.c.width = Math.round(this.w * this.dpr); this.c.height = Math.round(this.h * this.dpr);
    this.fr = this.box ? this.box(this.w, this.h) : [this.w / 2, this.h / 2, Math.min(this.w, this.h * 1.33) * 0.9];
    this.lens.r = Math.max(60, Math.min(118, this.w * 0.068));
    if (this.lens.auto) { this.lens.x = this.lens.tx = this.w * 0.3; this.lens.y = this.lens.ty = this.h * 0.4; }
    if (this.textEl) this.drawText();
  }
  /** Draw the headline words where the DOM put them (same font), so the lens can bend real type. */
  drawText() {
    if (!this.tc) return;
    const ctx = this.tctx, dpr = this.dpr;
    if (this.tc.width !== this.c.width || this.tc.height !== this.c.height) { this.tc.width = this.c.width; this.tc.height = this.c.height; }
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, this.tc.width, this.tc.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cr = this.c.getBoundingClientRect();
    const cs = getComputedStyle(this.textEl);
    const size = parseFloat(cs.fontSize);
    ctx.font = `${cs.fontWeight} ${size}px ${cs.fontFamily}`;
    try { ctx.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing; } catch {}
    ctx.fillStyle = '#fff'; ctx.textBaseline = 'alphabetic';
    const m = ctx.measureText('Hg'); const asc = m.fontBoundingBoxAscent ?? size * 0.9, desc = m.fontBoundingBoxDescent ?? size * 0.25;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const w of this.textEl.querySelectorAll('.w')) {
      const inner = w.firstElementChild || w; const wr = w.getBoundingClientRect(), ir = inner.getBoundingClientRect();
      x0 = Math.min(x0, wr.left); y0 = Math.min(y0, wr.top); x1 = Math.max(x1, wr.right); y1 = Math.max(y1, wr.bottom);
      // clip only vertically (the words rise out of their line); match the DOM's width exactly (font-stretch, tracking)
      ctx.save(); ctx.beginPath(); ctx.rect(wr.left - cr.left - size, wr.top - cr.top, wr.width + size * 2, wr.height); ctx.clip();
      const top = ir.top - cr.top + (ir.height - (asc + desc)) / 2;
      const txt = inner.textContent, mw = ctx.measureText(txt).width;
      ctx.translate(ir.left - cr.left, top + asc); if (mw > 0) ctx.scale(ir.width / mw, 1);
      ctx.fillText(txt, 0, 0);
      ctx.restore();
    }
    if (x1 > x0) this.textBox = [x0 - cr.left, y0 - cr.top, x1 - x0, y1 - y0];
    const gl = this.gl; gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.tc);
    this.hasText = true;
    if (this.ready) this.textEl.classList.add('gltext');
  }
  /** Redraw the headline every frame for `ms` (while its words animate in). */
  followText(ms) { this.textUntil = performance.now() + ms; this.kick(); }
  bindPointer() {
    const L = this.lens;
    const move = (e) => {
      const r = this.c.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if (y < -40 || y > r.height + 40) return;
      L.tx = x; L.ty = y; L.auto = false; L.last = performance.now();
      // The lens steps aside over controls, so it never sits on what you are typing or tapping.
      const over = e.target?.closest?.('input, button, a, .slot, dialog, form');
      L.onTo = over ? 0.0 : 1;
      this.kick();
    };
    addEventListener('pointermove', move, { passive: true });
    addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') move(e); }, { passive: true });
  }
  /** Show a receipt: same fingerprint = same flower. Animated melt → set, unless instant. */
  setReport(r, { instant = false, ghostFp = null } = {}) {
    const next = seed4(r.fingerprint);
    this.glintTo = canChange(r) ? AMBER : TEAL;
    if (ghostFp) { this.gseed = seed4(ghostFp); this.ghostTo = 0.16; } else this.ghostTo = 0;
    const same = this.seed.every((v, i) => v === next[i]);
    if (instant || this.reduced || !this.ready) { this.seed = next; this.glint = this.glintTo.slice(); this.ghost = this.ghostTo; this.melt = 0; this.jelly = 0; this.kick(); return; }
    if (same) { this.anim = { t0: performance.now(), kind: 'pulse' }; this.kick(); return; }
    this.anim = { t0: performance.now(), kind: 'morph', next };
    this.kick();
  }
  pulse() { if (!this.reduced) { this.anim = { t0: performance.now(), kind: 'pulse' }; this.kick(); } }
  kick() { if (this.reduced) { requestAnimationFrame(() => this.frame(performance.now())); return; } this.start(); }
  start() { if (this.running || !this.ok) return; this.running = true; this.lastT = 0; this.acc = 0; requestAnimationFrame((t) => this.frame(t)); }
  step(now) {
    const a = this.anim;
    if (a) {
      const e = now - a.t0;
      if (a.kind === 'morph') {
        const MELT = 430, SET = 1300;
        if (e < MELT) this.melt = easeIn(e / MELT);
        else {
          if (!a.swapped) { a.swapped = true; this.seed = a.next; }
          const s = (e - MELT) / SET;
          this.melt = Math.max(0, 1 - s * 2.2) ** 2;
          this.jelly = Math.exp(-s * 5) * Math.sin(s * 22) * 0.9;
          this.glow = Math.exp(-s * 4) * 0.8;
          if (s >= 1) { this.anim = null; this.melt = 0; this.jelly = 0; this.glow = 0; }
        }
      } else {
        const s = e / 900;
        this.jelly = Math.exp(-s * 5) * Math.sin(s * 20) * 0.6; this.glow = Math.exp(-s * 4) * 0.6;
        if (s >= 1) { this.anim = null; this.jelly = 0; this.glow = 0; }
      }
    }
    if (!this.reduced) {
      const r = this.c.getBoundingClientRect(), vh = innerHeight;
      const mid = (r.top + r.bottom) / 2;
      const t = 1 - Math.min(1, Math.abs(mid - vh * 0.5) / (vh * 0.5 + r.height * 0.35));
      const target = this.ready ? Math.min(1, Math.max(0, (t - 0.12) / 0.5)) : 0;
      // a soft spring, slightly underdamped, so petals settle like something organic
      this.bloomV = (this.bloomV + (target - this.bloom) * 0.045) * 0.86;
      this.bloom = Math.min(1.04, Math.max(0, this.bloom + this.bloomV));
    }
    for (let i = 0; i < 3; i++) this.glint[i] += (this.glintTo[i] - this.glint[i]) * 0.08;
    this.ghost += ((this.ghostTo || 0) - this.ghost) * 0.08;
    // Lens: a damped spring toward the pointer. Without a pointer it fades away, so the headline is always readable first.
    const L = this.lens;
    if (this.lensWanted) {
      if (L.auto || now - L.last > 6000) {
        L.auto = true; const t = now / 1000;
        // drift over the headline's own box, so the lens always has type to bend
        const tb = this.textBox || [this.w * 0.08, this.h * 0.25, this.w * 0.35, this.h * 0.25];
        L.tx = tb[0] + tb[2] * (0.5 + 0.38 * Math.sin(t * 0.37));
        L.ty = tb[1] + tb[3] * (0.5 + 0.3 * Math.sin(t * 0.61 + 1.3));
        L.onTo = 0;
      }
      const k = L.auto ? 0.02 : 0.11, damp = L.auto ? 0.9 : 0.72;
      L.vx = (L.vx + (L.tx - L.x) * k) * damp; L.vy = (L.vy + (L.ty - L.y) * k) * damp;
      L.x += L.vx; L.y += L.vy;
      L.on += (L.onTo - L.on) * 0.1;
    }
  }
  frame(now) {
    if (!this.ok) return;
    // Springs advance in fixed 60 Hz steps, so motion has the same speed on a 60, 120 or 144 Hz screen
    // and a dropped frame catches up instead of slowing everything down.
    const dt = this.lastT ? now - this.lastT : 16.7; this.lastT = now;
    this.acc = Math.min((this.acc || 0) + dt, 70);
    let n = 0; while (this.acc >= 16.6 || n === 0) { this.step(now); this.acc = Math.max(0, this.acc - 16.6); n++; }
    // A flower with no lens, no morph and a settled bloom only wobbles: 30 fps is enough for that.
    const calm = !this.lensWanted && !this.anim && Math.abs(this.bloomV) < 2e-4;
    if (calm && !this.reduced && now - (this.lastDraw || 0) < 30) { if (this.visible && !document.hidden) requestAnimationFrame((t) => this.frame(t)); else this.running = false; return; }
    this.lastDraw = now;
    const gl = this.gl, u = this.u;
    if (this.textEl && this.textUntil && now < this.textUntil) this.drawText();
    gl.viewport(0, 0, this.c.width, this.c.height);
    gl.uniform2f(u.uRes, this.c.width, this.c.height); gl.uniform2f(u.uCss, this.w, this.h); gl.uniform1f(u.uDpr, this.dpr);
    gl.uniform1f(u.uT, this.reduced ? 3 : (now - this.t0) / 1000);
    const [cx, cy, fw] = this.fr; gl.uniform4f(u.uFR, cx, cy, fw, fw * 0.75);
    gl.uniform4fv(u.uSeed, this.seed); gl.uniform4fv(u.uGSeed, this.gseed); gl.uniform1f(u.uGhost, this.ghost);
    gl.uniform1f(u.uMelt, this.melt); gl.uniform1f(u.uJelly, this.jelly); gl.uniform3fv(u.uGlint, this.glint); gl.uniform1f(u.uGlow, this.glow);
    gl.uniform1f(u.uHasText, this.hasText ? 1 : 0); gl.uniform1f(u.uBloom, this.bloom);
    const L = this.lens; gl.uniform3f(u.uLens, L.x, L.y, L.r); gl.uniform2f(u.uVel, L.vx, L.vy); gl.uniform1f(u.uLensOn, this.lensWanted && !this.reduced ? L.on : 0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texF);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (this.reduced) { this.running = false; return; }
    if (!this.visible || document.hidden) { this.running = false; return; }
    requestAnimationFrame((t) => this.frame(t));
  }
}
