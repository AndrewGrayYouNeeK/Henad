#!/usr/bin/env node
/**
 * Lightweight structural checks for the mobile projects (no SDK required).
 * Run by CI and locally via `npm run check` in mobile/. Exits non-zero and
 * prints every problem it finds.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..");
const APP_ID = "xyz.youneek.henad";
const problems = [];
const check = (ok, message) => {
  if (!ok) problems.push(message);
};
const read = (rel) => {
  const path = join(root, rel);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

// Capacitor config
const config = read("capacitor.config.ts");
check(config.includes(`appId: "${APP_ID}"`), "capacitor.config.ts: appId must be " + APP_ID);
check(config.includes('appName: "Henad"'), "capacitor.config.ts: appName must be Henad");
check(
  config.includes("https://henad.youneek.dev"),
  "capacitor.config.ts: server.url must point at the live Henad host",
);
check(!/(api[_-]?key|secret|password|token)\s*[:=]\s*['"][^'"]{8,}['"]/i.test(config), "capacitor.config.ts: possible secret");

// Package
const pkg = JSON.parse(read("package.json") || "{}");
for (const dep of ["@capacitor/core", "@capacitor/ios", "@capacitor/android", "@capacitor/haptics", "@capacitor/keyboard", "@capacitor/network", "@capacitor/share", "@capacitor/splash-screen"]) {
  check(Boolean(pkg.dependencies?.[dep]), `package.json: missing dependency ${dep}`);
}

// iOS project
const pbxproj = read("ios/App/App.xcodeproj/project.pbxproj");
check(pbxproj.includes(`PRODUCT_BUNDLE_IDENTIFIER = ${APP_ID};`), "iOS: bundle id must be " + APP_ID);
check(pbxproj.includes("DEVELOPMENT_TEAM = 4NJ8T765L2;"), "iOS: DEVELOPMENT_TEAM must be Andrew's team 4NJ8T765L2");
check(!pbxproj.includes("IPHONEOS_DEPLOYMENT_TARGET = 14.0;"), "iOS: IPHONEOS_DEPLOYMENT_TARGET must be at least 15.0");
check(pbxproj.includes("IPHONEOS_DEPLOYMENT_TARGET = 15.0;"), "iOS: IPHONEOS_DEPLOYMENT_TARGET must be 15.0");
const podfile = read("ios/App/Podfile");
check(podfile.includes("platform :ios, '15.0'"), "iOS Podfile: platform must be iOS 15.0");
check(podfile.includes("IPHONEOS_DEPLOYMENT_TARGET") && podfile.includes("'15.0'"), "iOS Podfile: post-install must raise CocoaPods targets to 15.0");
const infoPlist = read("ios/App/App/Info.plist");
for (const key of ["UIBackgroundModes", "NSMicrophoneUsageDescription", "NSPhotoLibraryUsageDescription", "UIApplicationSceneManifest"]) {
  check(infoPlist.includes(key), `iOS Info.plist: missing ${key}`);
}
check(infoPlist.includes("$(PRODUCT_MODULE_NAME).SceneDelegate"), "iOS Info.plist: scene manifest must name SceneDelegate");
check(!infoPlist.includes("UISceneStoryboardFile"), "iOS Info.plist: omit UISceneStoryboardFile when SceneDelegate creates the window");
check(infoPlist.includes("Henad"), "iOS Info.plist: missing Henad display name");
const appDelegate = read("ios/App/App/AppDelegate.swift");
check(appDelegate.includes("AVAudioSession") && appDelegate.includes(".playAndRecord"), "iOS: AppDelegate must set the .playAndRecord audio session (Talk mic + voice)");
check(read("ios/App/App/MainViewController.swift").includes("mediaTypesRequiringUserActionForPlayback"), "iOS: WebView must allow audio without a tap");
check(appDelegate.includes("configurationForConnecting"), "iOS: AppDelegate must vend the UIScene configuration");
const sceneDelegate = read("ios/App/App/SceneDelegate.swift");
check(sceneDelegate.includes("MainViewController()"), "iOS: SceneDelegate must instantiate MainViewController");
check(sceneDelegate.includes("configureAudioSession"), "iOS: SceneDelegate must re-assert the audio session");
check(existsSync(join(root, "ios/App/App/Assets.xcassets/AppIcon.appiconset/Contents.json")), "iOS: AppIcon asset catalog missing");

// US-only "Subscribe on the web" link: native storefront plugin is present,
// registered on the bridge controller, and in the Xcode project.
const storePlugin = read("ios/App/App/HenadStorePlugin.swift");
check(storePlugin.includes('== "USA"'), 'iOS: HenadStorePlugin must gate web checkout on the "USA" storefront');
check(storePlugin.includes("henad.youneek.xyz"), "iOS: HenadStorePlugin must open the henad.youneek.xyz website");
check(read("ios/App/App/MainViewController.swift").includes("registerPluginInstance(HenadStorePlugin())"), "iOS: MainViewController must register HenadStorePlugin");
check(read("ios/App/App/Base.lproj/Main.storyboard").includes('customClass="MainViewController"'), "iOS: Main.storyboard must use MainViewController");
check(pbxproj.includes("HenadStorePlugin.swift in Sources") && pbxproj.includes("MainViewController.swift in Sources") && pbxproj.includes("SceneDelegate.swift in Sources"), "iOS: new Swift files must be in the Xcode project");

// Android project
const gradle = read("android/app/build.gradle");
check(gradle.includes(`applicationId "${APP_ID}"`), "Android: applicationId must be " + APP_ID);
const manifest = read("android/app/src/main/AndroidManifest.xml");
check(manifest.includes("android.permission.INTERNET"), "AndroidManifest: missing INTERNET permission");
check(manifest.includes("android.permission.RECORD_AUDIO"), "AndroidManifest: missing RECORD_AUDIO permission (Talk mode)");
check(existsSync(join(root, "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png")), "Android: launcher icons missing (run npm run icons)");

// Offline fallback + icons generated from the fire HN mark
check(read("www/index.html").includes("No connection"), "www/index.html: offline page missing");
check(existsSync(join(root, "assets/icon.png")), "assets/icon.png missing (run scripts/generate-assets.py then npx @capacitor/assets generate)");
check(existsSync(join(repo, "frontend/brand/hn-monogram.png")), "frontend/brand/hn-monogram.png (fire HN source) missing");

// Web-side native contract (checkout gating + bridge), so the native shell
// can never silently turn back into a bare web view with web checkout.
const bridge = readFileSync(join(repo, "frontend/native-bridge.js"), "utf8");
for (const token of ["HenadNative", "isNativePlatform", "Haptics", "Share", "Network", "mediaSession"]) {
  check(bridge.includes(token), `frontend/native-bridge.js: missing ${token}`);
}
const appJs = readFileSync(join(repo, "frontend/app.js"), "utf8");
check(appJs.includes("isNativeApp()"), "frontend/app.js: Plus checkout must be gated behind isNativeApp()");
const indexHtml = readFileSync(join(repo, "frontend/index.html"), "utf8");
check(indexHtml.includes("native-bridge.js"), "frontend/index.html: native-bridge.js not loaded");
check(indexHtml.includes("native.css"), "frontend/index.html: native.css not loaded");

if (problems.length) {
  console.error("Mobile checks FAILED:\n" + problems.map((p) => ` - ${p}`).join("\n"));
  process.exit(1);
}
console.log("Mobile checks passed (config, bundle ids, signing team, permissions, icons, native bridge contract).");
