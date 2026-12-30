"""Key the regular HN monogram for the /app stage.

Source: frontend/brand/hn-monogram.png (fire H, swirl, lightning N).
Outputs in frontend/brand/orbs/:
  hn-logo.webp   full lockup with a clean alpha matte; the black-hole core
                 stays dark and opaque so it still reads as a hole
  hn-mask.webp   R = fire, G = swirl, B = lightning (animation regions)
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "frontend" / "brand" / "hn-monogram.png"
OUT = ROOT / "frontend" / "brand" / "orbs"

# Dark core of the vortex, measured from the source art.
CORE = (410.0, 327.0)


def smoothstep(edge0: float, edge1: float, value: np.ndarray) -> np.ndarray:
    t = np.clip((value - edge0) / (edge1 - edge0 + 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def blur_mask(mask: np.ndarray, radius: float) -> np.ndarray:
    image = Image.fromarray(np.clip(mask * 255.0, 0, 255).astype(np.uint8))
    blurred = image.filter(ImageFilter.GaussianBlur(radius))
    return np.array(blurred).astype(np.float32) / 255.0


def save_webp(arr: np.ndarray, path: Path) -> None:
    Image.fromarray(arr, "RGBA").save(path, "WEBP", quality=95, method=4)


def key_logo(src: np.ndarray) -> np.ndarray:
    """Drop the dark plate, keep flame/lightning/glow, restore the hole core."""
    rgb = src[:, :, :3].astype(np.float32)
    src_a = src[:, :, 3].astype(np.float32) / 255.0
    lum = rgb.max(axis=2)
    height, width = lum.shape
    yy, xx = np.mgrid[0:height, 0:width]
    cx, cy = CORE
    rad = np.sqrt((xx - cx) ** 2 + ((yy - cy) * 1.02) ** 2)

    # Luma matte: sparks and glow survive, the near-black plate does not.
    glow = smoothstep(10.0, 32.0, lum)
    body = np.clip(lum / 255.0, 0.0, 1.0) ** 0.68
    alpha = np.clip(np.maximum(glow, body * glow), 0.0, 1.0)
    # Soften leftover source alpha so the old blob plate cannot leak through.
    alpha *= np.clip(src_a * 1.15, 0.0, 1.0)

    # The event horizon is supposed to be dark. Keep a compact opaque core
    # so the hole does not become a window onto the page.
    core = (1.0 - smoothstep(46.0, 72.0, rad)) * (lum < 42.0)
    core = blur_mask(core, 1.1)
    alpha = np.maximum(alpha, core)

    out = src.copy()
    out[:, :, 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    # Kill RGB under fully transparent pixels so rotation and glow stay clean.
    clear = out[:, :, 3] == 0
    out[clear, :3] = 0
    # Darken fringe pixels so a light halo cannot ring the letters.
    fringe = (out[:, :, 3] > 0) & (out[:, :, 3] < 90) & (lum < 36.0) & (core < 0.2)
    out[fringe, 3] = (out[fringe, 3].astype(np.float32) * 0.35).astype(np.uint8)
    return out


def region_masks(src: np.ndarray, keyed: np.ndarray) -> np.ndarray:
    rgb = src[:, :, :3].astype(np.float32)
    lum = rgb.max(axis=2)
    red, green, blue = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    height, width = lum.shape
    yy, xx = np.mgrid[0:height, 0:width]
    cx, cy = CORE
    rad = np.sqrt((xx - cx) ** 2 + ((yy - cy) * 1.02) ** 2)
    alpha = keyed[:, :, 3].astype(np.float32) / 255.0

    warm = (red > blue + 12.0) & (red > 36.0)
    cool = (blue + green * 0.35 > red + 8.0) & (lum > 28.0)
    # Keep the letter stems out of the spinning vortex so H and N stay readable.
    letter_h = 1.0 - smoothstep(210.0, 255.0, xx)
    letter_n = smoothstep(575.0, 620.0, xx)
    left_of_hole = 1.0 - smoothstep(cx - 18.0, cx + 36.0, xx)
    right_of_hole = smoothstep(cx - 36.0, cx + 18.0, xx)

    fire = np.clip(alpha, 0.0, 1.0)
    fire *= np.where(warm | (xx < 250.0), 1.0, 0.12)
    fire *= np.maximum(letter_h, left_of_hole * 0.55)
    fire *= 1.0 - letter_n
    fire = blur_mask(fire, 1.6)

    lightning = np.clip(alpha, 0.0, 1.0)
    lightning *= np.where(cool | (xx > 600.0), 1.0, 0.12)
    lightning *= np.maximum(letter_n, right_of_hole * 0.55)
    lightning *= 1.0 - letter_h
    lightning = blur_mask(lightning, 1.6)

    # Follow the painted vortex rather than a hard disk, so the spiral arms
    # turn without cutting a circular bite out of H or N.
    swirl = np.clip(alpha, 0.0, 1.0) * (1.0 - smoothstep(138.0, 228.0, rad))
    swirl *= 1.0 - letter_h
    swirl *= 1.0 - letter_n
    swirl = blur_mask(np.clip(swirl, 0.0, 1.0), 1.6)

    mask = np.zeros((height, width, 4), dtype=np.uint8)
    mask[:, :, 0] = np.clip(fire * 255.0, 0, 255).astype(np.uint8)
    mask[:, :, 1] = np.clip(swirl * 255.0, 0, 255).astype(np.uint8)
    mask[:, :, 2] = np.clip(lightning * 255.0, 0, 255).astype(np.uint8)
    mask[:, :, 3] = 255
    return mask


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    src = np.array(Image.open(SRC).convert("RGBA"))
    keyed = key_logo(src)
    save_webp(keyed, OUT / "hn-logo.webp")
    save_webp(region_masks(src, keyed), OUT / "hn-mask.webp")
    print("wrote", OUT / "hn-logo.webp", OUT / "hn-mask.webp")


if __name__ == "__main__":
    main()
