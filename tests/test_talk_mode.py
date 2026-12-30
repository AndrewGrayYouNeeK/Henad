"""Talk mode frontend contracts — keep the listen/answer/speak loop reliable."""

from __future__ import annotations

from src.utils.paths import REPO_ROOT

APP_JS = REPO_ROOT / "frontend" / "app.js"


def _talk_section(source: str) -> str:
    start = source.index(
        "/* --------------------------------------------------------------- talk mode */"
    )
    end = source.index(
        "/* ------------------------------------------------------------------ voice */",
        start,
    )
    return source[start:end]


def test_talk_playback_rate_stays_at_natural_speed() -> None:
    source = APP_JS.read_text(encoding="utf-8")
    assert "const TALK_PLAYBACK_RATE = 1.0;" in source
    assert "playbackRate: TALK_PLAYBACK_RATE" in source
    assert "audio.playbackRate = TALK_PLAYBACK_RATE;" in source
    assert "audio.defaultPlaybackRate = TALK_PLAYBACK_RATE;" in source


def test_talk_mode_keeps_playback_from_hanging() -> None:
    section = _talk_section(APP_JS.read_text(encoding="utf-8"))
    assert "function waitForTalkPlayback" in section
    assert 'addEventListener("ended", onEnded)' in section
    assert 'addEventListener("error", onError)' in section
    assert "TALK_PLAYBACK_PAD_MS" in section
    assert "TALK_PLAYBACK_MAX_MS" in section
    assert 'finish("timeout")' in section
    assert 'addEventListener("pause"' not in section
    assert "clearTalkObjectUrl" in section


def test_talk_mode_unlocks_audio_during_the_talk_tap() -> None:
    section = _talk_section(APP_JS.read_text(encoding="utf-8"))
    assert "function unlockTalkAudio" in section
    assert "function ensureTalkPlayer" in section
    assert "TALK_SILENT_WAV" in section
    assert "data:audio/wav;base64," in section
    assert "unlockTalkAudio();" in section
    assert "ensureTalkPlayer()" in section
    assert "TALK_PLAYBACK_BLOCKED" in section
    assert "NotAllowedError" in section


def test_talk_mode_starts_recognition_inside_the_gesture() -> None:
    section = _talk_section(APP_JS.read_text(encoding="utf-8"))
    assert "function abortTalkRecognition" in section
    assert "abortTalkRecognition();" in section
    assert "startListening({ immediate: true })" in section
    assert "options.immediate" in section
    assert "TALK_RESTART_MS" in section
    assert "TALK_AFTER_SPEECH_MS = 550" in section


def test_talk_mode_surfaces_auth_and_voice_failures() -> None:
    section = _talk_section(APP_JS.read_text(encoding="utf-8"))
    assert "TALK_SIGN_IN" in section
    assert "TALK_NO_CREDIT" in section
    assert "TALK_VOICE_FAILED" in section
    assert (
        "response.status === 401 || response.status === 402 || response.status === 429"
        in section
    )
    assert "tellTalkVoiceIssue(TALK_VOICE_FAILED)" in section
    assert "tellTalkVoiceIssue(TALK_PLAYBACK_BLOCKED)" in section


def test_talk_mode_speaks_only_the_final_answer() -> None:
    source = APP_JS.read_text(encoding="utf-8")
    assert "One moment — checking…" in source
    section = _talk_section(source)
    assert "await speakTalkTurn(answerText)" in section
    assert "await handleQuestion(question)" in section
    assert "One moment — checking…" not in section
    # Streamed Talk starts TTS on the first complete sentence and keeps barge-in.
    assert "async function consumeTalkStream" in source
    assert "payload.stream = true" in source
    assert 'entry.stage === "sentence"' in source
    assert "function bargeInTalk" in section
    assert "stopTalkAudio();" in section


def test_unhinged_mode_wiring_is_unchanged_by_talk_fixes() -> None:
    source = APP_JS.read_text(encoding="utf-8")
    html = (REPO_ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'id="unhinged-toggle"' in html
    assert "Unhinged" in html
    assert "neuralForgeChatMode" in source
    assert (
        "Unhinged is on. Ask anything. I'll roast the forecast and keep every number exact."
        in source
    )
    assert "payload.facts = facts" in source
    assert 'mode === "unhinged"' in source


def test_talk_mode_defaults_on_for_phones_and_stays_manual_on_desktop() -> None:
    source = APP_JS.read_text(encoding="utf-8")
    section = _talk_section(source)
    html = (REPO_ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    css = (REPO_ROOT / "frontend" / "styles.css").read_text(encoding="utf-8")
    assert "function isPhoneSurface" in section
    assert "function isAppWrapper" in section
    assert "(pointer: coarse)" in section
    assert "(max-width: 900px)" in section
    assert "userAgent" in section
    assert "window.Capacitor" in section
    assert "neuralForgeTalkPref" in source
    assert "function shouldAutoArmTalk" in section
    assert 'talkPreference() !== "off"' in section
    assert "orb-disconnect" in html
    assert "function armTalkForPhone" in section
    assert "function startTalkFromGesture" in section
    assert "function talkGestureRequired" not in section
    assert "event.isTrusted !== true" in section
    assert "userActivation" not in section
    assert "function disarmTalk" in section
    assert "armTalkForPhone();" in source
    assert 'id="talk-start-overlay"' in html
    assert "Tap to start talking" in html
    assert 'id="talk-start-dismiss"' in html
    assert "Not now" in html
    assert 'id="talk-status"' in html
    assert "Talk is on. Tap anywhere to start listening." in section
    # Phones start Talk on an activation tap (pointerup / touchend / click), never on
    # pointerdown: iPhone Safari refuses sound and AudioContext from a touch pointerdown.
    assert (
        'const TALK_AUTO_START_EVENTS = ["pointerup", "touchend", "click"];' in section
    )
    assert 'addEventListener("pointerdown", onTalkAutoStartPointer' not in section
    assert "onTalkAutoStartFocus" not in section
    assert 'data-state="armed"' in css or '.mode-pill[data-state="armed"]' in css
    # Desktop keeps the manual Talk click path and does not auto-arm.
    assert "function onTalkClick" in section
    assert "Prime audio synchronously on the click path before any await." in section
    assert "shouldAutoArmTalk" in section


def test_talk_mode_remembers_phone_off_switch_and_keeps_unhinged_alone() -> None:
    source = APP_JS.read_text(encoding="utf-8")
    section = _talk_section(source)
    assert "disarmTalk({ persist: true })" in section
    assert 'setTalkPreference("off")' in section
    assert 'setTalkPreference("on")' in section
    assert "talk.armed && !talk.active" in section
    # Voice / credit / model behavior stays in the existing Talk helpers.
    assert "function speakTalkTurn" in section
    assert "TALK_NO_CREDIT" in section
    assert "TALK_SIGN_IN" in section
    assert "lottery" not in source.lower()


def test_there_is_no_listen_button_and_henad_speaks_on_its_own() -> None:
    source = APP_JS.read_text(encoding="utf-8")
    css = (REPO_ROOT / "frontend" / "styles.css").read_text(encoding="utf-8")
    assert "speak-btn" not in source and "speak-btn" not in css
    assert "Listen to this reply" not in source
    assert "speakMessage" not in source
    section = _talk_section(source)
    # Replies typed while Talk is on are spoken too.
    assert "speakTalkTurn(replyText)" in source
    # Audio is unlocked during the Talk tap.
    assert "unlockTalkAudio();" in section


def test_typed_answers_auto_speak_after_the_send_gesture() -> None:
    source = APP_JS.read_text(encoding="utf-8")
    section = _talk_section(source)
    # First tap/send unlocks the same audio element Talk uses, including iPhone.
    assert (
        "Unlock autoplay inside the send tap/Enter gesture so typed answers can speak."
        in source
    )
    assert "chat-form" in source
    assert (
        'chatSendBtn.addEventListener("pointerup", () => unlockTalkAudio())' in source
    )
    assert 'chatSendBtn.addEventListener("pointerdown"' not in source
    # Hosts speak typed answers even when Talk mode is off.
    assert "function beginReplySpeech" in source
    assert "function speechIsLive" in source
    assert "const playlist = createTalkPlaylist();" in source
    assert "talk.active ? createTalkPlaylist() : null" not in source
    # Guests never auto-speak: voice is account-only.
    assert (
        'if (replyText && !isGuest() && (!talk.active || talk.state === "listening"))'
        in source
    )
    # Speak helpers no longer bail out just because Talk is off.
    assert 'if (!speechIsLive(mine)) return "stale";' in section
    assert 'if (!talk.active || mine !== talk.turn) return "stale";' not in section
    # Owner / ordinary voice budget still goes through /voice/speak, not the AI cap.
    assert 'The daily "voice is resting" line never mutes it.' in section


def test_talk_mode_hears_through_the_mic_not_only_browser_recognition() -> None:
    section = _talk_section(APP_JS.read_text(encoding="utf-8"))
    assert "function talkMicSupported" in section
    assert "function openTalkMic" in section
    assert "function closeTalkMic" in section
    assert "/agent/transcribe" in section
    assert "audio/wav" in section
    assert "createScriptProcessor" in section
    assert "echoCancellation: true" in section
    # The AudioContext is created before any await so iPhone allows it.
    open_mic = section[section.index("async function openTalkMic") :]
    assert open_mic.index("new AudioCtx()") < open_mic.index("await navigator")
    # The mic is closed whenever Talk stops.
    stop = section[section.index("function stopTalk()") :]
    assert "closeTalkMic();" in stop[:400]
    # Phones arm Talk when the mic works, even without built-in recognition.
    assert "if (!talkCanHear()) return;" in section


def test_talk_mode_falls_back_to_text_when_voice_runs_out() -> None:
    section = _talk_section(APP_JS.read_text(encoding="utf-8"))
    assert "TALK_VOICE_CAPPED" in section
    assert "response.status === 429" in section
    assert "talk.voiceOff = true" in section
    assert "VOICE_GLOBAL_BUDGET_MESSAGE" in section


def test_audio_unlocks_only_on_real_activation_taps_for_iphone() -> None:
    section = _talk_section(APP_JS.read_text(encoding="utf-8"))
    # Activation events only; a touch pointerdown never counts on iPhone Safari.
    assert (
        'const AUDIO_GESTURE_EVENTS = ["touchend", "pointerup", "click", "keydown"];'
        in section
    )
    assert "function onAudioGesture" in section
    assert "document.addEventListener(type, onAudioGesture" in section
    unlock = section[
        section.index("function unlockTalkAudio") : section.index(
            "function onAudioGesture"
        )
    ]
    # Unlock unmuted (a muted play succeeds without a tap and unlocks nothing),
    # latch only on success, and never cut off a host clip already playing.
    assert "audio.muted = true" not in unlock
    assert "talk.audioUnlocked = true" in unlock
    assert "if (talk.audio === audio) return;" in unlock
    assert "if (audio.src === TALK_SILENT_WAV)" in unlock
    # A blocked clip lets the next tap unlock again.
    assert (
        "talk.audioUnlocked = false;\n    tellTalkVoiceIssue(TALK_PLAYBACK_BLOCKED);"
        in section
    )
    # The silent clip has a real sample (a zero-sample WAV is not playable on WebKit).
    assert "UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQIAAAAAAA==" in section


def test_daily_limit_notice_shows_once_and_mutes_voice() -> None:
    source = APP_JS.read_text(encoding="utf-8")
    # The lite-lane notice is a UI notice, shown once per reset, not a host reply.
    notice = source[source.index("function showLimitNotice") :]
    assert "limit-notice" in notice[:900]
    assert "LIMIT_NOTICE_KEY" in notice[:900]
    assert 'addMessage("assistant"' not in notice[:900]
    # Voice stays off for a limited account until the daily reset.
    section = _talk_section(source)
    assert "talk.voiceOff || voiceLimitedNow()" in section
    # A leftover daily-chat stamp must not mute the unlimited owner, or Talk
    # and Both/Dual never request /voice/speak after he signs in.
    limited = source[
        source.index("function voiceLimitedNow") : source.index(
            "function rememberChatLimit"
        )
    ]
    assert "isVerifiedOwner()" in limited
    assert "return false" in limited
    assert "function clearOwnerChatLimit" in source
    assert "clearOwnerChatLimit();" in source


def test_both_and_dual_json_speak_every_host() -> None:
    source = APP_JS.read_text(encoding="utf-8")
    ask = source[
        source.index("async function askLive") : source.index("function isMultiStepAsk")
    ]
    # Streamed Both can still fall back to JSON. Dual/hosts bodies carry a lead
    # `text`, so they must be handled before the single-host normalize path.
    assert ask.index("duoOrDualFromJson(data)") < ask.index(
        "normalizeAskResult(data, facts)"
    )
    assert "duoOrDualFromJson(agentResult)" in ask
    helper = source[
        source.index("async function duoOrDualFromJson") : source.index(
            "function normalizeAskResult"
        )
    ]
    assert "data.dual && window.henadDual" in helper
    assert "Array.isArray(data.hosts)" in helper
    assert "view.spoken" in helper
    dual = (APP_JS.parent / "dual.js").read_text(encoding="utf-8")
    assert "view.spoken = window.henadSpeakHosts(lines);" in dual


def test_one_failed_clip_does_not_silence_the_rest_of_a_run() -> None:
    """A flaky voice clip is retried once and skipped; only repeated failures stop the run."""
    source = APP_JS.read_text(encoding="utf-8")
    assert "VOICE_FAIL_LIMIT" in source
    assert "VOICE_RETRY_MS" in source
    assert "voiceFailStreak" in source
    # Both queues move on to the next turn after a lone error.
    assert (
        source.count('outcome === "error" && talk.voiceFailStreak < VOICE_FAIL_LIMIT')
        == 2
    )
    # Upstream 5xx gets one more try before it counts.
    assert "response.ok || response.status < 500" in source
