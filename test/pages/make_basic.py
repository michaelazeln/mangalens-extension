#!/usr/bin/env python3
"""Original synthetic test pages (no copyrighted art):
 chapNN.png  x10  a simple chapter: grayscale pages with speech bubbles, a caption and a sound effect
 outlined.png     lettering drawn over artwork: white with a black edge, black with a white edge,
                  plain black on a mid tone, plain white on dark art (+ outlined_clean.png)
Regions go into synthetic_regions.json.
"""
import json, math, os, random
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(__file__)
OUT = os.path.join(HERE, 'assets')
SANS = '/usr/share/fonts/opentype/noto/NotoSansCJK-Medium.ttc'
BLACK = '/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc'
font = lambda path, size: ImageFont.truetype(path, size, index=0)
p = os.path.join(OUT, 'synthetic_regions.json')
syn = json.load(open(p)) if os.path.exists(p) else {}

LINES = [('今日はいい天気だね', "Nice weather today, huh."), ('どこへ行くの', 'Where are you going?'), ('早くしないと', "We have to hurry."), ('信じられない', "I can't believe it."),
         ('ありがとう', 'Thank you.'), ('それは秘密だよ', "That's a secret."), ('待ってくれ', 'Wait for me!'), ('気をつけて', 'Be careful.'), ('もう帰ろう', "Let's go home."), ('本当なのか', 'Is that true?')]
SFX = [('ドドド', 'RUMBLE'), ('バン', 'BANG'), ('ザワ', 'MURMUR'), ('ゴゴゴ', 'RUMBLE')]


def art(d, rnd, r, dark=False):
    """Hatching, blobs and lines: stand-in line art in a panel."""
    x0, y0, x1, y1 = r
    base = 70 if dark else 205
    d.rectangle(r, fill=(base, base, base))
    for _ in range(60):
        cx, cy = rnd.randint(x0, x1), rnd.randint(y0, y1)
        rr = rnd.randint(8, 60)
        g = max(0, min(255, base + rnd.randint(-60, 45)))
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=(g, g, g))
    for _ in range(90):
        ax, ay = rnd.randint(x0, x1), rnd.randint(y0, y1)
        ln = rnd.randint(30, 160)
        a = rnd.uniform(0, math.pi)
        g = rnd.choice([20, 40, 235]) if not dark else rnd.choice([10, 30, 140])
        d.line([(ax, ay), (ax + ln * math.cos(a), ay + ln * math.sin(a))], fill=(g, g, g), width=rnd.choice([1, 2, 3]))


def vtext(d, text, cx, y0, size, fill=(15, 15, 15), path=SANS, stroke=0, stroke_fill=None):
    f = font(path, size)
    y = y0
    for ch in text:
        d.text((cx - size / 2, y), ch, font=f, fill=fill, stroke_width=stroke, stroke_fill=stroke_fill)
        y += size * 1.04
    return [int(cx - size / 2 - stroke), int(y0 + size * 0.08 - stroke), int(cx + size / 2 + stroke), int(y + size * 0.12 + stroke)]


def htext(d, text, x, y, size, fill, path=SANS, stroke=0, stroke_fill=None):
    f = font(path, size)
    d.text((x, y), text, font=f, fill=fill, stroke_width=stroke, stroke_fill=stroke_fill)
    b = d.textbbox((x, y), text, font=f, stroke_width=stroke)
    return [int(b[0]), int(b[1]), int(b[2]), int(b[3])]


# ------------------------------------------------------------------ chapter
W, H = 900, 1300
for n in range(1, 11):
    rnd = random.Random(100 + n)
    im = Image.new('RGB', (W, H), (255, 255, 255))
    d = ImageDraw.Draw(im)
    regs = []
    panels = [(30, 30, 870, 430), (30, 460, 430, 880), (460, 460, 870, 880), (30, 910, 870, 1270)]
    for i, r in enumerate(panels):
        art(d, rnd, r, dark=(i == 3 and n % 3 == 0))
        d.rectangle(r, outline=(15, 15, 15), width=6)
    k = 0
    for i, r in enumerate(panels):
        for j in range(2 if i in (0, 3) else 1):
            src, tr = LINES[(n * 3 + k) % len(LINES)]
            k += 1
            cols = [src[:5], src[5:]] if len(src) > 5 else [src]
            size = 30
            bw, bh = 46 * len(cols) + 60, int(size * 1.04 * max(len(c) for c in cols)) + 90
            cx = r[0] + 110 + j * (r[2] - r[0] - 220) + rnd.randint(-20, 20)
            cy = r[1] + bh // 2 + 30 + rnd.randint(0, 20)
            d.ellipse([cx - bw // 2 - 3, cy - bh // 2 - 3, cx + bw // 2 + 3, cy + bh // 2 + 3], fill=(15, 15, 15))
            d.ellipse([cx - bw // 2, cy - bh // 2, cx + bw // 2, cy + bh // 2], fill=(255, 255, 255))
            boxes = []
            for ci, col in enumerate(cols):
                x = cx + (len(cols) - 1) * 23 - ci * 46
                boxes.append(vtext(d, col, x, cy - int(size * 1.04 * max(len(c) for c in cols)) // 2, size))
            box = [min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)]
            regs.append({'box': box, 'kind': 'dialogue', 'vertical': True, 'src': src, 'tr': tr})
    # caption box
    d.rectangle([60, 800, 300, 850], fill=(255, 255, 255), outline=(15, 15, 15), width=3)
    regs.append({'box': htext(d, '次の日の朝', 80, 806, 30, (15, 15, 15)), 'kind': 'narration', 'src': '次の日の朝', 'tr': 'The next morning'})
    # sound effect over the art
    s, t = SFX[n % len(SFX)]
    layer = Image.new('RGBA', (360, 140), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    ld.text((14, 10), s, font=font(BLACK, 84), fill=(15, 15, 15, 255), stroke_width=6, stroke_fill=(255, 255, 255, 255))
    bb = layer.getbbox()
    layer = layer.rotate(12, expand=True, resample=Image.BICUBIC)
    px, py = 480, 1040
    im.paste(layer, (px, py), layer)
    lb = layer.getbbox()
    regs.append({'box': [px + lb[0], py + lb[1], px + lb[2], py + lb[3]], 'kind': 'sfx', 'src': s, 'tr': t, 'angle': -12})
    name = f'chap{n:02d}.png'
    im.save(os.path.join(OUT, name))
    syn[name] = regs

# ------------------------------------------------------------------ outlined lettering over art
W, H = 1000, 1400
rnd = random.Random(7)
im = Image.new('RGB', (W, H), (255, 255, 255))
d = ImageDraw.Draw(im)
bands = [(20, 20, 980, 340, False), (20, 360, 980, 680, False), (20, 700, 980, 1020, False), (20, 1040, 980, 1380, True)]
for b in bands:
    art(d, rnd, b[:4], dark=b[4])
    d.rectangle(b[:4], outline=(15, 15, 15), width=5)
clean = im.copy()
regs, expect = [], []
F = BLACK
# A: white letters with a black edge (the reported case)
box = htext(d, '次号、禁断の奥義', 120, 130, 78, (255, 255, 255), F, stroke=7, stroke_fill=(10, 10, 10))
regs.append({'box': box, 'kind': 'narration', 'src': '次号、禁断の奥義', 'tr': 'Next issue: the forbidden technique'})
expect.append({'name': 'A white with black edge', 'light': True})
# B: black letters with a white edge
box = htext(d, '最強の小太郎', 160, 470, 78, (12, 12, 12), F, stroke=7, stroke_fill=(255, 255, 255))
regs.append({'box': box, 'kind': 'narration', 'src': '最強の小太郎', 'tr': 'The strongest Kotaro'})
expect.append({'name': 'B black with white edge', 'light': False})
# C: plain black letters on the mid-tone art
box = htext(d, '風が止んだ', 200, 810, 70, (12, 12, 12), F)
regs.append({'box': box, 'kind': 'narration', 'src': '風が止んだ', 'tr': 'The wind stopped'})
expect.append({'name': 'C plain black', 'light': False})
# D: plain white letters on dark art
box = htext(d, '夜が来る', 240, 1160, 74, (250, 250, 250), F)
regs.append({'box': box, 'kind': 'narration', 'src': '夜が来る', 'tr': 'Night is coming'})
expect.append({'name': 'D plain white on dark', 'light': True})
im.save(os.path.join(OUT, 'outlined.png'))
clean.save(os.path.join(OUT, 'outlined_clean.png'))
syn['outlined.png'] = regs
json.dump(expect, open(os.path.join(OUT, 'outlined_expect.json'), 'w'), indent=1)
json.dump(syn, open(p, 'w'), ensure_ascii=False, indent=1)
print('pages:', sorted(syn.keys()))
