/* Henad native bridge.
 *
 * Loaded on every page but inert in a normal browser: everything below only
 * runs inside the Capacitor iOS/Android apps (mobile/), where Capacitor
 * injects `window.Capacitor` into the WebView. In the apps it provides:
 *   - `window.HenadNative` + the `native-app` <html> class (used by
 *     app.js to hide web checkout for Henad Plus, and by native.css for
 *     safe-area / keyboard adjustments)
 *   - the US-only "Subscribe on the web" link: the iPhone app has no
 *     in-app purchase, so in a US App Store storefront (and only there) a
 *     visible button opens the website's checkout in the system browser.
 *     Everywhere else it stays hidden (see webCheckoutEligible below)
 *   - haptics on send / Talk / chips (Haptics plugin, vibrate fallback)
 *   - a native Share button on assistant replies (Share plugin,
 *     navigator.share / clipboard fallback)
 *   - an offline banner (Network plugin + online/offline events)
 *   - lock-screen / Media Session metadata while voice plays
 *   - keyboard height mirrored to `--native-keyboard-height`
 *
 * No model or provider names are ever shown here.
 */
(function () {
  "use strict";

  var cap = window.Capacitor || null;
  var isNative = false;
  try {
    isNative = Boolean(
      cap &&
        typeof cap.isNativePlatform === "function" &&
        cap.isNativePlatform()
    );
  } catch (err) {
    isNative = false;
  }

  var plugins = (cap && cap.Plugins) || {};

  function haptic(kind) {
    if (!isNative) return;
    try {
      if (plugins.Haptics) {
        if (kind === "success") plugins.Haptics.notification({ type: "SUCCESS" });
        else if (kind === "selection") plugins.Haptics.selectionChanged();
        else plugins.Haptics.impact({ style: "LIGHT" });
        return;
      }
    } catch (err) {
      /* fall through to vibrate */
    }
    if (navigator.vibrate) navigator.vibrate(8);
  }

  async function share(payload) {
    var text = String((payload && payload.text) || "").slice(0, 4000);
    if (!text) return false;
    var title = (payload && payload.title) || "Henad";
    if (isNative && plugins.Share) {
      try {
        var can = await plugins.Share.canShare();
        if (!can || can.value) {
          await plugins.Share.share({ title: title, text: text, dialogTitle: "Share" });
          return true;
        }
      } catch (err) {
        if (err && /cancel/i.test(String(err.message || err))) return true;
      }
    }
    if (navigator.share) {
      try {
        await navigator.share({ title: title, text: text });
        return true;
      } catch (err) {
        return false;
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (err) {
        return false;
      }
    }
    return false;
  }

  /* ---- US-only "Subscribe on the web" link ------------------------------
   * The iPhone app cannot sell Henad Plus/Pro in-app, so the website is the
   * only checkout. Apple allows an external checkout link in the US App
   * Store only, so it is offered only when the native HenadStore plugin
   * (mobile/ios/App/App/HenadStorePlugin.swift) reports a US storefront.
   * StoreKit gives the country as ISO alpha-3, so only "USA" qualifies.
   * Default is hidden: no plugin (Android, older builds, a plain browser), a
   * lookup error, or an unknown or non-US storefront all keep it off.
   * Opening is always an explicit tap that goes to the system browser; it
   * never falls back to an in-app navigation or a silent purchase. */
  function isUsStorefront(code) {
    return typeof code === "string" && code.trim().toUpperCase() === "USA";
  }

  var webCheckoutEligible = false;
  var storePlugin = null;
  function getStorePlugin() {
    if (!isNative || !cap) return null;
    if (storePlugin) return storePlugin;
    try {
      storePlugin =
        plugins.HenadStore ||
        (typeof cap.registerPlugin === "function" ? cap.registerPlugin("HenadStore") : null);
    } catch (err) {
      storePlugin = null;
    }
    return storePlugin;
  }

  function setWebCheckoutEligible(eligible) {
    webCheckoutEligible = Boolean(eligible);
    if (window.HenadNative) window.HenadNative.webCheckoutEligible = webCheckoutEligible;
    try {
      document.documentElement.classList.toggle("native-web-checkout", webCheckoutEligible);
    } catch (err) {}
    try {
      window.dispatchEvent(new CustomEvent("henad:web-checkout", { detail: { eligible: webCheckoutEligible } }));
    } catch (err) {}
  }

  function refreshStorefront() {
    var store = getStorePlugin();
    if (!store || typeof store.getStorefront !== "function") {
      setWebCheckoutEligible(false);
      return Promise.resolve(false);
    }
    return Promise.resolve()
      .then(function () {
        return store.getStorefront();
      })
      .then(function (result) {
        setWebCheckoutEligible(Boolean(result) && isUsStorefront(result.countryCode));
        return webCheckoutEligible;
      })
      .catch(function () {
        setWebCheckoutEligible(false);
        return false;
      });
  }

  async function openWebCheckout() {
    if (!isNative || !webCheckoutEligible) return false;
    var store = getStorePlugin();
    if (!store || typeof store.openExternal !== "function") return false;
    try {
      var result = await store.openExternal();
      return Boolean(result && result.opened);
    } catch (err) {
      return false;
    }
  }

  window.HenadNative = {
    isNative: isNative,
    platform: isNative && cap && typeof cap.getPlatform === "function" ? cap.getPlatform() : "web",
    haptic: haptic,
    share: share,
    isUsStorefront: isUsStorefront,
    webCheckoutEligible: false,
    openWebCheckout: openWebCheckout,
    refreshStorefront: refreshStorefront,
  };

  if (!isNative) return;
  document.documentElement.classList.add("native-app");
  refreshStorefront();

  /* Identify the native shell on every request so the Worker can refuse
   * owner-only adult mode even if someone forges the UI. */
  try {
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      init = init ? Object.assign({}, init) : {};
      var headers = new Headers(init.headers || (input && typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined));
      if (!headers.has("X-Henad-Client")) headers.set("X-Henad-Client", "native");
      init.headers = headers;
      return origFetch(input, init);
    };
  } catch (err) {
    /* Chat still works; the server also checks User-Agent when it can. */
  }

  /* ---- offline banner -------------------------------------------------- */
  var banner = null;
  function showOffline(offline) {
    if (offline && !banner) {
      banner = document.createElement("div");
      banner.className = "native-offline";
      banner.setAttribute("role", "status");
      banner.textContent = "No connection — Henad will keep trying. Text you type stays here.";
      document.body.appendChild(banner);
    } else if (!offline && banner) {
      banner.remove();
      banner = null;
    }
  }
  function refreshOffline() {
    showOffline(navigator.onLine === false);
  }
  window.addEventListener("offline", refreshOffline);
  window.addEventListener("online", refreshOffline);
  if (plugins.Network && plugins.Network.getStatus) {
    plugins.Network.getStatus()
      .then(function (status) {
        showOffline(!status.connected);
      })
      .catch(function () {});
    if (plugins.Network.addListener) {
      plugins.Network.addListener("networkStatusChange", function (status) {
        showOffline(!status.connected);
      });
    }
  }
  if (document.body) refreshOffline();
  else document.addEventListener("DOMContentLoaded", refreshOffline);

  /* ---- status bar / splash -------------------------------------------- */
  try {
    if (plugins.StatusBar && plugins.StatusBar.setStyle) {
      plugins.StatusBar.setStyle({ style: "DARK" });
    }
  } catch (err) {}
  function hideSplash() {
    try {
      if (plugins.SplashScreen && plugins.SplashScreen.hide) plugins.SplashScreen.hide();
    } catch (err) {}
  }
  if (document.readyState === "complete") hideSplash();
  else window.addEventListener("load", hideSplash);

  /* ---- keyboard --------------------------------------------------------- */
  if (plugins.Keyboard && plugins.Keyboard.addListener) {
    try {
      plugins.Keyboard.addListener("keyboardDidShow", function (info) {
        var height = info && info.keyboardHeight ? info.keyboardHeight : 0;
        document.documentElement.style.setProperty("--native-keyboard-height", height + "px");
        document.documentElement.classList.add("native-keyboard-open");
      });
      plugins.Keyboard.addListener("keyboardDidHide", function () {
        document.documentElement.style.setProperty("--native-keyboard-height", "0px");
        document.documentElement.classList.remove("native-keyboard-open");
      });
    } catch (err) {}
  }

  /* ---- re-check the storefront when the app comes back ------------------- */
  if (plugins.App && plugins.App.addListener) {
    try {
      plugins.App.addListener("appStateChange", function (state) {
        if (state && state.isActive) refreshStorefront();
      });
    } catch (err) {}
  }

  /* ---- back button (Android) ------------------------------------------- */
  if (plugins.App && plugins.App.addListener) {
    try {
      plugins.App.addListener("backButton", function (event) {
        if (event && event.canGoBack) window.history.back();
        else if (plugins.App.exitApp) plugins.App.exitApp();
      });
    } catch (err) {}
  }

  /* ---- haptics on the main actions -------------------------------------- */
  document.addEventListener(
    "click",
    function (event) {
      var target = event.target;
      if (!target || !target.closest) return;
      if (target.closest(".send-btn, #talk-toggle")) haptic("impact");
      else if (target.closest(".chip, .host-picker button, .dual-picker button")) haptic("selection");
    },
    true
  );

  /* ---- Share button on assistant replies -------------------------------- */
  function replyText(actionsEl) {
    var host = actionsEl.closest(".message, .host-card");
    if (!host) return "";
    if (host.dataset && (host.dataset.replyText || host.dataset.speech)) {
      return host.dataset.replyText || host.dataset.speech;
    }
    var bubble = host.querySelector(".bubble");
    return bubble ? bubble.textContent.trim() : "";
  }
  function addShareButton(actionsEl) {
    if (!actionsEl || actionsEl.querySelector(".native-share-btn")) return;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "btn secondary btn-small native-share-btn";
    button.textContent = "Share";
    button.setAttribute("aria-label", "Share this reply");
    button.addEventListener("click", function () {
      var text = replyText(actionsEl);
      if (!text) return;
      haptic("selection");
      share({ title: "Henad", text: text + "\n\n— from Henad" });
    });
    actionsEl.appendChild(button);
  }
  function scanShares(root) {
    var nodes = (root || document).querySelectorAll(".message.assistant .message-actions, .host-card .message-actions");
    nodes.forEach(addShareButton);
  }
  if (document.body) {
    new MutationObserver(function (mutations) {
      mutations.forEach(function (mutation) {
        mutation.addedNodes.forEach(function (node) {
          if (node.nodeType === 1) scanShares(node);
        });
      });
    }).observe(document.body, { childList: true, subtree: true });
    scanShares(document);
  }

  /* ---- lock-screen / media controls while voice plays ------------------- */
  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: "Henad",
        artist: "Henad and Nous",
        album: "Henad",
      });
    } catch (err) {}
    document.addEventListener(
      "play",
      function () {
        try {
          navigator.mediaSession.playbackState = "playing";
        } catch (err) {}
      },
      true
    );
    document.addEventListener(
      "pause",
      function () {
        try {
          navigator.mediaSession.playbackState = "paused";
        } catch (err) {}
      },
      true
    );
    document.addEventListener(
      "ended",
      function () {
        try {
          navigator.mediaSession.playbackState = "none";
        } catch (err) {}
      },
      true
    );
  }
})();
