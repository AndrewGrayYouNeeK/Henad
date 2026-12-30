"""Write the layered bong-hit WAV used by the hidden host Easter egg.

The clip is synthesized from oscillators and noise only: a water gurgle,
an inhale, then an exhale with a light cough. No third-party samples.
"""

from __future__ import annotations

import math
import random
import struct
import wave
from pathlib import Path

SAMPLE_RATE = 22050
DURATION_S = 2.6
OUT = Path(__file__).resolve().parents[1] / "frontend" / "bong-hit.wav"


def _clamp(value: float) -> float:
    return max(-1.0, min(1.0, value))


def synthesize(seed: int = 7) -> list[float]:
    rng = random.Random(seed)
    n = int(SAMPLE_RATE * DURATION_S)
    samples = [0.0] * n

    # Bubble / gurgle: short resonant blips under a noisy water bed.
    for i in range(n):
        t = i / SAMPLE_RATE
        if t > 1.15:
            break
        env = math.sin(min(1.0, t / 0.08) * math.pi / 2) * max(0.0, 1.0 - t / 1.15)
        gurgle = 0.18 * math.sin(
            2 * math.pi * (92 + 18 * math.sin(2 * math.pi * 7.5 * t)) * t
        )
        bubble = 0.0
        if rng.random() < 0.012:
            bubble = rng.uniform(-0.35, 0.35)
        water = rng.uniform(-0.08, 0.08)
        samples[i] += env * (gurgle + bubble + water)

    # Inhale: rising filtered noise.
    inhale_start = int(0.55 * SAMPLE_RATE)
    inhale_end = int(1.45 * SAMPLE_RATE)
    prev = 0.0
    for i in range(inhale_start, min(inhale_end, n)):
        t = (i - inhale_start) / SAMPLE_RATE
        span = (inhale_end - inhale_start) / SAMPLE_RATE
        env = (t / span) ** 1.4
        noise = rng.uniform(-1.0, 1.0)
        prev = 0.72 * prev + 0.28 * noise
        samples[i] += 0.22 * env * prev

    # Exhale and a short cough.
    exhale_start = int(1.40 * SAMPLE_RATE)
    prev = 0.0
    for i in range(exhale_start, n):
        t = (i - exhale_start) / SAMPLE_RATE
        env = math.exp(-1.6 * t)
        noise = rng.uniform(-1.0, 1.0)
        prev = 0.55 * prev + 0.45 * noise
        cough = 0.0
        if 0.18 < t < 0.28 or 0.34 < t < 0.42:
            cough = (
                0.45 * math.sin(2 * math.pi * 180 * t) * math.exp(-18 * abs(t - 0.23))
            )
        samples[i] += env * (0.28 * prev + cough)

    peak = max(abs(v) for v in samples) or 1.0
    return [_clamp(v / peak * 0.86) for v in samples]


def write_wav(path: Path, samples: list[float]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(SAMPLE_RATE)
        frames = b"".join(struct.pack("<h", int(sample * 32767)) for sample in samples)
        handle.writeframes(frames)


def main() -> None:
    write_wav(OUT, synthesize())
    print(OUT)


if __name__ == "__main__":
    main()
