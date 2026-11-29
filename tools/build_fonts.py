#!/usr/bin/env python3
"""Subset the bundled OFL/Apache fonts to Latin (+ extended) ranges and write WOFF files.

Usage: python3 tools/build_fonts.py [path-to-google-fonts-checkout]

Source fonts come from https://github.com/google/fonts (OFL / Apache-2.0).
Licenses are copied next to the font files so the extension ships them.
"""
import os
import shutil
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

SRC = sys.argv[1] if len(sys.argv) > 1 else "/home/claude/google/fonts"
OUT = os.path.join(os.path.dirname(__file__), "..", "static", "fonts")

# (output stem, source path relative to the google/fonts checkout)
FONTS = [
    ("ComicNeue-Regular", "ofl/comicneue/ComicNeue-Regular.ttf"),
    ("ComicNeue-Bold", "ofl/comicneue/ComicNeue-Bold.ttf"),
    ("ComicNeue-Italic", "ofl/comicneue/ComicNeue-Italic.ttf"),
    ("ComicNeue-BoldItalic", "ofl/comicneue/ComicNeue-BoldItalic.ttf"),
    ("Mali-Regular", "ofl/mali/Mali-Regular.ttf"),
    ("Mali-SemiBold", "ofl/mali/Mali-SemiBold.ttf"),
    ("Mali-Bold", "ofl/mali/Mali-Bold.ttf"),
    ("Mali-SemiBoldItalic", "ofl/mali/Mali-SemiBoldItalic.ttf"),
    ("Mali-BoldItalic", "ofl/mali/Mali-BoldItalic.ttf"),
    ("PatrickHand-Regular", "ofl/patrickhand/PatrickHand-Regular.ttf"),
    ("ShantellSans-Medium", "ofl/shantellsans/ShantellSans[BNCE,INFM,SPAC,wght].ttf", {"wght": 500, "BNCE": 0, "INFM": 0, "SPAC": 0}),
    ("ShantellSans-Bold", "ofl/shantellsans/ShantellSans[BNCE,INFM,SPAC,wght].ttf", {"wght": 750, "BNCE": 0, "INFM": 0, "SPAC": 0}),
    ("ShantellSans-BoldItalic", "ofl/shantellsans/ShantellSans-Italic[BNCE,INFM,SPAC,wght].ttf", {"wght": 750, "BNCE": 0, "INFM": 0, "SPAC": 0}),
    ("Kalam-Regular", "ofl/kalam/Kalam-Regular.ttf"),
    ("Kalam-Bold", "ofl/kalam/Kalam-Bold.ttf"),
    ("ShortStack-Regular", "ofl/shortstack/ShortStack-Regular.ttf"),
    ("Itim-Regular", "ofl/itim/Itim-Regular.ttf"),
    ("CaveatBrush-Regular", "ofl/caveatbrush/CaveatBrush-Regular.ttf"),
    ("Boogaloo-Regular", "ofl/boogaloo/Boogaloo-Regular.ttf"),
    ("Bangers-Regular", "ofl/bangers/Bangers-Regular.ttf"),
    ("LuckiestGuy-Regular", "apache/luckiestguy/LuckiestGuy-Regular.ttf"),
    ("Knewave-Regular", "ofl/knewave/Knewave-Regular.ttf"),
    ("PermanentMarker-Regular", "apache/permanentmarker/PermanentMarker-Regular.ttf"),
    ("TitanOne-Regular", "ofl/titanone/TitanOne-Regular.ttf"),
    ("Creepster-Regular", "ofl/creepster/Creepster-Regular.ttf"),
    ("RampartOne-Regular", "ofl/rampartone/RampartOne-Regular.ttf"),
    ("RockSalt-Regular", "apache/rocksalt/RockSalt-Regular.ttf"),
    ("Anton-Regular", "ofl/anton/Anton-Regular.ttf"),
    ("SigmarOne-Regular", "ofl/sigmarone/SigmarOne-Regular.ttf"),
    ("CherryBombOne-Regular", "ofl/cherrybombone/CherryBombOne-Regular.ttf"),
    ("PottaOne-Regular", "ofl/pottaone/PottaOne-Regular.ttf"),
    ("Chewy-Regular", "apache/chewy/Chewy-Regular.ttf"),
    ("Bungee-Regular", "ofl/bungee/Bungee-Regular.ttf"),
]

UNICODES = (
    list(range(0x20, 0x7F))
    + list(range(0xA0, 0x250))  # Latin-1 + Latin Extended-A/B
    + list(range(0x300, 0x370))  # combining marks
    + list(range(0x370, 0x500))  # Greek + Cyrillic (kept only where the font has them)
    + list(range(0x1E00, 0x1F00))  # Latin Extended Additional (Vietnamese)
    + list(range(0x2000, 0x2070))  # punctuation
    + list(range(0x20A0, 0x20D0))  # currency
    + list(range(0x2100, 0x2150))  # letterlike
    + list(range(0x2190, 0x2200))  # arrows
    + list(range(0x2600, 0x27C0))  # misc symbols + dingbats (hearts, notes, stars)
    + [0x3000, 0x301C, 0xFF5E]
)


def main():
    os.makedirs(OUT, exist_ok=True)
    lic_dir = os.path.join(OUT, "licenses")
    os.makedirs(lic_dir, exist_ok=True)
    total = 0
    for entry in FONTS:
        stem, rel = entry[0], entry[1]
        src = os.path.join(SRC, rel)
        font = TTFont(src)
        if len(entry) > 2:
            from fontTools.varLib import instancer
            font = instancer.instantiateVariableFont(font, entry[2])
        opts = subset.Options()
        opts.layout_features = ["*"]
        opts.name_IDs = ["*"]
        opts.name_languages = ["*"]
        opts.notdef_outline = True
        opts.glyph_names = False
        opts.hinting = False
        opts.flavor = "woff"
        sub = subset.Subsetter(options=opts)
        sub.populate(unicodes=UNICODES)
        sub.subset(font)
        out = os.path.join(OUT, stem + ".woff")
        font.flavor = "woff"
        font.save(out)
        size = os.path.getsize(out)
        total += size
        print(f"{stem:28s} {size/1024:7.1f} KB")
        fam_dir = os.path.dirname(src)
        for lic in ("OFL.txt", "LICENSE.txt"):
            p = os.path.join(fam_dir, lic)
            if os.path.exists(p):
                shutil.copy(p, os.path.join(lic_dir, os.path.basename(fam_dir) + "-" + lic))
    print(f"total {total/1024:.1f} KB")


if __name__ == "__main__":
    main()
