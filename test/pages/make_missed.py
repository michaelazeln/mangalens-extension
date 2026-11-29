#!/usr/bin/env python3
"""Original synthetic test page (no copyrighted art) for text the model's box only partly covers:
 A  a tall speech bubble with two vertical columns; the one region's box covers only the right
    column (the model put both sentences in one block but boxed one column)
 B  a bubble with two columns as two regions, the second box shifted aside and cut short; next
    to it a second bubble that has NO region (its text must stay)
 C  a framed sign on a screentone wall whose box misses the last characters; foliage next to it
 D  a caption over a soft gradient whose box misses the last character; a small star further on
 E  a framed poster with text (exact box) above a doodle (the doodle must stay)
Writes missed.png, missed_clean.png (same art without text), the regions under "missed.png" in
synthetic_regions.json and the expectations in missed_expect.json.
"""
import json, math, os, random
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(__file__)
OUT = os.path.join(HERE, 'assets')
random.seed(5)
SANS = '/usr/share/fonts/opentype/noto/NotoSansCJK-Medium.ttc'
SERIF = '/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc'
W, H = 900, 2620


def font(path, size):
    return ImageFont.truetype(path, size, index=0)


art = Image.new('RGB', (W, H), (255, 255, 255))
d = ImageDraw.Draw(art)


def panel(r):
    d.rectangle(r, outline=(15, 15, 15), width=6)


def tone(r, step=6, rad=1.2, shade=(120, 120, 120), clip=None):
    for y in range(r[1], r[3], step):
        off = (step // 2) if ((y - r[1]) // step) % 2 else 0
        for x in range(r[0] + off, r[2], step):
            if clip and not clip(x, y):
                continue
            d.ellipse([x - rad, y - rad, x + rad, y + rad], fill=shade)


def leaf(cx, cy, s, a):
    pts = []
    for t in range(0, 361, 12):
        u = math.radians(t)
        x, y = s * math.cos(u), s * 0.45 * math.sin(u) * (1 - 0.2 * math.cos(u))
        pts.append((cx + x * math.cos(a) - y * math.sin(a), cy + x * math.sin(a) + y * math.cos(a)))
    d.polygon(pts, fill=(255, 255, 255), outline=(20, 20, 20))
    d.line([pts[0], pts[len(pts) // 2]], fill=(20, 20, 20), width=1)


def ellipse_in(cx, cy, rx, ry):
    return lambda x, y: ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1


# ---------------------------------------------------------------- A: tall bubble, two columns
panel((30, 30, 870, 640))
# line-art foliage and a toned area around the bubble
for i in range(14):
    leaf(random.randint(60, 420), random.randint(60, 300), random.randint(18, 30), random.uniform(0, 3.1))
tone((40, 330, 470, 610), clip=lambda x, y: (x - 250) ** 2 / 200 ** 2 + (y - 470) ** 2 / 120 ** 2 <= 1)
AB = (650, 335, 140, 270)
d.ellipse([AB[0] - AB[2] - 3, AB[1] - AB[3] - 3, AB[0] + AB[2] + 3, AB[1] + AB[3] + 3], fill=(15, 15, 15))
d.ellipse([AB[0] - AB[2], AB[1] - AB[3], AB[0] + AB[2], AB[1] + AB[3]], fill=(255, 255, 255))

# ---------------------------------------------------------------- B: two bubbles
panel((30, 650, 870, 1180))
for i in range(10):
    x = random.randint(60, 840)
    d.line([(x, 660), (x + random.randint(-80, 80), 1170)], fill=(60, 60, 60), width=1)
B1 = (300, 915, 150, 215)
B2 = (660, 915, 120, 180)
for (cx, cy, rx, ry) in (B1, B2):
    d.ellipse([cx - rx - 3, cy - ry - 3, cx + rx + 3, cy + ry + 3], fill=(15, 15, 15))
    d.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=(255, 255, 255))

# ---------------------------------------------------------------- C: sign on a toned wall
panel((30, 1210, 870, 1560))
tone((36, 1216, 864, 1554), step=5, rad=1.0, shade=(110, 110, 110))
SIGN = (140, 1300, 640, 1385)
d.rectangle(SIGN, fill=(255, 255, 255), outline=(25, 25, 25), width=4)
for i in range(9):
    leaf(random.randint(690, 840), random.randint(1250, 1520), random.randint(20, 34), random.uniform(0, 3.1))
# foliage over the sign's right end breaks its frame: the white plate runs into the toned wall
d.rectangle([SIGN[2] - 4, SIGN[1] + 20, SIGN[2] + 1, SIGN[1] + 46], fill=(255, 255, 255))
leaf(SIGN[2] + 22, SIGN[1] + 8, 26, 0.6)
leaf(SIGN[2] + 30, SIGN[3] - 6, 24, 2.4)

# ---------------------------------------------------------------- D: caption over a gradient
panel((30, 1590, 870, 1900))
for y in range(1596, 1894):
    t = (y - 1596) / 298
    c = int(236 + 16 * t)
    d.line([(36, y), (864, y)], fill=(c, c, c))
STAR = (560, 1722)
pts = []
for k in range(10):
    r = 16 if k % 2 == 0 else 7
    a = math.radians(-90 + k * 36)
    pts.append((STAR[0] + r * math.cos(a), STAR[1] + r * math.sin(a)))
d.polygon(pts, outline=(30, 30, 30), fill=(255, 255, 255))

# ---------------------------------------------------------------- E: poster with a doodle
panel((30, 1930, 870, 2270))
POSTER = (200, 1965, 700, 2245)
d.rectangle(POSTER, outline=(25, 25, 25), width=3)
FACE = (450, 2150, 52)
d.polygon([(410, 2112), (420, 2070), (440, 2104)], outline=(25, 25, 25), fill=(255, 255, 255))
d.polygon([(460, 2104), (480, 2070), (490, 2112)], outline=(25, 25, 25), fill=(255, 255, 255))
d.ellipse([FACE[0] - FACE[2], FACE[1] - FACE[2], FACE[0] + FACE[2], FACE[1] + FACE[2]], outline=(25, 25, 25), width=3, fill=(255, 255, 255))
d.ellipse([428, 2132, 436, 2140], fill=(25, 25, 25))
d.ellipse([464, 2132, 472, 2140], fill=(25, 25, 25))
d.arc([430, 2150, 470, 2180], 20, 160, fill=(25, 25, 25), width=3)

# ---------------------------------------------------------------- F: coloured caption over a sky
panel((30, 2300, 870, 2600))
for y in range(2306, 2594):
    t = (y - 2306) / 288
    d.line([(36, y), (864, y)], fill=(int(150 + 90 * t), int(205 - 25 * t), int(225 - 95 * t)))
SUN = (700, 2420, 34)
d.ellipse([SUN[0] - SUN[2], SUN[1] - SUN[2], SUN[0] + SUN[2], SUN[1] + SUN[2]], fill=(240, 120, 50))

clean = art.copy()
page = art.copy()
pd = ImageDraw.Draw(page)


def bounds(img):
    """Bounding box of the dark pixels drawn into a blank layer."""
    px = img.load()
    xs, ys = [], []
    for y in range(img.height):
        for x in range(img.width):
            if px[x, y] < 128:
                xs.append(x)
                ys.append(y)
    return [min(xs), min(ys), max(xs) + 1, max(ys) + 1]


def draw_vertical(text, cx, y0, size, path=SANS):
    """Vertical Japanese: one character per cell, small punctuation in the cell's upper right."""
    f = font(path, size)
    layer = Image.new('L', (W, H), 255)
    ld = ImageDraw.Draw(layer)
    cells = []
    y = y0
    for ch in text:
        if ch in '、。':
            ld.text((cx + size * 0.12, y - size * 0.55), ch, font=f, fill=0)
            y += size * 0.5
            continue
        ld.text((cx - size / 2, y), ch, font=f, fill=0)
        cells.append(y)
        y += size * 1.04
    page.paste((15, 15, 15), mask=Image.eval(layer, lambda v: 255 - v))
    return bounds(layer)


def draw_horizontal(text, x0, y, size, path=SANS):
    f = font(path, size)
    layer = Image.new('L', (W, H), 255)
    ld = ImageDraw.Draw(layer)
    xs = []
    x = x0
    for ch in text:
        xs.append(x)
        ld.text((x, y), ch, font=f, fill=0)
        x += size * 1.02
    page.paste((15, 15, 15), mask=Image.eval(layer, lambda v: 255 - v))
    return bounds(layer), xs


regions, erase, keep = [], [], []
# A: both sentences in one block, boxed around the right column only
a_right = draw_vertical('ちょっと気になって', 705, 100, 30)
a_left = draw_vertical('で、どうしたの？', 655, 335, 30)
regions.append({'box': a_right, 'kind': 'dialogue', 'vertical': True, 'src': 'ちょっと気になって で、どうしたの？', 'tr': 'Well, I was a bit curious. So, what happened?'})
erase.append({'name': 'A two columns, one box', 'rect': [min(a_right[0], a_left[0]), min(a_right[1], a_left[1]), max(a_right[2], a_left[2]), max(a_right[3], a_left[3])]})

# B1: two regions; the second box sits half a column aside and stops short
b_right = draw_vertical('あの子は誰なの', 352, 770, 30)
b_left = draw_vertical('教えてよ', 300, 860, 30)
regions.append({'box': b_right, 'kind': 'dialogue', 'vertical': True, 'src': 'あの子は誰なの', 'tr': 'Who is that kid?'})
shift = 30
cut = b_left[1] + int((b_left[3] - b_left[1]) * 0.4)
regions.append({'box': [b_left[0] - shift, b_left[1], b_left[2] - shift, cut], 'kind': 'dialogue', 'vertical': True, 'src': '教えてよ', 'tr': 'Tell me.'})
erase.append({'name': 'B two regions, second box off', 'rect': [min(b_right[0], b_left[0]), min(b_right[1], b_left[1]), max(b_right[2], b_left[2]), max(b_right[3], b_left[3])]})
# B2: text the model did not report: not ours to erase
b2 = draw_vertical('知らない', 660, 860, 30)
keep.append({'name': 'B2 bubble without a region', 'rect': b2})

# C: sign; the box covers the first characters and half of the fifth
(c_all, c_xs) = draw_horizontal('青空動物病院', 172, 1312, 44, SERIF)
regions.append({'box': [c_all[0], c_all[1], int(c_xs[4] + 44 * 0.5), c_all[3]], 'kind': 'sign', 'vertical': False, 'src': '青空動物病院', 'tr': 'Aozora Animal Clinic'})
erase.append({'name': 'C sign, box misses the end', 'rect': c_all})
keep.append({'name': 'C foliage', 'rect': [660, 1225, 862, 1550]})

# D: caption; the box misses the last character
(d_all, d_xs) = draw_horizontal('その日は雨だった', 110, 1700, 34)
regions.append({'box': [d_all[0], d_all[1], int(d_xs[7]) - 2, d_all[3]], 'kind': 'narration', 'vertical': False, 'src': 'その日は雨だった', 'tr': 'It was raining that day.'})
erase.append({'name': 'D caption, box misses the last character', 'rect': d_all})
keep.append({'name': 'D star', 'rect': [STAR[0] - 18, STAR[1] - 18, STAR[0] + 18, STAR[1] + 18]})

# E: poster text with an exact box; the doodle below must stay
(e_all, _) = draw_horizontal('小動物も診ます', 232, 1995, 36)
regions.append({'box': e_all, 'kind': 'sign', 'vertical': False, 'src': '小動物も診ます', 'tr': 'We also treat small animals'})
erase.append({'name': 'E poster text', 'rect': e_all})
keep.append({'name': 'E doodle', 'rect': [395, 2065, 505, 2205]})

# F: red-orange title lettering with a white outline; the box misses the last character
f_font = font(SANS, 52)
layer = Image.new('L', (W, H), 255)
ld = ImageDraw.Draw(layer)
fx, fy = 110, 2392
xs = []
x = fx
for ch in '夕焼けの空':
    xs.append(x)
    ld.text((x, fy), ch, font=f_font, fill=0, stroke_width=4, stroke_fill=0)
    x += 52 * 1.05
f_all = bounds(layer)
x = fx
for ch in '夕焼けの空':
    pd.text((x, fy), ch, font=f_font, fill=(225, 70, 35), stroke_width=4, stroke_fill=(255, 255, 255))
    x += 52 * 1.05
regions.append({'box': [f_all[0], f_all[1], int(xs[4]) - 3, f_all[3]], 'kind': 'title', 'vertical': False, 'src': '夕焼けの空', 'tr': 'The sunset sky'})
erase.append({'name': 'F coloured title, box misses the last character', 'rect': f_all})
keep.append({'name': 'F sun', 'rect': [SUN[0] - SUN[2] - 2, SUN[1] - SUN[2] - 2, SUN[0] + SUN[2] + 2, SUN[1] + SUN[2] + 2]})

page.save(os.path.join(OUT, 'missed.png'))
clean.save(os.path.join(OUT, 'missed_clean.png'))
p = os.path.join(OUT, 'synthetic_regions.json')
syn = json.load(open(p))
syn['missed.png'] = regions
json.dump(syn, open(p, 'w'), ensure_ascii=False, indent=1)
json.dump({'erase': erase, 'keep': keep}, open(os.path.join(OUT, 'missed_expect.json'), 'w'), ensure_ascii=False, indent=1)
print('missed.png:', len(regions), 'regions;', [e['name'] for e in erase])
