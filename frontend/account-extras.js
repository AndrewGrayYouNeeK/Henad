/* Henad account extras: forgot password, reset/confirm links, memory settings,
   and the owner-only usage dashboard. Kept apart from app.js on purpose.
   The server decides everything; this file only shows what it is allowed to. */
(function () {
  "use strict";

  async function call(url, options) {
    const response = await fetch(url, {
      credentials: "same-origin",
      ...(options || {}),
      headers: { "Content-Type": "application/json", ...((options && options.headers) || {}) },
    });
    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    return { status: response.status, ok: response.ok, data: data || {} };
  }

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === "text") node.textContent = value;
      else if (key === "on") Object.entries(value).forEach(([name, fn]) => node.addEventListener(name, fn));
      else node.setAttribute(key, value === true ? "" : value);
    });
    (children || []).forEach((child) => child && node.append(child));
    return node;
  }

  /* ------------------------------------------------------------ overlay */

  function overlay(title, wide) {
    const close = () => backdrop.remove();
    const body = el("div", { class: "nx-body" });
    const card = el("div", { class: `nx-card${wide ? " nx-wide" : ""}`, role: "dialog", "aria-modal": "true", "aria-label": title }, [
      el("div", { class: "nx-head" }, [
        el("h2", { text: title }),
        el("button", { class: "modal-close", type: "button", "aria-label": "Close", text: "✕", on: { click: close } }),
      ]),
      body,
    ]);
    const backdrop = el("div", { class: "nx-backdrop", on: { click: (event) => event.target === backdrop && close() } }, [card]);
    document.body.append(backdrop);
    return { body, close };
  }

  function message(box, text, kind) {
    box.textContent = text || "";
    box.className = `nx-msg${kind ? ` nx-${kind}` : ""}`;
    box.hidden = !text;
  }

  /* ---------------------------------------------------- forgot password */

  function openForgot() {
    const { body } = overlay("Reset password");
    const start = document.getElementById("sign-in-email");
    const email = el("input", { type: "email", placeholder: "Email", autocomplete: "username", value: (start && start.value) || "" });
    const note = el("p", { class: "nx-msg", hidden: true });
    const send = el("button", { class: "btn primary gate-btn", type: "submit", text: "Send reset link" });
    const form = el("form", { class: "nx-form" }, [
      el("p", { class: "gate-hint", text: "Enter your email and we'll send you a link to choose a new password." }),
      email,
      send,
      note,
    ]);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      send.disabled = true;
      const result = await call("/auth/password/forgot", { method: "POST", body: JSON.stringify({ email: email.value }) });
      send.disabled = false;
      message(note, result.data.detail || "Something went wrong. Try again.", result.ok ? "ok" : "err");
      if (result.ok) send.hidden = true;
    });
    body.append(form);
    email.focus();
  }

  function addForgotLink() {
    const row = document.getElementById("gate-password-row");
    if (!row || document.getElementById("nx-forgot")) return;
    const link = el("button", { id: "nx-forgot", class: "linklike nx-forgot", type: "button", text: "Forgot password?", on: { click: openForgot } });
    row.append(link);
    const sync = () => {
      const label = document.getElementById("gate-mode-label");
      // Only on the log-in step, not while creating an account.
      link.hidden = row.hidden || Boolean(label && /have an account/i.test(label.textContent || ""));
    };
    new MutationObserver(sync).observe(row, { attributes: true, attributeFilter: ["hidden"] });
    const label = document.getElementById("gate-mode-label");
    if (label) new MutationObserver(sync).observe(label, { childList: true, characterData: true, subtree: true });
    sync();
  }

  /* ------------------------------------------------- links from emails */

  async function openReset(token) {
    const { body, close } = overlay("Choose a new password");
    const note = el("p", { class: "nx-msg", hidden: true });
    const check = await call("/auth/password/reset/check", { method: "POST", body: JSON.stringify({ token }) });
    if (!check.ok) {
      message(note, check.data.detail || "This link is used or expired. Ask for a new one.", "err");
      body.append(note, el("button", { class: "btn secondary gate-btn", type: "button", text: "Send a new link", on: { click: () => { close(); openForgot(); } } }));
      return;
    }
    const password = el("input", { type: "password", placeholder: "New password (10+ characters)", autocomplete: "new-password", minlength: "10" });
    const code = el("input", { type: "text", placeholder: "6-digit code or recovery code", autocomplete: "one-time-code", hidden: !check.data.needs_code });
    const save = el("button", { class: "btn primary gate-btn", type: "submit", text: "Save new password" });
    const form = el("form", { class: "nx-form" }, [password, code, save, note]);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      const result = await call("/auth/password/reset", {
        method: "POST",
        body: JSON.stringify({ token, password: password.value, code: code.hidden ? undefined : code.value }),
      });
      save.disabled = false;
      if (result.data.needs_code) code.hidden = false;
      message(note, result.data.detail || (result.ok ? "Done." : "Something went wrong."), result.ok ? "ok" : "err");
      if (result.ok) {
        form.replaceChildren(note, el("a", { class: "btn primary gate-btn", href: "/app", text: "Log in" }));
      }
    });
    body.append(form);
    password.focus();
  }

  async function confirmEmail(token) {
    const { body } = overlay("Confirm email");
    const note = el("p", { class: "nx-msg", text: "Checking…" });
    body.append(note);
    const pending = call("/auth/email/verify", { method: "POST", body: JSON.stringify({ token }) });
    verify.confirming = pending;
    const result = await pending;
    verify.confirming = null;
    message(note, result.data.detail || (result.ok ? "Email confirmed." : "That link didn't work."), result.ok ? "ok" : "err");
    if (result.ok) verify.recheck();
  }

  /* ------------------------------------------- email must be confirmed */

  // Every account except the owner has to confirm its email before using
  // Henad. The server enforces it (403 email_unverified); this screen only
  // explains it and offers Resend, Change email and Sign out.
  const verify = {
    open: null,
    confirming: null,
    onVerified: null,
    async recheck() {
      if (!verify.open) return false;
      const status = await call("/auth/email/status");
      if (!status.ok || !status.data.verified) return false;
      const done = verify.onVerified;
      verify.open.remove();
      verify.open = null;
      verify.onVerified = null;
      if (typeof done === "function") done();
      else window.location.reload();
      return true;
    },
    async show(account, onVerified) {
      verify.onVerified = onVerified || verify.onVerified;
      if (verify.confirming) await verify.confirming;
      if (verify.open) return;
      const status = await call("/auth/email/status");
      if (status.ok && status.data.verified) {
        const done = verify.onVerified;
        verify.onVerified = null;
        if (typeof done === "function") done();
        return;
      }
      render(account || {});
    },
  };

  function render(account) {
    let email = String(account.email || "");
    const note = el("p", { class: "nx-msg", hidden: true });
    const sentTo = el("b", { text: email || "your email" });
    const lead = el("p", { class: "gate-hint" }, [
      document.createTextNode("We sent a link to "),
      sentTo,
      document.createTextNode(". Tap it to finish making your account. The link works once and expires in 24 hours."),
    ]);
    const done = el("button", {
      class: "btn primary gate-btn",
      type: "button",
      text: "I've verified, continue",
      on: {
        click: async () => {
          done.disabled = true;
          const ok = await verify.recheck();
          done.disabled = false;
          if (!ok) message(note, "Your email isn't confirmed yet. Open the link in the email, then tap this again.", "err");
        },
      },
    });
    let wait = 0;
    let timer = 0;
    const resend = el("button", { class: "btn secondary gate-btn", type: "button", text: "Resend email" });
    const tick = () => {
      if (wait > 0) {
        resend.disabled = true;
        resend.textContent = "Resend email (" + wait + "s)";
        wait -= 1;
        timer = window.setTimeout(tick, 1000);
      } else {
        resend.disabled = false;
        resend.textContent = "Resend email";
      }
    };
    resend.addEventListener("click", async () => {
      resend.disabled = true;
      const result = await call("/auth/email/verify/send", { method: "POST", body: "{}" });
      if (result.data.verified) {
        await verify.recheck();
        return;
      }
      message(note, result.data.detail || (result.ok ? "Sent. Check your inbox." : "We couldn't send it. Try again later."), result.ok ? "ok" : "err");
      wait = result.ok ? 60 : 0;
      window.clearTimeout(timer);
      tick();
    });
    const newEmail = el("input", { type: "email", placeholder: "Correct email", autocomplete: "email" });
    const save = el("button", { class: "btn primary gate-btn", type: "submit", text: "Save and send link" });
    const changeForm = el("form", { class: "nx-form", hidden: true }, [newEmail, save]);
    changeForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      const result = await call("/auth/email/change", { method: "POST", body: JSON.stringify({ email: newEmail.value }) });
      save.disabled = false;
      message(note, result.data.detail || (result.ok ? "Email changed." : "That didn't work."), result.ok ? "ok" : "err");
      if (result.data.email) {
        email = String(result.data.email);
        sentTo.textContent = email;
      }
      if (result.ok) changeForm.hidden = true;
    });
    const change = el("button", {
      class: "linklike",
      type: "button",
      text: "Wrong email? Change it",
      on: {
        click: () => {
          changeForm.hidden = !changeForm.hidden;
          if (!changeForm.hidden) newEmail.focus();
        },
      },
    });
    const signOut = el("button", {
      class: "linklike",
      type: "button",
      text: "Sign out",
      on: {
        click: async () => {
          try {
            await call("/auth/logout", { method: "POST", body: "{}" });
          } catch {
            // Leaving anyway.
          }
          window.location.assign("/");
        },
      },
    });
    const card = el("div", { class: "nx-card", role: "dialog", "aria-modal": "true", "aria-label": "Check your email" }, [
      el("div", { class: "nx-head" }, [el("h2", { text: "Check your email to verify your account" })]),
      el("div", { class: "nx-body" }, [
        el("div", { class: "nx-form" }, [
          lead,
          el("p", { class: "hint", text: "Chat and account features unlock after you confirm. Check spam if you don't see it." }),
          done,
          resend,
          change,
          changeForm,
          note,
          signOut,
        ]),
      ]),
    ]);
    const backdrop = el("div", { class: "nx-backdrop", id: "nx-verify" }, [card]);
    document.body.append(backdrop);
    verify.open = backdrop;
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") verify.recheck();
  });
  window.henadVerify = { show: verify.show, recheck: verify.recheck };

  function readLinkFromHash() {
    const match = window.location.hash.match(/^#(reset|verify)=([A-Za-z0-9_-]{20,100})$/);
    if (!match) return;
    // Drop the token from the address bar and history right away.
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    if (match[1] === "reset") openReset(match[2]);
    else confirmEmail(match[2]);
  }

  /* ----------------------------------------------------------- settings */

  function section(title, children) {
    return el("section", { class: "nx-section" }, [el("h3", { text: title }), ...children]);
  }

  async function emailSection() {
    const status = await call("/auth/email/status");
    // Confirming email is optional, and hidden until email sending works.
    if (!status.ok || !status.data.email_on) return null;
    if (status.data.verified) return section("Email", [el("p", { class: "hint", text: "Your email is confirmed ✓" })]);
    const note = el("p", { class: "nx-msg", hidden: true });
    const send = el("button", {
      class: "btn secondary btn-small",
      type: "button",
      text: "Send confirm link",
      on: {
        click: async () => {
          send.disabled = true;
          const result = await call("/auth/email/verify/send", { method: "POST", body: "{}" });
          send.disabled = false;
          message(note, result.data.detail, result.ok ? "ok" : "err");
        },
      },
    });
    return section("Email", [el("p", { class: "hint", text: "Your email isn't confirmed yet." }), send, note]);
  }

  const LABELS = {
    name: "Name",
    location: "Lives in",
    units: "Units",
    answer_style: "Likes",
    working_on: "Working on",
    learning: "Learning",
  };

  function factLabel(key) {
    return LABELS[key] || key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  }

  async function memorySection() {
    const box = el("section", { class: "nx-section" });
    const render = async () => {
      const result = await call("/agent/memory");
      if (!result.ok || !result.data.signed_in) {
        box.hidden = true;
        return;
      }
      const facts = Array.isArray(result.data.facts) ? result.data.facts : [];
      const on = result.data.enabled !== false;
      const toggle = el("input", { type: "checkbox", role: "switch", checked: on });
      toggle.addEventListener("change", async () => {
        toggle.disabled = true;
        await call("/agent/memory/settings", { method: "PUT", body: JSON.stringify({ enabled: toggle.checked }) });
        await render();
      });
      const list = el("ul", { class: "nx-facts" });
      facts.forEach((fact) => {
        const forget = el("button", {
          class: "nx-x",
          type: "button",
          "aria-label": `Forget ${factLabel(fact.key)}`,
          text: "✕",
          on: {
            click: async () => {
              await call(`/agent/memory/${encodeURIComponent(fact.key)}`, { method: "DELETE" });
              await render();
            },
          },
        });
        list.append(el("li", {}, [el("span", {}, [el("b", { text: `${factLabel(fact.key)}: ` }), document.createTextNode(fact.value)]), forget]));
      });
      const clear = el("button", {
        class: "btn secondary btn-small",
        type: "button",
        text: "Forget everything",
        on: {
          click: async () => {
            if (!window.confirm("Forget everything Henad remembers about you?")) return;
            await call("/agent/memory", { method: "DELETE" });
            await render();
          },
        },
      });
      box.replaceChildren(
        el("h3", { text: "Memory" }),
        el("label", { class: "nx-switch" }, [toggle, el("span", { text: "Remember things about me" })]),
        el("p", {
          class: "hint",
          text: on
            ? "Henad remembers things you tell it, like your name or what you're working on, so later chats go faster. Only you can see this."
            : "Memory is off. Henad won't remember anything new or use what's saved.",
        }),
        facts.length ? list : el("p", { class: "hint", text: "Nothing saved yet." }),
        facts.length ? clear : null,
      );
      box.hidden = false;
    };
    await render();
    return box;
  }

  async function ownerSection() {
    const probe = await call("/owner/usage?days=30");
    if (!probe.ok) return null;
    const preview = (as) =>
      el("button", {
        class: "btn secondary btn-small",
        type: "button",
        text: as === "member" ? "Preview as member" : "Preview as guest",
        on: {
          click: () => {
            // app.js owns the preview; it refuses anyone who is not
            // the verified owner, so these buttons are inert otherwise.
            if (window.henadPreview && window.henadPreview.enter(as)) {
              const modal = document.getElementById("sign-in-modal");
              if (modal) modal.hidden = true;
            }
          },
        },
      });
    return section("Owner", [
      el("div", { class: "nx-row" }, [
        el("button", { class: "btn secondary btn-small", type: "button", text: "Usage dashboard", on: { click: () => openDashboard(probe.data) } }),
        el("button", { class: "btn secondary btn-small", type: "button", text: "What's changed", on: { click: () => openChanges() } }),
        window.henadTraining
          ? el("button", { class: "btn secondary btn-small", type: "button", text: "Training examples", on: { click: () => window.henadTraining.openList() } })
          : null,
        window.henadTraining
          ? el("button", { class: "btn secondary btn-small", type: "button", text: "Add example", on: { click: () => window.henadTraining.openAdd() } })
          : null,
      ]),
      el("p", { class: "hint", text: "See the app the way everyone else does — your account stays the owner's underneath." }),
      el("div", { class: "nx-row" }, [preview("member"), preview("guest")]),
    ]);
  }

  /* ------------------------------------------------------ what's changed */

  function changeDate(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  }

  function changeList(items, dateField, emptyText) {
    if (!items.length) return el("p", { class: "hint", text: emptyText });
    const list = el("ul", { class: "nx-changes" });
    items.forEach((item) => {
      const link = el("a", { href: item.url, target: "_blank", rel: "noreferrer", text: `#${item.number} ${item.title}` });
      const when = changeDate(item[dateField] || item.updated_at || item.created_at);
      const meta = [item.draft ? "draft" : null, when].filter(Boolean).join(" · ");
      list.append(el("li", {}, [link, meta ? el("span", { class: "nx-change-meta", text: meta }) : null]));
    });
    return list;
  }

  async function openChanges() {
    const { body } = overlay("What's changed", true);
    body.append(el("p", { class: "hint", text: "Loading from GitHub…" }));
    const result = await call("/owner/changes");
    if (!result.ok) {
      body.replaceChildren(el("p", { class: "nx-msg nx-err", text: "This list is owner-only, or the server could not load it." }));
      return;
    }
    const data = result.data || {};
    const fetched = changeDate(data.fetched_at);
    const parts = [
      data.error ? el("p", { class: "nx-msg nx-err", text: data.error }) : null,
      el("section", { class: "nx-section" }, [
        el("h3", {}, [document.createTextNode("Pending — not live yet "), el("span", { class: "nx-badge", text: "open PRs" })]),
        el("p", { class: "hint", text: "These are still being reviewed. Nobody using Henad can see them yet — this is why a change can exist but not show up in the app." }),
        changeList(data.open || [], "created_at", "No open pull requests."),
      ]),
      el("section", { class: "nx-section" }, [
        el("h3", {}, [document.createTextNode("Recently merged "), el("span", { class: "nx-badge", text: "in the code" })]),
        el("p", { class: "hint", text: "Merged into the code. A merged change reaches people only after the next deploy, so it may not be live yet either." }),
        changeList(data.merged || [], "merged_at", "No recently merged pull requests."),
      ]),
      el("p", { class: "hint", text: `From github.com/${data.repo || "AndrewGrayYouNeeK/Henad"}${fetched ? ` · fetched ${fetched}` : ""}. Cached for a few minutes; no sign-in needed.` }),
    ];
    body.replaceChildren(...parts.filter(Boolean));
  }

  let rendering = false;
  async function renderSettings() {
    const modal = document.querySelector("#sign-in-modal .modal");
    const signedIn = document.getElementById("account-signed-in");
    if (!modal || rendering) return;
    let host = document.getElementById("nx-settings");
    if (!signedIn || signedIn.hidden) {
      if (host) host.remove();
      return;
    }
    rendering = true;
    try {
      if (!host) {
        host = el("div", { id: "nx-settings", class: "modal-body" });
        modal.append(host);
      }
      const parts = await Promise.all([emailSection(), memorySection(), ownerSection()]);
      host.replaceChildren(...parts.filter(Boolean));
    } catch {
      // Settings extras are optional; the rest of the modal keeps working.
    } finally {
      rendering = false;
    }
  }

  /* ---------------------------------------------------------- dashboard */

  function money(value) {
    return `$${Number(value || 0).toFixed(2)}`;
  }

  function shortDay(day) {
    const [, month, date] = day.split("-");
    return `${Number(month)}/${Number(date)}`;
  }

  function chart(title, days, field, format, totalText) {
    const values = days.map((day) => Number(day[field] || 0));
    const max = Math.max(1, ...values);
    const total = values.reduce((a, b) => a + b, 0);
    const bars = el("div", { class: "nx-bars", role: "img", "aria-label": `${title} per day` });
    days.forEach((day, index) => {
      const value = values[index];
      bars.append(
        el("div", { class: "nx-bar", title: `${shortDay(day.day)}: ${format ? format(value) : value}` }, [
          el("span", { style: `height:${Math.max(value ? 4 : 0, Math.round((value / max) * 100))}%` }),
        ]),
      );
    });
    return el("div", { class: "nx-chart" }, [
      el("div", { class: "nx-chart-head" }, [el("span", { text: title }), el("b", { text: totalText || (format ? format(total) : String(total)) })]),
      bars,
      el("div", { class: "nx-axis" }, [el("span", { text: shortDay(days[0].day) }), el("span", { text: "today" })]),
    ]);
  }

  function tile(label, value) {
    return el("div", { class: "nx-tile" }, [el("b", { text: String(value) }), el("span", { text: label })]);
  }

  function openDashboard(initial) {
    const { body } = overlay("Usage", true);
    const draw = (data) => {
      const days = data.days || [];
      const subs = data.subscriptions || {};
      const totals = data.totals || {};
      const email = data.email || {};
      const emailNote = el("p", { class: "nx-msg", hidden: true });
      const emailText =
        email.state === "on" ? "Email is on." : email.state === "down" ? "Email stopped working. Check the setup, then send a test." : "Email is off.";
      const emailButtons = [];
      if (email.configured) {
        emailButtons.push(
          el("button", {
            class: "btn secondary btn-small",
            type: "button",
            text: email.state === "on" ? "Send test email" : "Send test & turn on",
            on: {
              click: async (event) => {
                event.target.disabled = true;
                const result = await call("/owner/email", { method: "POST", body: JSON.stringify({ action: "test" }) });
                message(emailNote, result.data.detail || "", result.ok ? "ok" : "err");
                const fresh = await call("/owner/usage?days=30");
                if (fresh.ok) setTimeout(() => draw(fresh.data), 1500);
              },
            },
          }),
        );
        if (email.state === "on") {
          emailButtons.push(
            el("button", {
              class: "btn secondary btn-small",
              type: "button",
              text: "Turn off",
              on: {
                click: async () => {
                  await call("/owner/email", { method: "POST", body: JSON.stringify({ action: "off" }) });
                  const fresh = await call("/owner/usage?days=30");
                  if (fresh.ok) draw(fresh.data);
                },
              },
            }),
          );
        }
      }
      const vb = data.voice_budget || {};
      const elq = data.elevenlabs || {};
      const fmt = (value) => Number(value || 0).toLocaleString("en-US");
      const voiceBanner = vb.warning
        ? el("p", { class: "nx-msg nx-err", text: `Voice budget warning: ${fmt(vb.used)} of ${fmt(vb.cap)} characters used this month (past ${vb.warn_percent || 80}%). New voice stops starting at ${fmt(vb.limit)}; it resets ${vb.resets_on || "next month"}.` })
        : null;
      const quotaBanner =
        elq.status === "missing_permission"
          ? el("p", { class: "nx-msg nx-err", text: "ElevenLabs quota cannot be read: the API key lacks the user_read permission. Grant user_read to the key to enable the daily quota check." })
          : elq.warn_80 || elq.projected_over || elq.status === "billing_error" || elq.status === "quota_error"
            ? el("p", { class: "nx-msg nx-err", text: `ElevenLabs warning: ${elq.detail || `${fmt(elq.character_count)} of ${fmt(elq.character_limit)} characters used${elq.projected_over ? "; projected month-end or committed allowances exceed the limit — upgrade or top up" : ""}.`}` })
            : null;
      const quotaText =
        elq.status === "ok"
          ? `ElevenLabs account: ${fmt(elq.character_count)} of ${fmt(elq.character_limit)} characters (${elq.used_percent ?? "?"}%, tier ${elq.tier || "unknown"}), resets ${elq.next_reset ? new Date(elq.next_reset).toLocaleDateString() : "unknown"}. Checked ${elq.checked_at ? new Date(elq.checked_at).toLocaleString() : "never"}.`
          : `ElevenLabs quota: ${elq.detail || elq.status || "not checked yet."}`;
      const quotaCheck = el("button", {
        class: "btn secondary btn-small",
        type: "button",
        text: "Check ElevenLabs quota now",
        on: {
          click: async (event) => {
            event.target.disabled = true;
            await call("/owner/elevenlabs", { method: "POST", body: "{}" });
            const fresh = await call("/owner/usage?days=30");
            if (fresh.ok) draw(fresh.data);
          },
        },
      });
      body.replaceChildren(
        el("p", { class: "hint", text: "Last 30 days. Counts only — no one's personal info." }),
        voiceBanner,
        quotaBanner,
        el("section", { class: "nx-section" }, [
          el("h3", { text: "Voice budget" }),
          el("p", { class: "hint", text: `This month: ${fmt(vb.used)} characters sent to ElevenLabs (base pool ${fmt(vb.base_used)}, paid allowances ${fmt(vb.paid_used)} of ${fmt(vb.paid_allowances)} from ${vb.paid_subscriptions || 0} paid subscriptions). Cap ${fmt(vb.cap)}; new voice stops starting at ${fmt(vb.limit)}; resets ${vb.resets_on || ""}.` }),
          el("p", { class: "hint", text: quotaText }),
          el("div", { class: "nx-row" }, [quotaCheck]),
        ]),
        el("div", { class: "nx-tiles" }, [
          tile("accounts", totals.accounts || 0),
          tile("active this week", totals.active_7d || 0),
          tile("Paid subscribers", subs.active || 0),
          tile("new subscribers", subs.new_in_range || 0),
          tile("canceled", (subs.canceled_in_range || 0) + (subs.canceling ? ` (+${subs.canceling} ending)` : "")),
          tile("AI + voice cost (rough)", money((totals.ai_cost_usd || 0) + (totals.voice_cost_usd || 0))),
        ]),
        days.length ? chart("New sign-ups", days, "signups") : null,
        days.length ? chart("Active people", days, "active_users", null, `${totals.active_30d || 0} different people`) : null,
        days.length ? chart("Messages", days, "messages") : null,
        days.length ? chart("New chats", days, "chats") : null,
        days.length ? chart("Talk replies", days, "voice_replies") : null,
        days.length ? chart("AI cost (rough)", days, "ai_cost_usd", money) : null,
        el("section", { class: "nx-section" }, [el("h3", { text: "Email" }), el("p", { class: "hint", text: emailText }), el("div", { class: "nx-row" }, emailButtons), emailNote]),
        el("ul", { class: "nx-notes" }, (data.notes || []).map((note) => el("li", { text: note }))),
      );
    };
    draw(initial);
  }

  /* --------------------------------------------------------------- boot */

  function boot() {
    addForgotLink();
    readLinkFromHash();
    window.addEventListener("hashchange", readLinkFromHash);
    const modal = document.getElementById("sign-in-modal");
    if (modal) {
      new MutationObserver(() => {
        if (!modal.hidden) renderSettings();
      }).observe(modal, { attributes: true, attributeFilter: ["hidden"] });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
