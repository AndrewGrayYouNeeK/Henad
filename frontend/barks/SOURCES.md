# Bark sounds (out-of-allowance voice)

These short clips play instead of speech when a signed-in account has used up its
Henad voice allowance (see `frontend/bark-voice.js`). They cost nothing: no voice
service call and no allowance use.

## Source recordings (both CC0 / public domain dedication)

- **"Dog barking mono"** by Brandon Morris (submitted by HaelDB), OpenGameArt.org,
  https://opengameart.org/content/dog-barking-mono — the page lists it under
  OGA-BY 3.0 **and** CC0; we use it under CC0. File: `dog_barking_mono.wav`.
- **"Dog sounds"** by pauliuw, OpenGameArt.org,
  https://opengameart.org/content/dog-sounds — CC0. Files used: `Dog 2.wav`,
  `Dog 1.wav`, `Dog Bark.wav`, `Dog Bark 1.wav`, `Dog Bark 2.wav`, `Dog Bark 3.wav`.

CC0 needs no attribution; the credit is kept here anyway.

## What was done to them

Each clip was cut out of the original recording, high-pass filtered, shifted in
pitch by resampling, faded in and out, loudness-normalised and encoded as
mono 22.05 kHz MP3 (32 kbps).

| Clip | Source file (offset) | Pitch change |
| --- | --- | --- |
| henad-1 | dog_barking_mono.wav (0.00 s) | x0.82 (deeper) |
| henad-2 | dog_barking_mono.wav (0.47 s) | x0.80 |
| henad-3 | dog_barking_mono.wav (1.62 s) | x0.76 |
| henad-4 | Dog 2.wav (0.38 s) | x0.72 |
| henad-5 | Dog 2.wav (8.80 s) | x0.70 |
| nous-1 | Dog Bark.wav (0.02 s) | x1.18 (lighter) |
| nous-2 | Dog Bark 2.wav (0.00 s) | x1.25 |
| nous-3 | Dog Bark 3.wav (0.02 s) | x1.22 |
| nous-4 | Dog Bark 1.wav (0.00 s) | x1.30 |
| nous-5 | Dog 1.wav (6.15 s) | x1.18 |

Henad gets the deeper, bigger-dog set; Nous gets the lighter, higher set.
