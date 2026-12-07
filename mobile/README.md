# Henad — native iOS & Android apps

Capacitor projects for Henad (`xyz.youneek.henad`). The apps load the
live web app and add native behaviour (background/lock-screen voice,
haptics, native share, offline screen, safe areas, keyboard handling);
see [`docs/mobile.md`](../docs/mobile.md) for the full build, signing
and upload steps for TestFlight and Play internal testing.

```bash
npm ci
npm run check     # structural validation, no SDK needed
npx cap sync
npx cap open ios      # Xcode (Mac)
npx cap open android  # Android Studio
npm run icons     # regenerate icon/splash from the fire HN mark
```

No secrets or signing material belong in this directory — keystores,
`key.properties`, provisioning profiles and Play service-account keys
are git-ignored and must stay on Andrew's machines.
