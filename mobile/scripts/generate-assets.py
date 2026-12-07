#!/usr/bin/env python3
"""Generate the Capacitor source assets (icon/splash) from the fire HN mark.

The approved mark is `frontend/brand/hn-monogram.png` (fire HN on black).
Do NOT substitute the coil/ring artwork — it is unapproved branding.

Outputs (then run `npx @capacitor/assets generate` in mobile/):
  mobile/assets/icon.png    1024x1024, mark centred on black
  mobile/assets/splash.png  2732x2732, smaller mark centred on black
  mobile/www/icon.png       512x512 copy used by the offline page

Requires Pillow (`pip install pillow`) — asset generation only, not runtime.
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "frontend" / "brand" / "hn-monogram.png"
BLACK = (0, 0, 0, 255)


def centred(size: int, mark_fraction: float) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), BLACK)
    mark = Image.open(SOURCE).convert("RGBA")
    target = int(size * mark_fraction)
    scale = min(target / mark.width, target / mark.height)
    mark = mark.resize(
        (max(1, round(mark.width * scale)), max(1, round(mark.height * scale))),
        Image.LANCZOS,
    )
    canvas.alpha_composite(
        mark, ((size - mark.width) // 2, (size - mark.height) // 2)
    )
    return canvas.convert("RGB")


def main() -> None:
    assets = ROOT / "mobile" / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    # Icon: Android adaptive icons crop the edges, so keep the mark at ~72%.
    centred(1024, 0.72).save(assets / "icon.png")
    centred(2732, 0.38).save(assets / "splash.png")
    centred(512, 0.72).save(ROOT / "mobile" / "www" / "icon.png")
    print(f"wrote {assets / 'icon.png'}, {assets / 'splash.png'}, mobile/www/icon.png")


if __name__ == "__main__":
    main()
