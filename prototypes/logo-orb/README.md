# Hinata News logo orb (prototype)

Self-contained WebGL preview of the Henad + Nous mark: a smoked-glass orb at rest, fire **H** and lightning **N** when speech is detected, and an orbital fling plus black-hole merge on a host handoff.

Open `index.html` in a browser. No build step and no network dependencies.

## What you should see

- **Rest:** near-black sphere, violet-to-ember heat behind smoked glass, slow breath tied to amplitude.
- **Speech:** H and N rise through the orb surface. Demo mode simulates this with no microphone.
- **Handoff:** letters fling out on polar orbits (each with its own offset), then reunite with logarithmic easing.
- **Favicon:** 16px and 32px canvases draw the orb only. Letters unlock on the expanded / hover (or tap) stage.

## Controls

Demo on/off, mic on/off, trigger handoff, load an audio file, and sliders for breathing rate, fling/reunion timing, easing strength, speech threshold, and glow.

`?capture=rest|letters|fling|merge` freezes a named pose for screenshots.

## Tweaking

Edit the `LOGO_ORB_CONFIG` block at the top of `index.html` for gradient colors, breathing rate, merge timing, and easing strength.

`prefers-reduced-motion` skips the orbit and breathing. If WebGL is missing, a CSS orb is shown instead.

This folder is a prototype only. It does not change the live site, Workers, or DNS.
