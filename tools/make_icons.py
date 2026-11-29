#!/usr/bin/env python3
"""Draws the MangaLens icon (page with a folded corner + lens) at all sizes."""
import os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(__file__), "..", "static", "icons")
os.makedirs(OUT, exist_ok=True)

def draw(size: int) -> Image.Image:
    S = 1024  # supersample
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    r = int(S * 0.22)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=(28, 30, 33, 255))
    # page
    m = int(S * 0.17)
    x0, y0, x1, y1 = m, int(S * 0.13), S - m, S - int(S * 0.13)
    fold = int(S * 0.24)
    page = [(x0, y0), (x1 - fold, y0), (x1, y0 + fold), (x1, y1), (x0, y1)]
    d.polygon(page, fill=(250, 250, 247, 255))
    # folded corner
    d.polygon([(x1 - fold, y0), (x1 - fold, y0 + fold), (x1, y0 + fold)], fill=(30, 163, 194, 255))
    # screentone dots on the lower page
    step = int(S * 0.045)
    for yy in range(int(y1 - S * 0.2), y1 - step // 2, step):
        for xx in range(x0 + step // 2, x1, step):
            rr = int(S * 0.009)
            d.ellipse([xx - rr, yy - rr, xx + rr, yy + rr], fill=(170, 186, 192, 255))
    # lens
    cx, cy, rad = int(S * 0.44), int(S * 0.47), int(S * 0.17)
    w = int(S * 0.055)
    d.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], outline=(20, 24, 27, 255), width=w)
    hx0, hy0 = cx + int(rad * 0.72), cy + int(rad * 0.72)
    d.line([(hx0, hy0), (hx0 + int(S * 0.17), hy0 + int(S * 0.17))], fill=(20, 24, 27, 255), width=int(w * 1.25))
    # "T" in the lens
    t = int(S * 0.035)
    d.line([(cx - int(rad * 0.45), cy - int(rad * 0.3)), (cx + int(rad * 0.45), cy - int(rad * 0.3))], fill=(30, 163, 194, 255), width=t)
    d.line([(cx, cy - int(rad * 0.3)), (cx, cy + int(rad * 0.45))], fill=(30, 163, 194, 255), width=t)
    return im.resize((size, size), Image.LANCZOS)

for s in (16, 32, 48, 128, 256):
    draw(s).save(os.path.join(OUT, f"icon{s}.png"))
print("icons written")
