import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Henad native shell.
 *
 * The app loads the live web app (same-origin, so the HttpOnly
 * `SameSite=strict` session cookie and all API calls keep working exactly
 * as in a browser) and layers native behaviour on top via
 * `frontend/native-bridge.js`, which the web app only activates when it
 * detects the Capacitor bridge (`window.Capacitor.isNativePlatform()`).
 *
 * No secrets live here. Production/staging switching is one line:
 * point `server.url` at another Henad host and re-run `npx cap sync`.
 */
const config: CapacitorConfig = {
  appId: "xyz.youneek.henad",
  appName: "Henad",
  webDir: "www",

  server: {
    url: "https://henad.youneek.dev/app",
    androidScheme: "https",
    // First-party hosts the WebView may navigate to in-app. Stripe checkout
    // is deliberately NOT listed and never runs in the app (see
    // docs/mobile.md: there is no in-app purchase). In a US App Store
    // storefront only, a visible "Subscribe on the web" button opens the
    // website in the system browser via the native HenadStore plugin.
    // Anything else opens in the system browser.
    allowNavigation: ["henad.youneek.dev", "henad.youneek.xyz"],
    cleartext: false,
    // Local page shown if the live site cannot be reached on cold start.
    errorPath: "index.html",
  },

  ios: {
    contentInset: "never",
    scrollEnabled: true,
    // Voice clips are already cached data URLs / blobs in the web app; no
    // special media entitlement is needed beyond the audio session set in
    // AppDelegate.swift (playback category: keeps playing on the lock
    // screen and does not force-mute with the silent switch).
    limitsNavigationsToAppBoundDomains: false,
  },

  android: {
    // Lets the WebView keep rendering (and playing voice) when backgrounded
    // instead of being throttled immediately.
    backgroundColor: "#000000",
    allowMixedContent: false,
    webContentsDebuggingEnabled: false,
  },

  plugins: {
    SplashScreen: {
      launchShowDuration: 700,
      launchAutoHide: true,
      launchFadeOutDuration: 200,
      backgroundColor: "#000000",
      androidSplashResourceName: "splash",
      androidScaleType: "CENTER_CROP",
      showSpinner: false,
      splashFullScreen: true,
      splashImmersive: true,
    },
    Keyboard: {
      // The web app resizes with the visual viewport; "body" keeps the
      // composer above the keyboard on iOS, and the bridge mirrors the
      // keyboard height into a CSS variable as a fallback.
      resize: "body",
      style: "DARK",
      resizeOnFullScreen: true,
    },
    StatusBar: {
      style: "DARK",
      backgroundColor: "#000000",
      overlaysWebView: false,
    },
  },
};

export default config;
