// Flowing glass ribbons: the generated still, re-drawn in WebGL with a slow domain warp so the folds
// drift and breathe, a light band that slides along the glass, and a faint spectral shimmer on the edges.
// Replaces each <img class="rib"> with a canvas (the image stays if WebGL is missing).
// Renders only while on screen; nothing moves under reduced motion (the plain image is kept).
const VS = 'attribute vec2 a; varying vec2 v; void main(){ v = a * 0.5 + 0.5; v.y = 1.0 - v.y; gl_Position = vec4(a, 0.0, 1.0); }';
const FS = `precision mediump float;
varying vec2 v; uniform sampler2D uI; uniform float uT; uniform vec2 uM; uniform float uFlip;
float h(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
void main(){
  vec2 uv = v; if (uFlip > 0.5) uv.x = 1.0 - uv.x;
  float t = uT;
  // two-octave warp, stretched along the ribbons' diagonal, so it reads as liquid, not as wobble
  vec2 w = vec2(n(uv * vec2(3.0, 5.0) + vec2(t * 0.11, -t * 0.07)), n(uv * vec2(4.0, 3.0) - vec2(t * 0.09, t * 0.05) + 7.3)) - 0.5;
  w += (vec2(n(uv * 9.0 + t * 0.2), n(uv * 9.0 - t * 0.17 + 3.1)) - 0.5) * 0.35;
  vec2 q = uv + w * vec2(0.028, 0.05) + (uM - 0.5) * 0.012;
  float dr = 0.0035 + 0.003 * sin(t * 0.6);
  vec3 c = vec3(texture2D(uI, q + vec2(dr, 0.0)).r, texture2D(uI, q).g, texture2D(uI, q - vec2(dr, 0.0)).b);
  float lum = dot(c, vec3(0.3, 0.55, 0.15));
  // a band of light travelling along the glass
  float band = exp(-pow((uv.x * 0.8 + uv.y * 0.6) - fract(t * 0.045) * 2.2 + 0.5, 2.0) * 60.0);
  c += band * lum * vec3(0.55, 0.5, 0.8) * 1.4;
  c *= 0.92 + 0.08 * sin(t * 0.4 + uv.x * 3.0);
  gl_FragColor = vec4(c, 1.0);
}`;

export function flowRibbons({ reduced = false } = {}) {
  // phones keep the still image: four flower scenes are already enough GPU work there
  if (reduced || innerWidth < 760) return;
  const mouse = [0.5, 0.5];
  addEventListener('pointermove', (e) => { mouse[0] = e.clientX / innerWidth; mouse[1] = e.clientY / innerHeight; }, { passive: true });
  document.querySelectorAll('img.rib').forEach((img) => {
    const c = document.createElement('canvas');
    c.className = img.className; c.setAttribute('aria-hidden', 'true');
    const gl = c.getContext('webgl', { alpha: false, antialias: false });
    if (!gl) return;
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
    const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return;
    gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const la = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(la); gl.vertexAttribPointer(la, 2, gl.FLOAT, false, 0, 0);
    const uT = gl.getUniformLocation(pr, 'uT'), uM = gl.getUniformLocation(pr, 'uM');
    gl.uniform1f(gl.getUniformLocation(pr, 'uFlip'), 0);
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach((k) => gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    let on = false, run = false, last = 0; const t0 = performance.now();
    const size = () => { const r = c.getBoundingClientRect(); const d = Math.min(devicePixelRatio || 1, 1); c.width = Math.max(2, Math.round(r.width * d * 0.75)); c.height = Math.max(2, Math.round(r.height * d * 0.75)); };
    const frame = (now) => {
      if (!on || document.hidden) { run = false; return; }
      // the folds move slowly; 30 fps keeps them liquid and halves the GPU work behind the panes
      if (now - last < 31) { requestAnimationFrame(frame); return; }
      last = now;
      gl.viewport(0, 0, c.width, c.height);
      gl.uniform1f(uT, (now - t0) / 1000); gl.uniform2f(uM, mouse[0], mouse[1]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      requestAnimationFrame(frame);
    };
    const go = () => { if (!run && on) { run = true; requestAnimationFrame(frame); } };
    const load = () => {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
      img.replaceWith(c); size();
      new ResizeObserver(size).observe(c);
      new IntersectionObserver(([e]) => { on = e.isIntersecting; go(); }, { rootMargin: '100px' }).observe(c);
      document.addEventListener('visibilitychange', go);
    };
    // the lazy image starts loading when it nears the viewport; swap it in once it is decoded
    if (img.complete && img.naturalWidth) load(); else img.addEventListener('load', load, { once: true });
  });
}
