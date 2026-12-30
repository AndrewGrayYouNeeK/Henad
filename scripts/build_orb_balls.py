"""Cut lettered fire and lightning balls, plus the black-hole stage, from Andrew's art.

Sources in frontend/brand/source/:
  henad-fire-H-orb.jpg       swirling fire ring with a flaming serif H
  nous-lightning-N-orb.jpg   violet/cyan lightning ring with a lightning N
  merge-black-hole.jpg       fire ball, black hole, lightning ball, spiral arms

Outputs in frontend/brand/orbs/:
  henad-ball.webp    full fire H ball, black keyed out
  henad-ring.webp    fire ring with the H punched out, so the ring can spin
  henad-letter.webp  upright flaming H
  nous-ball.webp     full lightning N ball, black keyed out
  nous-ring.webp     lightning ring with the N punched out
  nous-letter.webp   upright lightning N
  stage-arms.webp    black hole and spiral arms, side balls removed
  blackhole.webp     center vortex for the swirl
  rest.webp          still of the composed rest stage
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "frontend" / "brand" / "source"
OUT = ROOT / "frontend" / "brand" / "orbs"


def smoothstep(edge0: float, edge1: float, value: np.ndarray) -> np.ndarray:
    t = np.clip((value - edge0) / (edge1 - edge0 + 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def blur_mask(mask: np.ndarray, radius: float) -> np.ndarray:
    image = Image.fromarray(np.clip(mask * 255.0, 0, 255).astype(np.uint8))
    blurred = image.filter(ImageFilter.GaussianBlur(radius))
    return np.array(blurred).astype(np.float32) / 255.0


def key_black(rgb: np.ndarray, floor: float = 10.0, span: float = 26.0) -> np.ndarray:
    """Turn a black plate into transparency while keeping flame, lightning, and sparks."""
    lum = rgb.max(axis=2).astype(np.float32)
    alpha = np.clip((lum - floor) / span, 0.0, 1.0)
    out = np.zeros((rgb.shape[0], rgb.shape[1], 4), dtype=np.uint8)
    out[:, :, :3] = rgb
    out[:, :, 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    out[out[:, :, 3] == 0, :3] = 0
    return out


def apply_mask(rgba: np.ndarray, mask: np.ndarray) -> np.ndarray:
    out = rgba.copy()
    alpha = rgba[:, :, 3].astype(np.float32) * np.clip(mask, 0.0, 1.0)
    out[:, :, 3] = np.clip(alpha, 0, 255).astype(np.uint8)
    out[out[:, :, 3] == 0, :3] = 0
    return out


def save_webp(arr: np.ndarray, path: Path) -> None:
    Image.fromarray(arr, "RGBA").save(path, "WEBP", quality=92, method=4)


def ball_geometry(rgba: np.ndarray) -> tuple[float, float, float]:
    alpha = rgba[:, :, 3].astype(np.float32)
    bright = alpha > 48
    height, width = alpha.shape
    yy, xx = np.mgrid[0:height, 0:width]
    if not bright.any():
        return width / 2.0, height / 2.0, min(width, height) * 0.36
    cx = float(xx[bright].mean())
    cy = float(yy[bright].mean())
    rad = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
    # The ring sits near the outer bright shell. Use a high percentile so
    # stray bolts and embers do not inflate the letter punch.
    ring = float(np.percentile(rad[bright], 78))
    return cx, cy, ring


def split_ball(rgba: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    height, width = rgba.shape[:2]
    yy, xx = np.mgrid[0:height, 0:width]
    cx, cy, ring = ball_geometry(rgba)
    rad = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
    # Letter lives inside the ring. Keep a soft rim so the upright glyph
    # covers the punched hole while the ring spins behind it.
    inner = ring * 0.62
    letter = 1.0 - smoothstep(inner - 10.0, inner + 18.0, rad)
    letter = blur_mask(letter, 1.4)
    ring_mask = 1.0 - letter * 0.96
    return apply_mask(rgba, ring_mask), apply_mask(rgba, letter)


def punch_disk(
    mask: np.ndarray, cx: float, cy: float, radius: float, feather: float
) -> np.ndarray:
    height, width = mask.shape
    yy, xx = np.mgrid[0:height, 0:width]
    rad = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
    return mask * smoothstep(radius - feather, radius + feather, rad)


# Merge-art anchors, in the 1280x720 source. The renderer places the
# lettered balls on these same points so they cover the punched sockets.
LEFT_BALL = (326.0, 365.0)
RIGHT_BALL = (972.0, 366.0)
HOLE = (649.0, 359.0)
BALL_DRAW = 490


def build_stage(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    keyed = key_black(rgb, floor=8.0, span=22.0)
    height, width = keyed.shape[:2]
    # Side balls in the merge art sit left and right of the vortex.
    # Punch the bodies, then clear the outer plume and bolts so a flung
    # lettered ball does not uncover the original orb.
    arms = keyed[:, :, 3].astype(np.float32) / 255.0
    arms = punch_disk(arms, LEFT_BALL[0], LEFT_BALL[1], 230.0, 42.0)
    arms = punch_disk(arms, RIGHT_BALL[0], RIGHT_BALL[1], 245.0, 42.0)
    yy, xx = np.mgrid[0:height, 0:width]
    hole_r = np.sqrt((xx - HOLE[0]) ** 2 + (yy - HOLE[1]) ** 2)
    outer = smoothstep(250.0, 310.0, hole_r)
    left_clear = outer * (
        1.0 - smoothstep(LEFT_BALL[0] + 40.0, LEFT_BALL[0] + 120.0, xx)
    )
    right_clear = outer * smoothstep(RIGHT_BALL[0] - 120.0, RIGHT_BALL[0] - 40.0, xx)
    arms = arms * (1.0 - left_clear) * (1.0 - right_clear)
    stage = apply_mask(keyed, arms)

    cx, cy, half = HOLE[0], HOLE[1], 210.0
    x0 = int(cx - half)
    y0 = int(cy - half)
    x1 = int(cx + half)
    y1 = int(cy + half)
    hole = keyed[y0:y1, x0:x1].copy()
    hh, hw = hole.shape[:2]
    yy, xx = np.mgrid[0:hh, 0:hw]
    rad = np.sqrt((xx - hw / 2.0) ** 2 + (yy - hh / 2.0) ** 2)
    fade = 1.0 - smoothstep(half * 0.72, half * 0.98, rad)
    hole = apply_mask(hole, fade)
    return stage, hole


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    henad = key_black(np.array(Image.open(SRC / "henad-fire-H-orb.jpg").convert("RGB")))
    nous = key_black(
        np.array(Image.open(SRC / "nous-lightning-N-orb.jpg").convert("RGB"))
    )
    henad_ring, henad_letter = split_ball(henad)
    nous_ring, nous_letter = split_ball(nous)
    stage, hole = build_stage(
        np.array(Image.open(SRC / "merge-black-hole.jpg").convert("RGB"))
    )

    save_webp(henad, OUT / "henad-ball.webp")
    save_webp(henad_ring, OUT / "henad-ring.webp")
    save_webp(henad_letter, OUT / "henad-letter.webp")
    save_webp(nous, OUT / "nous-ball.webp")
    save_webp(nous_ring, OUT / "nous-ring.webp")
    save_webp(nous_letter, OUT / "nous-letter.webp")
    save_webp(stage, OUT / "stage-arms.webp")
    save_webp(hole, OUT / "blackhole.webp")

    # Still used when motion is reduced: arms plus both balls, no spin.
    canvas = Image.new("RGBA", (1280, 720), (0, 0, 0, 255))
    canvas.alpha_composite(Image.fromarray(stage, "RGBA"))
    left = Image.fromarray(henad, "RGBA").resize(
        (BALL_DRAW, BALL_DRAW), Image.Resampling.LANCZOS
    )
    right = Image.fromarray(nous, "RGBA").resize(
        (BALL_DRAW + 10, BALL_DRAW + 10), Image.Resampling.LANCZOS
    )
    canvas.alpha_composite(
        left, (int(LEFT_BALL[0] - BALL_DRAW / 2), int(LEFT_BALL[1] - BALL_DRAW / 2))
    )
    canvas.alpha_composite(
        right,
        (
            int(RIGHT_BALL[0] - (BALL_DRAW + 10) / 2),
            int(RIGHT_BALL[1] - (BALL_DRAW + 10) / 2),
        ),
    )
    canvas.save(OUT / "rest.webp", "WEBP", quality=90, method=4)
    print("wrote", OUT)
    print("henad", ball_geometry(henad), "nous", ball_geometry(nous))


if __name__ == "__main__":
    main()
