// Stubread promo: a 14.5 s, 60 fps 3D fly-through of the landing page (WebGL2, time-seekable).
// The captured page lies flat on a dark studio floor; the floating elements captured on their own hover 20–40 px
// above their slots and rise a little as the camera passes. One camera move: glide down the page, rise overhead,
// hold, dive back into the hero, which lifts off as a card for the title. 16-subframe motion blur, depth of field,
// mipmapped + anisotropic textures, soft shadows. Encoded in the page with WebCodecs (H.264) + mp4-muxer.
const W = 1440, H = 1152, FPS = 60, DUR = 14.5, SUB = 16, SHUTTER = 0.5 / FPS;
const T = { flyEnd: 8.2, riseA: 7.75, riseB: 9.25, holdB: 9.47, diveB: 9.97, end: DUR };
const HEADLINE = ['Who can still', 'change this token?'], TAIL = 'read it at one block.';

const canvas = document.getElementById('c');
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true });
if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('no float render targets');
const aniso = gl.getExtension('EXT_texture_filter_anisotropic');

// ---------- data ----------
const L = await (await fetch('/dist/promo/cap/layout.json')).json();
const D = L.height, HERO = 1152;
const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
await document.fonts.ready;

// ---------- GL helpers ----------
function sh(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function prog(vs, fs) { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); } return { p, u }; }
function tex(img, { mip = true } = {}) {
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  if (mip) { gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 16); }
  else gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  return t;
}
function target(internal, format, type, depth) {
  const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  const c = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, c);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, W, H, 0, format, type, null);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, c, 0);
  let d = null;
  if (depth) { d = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, d); gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, W, H, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null); for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, d, 0); }
  return { fb, c, d };
}

// ---------- textures ----------
const pageTex = tex(await load('/dist/promo/cap/page.png'));
const items = [];
for (const it of L.items) items.push({ ...it, t: tex(await load(`/dist/promo/cap/${it.id}.png`)), hero: it.y < HERO });

function drawTile(kind) {
  const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d');
  const r = 58; x.beginPath(); x.roundRect(8, 8, 240, 240, r);
  const g = x.createLinearGradient(0, 0, 256, 256); g.addColorStop(0, 'rgba(201,184,255,0.30)'); g.addColorStop(1, 'rgba(76,44,190,0.42)');
  x.fillStyle = g; x.fill();
  x.lineWidth = 3; const e = x.createLinearGradient(0, 0, 256, 256); e.addColorStop(0, 'rgba(255,255,255,0.75)'); e.addColorStop(0.5, 'rgba(201,184,255,0.25)'); e.addColorStop(1, 'rgba(157,123,255,0.55)'); x.strokeStyle = e; x.stroke();
  x.beginPath(); x.roundRect(22, 22, 212, 212, r - 14); x.strokeStyle = 'rgba(255,255,255,0.10)'; x.lineWidth = 2; x.stroke();
  return c;
}
const ICONS = {
  code: '<path d="M12 3 21.5 19.5h-19Z"/><path d="M9.6 11.8 7.8 14.2l1.8 2.4M14.4 11.8l1.8 2.4-1.8 2.4"/>',
  ctrl: '<path d="M8 8 14.5 19.5h-13Z"/><path d="M11.5 12.5C15 12 18 9.5 19 5.5"/><circle cx="19" cy="4" r="2.2" fill="#ffb829" stroke="none"/>',
  fp: '<path d="M12 2.5 22 20H2Z"/><path d="M12 8 17.2 17H6.8Z"/><path d="M12 12.6 14 16h-4Z"/>',
};
async function tileTex(kind) {
  const c = drawTile(kind); const x = c.getContext('2d');
  const src = kind === 'mark' ? '/web/img/mark.svg'
    : 'data:image/svg+xml;base64,' + btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="240" height="240" fill="none" stroke="#efe9ff" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${ICONS[kind]}</svg>`);
  const img = await load(src);
  const s = kind === 'mark' ? 168 : 124; x.drawImage(img, 128 - s / 2, 128 - s / 2 + (kind === 'mark' ? 0 : 4), s, s);
  return tex(c);
}
// four tiles around the hero; they overhang the page edges so the depth reads, and stay with the hero card
const TILES = [
  { k: 'mark', x: -84, y: 380, s: 132, lift: 120, ph: 0.0 },
  { k: 'code', x: 1352, y: 96, s: 112, lift: 104, ph: 1.7 },
  { k: 'ctrl', x: 1372, y: 846, s: 120, lift: 128, ph: 3.1 },
  { k: 'fp', x: -64, y: 940, s: 108, lift: 96, ph: 4.4 },
];
for (const t of TILES) t.t = await tileTex(t.k);

// title card overlay (redrawn while it animates)
const titleCanvas = document.createElement('canvas'); titleCanvas.width = 1440; titleCanvas.height = 1152;
const titleTex = tex(titleCanvas, { mip: false });
const markImg = await load('/web/img/mark.svg');
const ease = (x) => { x = Math.min(1, Math.max(0, x)); return 1 - Math.pow(1 - x, 3); };
function drawTitle(t) {
  const x = titleCanvas.getContext('2d'); x.clearRect(0, 0, 1440, 1152);
  const k = (a, b) => ease((t - a) / (b - a));
  // brand badge
  const kb = k(10.15, 10.6);
  if (kb > 0) {
    x.save(); x.globalAlpha = kb; x.translate(0, (1 - kb) * 26);
    x.font = '500 34px "Mona Sans"'; const tw = x.measureText('Stubread').width; const bw = 64 + 16 + tw + 44, bx = 720 - bw / 2, by = 268;
    x.beginPath(); x.roundRect(bx, by, bw, 76, 38); x.fillStyle = 'rgba(128,82,255,0.16)'; x.fill(); x.strokeStyle = 'rgba(201,184,255,0.38)'; x.lineWidth = 2; x.stroke();
    x.drawImage(markImg, bx + 18, by + 10, 56, 56); x.fillStyle = '#f4f0ff'; x.textAlign = 'left'; x.textBaseline = 'middle'; x.fillText('Stubread', bx + 18 + 56 + 16, by + 39);
    x.restore();
  }
  // headline, line by line
  x.textAlign = 'center'; x.textBaseline = 'alphabetic';
  HEADLINE.forEach((line, i) => {
    const kl = k(10.4 + i * 0.22, 10.95 + i * 0.22); if (kl <= 0) return;
    x.save(); x.globalAlpha = kl; x.translate(0, (1 - kl) * 40);
    x.font = '500 112px "Mona Sans"'; x.fillStyle = '#ffffff'; x.letterSpacing = '-3px'; x.fillText(line, 720, 520 + i * 124); x.restore();
  });
  // italic tail
  const kt = k(11.05, 11.6);
  if (kt > 0) {
    x.save(); x.globalAlpha = kt; x.translate(0, (1 - kt) * 30);
    x.font = 'italic 300 64px "Mona Sans"'; const g = x.createLinearGradient(400, 0, 1040, 0); g.addColorStop(0, '#ffffff'); g.addColorStop(0.45, '#c9b8ff'); g.addColorStop(0.8, '#9d7bff'); g.addColorStop(1, '#ffffff');
    x.fillStyle = g; x.fillText(TAIL, 720, 812); x.restore();
  }
  const ku = k(11.45, 11.9);
  if (ku > 0) { x.save(); x.globalAlpha = ku * 0.85; x.font = '400 26px "Martian Mono"'; x.fillStyle = '#d9ccff'; x.fillText('stubread.cloud', 720, 916); x.restore(); }
  gl.bindTexture(gl.TEXTURE_2D, titleTex); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, titleCanvas);
}

// ---------- shaders ----------
const VS = `#version 300 es
uniform mat4 uVP; uniform vec4 uRect; uniform float uY; out vec2 vUv; out vec3 vW;
const vec2 Q[6] = vec2[6](vec2(0,0),vec2(1,0),vec2(1,1),vec2(0,0),vec2(1,1),vec2(0,1));
void main(){ vec2 q = Q[gl_VertexID]; vUv = q; vec3 w = vec3(uRect.x + q.x*uRect.z, uY, uRect.y + q.y*uRect.w); vW = w; gl_Position = uVP * vec4(w,1); }`;
const FS = `#version 300 es
precision highp float; in vec2 vUv; in vec3 vW; out vec4 o;
uniform int uMode; uniform sampler2D uTex; uniform vec4 uUv; uniform vec4 uRect; uniform float uR, uA, uBlur, uDim, uEdge, uVeil; uniform vec4 uPage;
float sdBox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q,0.)) + min(max(q.x,q.y),0.) - r; }
void main(){
  vec2 size = uRect.zw, p = vUv*size - size*.5;
  if (uMode == 0) { // studio floor: near-black, a faint violet pool around the page
    vec2 c = clamp(vW.xz, uPage.xy, uPage.zw); float dd = length(vW.xz - c);
    vec3 col = mix(vec3(.030,.022,.052), vec3(.008,.006,.016), smoothstep(0., 7000., dd));
    col += vec3(.20,.12,.45) * .10 * exp(-dd/900.);
    o = vec4(col,1); return; }
  if (uMode == 2) { // soft rounded shadow
    float d = sdBox(p, size*.5 - uBlur, uR); float a = 1. - smoothstep(-uBlur, uBlur, d); o = vec4(0,0,0,a*uA); return; }
  vec4 t = texture(uTex, mix(uUv.xy, uUv.zw, vUv));
  t.rgb *= uDim;
  t.rgb = mix(t.rgb, vec3(.034,.024,.062) * t.a, uVeil);
  if (uR > 0.) { float d = sdBox(p, size*.5, uR); float m = 1. - smoothstep(-1., .5, d); t *= m;
    if (uEdge > 0.) t.rgb += vec3(.55,.48,.75) * uEdge * m * (1. - smoothstep(0., 2., -d)); }
  o = t * uA;
}`;
const scene = prog(VS, FS);
const FSQ = `#version 300 es
out vec2 vUv; const vec2 Q[3] = vec2[3](vec2(-1,-1),vec2(3,-1),vec2(-1,3)); void main(){ vUv = Q[gl_VertexID]*.5+.5; gl_Position = vec4(Q[gl_VertexID],0,1); }`;
const add = prog(FSQ, `#version 300 es
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform float uW; void main(){ o = texture(uTex, vUv) * uW; }`);
const post = prog(FSQ, `#version 300 es
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D uCol, uDep; uniform float uNear, uFar, uFocus, uK, uMaxR; uniform vec2 uPx; uniform float uSeed;
float lin(float d){ float z = d*2.-1.; return 2.*uNear*uFar/(uFar+uNear - z*(uFar-uNear)); }
float coc(vec2 uv){ float z = lin(texture(uDep, uv).r); return clamp(abs(1./uFocus - 1./z) * uK, 0., uMaxR); }
void main(){
  float c0 = coc(vUv); vec3 acc = texture(uCol, vUv).rgb; float wsum = 1.;
  if (c0 > .35) { const float GA = 2.39996323;
    for (int i = 1; i < 40; i++) { float r = sqrt(float(i)/40.) * c0; float a = float(i)*GA; vec2 uv = vUv + vec2(cos(a),sin(a))*r*uPx;
      float ci = coc(uv); float w = smoothstep(r-1., r+.5, ci + .5); acc += texture(uCol, uv).rgb * w; wsum += w; } }
  vec3 col = acc / wsum;
  vec2 q = vUv - .5; col *= 1. - .32 * dot(q,q) * 1.6;              // vignette
  float n = fract(sin(dot(vUv*vec2(1440.,1152.) + uSeed, vec2(12.9898,78.233))) * 43758.5453); col += (n - .5) / 255.; // dither
  o = vec4(col, 1);
}`);
const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
const subRT = target(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, true);
const midRT = target(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, true);
const accRT = target(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, false);

// ---------- maths ----------
const mix = (a, b, w) => a + (b - a) * w;
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smoother = (x) => { x = clamp01(x); return x * x * x * (x * (x * 6 - 15) + 10); };
const inOutCubic = (x) => { x = clamp01(x); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
function mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; }
function persp(fovy, asp, n, f, jx, jy) { const t = 1 / Math.tan(fovy / 2); return new Float32Array([t / asp, 0, 0, 0, 0, t, 0, 0, jx, jy, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0]); }
const FOV = 32 * Math.PI / 180, NEAR = 60, FAR = 90000;

// trapezoid velocity: smooth start (ramp in) and end (ramp out), constant speed between
function glide(t, T, r) { t = Math.min(Math.max(t, 0), T); const vmax = 1 / (T - r); let s; if (t < r) s = vmax * t * t / (2 * r); else if (t < T - r) s = vmax * (r / 2 + (t - r)); else { const u = T - t; s = 1 - vmax * u * u / (2 * r); } return s; }

// camera: target point, distance, pitch (deg; 90 = straight down). Page top stays at the top of the frame.
const OVER_D = (D * 1.12) / (2 * Math.tan(FOV / 2));
const CARD_D = (1440 / 0.80) / (2 * Math.tan(FOV / 2) * (W / H));
const cardLift = (t) => 170 * smoother((t - 9.35) / 0.95);
function camera(t) {
  const zA = 560, zB = D - 640;
  const fly = { x: 720, y: 0, z: mix(zA, zB, glide(t, T.flyEnd, 1.35)), d: 2150, p: 52 };
  const over = { x: 720, y: 0, z: D / 2, d: OVER_D, p: 90 };
  const card = { x: 720, y: cardLift(t), z: HERO / 2, d: CARD_D * mix(1, 0.93, smoother((t - T.diveB) / (T.end - T.diveB))), p: 90 };
  let c = fly;
  const wr = smoother((t - T.riseA) / (T.riseB - T.riseA));
  if (wr > 0) c = { x: 720, y: 0, z: mix(fly.z, over.z, wr), d: Math.exp(mix(Math.log(fly.d), Math.log(over.d), wr)), p: mix(fly.p, over.p, wr) };
  if (t >= T.holdB) { const w = inOutCubic((t - T.holdB) / (T.diveB - T.holdB)); c = { x: 720, y: mix(0, card.y, w), z: mix(over.z, card.z, w), d: Math.exp(mix(Math.log(over.d), Math.log(card.d), w)), p: 90 }; }
  if (t >= T.diveB) c = card;
  return c;
}
function viewProj(c, jx = 0, jy = 0) {
  const th = c.p * Math.PI / 180, s = Math.sin(th), co = Math.cos(th);
  const eye = [c.x, c.y + c.d * s, c.z + c.d * co];
  const f = [0, -s, -co], u = [0, co, -s], r = [1, 0, 0];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const view = new Float32Array([r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, eye), -dot(u, eye), dot(f, eye), 1]);
  return { vp: mul(persp(FOV, W / H, NEAR, FAR, jx, jy), view), eye };
}

// ---------- scene ----------
function quad(mode, rect, y, o = {}) {
  const u = scene.u;
  gl.uniform1i(u.uMode, mode); gl.uniform4f(u.uRect, rect[0], rect[1], rect[2], rect[3]); gl.uniform1f(u.uY, y);
  gl.uniform1f(u.uR, o.r ?? 0); gl.uniform1f(u.uA, o.a ?? 1); gl.uniform1f(u.uBlur, o.blur ?? 0); gl.uniform1f(u.uDim, o.dim ?? 1); gl.uniform1f(u.uEdge, o.edge ?? 0); gl.uniform1f(u.uVeil, o.veil ?? 0);
  const uv = o.uv || [0, 0, 1, 1]; gl.uniform4f(u.uUv, uv[0], uv[1], uv[2], uv[3]);
  if (o.tex) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, o.tex); gl.uniform1i(u.uTex, 0); }
  gl.drawArrays(gl.TRIANGLES, 0, 6);
}
function shadow(x, z, w, h, y, lift, a = 0.55) { const blur = 10 + lift * 0.9, ox = lift * 0.22, oz = lift * 0.45; quad(2, [x + ox - blur, z + oz - blur, w + blur * 2, h + blur * 2], y, { r: 18, blur, a }); }

function renderScene(t, rt, jx, jy) {
  const cam = camera(t); const { vp } = viewProj(cam, jx, jy);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fb); gl.viewport(0, 0, W, H);
  gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.useProgram(scene.p); gl.uniformMatrix4fv(scene.u.uVP, false, vp); gl.uniform4f(scene.u.uPage, 0, 0, 1440, D);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND); gl.depthMask(true);
  quad(0, [-60000, -60000, 121440, D + 120000], -2);                     // floor
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
  quad(2, [-90, -40, 1620, D + 200], -1, { r: 60, blur: 90, a: 0.85 }); // page shadow on the floor
  gl.depthMask(true); quad(1, [0, 0, 1440, D], 0, { tex: pageTex, r: 24, edge: 0.35 }); gl.depthMask(false);

  const cl = cardLift(t), endK = smoother((t - T.diveB) / 0.6), fadeK = 1 - smoother((t - T.diveB) / 0.45);
  const camZ = cam.z;
  const drawList = [];
  if (cl > 0.5) {
    drawList.push({ y: cl, f: () => { shadow(0, 0, 1440, HERO, 0.4, cl, 0.75); quad(1, [0, 0, 1440, HERO], cl, { tex: pageTex, uv: [0, 0, 1, HERO / D], r: 24, edge: 0.5, dim: mix(1, 0.6, endK), veil: 0.99 * endK }); } });
  }
  for (const it of items) {
    const cz = it.y + it.h / 2, bump = Math.exp(-Math.pow((cz - camZ) / 950, 2));
    const lift = it.lift * (0.55 + 0.45 * bump) + (it.hero ? cl : 0);
    const a = it.hero ? fadeK : 1; if (a <= 0.002) continue;
    const base = it.hero ? cl : 0;
    drawList.push({ y: lift, f: () => { shadow(it.x, it.y, it.w, it.h, base + 0.6, lift - base, 0.5 * a); quad(1, [it.img.x, it.img.y, it.img.w, it.img.h], lift, { tex: it.t, a }); } });
  }
  for (const tl of TILES) {
    const lift = tl.lift + 14 * Math.sin(t * 1.25 + tl.ph) + cl;
    drawList.push({ y: lift, f: () => { shadow(tl.x, tl.y, tl.s, tl.s, cl + 0.7, lift - cl, 0.55); quad(1, [tl.x, tl.y, tl.s, tl.s], lift, { tex: tl.t }); } });
  }
  if (t > 10.1) { drawTitle(t); drawList.push({ y: cl + 70, f: () => quad(1, [0, 0, 1440, HERO], cl + 70, { tex: titleTex }) }); }
  drawList.sort((a, b) => a.y - b.y).forEach((d) => d.f());
  gl.depthMask(true); gl.disable(gl.BLEND);
  return cam;
}

// one output frame: 16 jittered subframes across a 180° shutter, then depth of field from the middle subframe
const dofK = (t) => { const fly = 13000, over = 0, card = 90000; if (t < T.riseA) return fly; if (t < T.riseB) return mix(fly, over, smoother((t - T.riseA) / (T.riseB - T.riseA))); if (t < T.holdB) return over; return mix(over, card, smoother((t - T.holdB) / 0.9)); };
const JIT = Array.from({ length: SUB }, (_, i) => [((i * 7) % SUB + 0.5) / SUB - 0.5, ((i * 11) % SUB + 0.5) / SUB - 0.5]);
function frame(t) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, accRT.fb); gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  let midCam = null;
  for (let i = 0; i < SUB; i++) {
    const ts = Math.min(DUR, Math.max(0, t + ((i + 0.5) / SUB - 0.5) * SHUTTER));
    const mid = i === SUB / 2, rt = mid ? midRT : subRT;
    const cam = renderScene(ts, rt, JIT[i][0] * 2 / W, JIT[i][1] * 2 / H); if (mid) midCam = cam;
    gl.bindFramebuffer(gl.FRAMEBUFFER, accRT.fb); gl.useProgram(add.p); gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, rt.c); gl.uniform1i(add.u.uTex, 0); gl.uniform1f(add.u.uW, 1 / SUB); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.useProgram(post.p);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, accRT.c); gl.uniform1i(post.u.uCol, 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, midRT.d); gl.uniform1i(post.u.uDep, 1);
  gl.uniform1f(post.u.uNear, NEAR); gl.uniform1f(post.u.uFar, FAR); gl.uniform1f(post.u.uFocus, t > T.holdB ? midCam.d - 40 : midCam.d); // the title floats 70 px above the card gl.uniform1f(post.u.uK, dofK(t)); gl.uniform1f(post.u.uMaxR, 9);
  gl.uniform2f(post.u.uPx, 1 / W, 1 / H); gl.uniform1f(post.u.uSeed, t * 60);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.finish();
}

// ---------- API for the driver ----------
window.renderer = gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
window.camAt = (t) => camera(t);
window.projectAt = (t, x, y, z) => { const { vp } = viewProj(camera(t)); const v = [x, y, z, 1], o = [0, 0, 0, 0]; for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[r] += vp[k * 4 + r] * v[k]; return [(o[0] / o[3] * 0.5 + 0.5) * W, (1 - (o[1] / o[3] * 0.5 + 0.5)) * H]; };
window.still = (t) => { frame(t); return canvas.toDataURL('image/png'); };
window.video = async (fps = FPS) => {
  const { Muxer, ArrayBufferTarget } = await import('/tools/promo/node_modules/mp4-muxer/build/mp4-muxer.mjs');
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width: W, height: H, frameRate: fps }, fastStart: 'in-memory' });
  const cfg = { codec: 'avc1.64002A', width: W, height: H, bitrate: 24e6, framerate: fps, hardwareAcceleration: 'no-preference', avc: { format: 'avc' } }; // the hardware encoders here only take standard sizes (1920×1080), not 1440×1152
  const sup = await VideoEncoder.isConfigSupported(cfg); if (!sup.supported) throw new Error('H.264 config not supported');
  let err = null; const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { err = e; } });
  enc.configure(cfg);
  const n = Math.round(DUR * fps); const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    frame(i / fps);
    const vf = new VideoFrame(canvas, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
    enc.encode(vf, { keyFrame: i % fps === 0 }); vf.close();
    while (enc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 2));
    if (err) throw err;
    if (i % 60 === 0) window.__progress?.(i, n, Math.round(performance.now() - t0));
  }
  await enc.flush(); muxer.finalize();
  const buf = new Uint8Array(muxer.target.buffer);
  for (let o = 0; o < buf.length; o += 4 << 20) { let s = ''; const part = buf.subarray(o, o + (4 << 20)); for (let k = 0; k < part.length; k += 0x8000) s += String.fromCharCode.apply(null, part.subarray(k, k + 0x8000)); await window.__chunk(btoa(s)); }
  return { bytes: buf.length, frames: n, ms: Math.round(performance.now() - t0) };
};
window.ready = true;
