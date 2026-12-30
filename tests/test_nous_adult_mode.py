"""Owner-only Nous adult mode stays off the public and native surfaces."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "frontend" / "app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
BRIDGE = (ROOT / "frontend" / "native-bridge.js").read_text(encoding="utf-8")
NATIVE_CSS = (ROOT / "frontend" / "native.css").read_text(encoding="utf-8")
TRAINING = (ROOT / "frontend" / "training.js").read_text(encoding="utf-8")
ADULT_TS = (
    ROOT / "deploy" / "cloudflare" / "src" / "owner" / "adultMode.ts"
).read_text(encoding="utf-8")
HOSTS_TS = (ROOT / "deploy" / "cloudflare" / "src" / "agent" / "hosts.ts").read_text(
    encoding="utf-8"
)


def test_adult_mode_is_off_by_default_in_the_owner_view() -> None:
    assert 'id="nous-adult-owner"' in INDEX
    assert 'id="nous-adult-toggle"' in INDEX
    assert "Adult mode off" in INDEX
    assert "I confirm I am 18 or older." in INDEX
    assert "let nousAdultOn = false;" in APP_JS
    assert "payload.adult = true" in APP_JS
    assert "isNativeApp()" in APP_JS


def test_native_app_cannot_reach_adult_mode() -> None:
    assert 'headers.set("X-Henad-Client", "native")' in BRIDGE
    assert ".native-app #nous-adult-owner" in NATIVE_CSS
    assert "isNativeAppRequest" in ADULT_TS
    assert "Adult mode is not available in the app." in ADULT_TS


def test_hard_limit_prompt_is_present_and_regular_nous_is_unchanged() -> None:
    assert "never sexualize anyone under 18" in ADULT_TS
    assert "real, identifiable people" in ADULT_TS
    assert "non-consent" in ADULT_TS
    assert "bestiality" in ADULT_TS
    assert "incest" in ADULT_TS
    assert "Talk dirty" not in HOSTS_TS
    assert "nousAdultSystemPrompt" not in HOSTS_TS


def test_adult_training_examples_use_a_separate_owner_route() -> None:
    assert "/owner/nous-adult/examples" in TRAINING
    assert "/owner/nous-adult/export" in TRAINING
    assert "/owner/training/export?label=good&host=nous" in TRAINING
