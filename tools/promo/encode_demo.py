# Turns the screencast frames from demo.cjs into an MP4 for X: a 1.8 s hook card, the recording framed on a dark
# stage with captions on a strip below it (never over the UI), and a 3.2 s end card. 60 fps H.264 High.
#   wide   -> dist/promo/stubread-demo.mp4         1920x1080 (desktop, from demo-wide/)
#   square -> dist/promo/stubread-demo-square.mp4  1080x1080 (phones, from demo-square/)
# Usage: python tools/promo/encode_demo.py [wide|square]
import json, os, sys
import av
from PIL import Image, ImageDraw, ImageFont, ImageFilter

MODE = 'square' if len(sys.argv) > 1 and sys.argv[1] == 'square' else 'wide'
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SRC = os.path.join(ROOT, 'dist', 'promo', f'demo-{MODE}')
OUT = os.path.join(ROOT, 'dist', 'promo', 'stubread-demo.mp4' if MODE == 'wide' else 'stubread-demo-square.mp4')
FPS, HOOK, END, FADE = 60, 1.8, 3.2, 0.35
FONT = 'C:/Windows/Fonts/seguisb.ttf'
FONT_L = 'C:/Windows/Fonts/segoeui.ttf'
if MODE == 'wide':
    W, H = 1920, 1080
    PW, PH = 1728, 972            # 1280x720 page at 1.35x
    CAP_SIZE = 38
else:
    W, H = 1080, 1080
    PW, PH = 1000, 896            # 960x860 page at ~1.04x
    CAP_SIZE = 34
PX, PY = (W - PW) // 2, 14
S = W / 1920                      # type scale for the cards

meta = json.load(open(os.path.join(SRC, 'frames.json')))
frames, caps = meta['frames'], meta['caps']

# The wait for the chain while NVDA is read (between its two captions) is sped up to WAIT_MAX seconds; everything
# else plays at real speed. Times below are remapped onto that shortened clock.
WAIT_MAX = 1.5
def _cap(prefix): return next((c['t'] for c in caps if c['text'].startswith(prefix)), None)
w0, w1 = _cap('Now a stock token'), _cap('This one: 2 accounts')
if w0 is not None and w1 is not None:
    w0 += 1.9                     # the paste and the click stay real-time
    w1 -= 0.15
if w0 is None or w1 is None or w1 - w0 <= WAIT_MAX: w0 = w1 = None
def to_out(t):                    # recording time -> output time
    if w0 is None or t <= w0: return t
    if t >= w1: return t - (w1 - w0) + WAIT_MAX
    return w0 + (t - w0) * WAIT_MAX / (w1 - w0)
def to_rec(t):                    # output time -> recording time
    if w0 is None or t <= w0: return t
    if t >= w0 + WAIT_MAX: return t + (w1 - w0) - WAIT_MAX
    return w0 + (t - w0) * (w1 - w0) / WAIT_MAX
if w0 is not None: print(f'chain wait {w1 - w0:.1f} s shown as {WAIT_MAX} s')
caps = [dict(c, t=to_out(c['t'])) for c in caps]
rec_end = to_out(frames[-1]['t'])

def glow_bg(box, alpha, blur):
    im = Image.new('RGBA', (W, H), (6, 4, 14, 255))
    g = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(g).ellipse(box, fill=(128, 82, 255, alpha))
    return Image.alpha_composite(im, g.filter(ImageFilter.GaussianBlur(blur)))

STAGE = glow_bg((W // 2 - int(700 * S), H - 260, W // 2 + int(700 * S), H + 200), 55, 90)
MASK = Image.new('L', (PW, PH), 0); ImageDraw.Draw(MASK).rounded_rectangle((0, 0, PW - 1, PH - 1), radius=22, fill=255)
FRAME = Image.new('RGBA', (W, H), (0, 0, 0, 0)); ImageDraw.Draw(FRAME).rounded_rectangle((PX - 1, PY - 1, PX + PW, PY + PH), radius=23, outline=(201, 184, 255, 70), width=2)
def compose(page):
    im = STAGE.copy(); im.paste(page.resize((PW, PH), Image.LANCZOS), (PX, PY), MASK)
    return Image.alpha_composite(im, FRAME)

font = ImageFont.truetype(FONT, CAP_SIZE)
def pill(text):
    im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    tw = font.getbbox(text)[2]
    x = (W - tw) // 2 + 14
    y = PY + PH + (H - PY - PH - CAP_SIZE) // 2 - 8
    dot = CAP_SIZE * 0.37
    d.ellipse((x - 30, y + CAP_SIZE * 0.45, x - 30 + dot, y + CAP_SIZE * 0.45 + dot), fill=(157, 123, 255, 255))
    d.text((x, y), text, font=font, fill=(255, 255, 255, 255))
    return im
overlays = [pill(c['text']) for c in caps]

def with_alpha(im, a):
    if a >= 1: return im
    r, g, b, al = im.split()
    return Image.merge('RGBA', (r, g, b, al.point(lambda v: int(v * a))))

def caption_at(t):
    for i, c in enumerate(caps):
        start = c['t']; stop = caps[i + 1]['t'] if i + 1 < len(caps) else rec_end
        if start <= t < stop:
            return overlays[i], max(0, min(1, (t - start) / 0.25, (stop - t) / 0.25))
    return None, 0

def centered(d, text, f, y, col):
    w = f.getbbox(text)[2]; d.text(((W - w) // 2, y), text, font=f, fill=col)

mark = Image.open(os.path.join(ROOT, 'web', 'img', 'logo-glass-512.png')).convert('RGBA')

def hook_card():
    # the question first: why anyone should care, in under two seconds
    im = glow_bg((W // 2 - int(520 * S), H // 2 - 300, W // 2 + int(520 * S), H // 2 + 300), 60, 130)
    d = ImageDraw.Draw(im)
    f1 = ImageFont.truetype(FONT_L, int(44 * max(S, 0.75)))
    f2 = ImageFont.truetype(FONT, int(104 * max(S, 0.72)))
    lines = ['Who can still', 'change this token?'] if MODE == 'square' else ['Who can still change this token?']
    top = H // 2 - (len(lines) * int(118 * max(S, 0.72))) // 2 - 10
    centered(d, 'Before you buy a token:', f1, top - int(84 * max(S, 0.75)), (201, 184, 255))
    for i, l in enumerate(lines): centered(d, l, f2, top + i * int(118 * max(S, 0.72)), (255, 255, 255))
    return im.convert('RGB')

def end_card():
    im = glow_bg((W // 2 - int(420 * S), 140, W // 2 + int(420 * S), 760), 70, 120)
    m = int(300 * max(S, 0.8)); im.alpha_composite(mark.resize((m, m), Image.LANCZOS), ((W - m) // 2, int(H * 0.2)))
    d = ImageDraw.Draw(im)
    k = max(S, 0.62)
    f1 = ImageFont.truetype(FONT, int(76 * k)); f2 = ImageFont.truetype(FONT_L, int(38 * k)); f3 = ImageFont.truetype(FONT_L, int(26 * max(S, 0.85)))
    y = int(H * 0.2) + m + 40
    centered(d, 'stubread.cloud', f1, y, (255, 255, 255))
    centered(d, 'Who can still change this token? Read it at one block.', f2, y + int(110 * k), (217, 204, 255))
    centered(d, 'Built on Robinhood Chain · Not financial advice. Not an audit.', f3, y + int(205 * k), (160, 150, 190))
    return im.convert('RGB')

hook, card = hook_card(), end_card()

out = av.open(OUT, 'w', options={'movflags': 'faststart'})
st = out.add_stream('libx264', rate=FPS)
st.width, st.height, st.pix_fmt = W, H, 'yuv420p'
st.options = {'crf': os.environ.get('CRF', '18'), 'preset': 'slow', 'profile': 'high', 'tune': 'film'}

total = int((HOOK + rec_end + END) * FPS)
j, cache, first_img, last_img = 0, {}, None, None
def rec_frame(t):
    global j, last_img
    tr = to_rec(t)
    while j + 1 < len(frames) and frames[j + 1]['t'] <= tr: j += 1
    f = frames[j]['f']
    if f not in cache:
        cache.clear(); cache[f] = compose(Image.open(os.path.join(SRC, f)).convert('RGBA'))
    img = cache[f]
    ov, a = caption_at(t)
    if ov is not None and a > 0: img = Image.alpha_composite(img, with_alpha(ov, a))
    last_img = img.convert('RGB'); return last_img

for k in range(total):
    t = k / FPS
    if t < HOOK - FADE:
        img = hook
    elif t < HOOK:
        if first_img is None: first_img = compose(Image.open(os.path.join(SRC, frames[0]['f'])).convert('RGBA')).convert('RGB')
        img = Image.blend(hook, first_img, (t - (HOOK - FADE)) / FADE)
    elif t - HOOK <= rec_end:
        img = rec_frame(t - HOOK)
    else:
        a = min(1, (t - HOOK - rec_end) / 0.6)  # crossfade from the last frame into the end card
        img = Image.blend(last_img, card, a) if a < 1 else card
    for p in st.encode(av.VideoFrame.from_image(img)): out.mux(p)
    if k % 900 == 0: print(f'{k}/{total}', flush=True)
for p in st.encode(): out.mux(p)
out.close()
print(OUT, round(os.path.getsize(OUT) / 1e6, 1), 'MB', round(total / FPS, 1), 's')
