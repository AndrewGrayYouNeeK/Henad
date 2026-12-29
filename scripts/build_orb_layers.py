"""Cut animated orb layers from the fire-and-lightning HN monogram.

Source: frontend/brand/hn-monogram.png (822x651, fire H, swirl, lightning N).
Outputs in frontend/brand/orbs/:
  logo-keyed.webp   full lockup, black keyed to transparency
  henad-h.webp      flaming H; the vortex crescent stays with the swirl
  nous-n.webp       lightning N, including the diagonal, vortex band removed
  swirl.webp        center black hole with letter cores left out
  rest.webp         still vortex used when motion is reduced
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

# Dark valley just left of the lightning N, sampled so both stems and the diagonal stay.
N_GAP_Y = [108, 122, 140, 165, 190, 215, 240, 265, 290, 315, 335, 350, 365, 380, 396, 412, 428, 442, 460, 485, 510, 535, 555]
N_GAP_X = [628, 622, 624, 628, 626, 622, 618, 612, 608, 612, 600, 578, 564, 566, 574, 576, 586, 608, 622, 648, 678, 708, 730]

# Crossbar lip past the right stem. Flame stays warm through about x=258;
# the vortex rings brighten again after x=272, so the lip stops in the dark gap.
H_TIP_Y = [304, 312, 326, 340, 350]
H_TIP_X = [252, 258, 260, 257, 252]


def smoothstep(
    edge0: float | np.ndarray,
    edge1: float | np.ndarray,
    value: np.ndarray,
) -> np.ndarray:
    t = np.clip((value - edge0) / (edge1 - edge0 + 1e-6), 0.0, 1.0)
    eased = t * t * (3.0 - 2.0 * t)
    return np.asarray(eased, dtype=np.float64)


def blur_mask(mask: np.ndarray, radius: float) -> np.ndarray:
    image = Image.fromarray(np.clip(mask * 255.0, 0, 255).astype(np.uint8))
    blurred = image.filter(ImageFilter.GaussianBlur(radius))
    return np.array(blurred).astype(np.float32) / 255.0


def key_black(rgba: np.ndarray) -> np.ndarray:
    """Drop the near-black plate while keeping flame, lightning, and faint sparks."""
    lum = rgba[:, :, :3].max(axis=2).astype(np.float32)
    src_a = rgba[:, :, 3].astype(np.float32)
    key = np.clip((lum - 14.0) / 28.0, 0.0, 1.0)
    out = rgba.copy()
    out[:, :, 3] = np.clip(src_a * key, 0, 255).astype(np.uint8)
    out[out[:, :, 3] == 0, :3] = 0
    return out


def apply_mask(keyed: np.ndarray, mask: np.ndarray) -> np.ndarray:
    out = keyed.copy()
    alpha = keyed[:, :, 3].astype(np.float32) * np.clip(mask, 0.0, 1.0)
    out[:, :, 3] = np.clip(alpha, 0, 255).astype(np.uint8)
    # Drop leftover RGB under transparent pixels so glow and rotation stay clean.
    out[out[:, :, 3] == 0, :3] = 0
    return out


def save_webp(arr: np.ndarray, path: Path) -> None:
    Image.fromarray(arr, "RGBA").save(path, "WEBP", quality=95, method=4)


def letter_masks(src: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    height, width = src.shape[:2]
    yy, xx = np.mgrid[0:height, 0:width]
    rgb = src[:, :, :3].astype(np.float32)
    red, blue = rgb[:, :, 0], rgb[:, :, 2]

    # Full H: both stems and the crossbar. The right stem ends near x=250.
    # The crossbar keeps a short flame lip and stops before the vortex rings.
    cross = (yy >= 304) & (yy <= 350)
    h_right = np.full((height, width), 252.0)
    h_right = np.where(cross, np.interp(yy[:, 0], H_TIP_Y, H_TIP_X)[:, None], h_right)
    h_mask = 1.0 - smoothstep(h_right - 6.0, h_right + 2.0, xx)
    h_mask *= smoothstep(22.0, 38.0, xx)
    h_mask *= smoothstep(46.0, 62.0, yy) * (1.0 - smoothstep(548.0, 570.0, yy))
    h_mask = np.where(xx > h_right + 2.0, 0.0, h_mask)
    h_mask = blur_mask(np.clip(h_mask, 0.0, 1.0), 0.6)
    h_mask = np.where(xx > 264.0, 0.0, h_mask)

    # Follow the dark gap so the N keeps both stems and the diagonal, and the
    # vortex crescent stays with the swirl.
    n_left = np.interp(yy[:, 0], N_GAP_Y, N_GAP_X)[:, None]
    n_mask = smoothstep(n_left - 4.0, n_left + 3.5, xx)
    n_mask *= smoothstep(78.0, 96.0, yy) * (1.0 - smoothstep(552.0, 572.0, yy))
    n_mask *= 1.0 - smoothstep(768.0, 800.0, xx)
    orange = (red > blue + 16.0) & (red > 60.0)
    n_mask = np.where(orange, 0.0, n_mask)
    n_mask = blur_mask(np.clip(n_mask, 0.0, 1.0), 0.75)

    # Rest is the vortex itself. Knock out the letter masks so the rings stay
    # continuous and the flung letters do not leave a rectangular bite.
    cx, cy = CORE
    rad = np.sqrt((xx - cx) ** 2 + ((yy - cy) * 1.02) ** 2)
    swirl = 1.0 - smoothstep(268.0, 332.0, rad)
    swirl *= smoothstep(246.0, 268.0, xx)
    right_cut = n_left - 6.0
    swirl *= 1.0 - smoothstep(right_cut - 14.0, right_cut + 2.0, xx)
    swirl *= 1.0 - np.clip(h_mask, 0.0, 1.0)
    swirl *= 1.0 - np.clip(n_mask, 0.0, 1.0)
    swirl = blur_mask(np.clip(swirl, 0.0, 1.0), 1.2)
    return h_mask, n_mask, swirl


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    src = np.array(Image.open(SRC).convert("RGBA"))
    keyed = key_black(src)
    save_webp(keyed, OUT / "logo-keyed.webp")

    h_mask, n_mask, swirl_mask = letter_masks(src)
    save_webp(apply_mask(keyed, h_mask), OUT / "henad-h.webp")
    save_webp(apply_mask(keyed, n_mask), OUT / "nous-n.webp")
    swirl = apply_mask(keyed, swirl_mask)
    save_webp(swirl, OUT / "swirl.webp")
    save_webp(swirl, OUT / "rest.webp")
    print("wrote", OUT)


if __name__ == "__main__":
    main()
