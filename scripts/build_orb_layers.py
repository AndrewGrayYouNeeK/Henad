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

# Dark valley between the vortex crescent and the N diagonal, sampled down the letter.
N_GAP_Y = [88, 108, 128, 155, 190, 230, 265, 295, 325, 355, 385, 415, 445, 475, 505, 530, 555]
N_GAP_X = [668, 630, 618, 616, 628, 624, 612, 598, 586, 578, 576, 582, 596, 616, 642, 672, 704]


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

    # H body ends before the vortex. The crossbar keeps its flame and fades
    # out in the dark gap, before the concentric rings begin.
    h_right = np.full((height, width), 232.0)
    cross = (yy >= 292) & (yy <= 352)
    h_right = np.where(cross, 266.0, h_right)
    h_mask = 1.0 - smoothstep(h_right - 12.0, h_right + 2.0, xx)
    h_mask *= smoothstep(36.0, 56.0, xx)
    h_mask *= smoothstep(48.0, 70.0, yy) * (1.0 - smoothstep(552.0, 576.0, yy))
    purple = (blue > red + 8.0) & (blue > 36.0)
    h_mask = np.where(purple & (xx > 236), 0.0, h_mask)
    ring_zone = (xx > 248) & ((yy < 300) | (yy > 346))
    h_mask = np.where(ring_zone, 0.0, h_mask)
    # The tip sits in a dark gap. Keep flame, drop the unlit rectangle.
    tip = cross & (xx > 246.0)
    flame = (red > blue + 16.0) & (red > 64.0)
    h_mask = np.where(tip & ~flame, h_mask * 0.08, h_mask)
    h_mask = blur_mask(np.clip(h_mask, 0.0, 1.0), 1.2)

    # Follow the dark gap so the N keeps its diagonal lightning and leaves
    # the vortex crescent behind.
    n_left = np.interp(yy[:, 0], N_GAP_Y, N_GAP_X)[:, None]
    n_mask = smoothstep(n_left - 8.0, n_left + 10.0, xx)
    n_mask *= smoothstep(78.0, 100.0, yy) * (1.0 - smoothstep(548.0, 576.0, yy))
    n_mask *= 1.0 - smoothstep(768.0, 802.0, xx)
    orange = (red > blue + 22.0) & (red > 70.0)
    n_mask = np.where(orange, n_mask * 0.02, n_mask)
    n_mask = blur_mask(np.clip(n_mask, 0.0, 1.0), 1.6)

    # Rest is the vortex itself. Fade the H crossbar and the N stem out along
    # the dark gaps so the rings stay continuous and no letter bite remains.
    cx, cy = CORE
    rad = np.sqrt((xx - cx) ** 2 + ((yy - cy) * 1.02) ** 2)
    swirl = 1.0 - smoothstep(268.0, 332.0, rad)
    swirl *= smoothstep(246.0, 268.0, xx)
    right_cut = n_left - 12.0
    right_cut = np.where(yy > 450, n_left - 26.0, right_cut)
    swirl *= 1.0 - smoothstep(right_cut - 16.0, right_cut + 4.0, xx)
    bar = smoothstep(302.0, 310.0, yy) * (1.0 - smoothstep(342.0, 352.0, yy))
    swirl *= 1.0 - bar * (1.0 - smoothstep(262.0, 278.0, xx))
    swirl = blur_mask(np.clip(swirl, 0.0, 1.0), 1.5)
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
