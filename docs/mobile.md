# Henad on iOS and Android

Henad ships as native iOS and Android apps in `mobile/`, built with
[Capacitor](https://capacitorjs.com): the apps load the live web app from
`https://henad.youneek.dev/app` and add native behaviour on top. iOS
builds and TestFlight uploads now happen in GitHub Actions (see
**Build it — iOS** below) — no Mac or Xcode is needed locally. Android is
still built and uploaded by Andrew himself. Nothing here deploys the web
app, and no signing secrets are in this repo: the iOS signing material
lives only in the Henad repo's GitHub Actions secrets.

- **App name:** Henad
- **Bundle ID / applicationId:** `xyz.youneek.henad`
- **Apple Team ID:** `4NJ8T765L2` (already set in the Xcode project)
- **Icon & splash:** the fire HN mark (`frontend/brand/hn-monogram.png`),
  regenerated with `npm run icons` in `mobile/`. Do not use the coil/ring
  artwork — it is unapproved.

## Why this is not a "bare web view" (App Store guideline 4.2)

The shell adds real native behaviour, all in `frontend/native-bridge.js`
(active only inside the apps) plus the native projects:

| Native feature | Where |
| --- | --- |
| Voice and Talk share a `.playAndRecord` audio session so the microphone and host voices can run together; background audio stays enabled | `mobile/ios/App/App/AppDelegate.swift`, `UIBackgroundModes: audio` |
| Lock-screen / headphone media metadata & play state while a host talks | Media Session hooks in `native-bridge.js` |
| Haptics on Send, Talk and mode chips | Haptics plugin |
| Native share sheet for a reply/debate (system share, not a web link) | Share plugin — a **Share** button appears on replies in-app |
| Offline handling: native offline banner in-app, plus a local "No connection → Try again" page if the site can't be reached at launch | Network plugin, `mobile/www/index.html`, `server.errorPath` |
| Safe areas (notch/home indicator) and software-keyboard handling that keeps the composer visible | `frontend/native.css`, Keyboard plugin |
| Android hardware back button, dark status bar, splash screen | App / StatusBar / SplashScreen plugins |
| Talk-mode microphone with proper permission prompts/usage strings | `NSMicrophoneUsageDescription`, Android `RECORD_AUDIO` |

Sign-in works unchanged: auth is a first-party HttpOnly cookie on the same
host the WebView loads, so sessions, passkeys prompts and MFA behave as on
the web. Voice playback is user-gesture-unlocked in the web app already,
which satisfies WKWebView/Android WebView autoplay rules. One caveat:
passkeys (WebAuthn) inside iOS WKWebView require an associated-domain
entitlement for `henad.youneek.dev`; until that is added, use email +
password or the authenticator/recovery-code second factor in the app
(owner accounts: the authenticator app path works today).

## Henad Plus in the apps (payments)

### US-only "Subscribe on the web" link (iPhone)

The iPhone app has no in-app purchase, so the website is the only place to
subscribe. Apple allows an external purchase link in the **US App Store
only**, so:

- The native plugin `HenadStore` (`mobile/ios/App/App/HenadStorePlugin.swift`,
  registered in `MainViewController.swift`) reads the App Store storefront
  (StoreKit `Storefront.current`, falling back to
  `SKPaymentQueue.default().storefront`). Its country code is ISO alpha-3.
- The link is offered **only when the storefront is exactly `USA`**.
  Unknown, empty, non-US, a lookup error, a build without the plugin,
  Android and a plain browser all keep it hidden (the Get Premium entry and
  plans sheet stay hidden by `frontend/native.css` unless
  `native-web-checkout` is set on `<html>` by `frontend/native-bridge.js`).
- In the US, the plans sheet and the voice panel show a visible
  **Subscribe on the web** button. Tapping it opens
  `https://henad.youneek.xyz/app?subscribe=1` in the **system browser**
  (the URL is fixed in Swift; the web layer cannot choose it, and the
  native side re-checks the storefront before opening). There the person
  signs in and pays with Stripe on the website; the plans sheet opens
  automatically. The app never starts a purchase or opens checkout by
  itself, and never falls back to an in-app navigation.
- Contract tests: `tests/test_mobile_web_checkout.py` (runs the real bridge
  code in Node against a fake storefront) and `npm run check` in `mobile/`.
- The Swift part only takes effect in a new iOS build. Existing
  TestFlight/App Store builds do not have the plugin, so they keep the link
  hidden. Uploads to TestFlight are manual (**Run workflow**).

### Everywhere else

Web checkout is **hidden and disabled inside the apps**
(`isNativeApp()` in `frontend/app.js`) except for that US link: no Stripe
links, no "manage subscription" redirect, and the pricing sections are not
shown in-app.
Existing Plus subscribers who subscribed on the web keep their voice
allowance in the app automatically (it is tied to the account, not the
device). Text stays free.

**Recommended next step (not built yet):** sell Plus in-app with real
in-app purchase, either

1. **RevenueCat** (fastest path: one SDK wraps StoreKit + Play Billing,
   webhooks can grant the same Plus entitlement the Stripe webhook grants
   today), or
2. **StoreKit 2 + Play Billing directly**, with a server endpoint that
   verifies receipts and sets the same subscription row Stripe syncs.

Either way the backend should end at "this account is Plus" exactly like
the current Stripe sync, then remove the `isNativeApp()` gates.

## Build it — iOS (GitHub Actions → TestFlight, no Xcode needed)

iOS uploads happen from GitHub Actions: the **iOS TestFlight** workflow
(`.github/workflows/ios-testflight.yml`, fastlane in
`mobile/fastlane/Fastfile`) runs on a `macos-26` runner with Xcode 26,
regenerates the CocoaPods workspace (`npm ci && npx cap sync ios` in
`mobile/`), imports the Apple Distribution `.p12` into a temporary
keychain, fetches/creates the App Store provisioning profile via the
App Store Connect API key, builds the workspace
`mobile/ios/App/App.xcworkspace` (scheme **App**) with manual signing,
bumps the build number to the latest TestFlight build + 1, and uploads
with fastlane. No web build is needed — the app loads
`https://henad.youneek.dev/app`. Automatic/cloud signing without the
`.p12` has failed for this team before, so the workflow deliberately
uses the `.p12` path. The required signing material is already stored
as Henad repo secrets (Settings → Secrets and variables → Actions);
never print or commit their values.

To ship a build:

1. Go to the Henad repo on GitHub → **Actions** → **iOS TestFlight** →
   **Run workflow** (on `main`). The signed build-and-upload runs only
   from this manual dispatch, so merging a change under `mobile/**` never
   uploads a build by itself. Pull requests and pushes to `main` only run
   an unsigned compile (`CODE_SIGNING_ALLOWED=NO`), so CI stays green
   without secrets.
2. Wait for the run to go green. The build number is bumped
   automatically (marketing version stays `1.0` unless changed in the
   Xcode project); you do not need to edit it by hand.
3. In [App Store Connect](https://appstoreconnect.apple.com) → *My Apps*
   → **Henad** (bundle ID `xyz.youneek.henad`, Apple ID `6844304869`)
   → **TestFlight**: wait for the uploaded build to finish processing.
   No export-compliance prompt is expected — the project already
   declares `ITSAppUsesNonExemptEncryption=false`.

### Adding TestFlight testers

- **Internal testers** (fastest; no Apple review): in App Store Connect
  → **Henad** → **TestFlight** → *Internal Testing* → create/select a
  group → **＋** to add testers. Internal testers must be people on the
  App Store Connect team (add them first under **Users and Access** if
  needed). They get an email invite and install the build with the
  TestFlight app; new builds appear automatically once processed
  (uploads are distributed to internal testers only —
  `distribute_external: false`).
- **External testers**: under **TestFlight** → *External Testing*,
  create a group, add testers by email (or enable a public link), and
  attach the build. The first external build for a version needs a
  short beta App Review before invites go out.

Building on a Mac with Xcode (team `4NJ8T765L2`, `npm ci && npx cap sync
ios`, then open `ios/App/App.xcworkspace`) still works for local
debugging, but it is no longer how releases are uploaded.

First submission for review (later, when ready) additionally needs the
store listing below and App Privacy answers (account email, user content
sent to the service; no tracking, no third-party advertising).

## Build it — Android (Mac, Windows or Linux)

Prerequisites: Android Studio (it bundles the JDK and SDK), Node 20+.

```bash
cd Henad/mobile
npm ci
npx cap sync android
npx cap open android    # opens Android Studio
```

Create the upload keystore **once** (keep it outside the repo, back it
up — losing it means contacting Google to reset it):

```bash
keytool -genkeypair -v -keystore ~/henad-upload.jks \
  -alias henad-upload -keyalg RSA -keysize 2048 -validity 9125
```

Then either sign in Android Studio (**Build → Generate Signed App
Bundle**, choose the keystore above, release variant), or from the
command line with `android/key.properties` (git-ignored; never commit it):

```properties
storeFile=/Users/you/henad-upload.jks
storePassword=…
keyAlias=henad-upload
keyPassword=…
```

```bash
cd android && ./gradlew bundleRelease
# output: app/build/outputs/bundle/release/app-release.aab
```

Upload: [Play Console](https://play.google.com/console) → create app
**Henad** (package `xyz.youneek.henad` is fixed by the project) →
**Testing → Internal testing → Create release** → upload the `.aab`,
add tester email lists, and roll out. Testers install from the opt-in
link Play Console gives you. (The project already targets API 35;
`versionCode` in `android/app/build.gradle` must increase per upload.)

Quick local smoke test without signing:
`cd android && ./gradlew assembleDebug` (also run in CI), or
`npx cap run android` with a device/emulator attached.

## Store-listing assets checklist

Both stores, prepared from the fire HN mark (black background):

- [ ] App icon: iOS 1024×1024 and Android adaptive icon — **done**, in
      the projects (regenerate: `npm run icons` in `mobile/`)
- [ ] Splash screen — **done**, generated into both projects
- [ ] iOS screenshots: 6.9″ iPhone (1320×2868) — chat, a Debate/Synthesis
      result, Talk mode; optional 13″ iPad set
- [ ] Android: phone screenshots (min 2, 1080×1920+), 7″/10″ tablet if
      targeting tablets, feature graphic 1024×500
- [ ] Name "Henad", subtitle/short description: "Two minds. Three ways
      to think. One deeper understanding."
- [ ] Full description, keywords (iOS), category, support URL
      (`https://henad.youneek.dev`), privacy policy URL (needed by both
      stores — the site needs a `/privacy` page before submission)
- [ ] App Privacy (Apple) / Data safety (Google) answers: email for the
      account, user messages/files sent to the service, voice audio when
      Talk/read-aloud is used; nothing sold, no ad tracking
- [ ] Age/content rating questionnaire, export-compliance (already
      declared in the iOS project), demo account for reviewers
      (a free test account so review can sign in and try chat + voice)

## Limitations to know about

- The apps need a connection: chat and voice are served live. Offline
  you get the native no-connection screen, not a cached chat.
- Henad Plus cannot be bought in-app yet (see above); web subscribers
  are unaffected.
- Passkeys in the iOS app need an associated-domain entitlement +
  `apple-app-site-association` on the site; password and authenticator
  sign-in work now.
- Android voice-in-background depends on the phone maker: some OEM
  battery savers can still pause the WebView when the screen is off;
  exempting Henad from battery optimisation fixes it per-device.
- Deep links (`henad.youneek.dev` links opening the app) are not wired
  yet — they need `assetlinks.json` / `apple-app-site-association`
  hosted on the site plus matching entitlements.

## CI

`.github/workflows/mobile.yml` runs on changes under `mobile/` and the
native bridge files: it validates the config/bundle IDs/permissions
(`npm run check`), syncs Capacitor, and builds a debug APK
(`assembleDebug`).

`.github/workflows/ios-testflight.yml` (**iOS TestFlight**) is the iOS
pipeline described above: on pull requests it does an unsigned iOS
compile of the CocoaPods workspace only (so do pushes to `main` touching
`mobile/**`), and only on a manual `workflow_dispatch` does it also run
the signed fastlane build and upload to TestFlight.
