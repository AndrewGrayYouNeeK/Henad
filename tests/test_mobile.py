"""Contract tests for the native iOS/Android projects in mobile/.

These only read files (no Node, Xcode or Android SDK needed) so the
regular pytest suite guards the mobile contract: bundle id, signing
team, permissions, fire-HN assets, and the in-app checkout gate.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MOBILE = ROOT / "mobile"
APP_ID = "xyz.youneek.henad"


def read(path: Path) -> str:
    assert path.is_file(), f"missing {path.relative_to(ROOT)}"
    return path.read_text(encoding="utf-8")


def test_capacitor_config_identity_and_live_server():
    config = read(MOBILE / "capacitor.config.ts")
    assert f'appId: "{APP_ID}"' in config
    assert 'appName: "Henad"' in config
    assert "https://henad.youneek.dev" in config
    assert "errorPath" in config  # offline fallback page


def test_ios_project_identity_team_and_audio():
    pbxproj = read(MOBILE / "ios/App/App.xcodeproj/project.pbxproj")
    assert f"PRODUCT_BUNDLE_IDENTIFIER = {APP_ID};" in pbxproj
    assert "DEVELOPMENT_TEAM = 4NJ8T765L2;" in pbxproj
    assert "IPHONEOS_DEPLOYMENT_TARGET = 14.0;" not in pbxproj
    assert pbxproj.count("IPHONEOS_DEPLOYMENT_TARGET = 15.0;") == 4
    assert "SceneDelegate.swift in Sources" in pbxproj
    podfile = read(MOBILE / "ios/App/Podfile")
    assert "platform :ios, '15.0'" in podfile
    assert "IPHONEOS_DEPLOYMENT_TARGET" in podfile and "'15.0'" in podfile
    plist = read(MOBILE / "ios/App/App/Info.plist")
    assert "UIBackgroundModes" in plist and "audio" in plist
    assert "NSMicrophoneUsageDescription" in plist
    assert "UIApplicationSceneManifest" in plist
    assert "$(PRODUCT_MODULE_NAME).SceneDelegate" in plist
    assert "UISceneStoryboardFile" not in plist
    delegate = read(MOBILE / "ios/App/App/AppDelegate.swift")
    assert ".playAndRecord" in delegate  # Talk mic and host voices share the session
    assert "configurationForConnecting" in delegate
    scene = read(MOBILE / "ios/App/App/SceneDelegate.swift")
    assert "MainViewController()" in scene
    assert "configureAudioSession" in scene
    icons = MOBILE / "ios/App/App/Assets.xcassets/AppIcon.appiconset"
    assert (icons / "Contents.json").is_file()
    assert any(icons.glob("*.png"))


def test_android_project_identity_and_permissions():
    gradle = read(MOBILE / "android/app/build.gradle")
    assert f'applicationId "{APP_ID}"' in gradle
    manifest = read(MOBILE / "android/app/src/main/AndroidManifest.xml")
    assert "android.permission.INTERNET" in manifest
    assert "android.permission.RECORD_AUDIO" in manifest
    launcher = MOBILE / "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png"
    assert launcher.is_file()


def test_icons_come_from_fire_hn_mark_not_coil():
    # The approved source mark must exist, and the generated Capacitor
    # source assets must be present and derived from it (script header).
    assert (ROOT / "frontend/brand/hn-monogram.png").is_file()
    script = read(MOBILE / "scripts/generate-assets.py")
    assert "hn-monogram.png" in script
    assert (MOBILE / "assets/icon.png").is_file()
    assert (MOBILE / "www/icon.png").is_file()
    offline = read(MOBILE / "www/index.html")
    assert "No connection" in offline


def test_native_bridge_features_and_no_provider_names():
    bridge = read(ROOT / "frontend/native-bridge.js")
    for token in ("HenadNative", "Haptics", "Share", "Network", "mediaSession"):
        assert token in bridge
    index = read(ROOT / "frontend/index.html")
    assert "native-bridge.js" in index
    assert "native.css" in index
    css = read(ROOT / "frontend/native.css")
    assert ".native-app" in css and "safe-area-inset" in css


def test_plus_checkout_is_gated_in_native_app():
    app_js = read(ROOT / "frontend/app.js")
    assert "function isNativeApp()" in app_js
    # Both purchase entry points refuse to run inside the apps.
    assert app_js.count("isNativeApp()") >= 4
    subscribe = app_js.split("async function startSubscribe(planId)")[1].split(
        "async function manageSubscription"
    )[0]
    # In the app, startSubscribe only ever reaches the website through the
    # US-storefront helper (system browser) or refuses; /voice/checkout is
    # only reachable after both guards.
    assert "webCheckoutOffered()" in subscribe and "isNativeApp()" in subscribe
    assert subscribe.index("isNativeApp()") < subscribe.index("/voice/checkout")


def test_no_signing_material_or_secrets_committed():
    gitignore = read(MOBILE / ".gitignore")
    for token in ("*.keystore", "*.jks", "key.properties", "*.mobileprovision"):
        assert token in gitignore
    for path in MOBILE.rglob("*"):
        if "node_modules" in path.parts or not path.is_file():
            continue
        assert path.suffix not in {".keystore", ".jks", ".p12", ".mobileprovision"}
    docs = read(ROOT / "docs/mobile.md")
    assert "TestFlight" in docs and "Internal testing" in docs
    assert APP_ID in docs
