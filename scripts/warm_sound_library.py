"""One-time warm-up for the hosts' little human sounds.

Synthesizes every breath, filler, listener sound, laugh and skeptical
reaction for both host voices through the normal voice service, so each
clip lands in the shared cache and is replayed for free forever after.
Run once by the owner (unlimited voice); the total is a few hundred
characters, once. Never run it on a schedule.

Usage: .venv/bin/python scripts/warm_sound_library.py [--dry-run]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.voice.config import load_voice_config  # noqa: E402
from src.voice.sounds import SOUND_LIBRARY, one_time_char_cost, sound_text  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dry-run", action="store_true", help="List the clips without synthesizing."
    )
    args = parser.parse_args()
    cfg = load_voice_config(None)
    print(
        f"{len(SOUND_LIBRARY)} kinds, one-time cost about {one_time_char_cost(cfg.model_id)} characters for both voices."
    )
    for kind in SOUND_LIBRARY:
        for variant in range(len(SOUND_LIBRARY[kind]["texts"])):
            print(f"  {kind}[{variant}]: {sound_text(kind, variant, cfg.model_id)!r}")
    if args.dry_run:
        return 0
    # Synthesis goes through src.voice.service.speak as the owner; that
    # needs the app runtime (store, actor), so the warm-up is driven from
    # an owner session in the running app instead of a bare script import.
    print("Warm-up runs through an owner session in the app; see src/voice/sounds.py.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
