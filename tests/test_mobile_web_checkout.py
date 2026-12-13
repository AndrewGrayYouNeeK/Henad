"""US-only "Subscribe on the web" link and the signed-out plans sheet.

The iPhone app has no in-app purchase, so the website is its only checkout.
These tests run the real frontend/native-bridge.js (and the status helpers from
frontend/app.js) in Node with a fake Capacitor bridge, and read the Swift source,
so the gating rules are checked without Xcode:

* the link is offered only for a US storefront ("USA"); unknown, empty,
  non-US, a lookup error, a missing plugin and a plain browser all hide it;
* opening is refused unless eligible and never falls back to window.open or an
  in-app navigation;
* a signed-out visitor (the gated /voice/status answers 401) still gets the
  public plan catalogue, so the Pro button is not stuck on "coming soon".
"""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MOBILE = ROOT / "mobile"
IOS_APP = MOBILE / "ios/App/App"

node = shutil.which("node")
needs_node = pytest.mark.skipif(node is None, reason="node is not installed")


def run_node(script: str) -> dict:
    result = subprocess.run(
        [node, "-e", script], capture_output=True, text=True, timeout=60, check=True
    )
    return json.loads(result.stdout.strip().splitlines()[-1])


BRIDGE_HARNESS = r"""
const fs = require("fs");
const vm = require("vm");
const src = fs.readFileSync(%(bridge)s, "utf8");

async function scenario({ native = true, store = "ok", country, reject = false }) {
  const calls = { openExternal: 0, windowOpen: 0, assign: 0 };
  const classes = new Set();
  const plugin = {
    getStorefront: async () => {
      if (reject) throw new Error("storekit unavailable");
      return country === undefined ? {} : { countryCode: country };
    },
    openExternal: async () => {
      calls.openExternal += 1;
      return { opened: true };
    },
  };
  const Plugins = store === "ok" ? { HenadStore: plugin } : {};
  const window = {
    Capacitor: {
      isNativePlatform: () => native,
      getPlatform: () => (native ? "ios" : "web"),
      Plugins,
    },
    addEventListener() {},
    dispatchEvent() {},
    open() { calls.windowOpen += 1; },
    location: { assign() { calls.assign += 1; } },
  };
  const document = {
    readyState: "complete",
    body: null,
    documentElement: {
      style: { setProperty() {} },
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      },
    },
    addEventListener() {},
  };
  const ctx = vm.createContext({ window, document, navigator: {}, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, console, Promise });
  vm.runInContext(src, ctx);
  const n = window.HenadNative;
  await new Promise((r) => setTimeout(r, 10));
  const before = n.webCheckoutEligible;
  const opened = await n.openWebCheckout();
  return {
    eligible: before,
    opened,
    cls: classes.has("native-web-checkout"),
    calls,
  };
}
(async () => {
  const out = {};
  for (const [name, args] of Object.entries(%(cases)s)) out[name] = await scenario(args);
  console.log(JSON.stringify(out));
})();
"""

CASES = {
    "usa": {"country": "USA"},
    "usa_lower": {"country": "usa"},
    "canada": {"country": "CAN"},
    "uk": {"country": "GBR"},
    "alpha2_us": {"country": "US"},
    "empty": {"country": ""},
    "unknown": {},
    "null_country": {"country": None},
    "lookup_error": {"reject": True},
    "no_plugin": {"store": "none", "country": "USA"},
    "plain_browser": {"native": False, "country": "USA"},
}


@needs_node
def test_web_checkout_link_is_us_storefront_only():
    script = BRIDGE_HARNESS % {
        "bridge": json.dumps(str(ROOT / "frontend/native-bridge.js")),
        "cases": json.dumps(CASES),
    }
    out = run_node(script)
    for name in ("usa", "usa_lower"):
        assert out[name]["eligible"] is True, name
        assert out[name]["cls"] is True, name
        assert out[name]["opened"] is True, name
        assert out[name]["calls"]["openExternal"] == 1, name
    for name in set(CASES) - {"usa", "usa_lower"}:
        assert out[name]["eligible"] is False, name
        assert out[name]["cls"] is False, name
        assert out[name]["opened"] is False, name
        assert out[name]["calls"]["openExternal"] == 0, name
    # Opening never falls back to the web view or a new window.
    for name, result in out.items():
        assert result["calls"]["windowOpen"] == 0, name
        assert result["calls"]["assign"] == 0, name


STATUS_HARNESS = r"""
const fs = require("fs");
const vm = require("vm");
const src = fs.readFileSync(%(app)s, "utf8");
const plans = src.match(/const HENAD_PLANS = \{[\s\S]*?\n\};/)[0];
const start = src.indexOf("function signedOutVoiceStatus()");
const end = src.indexOf("function planPriceText(plan)");
const helpers = src.slice(start, end);
const hits = [];
const ctx = vm.createContext({
  state: { account: null },
  fetchJson: async (url) => {
    hits.push(url);
    const error = new Error("Sign in to continue.");
    error.status = ctx.status401 ? 401 : 500;
    throw error;
  },
  status401: true,
});
vm.runInContext(plans + "\n" + helpers + "\nthis.fetchVoiceStatus = fetchVoiceStatus;", ctx);
(async () => {
  const out = {};
  out.signedOut = await ctx.fetchVoiceStatus();
  out.hitsSignedOut = hits.length;
  ctx.state.account = { email: "a@b.c" };
  out.expired = await ctx.fetchVoiceStatus();
  out.hitsExpired = hits.length;
  ctx.status401 = false;
  try { await ctx.fetchVoiceStatus(); out.serverError = "no throw"; }
  catch (e) { out.serverError = "threw " + e.status; }
  console.log(JSON.stringify(out));
})();
"""


@needs_node
def test_signed_out_visitors_get_plan_catalogue_not_an_error():
    out = run_node(STATUS_HARNESS % {"app": json.dumps(str(ROOT / "frontend/app.js"))})
    signed_out = out["signedOut"]
    assert signed_out["signed_in"] is False and signed_out["subscribed"] is False
    ids = [plan["id"] for plan in signed_out["plans"]]
    assert ids == ["free", "plus", "pro"]  # Pro is present, so its button is live
    assert out["hitsSignedOut"] == 0  # no call to the gated endpoint when signed out
    assert out["expired"]["signed_in"] is False  # a 401 means signed out, not a failure
    assert out["serverError"] == "threw 500"  # real failures are still reported


def test_every_voice_status_read_goes_through_the_signed_out_fallback():
    app_js = (ROOT / "frontend/app.js").read_text(encoding="utf-8")
    assert (
        app_js.count('fetchJson("/voice/status")') == 1
    )  # only inside fetchVoiceStatus
    assert "async function fetchVoiceStatus()" in app_js


def test_swift_plugin_gates_on_usa_and_uses_a_fixed_url():
    plugin = (IOS_APP / "HenadStorePlugin.swift").read_text(encoding="utf-8")
    assert '== "USA"' in plugin
    assert "Storefront.current" in plugin and "SKPaymentQueue" in plugin
    assert 'URL(string: "https://henad.youneek.xyz/app?subscribe=1")' in plugin
    # openExternal re-checks the storefront and refuses anything but the US.
    open_external = plugin.split("func openExternal")[1]
    assert "isEligible" in open_external and "call.reject" in open_external
    assert "UIApplication.shared.open(WebCheckoutPolicy.checkoutURL" in open_external
    # No purchase API is ever called: the website is the only checkout.
    for token in ("SKPayment(", "Product.purchase", "SKPaymentQueue.default().add"):
        assert token not in plugin


def test_swift_plugin_is_registered_and_in_the_xcode_project():
    controller = (IOS_APP / "MainViewController.swift").read_text(encoding="utf-8")
    assert "registerPluginInstance(HenadStorePlugin())" in controller
    storyboard = (IOS_APP / "Base.lproj/Main.storyboard").read_text(encoding="utf-8")
    assert 'customClass="MainViewController"' in storyboard
    pbxproj = (MOBILE / "ios/App/App.xcodeproj/project.pbxproj").read_text(
        encoding="utf-8"
    )
    for name in ("HenadStorePlugin.swift", "MainViewController.swift"):
        assert f"{name} in Sources" in pbxproj, name


def test_checkout_stays_hidden_in_the_app_without_the_us_flag():
    css = (ROOT / "frontend/native.css").read_text(encoding="utf-8")
    assert ".native-app:not(.native-web-checkout) #premium-modal" in css
    app_js = (ROOT / "frontend/app.js").read_text(encoding="utf-8")
    assert "window.HenadNative.webCheckoutEligible === true" in app_js
    # The only in-app route to the website is the explicit external-browser helper.
    assert app_js.count("window.HenadNative.openWebCheckout()") == 1
    subscribe = app_js.split("async function startSubscribe(planId)")[1].split(
        "async function manageSubscription"
    )[0]
    assert "webCheckoutOffered()" in subscribe and "isNativeApp()" in subscribe
    assert (
        "/voice/checkout" in subscribe.split("isNativeApp()")[1]
    )  # reached only after the app guard
