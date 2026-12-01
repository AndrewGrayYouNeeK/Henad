"""Build the Henad raster brand assets from the source artwork.

Source (committed): frontend/brand/source/nous-final-blackhole-o-swirl-s.jpg
(the original artwork from before the rename: white N and U, black hole O,
purple-cyan swirl S). Only the black hole is used now. On the site the HENAD
letters are HTML text and the A's legs are an inline SVG, so they stay crisp;
the black hole that sits in the A's counter is cut from the artwork.

Outputs in frontend/brand/:
  henad-o.png / henad-o.webp       the black hole, black keyed to transparency
  nous-symbol-256/512.png+webp   square centered black-hole mark (transparent corners)
  hn-monogram.png / .webp        tight crop of the fire-and-lightning HN lockup (hero)
  hn-monogram-header.png / .webp tighter compact crop for the header and top bar
  icon-16/32/180/192/512.png     app icons: square crop centered on the vortex
  icon-512.webp, apple-touch-icon.png
  ../favicon.ico                 16/32/48
henad-og.png (1200x630) is a browser screenshot of the HTML wordmark + tagline.
Run with any Python that has Pillow: python3 scripts/build_brand.py
"""

from __future__ import annotations

import math
from collections import deque
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent / "frontend"
BRAND = ROOT / "brand"
SOURCE = BRAND / "source"


def key_black(image: Image.Image) -> Image.Image:
    """Black → transparent, keeping glow: alpha = brightest channel."""
    rgba = Image.new("RGBA", image.size)
    src = image.convert("RGB").load()
    out = rgba.load()
    for y in range(image.height):
        for x in range(image.width):
            r, g, b = src[x, y]
            # Ramp from a small floor so JPEG noise in the black goes fully clear.
            alpha = max(0, round((max(r, g, b) - 14) * 255 / 241))
            if alpha < 6:
                out[x, y] = (0, 0, 0, 0)
                continue
            scale = 255 / max(r, g, b)
            out[x, y] = (
                min(255, round(r * scale)),
                min(255, round(g * scale)),
                min(255, round(b * scale)),
                alpha,
            )
    return rgba


# Boxes in the 1280x720 source. Each crop is vertically centred on the cap
# centre of the white N/U (y 281-429), so CSS can line them up with the text.
SOURCE_FILE = "nous-final-blackhole-o-swirl-s.jpg"
CAP_TOP, CAP_BOTTOM = 282, 429
O_BOX = (424, 235, 711, 476)
ICON_CENTER, ICON_SIDE = (567, 353), 282


def build_letters() -> None:
    art = Image.open(SOURCE / SOURCE_FILE).convert("RGB")
    for name, box in (("henad-o", O_BOX),):
        keyed = key_black(art.crop(box))
        keyed.save(BRAND / f"{name}.png", optimize=True)
        keyed.save(BRAND / f"{name}.webp", quality=90, method=6)


def build_nous_symbol() -> None:
    """Square, centered black-hole mark from the same crop as the app icon.

    Corners are transparent; the hole in the middle stays opaque black so the
    mark still reads as a black hole on the dark UI.
    """
    art = Image.open(SOURCE / SOURCE_FILE).convert("RGB")
    cx, cy = ICON_CENTER
    half = ICON_SIDE // 2
    mark = art.crop((cx - half, cy - half, cx + half, cy + half))
    for size in (256, 512):
        im = mark.resize((size, size), Image.LANCZOS).convert("RGBA")
        pixels = im.load()
        mid = (size - 1) / 2
        r_full = size / 2
        feather = max(1.25, size * 0.025)
        for y in range(size):
            for x in range(size):
                r, g, b, _ = pixels[x, y]
                dist = math.hypot(x - mid, y - mid)
                if dist <= r_full - feather:
                    alpha = 255
                elif dist >= r_full:
                    alpha = 0
                else:
                    alpha = int(round(255 * (r_full - dist) / feather))
                pixels[x, y] = (r, g, b, alpha)
        im.save(BRAND / f"nous-symbol-{size}.png", optimize=True)
        im.save(BRAND / f"nous-symbol-{size}.webp", quality=90, method=6)


# Andrew's fire-and-lightning HN lockup, 1408x768 source.
# Tight boxes were measured from a brightness threshold (max channel > 8,
# at least 8 bright pixels in the row/column) plus padding. The vortex
# centre is the darkest hole with the brightest surrounding ring.
# Outer padding is flood-filled to transparency; the vortex core stays
# opaque black so it is not punched out.
FIRE_SOURCE = "hn-fire-lockup.jpg"
FIRE_HERO_BOX = (294, 58, 1116, 709)      # ~40px pad around the letters
FIRE_HEADER_BOX = (318, 78, 1092, 689)    # tighter ~16px pad for small UI
FIRE_ICON_CENTER, FIRE_ICON_SIDE = (740, 385), 766


def _crop_box(art: Image.Image, box: tuple[int, int, int, int]) -> Image.Image:
    x0, y0, x1, y1 = box
    x0, y0 = max(0, x0), max(0, y0)
    x1, y1 = min(art.width, x1), min(art.height, y1)
    return art.crop((x0, y0, x1, y1))


def key_outer_black(image: Image.Image, thresh: int = 16) -> Image.Image:
    """Make the page-adjacent black padding transparent.

    Floods from the crop edges through dark pixels so the black vortex in
    the middle stays opaque. A short feather softens the cut.
    """
    rgb = image.convert("RGB")
    width, height = rgb.size
    src = rgb.load()
    mx = bytearray(width * height)
    for y in range(height):
        row = y * width
        for x in range(width):
            r, g, b = src[x, y]
            mx[row + x] = r if r >= g and r >= b else (g if g >= b else b)

    outer = bytearray(width * height)
    queue: deque[int] = deque()

    def try_add(x: int, y: int) -> None:
        if 0 <= x < width and 0 <= y < height:
            i = y * width + x
            if mx[i] <= thresh and not outer[i]:
                outer[i] = 1
                queue.append(i)

    for x in range(width):
        try_add(x, 0)
        try_add(x, height - 1)
    for y in range(height):
        try_add(0, y)
        try_add(width - 1, y)
    while queue:
        i = queue.popleft()
        x, y = i % width, i // width
        try_add(x - 1, y)
        try_add(x + 1, y)
        try_add(x, y - 1)
        try_add(x, y + 1)
        try_add(x - 1, y - 1)
        try_add(x - 1, y + 1)
        try_add(x + 1, y - 1)
        try_add(x + 1, y + 1)

    rgba = Image.new("RGBA", (width, height))
    dst = rgba.load()
    neighbors = (
        (-1, 0), (1, 0), (0, -1), (0, 1),
        (-2, 0), (2, 0), (0, -2), (0, 2),
        (-1, -1), (1, 1), (-1, 1), (1, -1),
    )
    for y in range(height):
        row = y * width
        for x in range(width):
            r, g, b = src[x, y]
            i = row + x
            if outer[i]:
                dst[x, y] = (r, g, b, 0)
                continue
            alpha = 255
            for dx, dy in neighbors:
                nx, ny = x + dx, y + dy
                if 0 <= nx < width and 0 <= ny < height and outer[ny * width + nx]:
                    m = mx[i]
                    alpha = 0 if m <= 8 else min(255, (m - 8) * 255 // 28)
                    break
            dst[x, y] = (r, g, b, alpha)
    return rgba


def build_hn_lockup() -> None:
    """Hero and compact header crops of the fire HN lockup.

    Outer black padding is keyed to transparency so the mark blends into
    the page. The vortex core stays opaque black.
    """
    art = Image.open(SOURCE / FIRE_SOURCE).convert("RGB")
    for name, box in (
        ("hn-monogram", FIRE_HERO_BOX),
        ("hn-monogram-header", FIRE_HEADER_BOX),
    ):
        crop = key_outer_black(_crop_box(art, box))
        crop.save(BRAND / f"{name}.png", optimize=True)
        crop.save(BRAND / f"{name}.webp", quality=90, method=6)


def build_icons() -> None:
    """App icons and favicon: square crop centered on the fire lockup vortex.

    The full wide lockup turns to mush at 16 and 32 px. This square keeps the
    swirl and almost all of both letters without squeezing them.
    """
    art = Image.open(SOURCE / FIRE_SOURCE).convert("RGB")
    cx, cy = FIRE_ICON_CENTER
    half = FIRE_ICON_SIDE // 2
    mark = _crop_box(art, (cx - half, cy - half, cx + half, cy + half))
    for size in (16, 32, 180, 192, 512):
        mark.resize((size, size), Image.LANCZOS).save(
            BRAND / f"icon-{size}.png", optimize=True
        )
    mark.resize((180, 180), Image.LANCZOS).save(
        BRAND / "apple-touch-icon.png", optimize=True
    )
    mark.resize((512, 512), Image.LANCZOS).save(
        BRAND / "icon-512.webp", quality=90, method=6
    )
    big = mark.resize((256, 256), Image.LANCZOS)
    big.save(ROOT / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])


if __name__ == "__main__":
    BRAND.mkdir(parents=True, exist_ok=True)
    # Do not rebuild henad-o here: that file is the Flower of Life ring
    # avatar, not the old black-hole crop from build_letters(). The Nous
    # symbol is also left alone.
    build_hn_lockup()
    build_icons()
    print("Built Henad brand assets in", BRAND)
