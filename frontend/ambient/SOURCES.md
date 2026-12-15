# Ambient room sounds (between the hosts' turns)

These short clips play, rarely and very quietly, in the pause between one host finishing and
the next host starting (see `frontend/ambient-sounds.js`). They are bundled files, so playing them calls no voice
service and uses no voice allowance. Every source recording is CC0 (public domain dedication),
downloaded from OpenGameArt.org. CC0 needs no attribution; the credit is kept here anyway.

## Source packs (all CC0)

- **"50 RPG sound effects"** by Kenney (https://kenney.nl), OpenGameArt.org,
  https://opengameart.org/content/50-rpg-sound-effects — CC0. File used: `RPGsounds_Kenney.zip`.
- **"Interface Sounds"** by Kenney, OpenGameArt.org,
  https://opengameart.org/content/interface-sounds — CC0. File used: `kenney_interfaceSounds.zip`.
- **"Scorchers Foley Sounds"** by scorcher24, OpenGameArt.org,
  https://opengameart.org/content/scorchers-foley-sounds — CC0. Files used: `paper_rustling.wav`, `stiring_cup_short.wav`.
- **"Keyboard Soundpack #1 [Typing and Single Keystrokes]"** by unicaegames, OpenGameArt.org,
  https://opengameart.org/content/keyboard-soundpack-1-typing-and-single-keystrokes — CC0.
  File used: `unicae_games_keyboard_soundpack_1_0.zip`.

## The clips

| Clip | What it is | Source file (in the pack) | Length | Pack / license |
| --- | --- | --- | --- | --- |
| door-soft.mp3 | a door closing softly | `doorClose_2.ogg` | 0.54 s | 50 RPG sound effects, CC0 |
| door-latch.mp3 | a door closing with a light latch | `doorClose_4.ogg` | 0.54 s | 50 RPG sound effects, CC0 |
| page-turn.mp3 | a page turning | `bookFlip1.ogg` | 0.47 s | 50 RPG sound effects, CC0 |
| page-flick.mp3 | a quick page flick | `bookFlip2.ogg` | 0.43 s | 50 RPG sound effects, CC0 |
| chair-creak.mp3 | a creak of wood or a chair | `creak1.ogg` | 0.58 s | 50 RPG sound effects, CC0 |
| chair-shift.mp3 | a shorter creak | `creak3.ogg` | 0.32 s | 50 RPG sound effects, CC0 |
| paper-shuffle.mp3 | paper rustling | `paper_rustling.wav` (1.1 s to 2.1 s) | 1.04 s | Scorchers Foley Sounds, CC0 |
| cup-clink.mp3 | a spoon clinking in a cup | `stiring_cup_short.wav` (2.55 s to 3.15 s) | 0.65 s | Scorchers Foley Sounds, CC0 |
| book-set-down.mp3 | a book set down on a desk | `bookPlace2.ogg` | 0.25 s | 50 RPG sound effects, CC0 |
| pen-taps.mp3 | three light taps, like a pen on a desk (built from one short click, see below) | `click_001.ogg` | 0.43 s | Interface Sounds, CC0 |
| key-tap.mp3 | a single keyboard key press | `Single Keys/keypress-002.wav` | 0.25 s | Keyboard Soundpack #1, CC0 |

No recorded cough or throat clear is included (the only CC0 cough found was a five-second old-man
cough, too long and too specific). No sound was made with a paid sound service.

## What was done to them

Each clip was cut to its sound, trimmed of silence, given a short fade in and a fade out,
high-pass filtered at 70 Hz, levelled so the loud part sits at about -20 dBFS (the level of
the voices, with peaks held at -1 dBFS), and encoded as mono 32 kHz MP3 (48 kbps). In the page
the clips are then played 23 dB lower than that (`volumeDb: -23`), so they sit about 23 dB under the voices.
`pen-taps` is three copies of the one click placed 0, 170 and 330 ms apart at slightly different
levels. The names above say what each file is meant to be; they have not been checked by ear.
