"""Henad's voice: metered read-aloud in the owner's cloned voice.

Text on Henad is always free. Only audio playback spends characters. Each
account gets a one-time 5,000-character free trial (no monthly refill). The
paid plans (Henad Plus, Henad Pro) each include a monthly voice allowance,
so there is nothing else to buy. Checkout builds prices inline in Stripe
test mode and will not charge a real card. Signed-out visitors get no Henad
voice. The owner account is unlimited per user but still counts toward the
global monthly ElevenLabs budget.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from typing import Any

import stripe
from websockets.exceptions import WebSocketException
from websockets.sync.client import connect as websocket_connect

from src.accounts.actor import Actor
from src.voice.alignment import (
    merge_alignments,
    merge_dialogue_alignments,
    parse_alignment,
    parse_dialogue_alignment,
)
from src.voice.config import (
    FALLBACK_MODEL_ID,
    UNIT_CEILINGS,
    VoiceConfig,
    VoicePlan,
    api_key,
    load_voice_config,
    normalize_unit_kind,
    plan_by_id,
    stripe_is_test_mode,
    stripe_secret,
    unit_ceiling,
    voice_enabled,
    webhook_secret,
)
from src.voice.store import ACTIVE_STATUSES, VoiceStore, parse_stamp
from src.voice.text import (
    NORMALIZER_VERSION,
    limit_to_ceiling,
    speech_text,
    split_for_speech,
)
from src.workspace.bindings import StorageError
from src.workspace.errors import WorkspaceError
from src.workspace.service import require_store
from src.workspace.store import SqlError

logger = logging.getLogger("uvicorn.error")

_REFRESH_EVERY = timedelta(minutes=10)
_SUBSCRIPTION_EVENTS = frozenset(
    {
        "checkout.session.completed",
        "invoice.paid",
        "customer.subscription.created",
        "customer.subscription.updated",
        "customer.subscription.deleted",
    }
)

SPEAK_USAGE_KIND = "speak"
PLAN_USAGE_KIND = "plan"

_ELEVENLABS_URL = (
    "https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/with-timestamps"
)
_DIALOGUE_WS_URL = "wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input"
_OUTPUT_FORMAT = "mp3_44100_128"
_SYNTHESIS_TIMEOUT_SECONDS = 60


def voice_store() -> VoiceStore:
    store = require_store()
    return VoiceStore(store.sql, store.blobs)


def _cache_digest(cfg: VoiceConfig, text: str) -> str:
    """Key on the voice, the model, the delivery settings, and the normalized text.

    Old clips were cached from the raw string, so a settings or normalizer
    change must miss that cache instead of replaying a stuttering take.
    """
    material = "\n".join(
        (
            cfg.voice_id,
            cfg.model_id,
            NORMALIZER_VERSION,
            cfg.settings.cache_token(),
            cfg.apply_text_normalization,
            text,
        )
    )
    return hashlib.sha256(material.encode()).hexdigest()


def _tts_body(
    text: str,
    cfg: VoiceConfig,
    *,
    previous_text: str,
    next_text: str,
    previous_request_ids: list[str],
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "text": text,
        "model_id": cfg.model_id,
        "voice_settings": cfg.settings.as_dict(),
        "apply_text_normalization": cfg.apply_text_normalization,
    }
    if previous_text:
        body["previous_text"] = previous_text
    if next_text:
        body["next_text"] = next_text
    if previous_request_ids:
        body["previous_request_ids"] = previous_request_ids[-3:]
    return body


def _id3v2_skip(data: bytes) -> int:
    if len(data) < 10 or data[:3] != b"ID3":
        return 0
    size = (
        ((data[6] & 0x7F) << 21)
        | ((data[7] & 0x7F) << 14)
        | ((data[8] & 0x7F) << 7)
        | (data[9] & 0x7F)
    )
    end = 10 + size
    return end if end <= len(data) else 0


def concat_mp3(parts: list[bytes]) -> bytes:
    """Join same-format MP3 clips. Later ID3 tags are dropped so playback is one stream."""
    if not parts:
        return b""
    audio = bytearray(parts[0])
    for part in parts[1:]:
        audio.extend(part[_id3v2_skip(part) :])
    return bytes(audio)


def upstream_failure(exc: BaseException) -> str:
    """A short, secret-free reason for a failed synthesis call (status and error code)."""
    if isinstance(exc, urllib.error.HTTPError):
        code = ""
        try:
            data = json.loads(exc.read(2000).decode("utf-8", "replace"))
            detail = data.get("detail") if isinstance(data, dict) else None
            if isinstance(detail, dict):
                code = str(detail.get("status") or detail.get("code") or "")
            elif isinstance(detail, str):
                code = detail
        except (ValueError, OSError):
            code = ""
        safe = "".join(ch for ch in code[:60] if ch.isalnum() or ch in " _-.")
        return f"http {exc.code} {safe}".strip()
    return f"{type(exc).__name__}"


def _uses_v4_dialogue(model_id: str) -> bool:
    """Eleven v4 Turbo is served on the Text to Dialogue WebSocket."""
    return str(model_id or "").startswith("eleven_v4")


def _unavailable(reason: str) -> WorkspaceError:
    logger.warning("voice synthesis failed: %s", reason)
    return WorkspaceError(
        502,
        "Henad's voice is temporarily unavailable. Text on the site is unaffected.",
        upstream=reason,
    )


def _synthesize_http_timestamps(
    text: str, cfg: VoiceConfig, key: str
) -> tuple[bytes, dict[str, Any] | None]:
    """Flash and other TTS models: HTTP with-timestamps, one call per chunk."""
    chunks = split_for_speech(text)
    if not chunks:
        raise WorkspaceError(422, "Text to speak must not be empty.")
    url = (
        _ELEVENLABS_URL.format(voice_id=urllib.parse.quote(cfg.voice_id, safe=""))
        + f"?output_format={_OUTPUT_FORMAT}"
    )
    parts: list[bytes] = []
    alignments: list[dict[str, Any] | None] = []
    request_ids: list[str] = []
    for index, chunk in enumerate(chunks):
        previous = chunks[index - 1] if index else ""
        following = chunks[index + 1] if index + 1 < len(chunks) else ""
        body = _tts_body(
            chunk,
            cfg,
            previous_text=previous[-200:],
            next_text=following[:200],
            previous_request_ids=request_ids,
        )
        request = urllib.request.Request(
            url,
            data=json.dumps(body).encode("utf-8"),
            headers={
                "xi-api-key": key,
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(
                request, timeout=_SYNTHESIS_TIMEOUT_SECONDS
            ) as hit:
                payload_raw: bytes = hit.read()
                request_id = hit.headers.get("request-id")
        except (
            urllib.error.HTTPError,
            urllib.error.URLError,
            TimeoutError,
            OSError,
        ) as exc:
            raise _unavailable(upstream_failure(exc)) from exc
        try:
            payload = json.loads(payload_raw.decode("utf-8"))
            encoded = payload.get("audio_base64") if isinstance(payload, dict) else None
            audio = (
                base64.b64decode(encoded, validate=True)
                if isinstance(encoded, str)
                else b""
            )
        except (ValueError, UnicodeDecodeError):
            audio = b""
            payload = {}
        if not audio:
            raise WorkspaceError(
                502,
                "Henad's voice returned no audio. Text on the site is unaffected.",
            )
        parts.append(audio)
        alignments.append(
            parse_alignment(payload) if isinstance(payload, dict) else None
        )
        if isinstance(request_id, str) and request_id.strip():
            request_ids.append(request_id.strip())
    return concat_mp3(parts), merge_alignments(alignments)


def _synthesize_v4_dialogue(
    text: str, cfg: VoiceConfig, key: str
) -> tuple[bytes, dict[str, Any] | None]:
    """Eleven v4 Turbo over the Text to Dialogue WebSocket, with timestamps.

    Docs place ``eleven_v4_turbo`` on this socket, not on the TTS
    with-timestamps or TTS stream endpoints. ``sync_alignment=true`` returns
    character timing on each audio chunk. Style, speed, and speaker boost
    are omitted; v4 accepts stability and similarity only.
    """
    spoken = text.strip()
    if not spoken:
        raise WorkspaceError(422, "Text to speak must not be empty.")
    query = urllib.parse.urlencode(
        {
            "model_id": cfg.model_id,
            "output_format": _OUTPUT_FORMAT,
            "sync_alignment": "true",
            "apply_text_normalization": cfg.apply_text_normalization,
        }
    )
    url = f"{_DIALOGUE_WS_URL}?{query}"
    parts: list[bytes] = []
    alignments: list[dict[str, Any] | None] = []
    deadline = time.monotonic() + _SYNTHESIS_TIMEOUT_SECONDS
    try:
        with websocket_connect(
            url,
            additional_headers={"xi-api-key": key},
            open_timeout=_SYNTHESIS_TIMEOUT_SECONDS,
            close_timeout=5,
        ) as socket:
            socket.send(
                json.dumps(
                    {
                        "voices": [cfg.voice_id],
                        "voice_settings": cfg.settings.as_v4_dict(),
                    }
                )
            )
            socket.send(
                json.dumps(
                    {
                        "inputs": [
                            {
                                "text": spoken,
                                "voice_id": cfg.voice_id,
                                "new_turn": False,
                            }
                        ],
                        "flush": True,
                    }
                )
            )
            socket.send(json.dumps({"close_socket": True}))
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("dialogue synthesis timed out")
                raw = socket.recv(timeout=remaining)
                if isinstance(raw, bytes):
                    raw = raw.decode("utf-8")
                message = json.loads(raw)
                if not isinstance(message, dict):
                    raise ValueError("dialogue reply was not an object")
                if message.get("error") or (
                    message.get("code") and message.get("message")
                ):
                    code = str(message.get("error") or message.get("code") or "")
                    safe = "".join(
                        ch for ch in code[:60] if ch.isalnum() or ch in " _-."
                    )
                    raise _unavailable(f"dialogue {safe}".strip())
                encoded = message.get("audio")
                if isinstance(encoded, str) and encoded:
                    parts.append(base64.b64decode(encoded, validate=True))
                    alignments.append(
                        parse_dialogue_alignment(message.get("alignment"))
                    )
                if message.get("is_final"):
                    break
    except WorkspaceError:
        raise
    except (
        TimeoutError,
        OSError,
        ValueError,
        json.JSONDecodeError,
        WebSocketException,
    ) as exc:
        raise _unavailable(f"{type(exc).__name__}") from exc
    audio = b"".join(parts)
    if not audio:
        raise WorkspaceError(
            502,
            "Henad's voice returned no audio. Text on the site is unaffected.",
        )
    return audio, merge_dialogue_alignments(alignments)


def synthesize_speech_with_alignment(
    text: str, cfg: VoiceConfig
) -> tuple[bytes, dict[str, Any] | None]:
    """Synthesize one reply and keep its character timing.

    Eleven v4 Turbo uses the Text to Dialogue WebSocket with
    ``sync_alignment``. Other models, including the Flash fallback, use the
    HTTP with-timestamps endpoint. If the configured model errors, the call
    retries once on ``eleven_flash_v2_5`` so voice never goes silent.
    A chunk or clip that returns no timing stays untimed, and the page
    estimates word timing from the clip length instead.
    """
    key = api_key()
    if key is None:
        raise WorkspaceError(
            503,
            "Henad's voice is not configured. Everything on the site stays free to read.",
        )
    try:
        if _uses_v4_dialogue(cfg.model_id):
            return _synthesize_v4_dialogue(text, cfg, key)
        return _synthesize_http_timestamps(text, cfg, key)
    except WorkspaceError as exc:
        if cfg.model_id == FALLBACK_MODEL_ID or exc.status in {422, 503}:
            raise
        logger.warning(
            "voice model %s failed (%s); retrying once on %s",
            cfg.model_id,
            exc.upstream or exc.detail,
            FALLBACK_MODEL_ID,
        )
        return _synthesize_http_timestamps(
            text, replace(cfg, model_id=FALLBACK_MODEL_ID), key
        )


def synthesize_speech(text: str, cfg: VoiceConfig) -> bytes:
    """Synthesize one reply to a single MP3 clip (timing discarded)."""
    audio, _alignment = synthesize_speech_with_alignment(text, cfg)
    return audio


# Test doubles replace ``synthesize_speech``; ``speak`` then has audio only
# and the page estimates timing, exactly as for an untimed cached clip.
_SYNTHESIZE_SPEECH = synthesize_speech


def _require_available(cfg: VoiceConfig) -> None:
    if not voice_enabled():
        raise WorkspaceError(
            503,
            "Henad's voice is not available right now. "
            "Everything on the site stays free to read.",
        )


def global_period(now: datetime | None = None, billing_day: int = 1) -> tuple[str, str]:
    """(start, next_start) ISO dates of the monthly global-budget window.

    The window opens on ``billing_day`` (clamped to 1..28 by config). Before
    that day in a month, the window is the one that opened last month.
    """
    at = now or datetime.now(timezone.utc)
    day = min(28, max(1, billing_day))
    start = at.replace(day=day)
    if at.day < day:
        start = (start.replace(day=1) - timedelta(days=1)).replace(day=day)
    if start.month == 12:
        nxt = start.replace(year=start.year + 1, month=1)
    else:
        nxt = start.replace(month=start.month + 1)
    return start.strftime("%Y-%m-%d"), nxt.strftime("%Y-%m-%d")


def _budget_snapshot(store: VoiceStore, cfg: VoiceConfig) -> dict[str, Any]:
    """Effective global budget: base pool plus active paid allowances.

    Paid subscriptions add their full monthly allowance to both the cap and
    the new-unit start threshold. Usage is split by funding: characters a
    paid allowance paid for count against that added capacity, everything
    else (free trials, the owner) against the base pool.
    """
    period, resets = global_period(billing_day=cfg.global_billing_day)
    active = store.active_paid_allowances()
    # Sum the monthly allowance granted to each active paid subscription
    # (60,000 per Plus, 150,000 per Pro at current plan prices).
    allowances = int(active["total_chars"])
    used = store.global_chars(period)
    paid_used = store.global_paid_chars(period)
    cap = cfg.global_base_pool + allowances
    return {
        "period_start": period,
        "resets_on": resets,
        "billing_day": cfg.global_billing_day,
        "used": used,
        "paid_used": paid_used,
        "base_used": max(0, used - paid_used),
        "paid_allowances": allowances,
        "paid_subscriptions": int(active["subscriptions"]),
        "base_pool": cfg.global_base_pool,
        "cap": cap,
        "limit": cfg.global_start_limit + allowances,
        "start_limit_base": cfg.global_start_limit,
        "warn_percent": cfg.global_warn_percent,
        "warn_at": (cap * cfg.global_warn_percent) // 100,
        "warning": store.budget_warning(period) is not None,
    }


def _global_status(store: VoiceStore, cfg: VoiceConfig) -> dict[str, Any]:
    return _budget_snapshot(store, cfg)


def _global_budget_message(cfg: VoiceConfig) -> str:
    _period, resets = global_period(billing_day=cfg.global_billing_day)
    return (
        "Henad's voice has reached this month's site-wide budget, so new "
        f"voice is pausing until {resets}. Text on Henad stays free."
    )


def _plan_for_row(cfg: VoiceConfig, row: dict[str, Any] | None) -> VoicePlan:
    """The catalogue plan a subscriber row belongs to (Plus for old rows)."""
    found = plan_by_id(cfg.plans, str(row.get("plan_id") or "") if row else None)
    return found or cfg.plan


def _member_row(store: VoiceStore, actor: Actor, cfg: VoiceConfig) -> dict[str, int]:
    return store.ensure_account(actor.user_id, cfg.free_chars)


def _iso(stamp: Any) -> str | None:
    """A Stripe unix timestamp as an ISO UTC string."""
    if isinstance(stamp, bool) or not isinstance(stamp, int | float):
        return None
    return datetime.fromtimestamp(int(stamp), tz=timezone.utc).isoformat()


def _plain(value: Any) -> dict[str, Any]:
    """A Stripe object as a plain dict."""
    if isinstance(value, dict) and not hasattr(value, "to_dict"):
        return value
    to_dict = getattr(value, "to_dict", None)
    if callable(to_dict):
        converted = to_dict()
        if isinstance(converted, dict):
            return converted
    return dict(value) if isinstance(value, dict) else {}


def _field(value: Any, name: str) -> Any:
    """A field of a Stripe object, a plain dict, or a stand-in with attributes."""
    if isinstance(value, dict):
        return value.get(name)
    return getattr(value, name, None)


def _subscription_period(sub: dict[str, Any]) -> tuple[Any, Any]:
    """Period bounds live on the subscription or, on newer API versions, its items."""
    start, end = sub.get("current_period_start"), sub.get("current_period_end")
    if start is None or end is None:
        items = (sub.get("items") or {}).get("data") or []
        if items and isinstance(items[0], dict):
            start = items[0].get("current_period_start", start)
            end = items[0].get("current_period_end", end)
    return start, end


def _id_of(value: Any) -> str | None:
    """A Stripe reference that may be an id string or an expanded object."""
    if isinstance(value, str) and value:
        return value
    if isinstance(value, dict) and isinstance(value.get("id"), str):
        return str(value["id"])
    return None


def apply_stripe_subscription(
    store: VoiceStore,
    cfg: VoiceConfig,
    subscription: Any,
    user_id: str | None = None,
) -> str | None:
    """Store a Stripe subscription for its user. Returns the user id, or None."""
    sub = _plain(subscription)
    sub_id = _id_of(sub.get("id"))
    if not sub_id:
        return None
    metadata = sub.get("metadata") or {}
    uid = user_id or metadata.get("nf_user_id")
    if not isinstance(uid, str) or not uid:
        known = store.plan_by_subscription(sub_id)
        uid = str(known["user_id"]) if known else None
    if not uid:
        return None
    start, end = _subscription_period(sub)
    start_iso, end_iso = _iso(start), _iso(end)
    if not start_iso or not end_iso:
        return None
    known = store.plan(uid)
    # Out-of-order guard: a late non-active event (e.g. a delayed
    # customer.subscription.deleted) for an older subscription must not
    # revoke the newer subscription now stored for this user.
    if (
        known
        and known.get("stripe_subscription_id")
        and str(known["stripe_subscription_id"]) != sub_id
        and str(sub.get("status") or "incomplete") not in ACTIVE_STATUSES
    ):
        return None
    plan = (
        plan_by_id(cfg.plans, str(metadata.get("nf_plan_id") or ""))
        or (plan_by_id(cfg.plans, str(known.get("plan_id") or "")) if known else None)
        or cfg.plan
    )
    store.apply_subscription(
        uid,
        customer_id=_id_of(sub.get("customer")),
        subscription_id=sub_id,
        status=str(sub.get("status") or "incomplete"),
        period_start=start_iso,
        period_end=end_iso,
        cancel_at_period_end=bool(
            sub.get("cancel_at_period_end") or sub.get("cancel_at")
        ),
        monthly_chars=plan.monthly_chars,
        plan_id=plan.id,
    )
    return uid


def _refresh_from_stripe(
    store: VoiceStore, cfg: VoiceConfig, row: dict[str, Any]
) -> None:
    """Pull the subscription once its paid period has passed without a renewal event."""
    secret = stripe_secret()
    sub_id = row.get("stripe_subscription_id")
    if secret is None or not sub_id:
        return
    end = parse_stamp(row.get("period_end"))
    updated = parse_stamp(row.get("updated_at"))
    now = datetime.now(timezone.utc)
    if end is None or end > now:
        return
    if updated is not None and now - updated < _REFRESH_EVERY:
        return
    stripe.api_key = secret
    try:
        sub = stripe.Subscription.retrieve(str(sub_id))
        apply_stripe_subscription(store, cfg, sub, str(row["user_id"]))
    except stripe.StripeError:
        logger.warning("Could not refresh a Henad Plus subscription from Stripe")
        store.touch_plan(str(row["user_id"]))


def current_plan(
    store: VoiceStore, cfg: VoiceConfig, user_id: str
) -> dict[str, Any] | None:
    """The subscriber row, renewed from Stripe when a period has quietly rolled over."""
    row = store.plan(user_id)
    if row is None:
        return None
    if row["status"] in ACTIVE_STATUSES:
        _refresh_from_stripe(store, cfg, row)
        row = store.plan(user_id)
    return row


def _plan_summary(row: dict[str, Any] | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {
        "active": row["active"],
        "plan_id": str(row.get("plan_id") or "plus"),
        "status": row["status"],
        "period_end": row["period_end"],
        "cancel_at_period_end": row["cancel_at_period_end"],
        "allowance_total": row["allowance_total"],
        "allowance_remaining": row["allowance_remaining"] if row["active"] else 0,
        "can_manage": bool(row.get("stripe_customer_id")),
    }


def voice_status(actor: Actor | None, config: dict[str, Any] | None) -> dict[str, Any]:
    """Balance, plans, and usage. Signed-out visitors can look, not listen."""
    cfg = load_voice_config(config)
    available = voice_enabled()
    checkout_available = stripe_secret() is not None
    checkout_test_mode = stripe_is_test_mode()
    base: dict[str, Any] = {
        "voice": available,
        "checkout_test_mode": checkout_test_mode,
        "voices": cfg.choices(),
        # Single source of truth for any frontend: every plan with its
        # name, price, monthly characters, and features.
        "plans": cfg.plans_list(),
        "unit_ceilings": dict(UNIT_CEILINGS),
    }
    if actor is None:
        return {
            **base,
            "signed_in": False,
            "owner_unlimited": False,
            "subscribed": False,
            "checkout_available": checkout_available,
            "plan": cfg.plan.as_dict(),
            "message": (
                "Create a free account to hear Henad. Reading the site in text stays free."
            ),
        }
    store = voice_store()
    global_status = _global_status(store, cfg)
    if actor.is_owner:
        return {
            **base,
            "signed_in": True,
            "role": "owner",
            "owner_unlimited": True,
            "subscribed": False,
            "checkout_available": False,
            "plan": cfg.plan.as_dict(),
            "balance": None,
            "global": global_status,
            "message": "The owner account is unlimited.",
            "usage": [],
        }
    row = _member_row(store, actor, cfg)
    sub = current_plan(store, cfg, actor.user_id)
    subscribed = bool(sub and sub["active"])
    own_plan = _plan_for_row(cfg, sub) if subscribed else cfg.plan
    plan_left = sub["allowance_remaining"] if subscribed and sub else 0
    if subscribed:
        message = f"{own_plan.name} includes Henad's voice. Text is always free."
    else:
        plus, pro = cfg.paid_plans[0], cfg.paid_plans[-1]
        message = (
            "Text on Henad is always free. Your free account includes a one-time "
            f"{cfg.free_chars:,}-character voice trial. {plus.name} "
            f"(${plus.price_usd:.0f}/month) adds {plus.monthly_chars:,} voice "
            f"characters every month; {pro.name} (${pro.price_usd:.0f}/month) "
            f"adds {pro.monthly_chars:,}."
        )
    return {
        **base,
        "signed_in": True,
        "role": "member",
        "owner_unlimited": False,
        "subscribed": subscribed,
        "subscription": _plan_summary(sub),
        "checkout_available": checkout_available and not subscribed,
        "plan": own_plan.as_dict(),
        "balance": {
            "free": row["free_remaining"],
            "purchased": row["purchased_remaining"],
            "plan": plan_left,
            "total": row["free_remaining"] + row["purchased_remaining"] + plan_left,
            "spent": row["spent"],
        },
        "global": global_status,
        "usage": store.usage_history(actor.user_id, 20),
        "message": message,
    }


def _out_of_voice(
    cfg: VoiceConfig, sub: dict[str, Any] | None, plan: VoicePlan | None = None
) -> str:
    if sub is not None:
        own = plan or _plan_for_row(cfg, sub)
        renews = str(sub.get("period_end") or "")[:10]
        when = f" It renews on {renews}." if renews else ""
        upgrade = ""
        if own.id == "plus":
            pro = plan_by_id(cfg.plans, "pro")
            if pro is not None:
                upgrade = (
                    f" Or move to {pro.name} (${pro.price_usd:.0f}/month, "
                    f"{pro.monthly_chars:,} characters a month) for more voice now."
                )
        return (
            f"You have used this month's {own.monthly_chars:,} characters of "
            f"Henad's voice on {own.name}.{when}{upgrade} Text on Henad stays free."
        )
    plus, pro = cfg.paid_plans[0], cfg.paid_plans[-1]
    return (
        "Your free voice trial is used up, so voice stops here and text takes "
        f"over. Text on Henad stays free. {plus.name} "
        f"(${plus.price_usd:.0f}/month) includes {plus.monthly_chars:,} voice "
        f"characters every month, and {pro.name} (${pro.price_usd:.0f}/month) "
        f"includes {pro.monthly_chars:,}."
    )


# After the voice allowance runs out, the next voice replies are playful
# instead of silent: first dog barks, then a short two-host skit (one of the
# bundled clips in frontend/skits). Then voice stays locked. Tracked per account
# per allowance period in voice_degraded_units; none of it calls the voice
# service or spends allowance.
#
# Dog barks are on hold (Andrew, Dec 14, 2026: they don't sound right). With the
# barks off, the first playful reply is the skit and the next one locks voice.
# The bark clips and code stay in the repo. Turn the barks back on with
# voice.degraded_barks: true in config/config.yaml, or the environment variable
# NEURAL_FORGE_VOICE_DEGRADED_BARKS=on (the env var wins when set).
DEGRADED_REPLIES = 2
DEGRADED_SKIT_COUNT = 4
DEGRADED_MODES = ("bark", "skit")
DEGRADED_BARKS_DEFAULT = False
DEGRADED_BARKS_ENV = "NEURAL_FORGE_VOICE_DEGRADED_BARKS"
# With barks off, a step-0 row that played the skit stores skit 10 + clip (11-14),
# so it can be told apart from a step-0 row that played the barks (skit 1-4).
DEGRADED_SKIT_MARK = 10


def degraded_barks_enabled(config: dict[str, Any] | None) -> bool:
    """Whether the dog-bark step is on. Off unless config or env turns it on."""
    raw = os.environ.get(DEGRADED_BARKS_ENV, "").strip().lower()
    if raw in {"1", "true", "on", "yes"}:
        return True
    if raw in {"0", "false", "off", "no"}:
        return False
    section = config.get("voice") if isinstance(config, dict) else None
    value = section.get("degraded_barks") if isinstance(section, dict) else None
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.strip():
        return value.strip().lower() in {"1", "true", "on", "yes"}
    return DEGRADED_BARKS_DEFAULT


def _degraded_period_key(sub: dict[str, Any] | None) -> str:
    """The allowance period the playful replies are counted in.

    A subscriber's period is their plan period (a renewal starts a new one);
    everyone else has the one-time free trial, which never refills.
    """
    if sub is not None and sub.get("active"):
        return "plan:" + str(sub.get("period_end") or "open")
    return "trial"


def claim_degraded_reply(
    actor: Actor, unit_id: str | None, config: dict[str, Any] | None
) -> dict[str, Any]:
    """Which playful mode (if any) this out-of-voice reply gets.

    mode is "bark" (first reply), "skit" (second), "locked" (both used: show the
    normal upgrade message) or "none" (not an out-of-allowance reply, so the
    page keeps its usual behaviour). Asking again for the same unit_id returns
    the same answer and never uses a second step.
    """
    cfg = load_voice_config(config)
    detail = ""
    if actor.is_owner or not unit_id or not unit_id.strip():
        return {"mode": "none", "detail": detail}
    unit_id = unit_id.strip()[:80]
    store = voice_store()
    try:
        # A reply that already started speaking is finished in the normal voice.
        if store.unit(unit_id, actor.user_id) is not None:
            return {"mode": "none", "detail": detail}
        row = _member_row(store, actor, cfg)
        sub = current_plan(store, cfg, actor.user_id)
        subscribed = bool(sub and sub["active"])
        plan_left = sub["allowance_remaining"] if subscribed and sub else 0
        if row["free_remaining"] + row["purchased_remaining"] + plan_left > 0:
            return {"mode": "none", "detail": detail}
        detail = _out_of_voice(cfg, sub if subscribed else None)
        claimed = store.claim_degraded_unit(
            actor.user_id,
            unit_id,
            _degraded_period_key(sub if subscribed else None),
            1 + secrets.randbelow(DEGRADED_SKIT_COUNT),
            DEGRADED_REPLIES,
        )
    except (SqlError, StorageError) as exc:
        raise _unavailable_voice() from exc
    if claimed is None:
        return {"mode": "locked", "detail": detail, "remaining": 0}
    step = int(claimed["step"])
    skit = int(claimed["skit"])
    if not degraded_barks_enabled(config):
        if step == 0 and skit <= DEGRADED_SKIT_MARK:
            # A fresh first reply, or a repeat of a bark reply from before the
            # barks were held: it becomes the skit and is marked as one.
            skit = (skit - 1) % DEGRADED_SKIT_COUNT + 1
            store.mark_degraded_skit(actor.user_id, unit_id, skit + DEGRADED_SKIT_MARK)
            skit += DEGRADED_SKIT_MARK
        if step >= 1:
            # The skit already played as the first playful reply: lock now.
            try:
                first = store.degraded_first_skit(
                    actor.user_id, _degraded_period_key(sub if subscribed else None)
                )
            except (SqlError, StorageError) as exc:
                raise _unavailable_voice() from exc
            if first is not None and first > DEGRADED_SKIT_MARK:
                return {"mode": "locked", "detail": detail, "remaining": 0}
        return {
            "mode": "skit",
            "skit": skit - DEGRADED_SKIT_MARK if skit > DEGRADED_SKIT_MARK else skit,
            "barks": False,
            "detail": detail,
            "remaining": 0 if step >= 1 else 1,
        }
    return {
        "mode": DEGRADED_MODES[min(step, len(DEGRADED_MODES) - 1)],
        "skit": skit if step == 1 else None,
        "detail": detail,
        "remaining": max(0, DEGRADED_REPLIES - 1 - step),
    }


def _unavailable_voice() -> WorkspaceError:
    return WorkspaceError(
        503,
        "Henad's voice is temporarily unavailable. Text on the site is unaffected.",
    )


def _count_global(
    store: VoiceStore, cfg: VoiceConfig, chars: int, *, paid_chars: int
) -> None:
    """Count a fresh synthesis globally; warn the owner once at the threshold."""
    before = _budget_snapshot(store, cfg)
    period = str(before["period_start"])
    after_used = store.add_global_chars(period, chars, paid_chars=paid_chars)
    if before["used"] < int(before["warn_at"]) <= after_used:
        if store.record_budget_warning(period, after_used, int(before["cap"])):
            logger.warning(
                "voice global budget at %s%%: %s of %s chars in window %s",
                cfg.global_warn_percent,
                after_used,
                before["cap"],
                period,
            )


def speak(
    actor: Actor,
    text: str,
    config: dict[str, Any] | None,
    voice: str | None = None,
    unit_id: str | None = None,
    unit_kind: str | None = None,
) -> dict[str, Any]:
    """Synthesize (or replay) audio, charging only on a fresh ElevenLabs call.

    ``voice`` picks Henad (the default) or the second voice; both draw on the
    same balance. A *unit* (one reply, one dual-host run, one live exchange)
    is checked once when it starts: at zero balance (or at the global soft
    limit) no voice starts, but a started unit keeps playing past zero up
    to its per-unit ceiling, finishing its current sentence at the ceiling.
    Characters are counted globally only when actually sent to ElevenLabs.
    """
    cfg = load_voice_config(config)
    chosen = cfg.voice_id_for(voice)
    if chosen is None:
        raise WorkspaceError(422, "Pick Henad or " + cfg.alt_voice_name + ".")
    cfg = replace(cfg, voice_id=chosen)
    _require_available(cfg)
    cleaned = speech_text(text)
    if not cleaned:
        raise WorkspaceError(422, "Text to speak must not be empty.")
    kind = normalize_unit_kind(unit_kind)
    ceiling = unit_ceiling(kind)
    store = voice_store()
    digest = _cache_digest(cfg, cleaned)
    try:
        cached = store.cache_get(digest)
        if cached is not None:
            cached_alignment: dict[str, Any] | None = None
            try:
                raw_alignment = store.cache_get_alignment(digest)
                if raw_alignment is not None:
                    parsed = json.loads(raw_alignment.decode("utf-8"))
                    if isinstance(parsed, dict):
                        cached_alignment = parsed
            except (SqlError, StorageError, ValueError, UnicodeDecodeError):
                cached_alignment = None
            return {
                "audio": cached,
                "cached": True,
                "chars": len(cleaned),
                "text": cleaned,
                "alignment": cached_alignment,
                "balance": None if actor.is_owner else store.account(actor.user_id),
            }
        budget = _budget_snapshot(store, cfg)
        unit_row: dict[str, Any] | None = None
        if unit_id:
            unit_row = store.unit(unit_id, actor.user_id)
        starting = unit_row is None
        sub_start: dict[str, Any] | None = None
        if not actor.is_owner:
            sub_start = current_plan(store, cfg, actor.user_id)
        paid_funded = bool(
            sub_start
            and sub_start["active"]
            and int(sub_start["allowance_remaining"]) > 0
        )
        if starting:
            # The one balance check for the whole unit. Paid users start
            # against the capacity their allowance adds, so free use of the
            # base pool never pauses them; everyone else starts against
            # the base pool's start limit.
            if paid_funded:
                if (
                    budget["paid_used"] >= budget["paid_allowances"]
                    or budget["used"] >= budget["cap"]
                ):
                    raise WorkspaceError(429, _global_budget_message(cfg))
            elif budget["base_used"] >= budget["start_limit_base"]:
                raise WorkspaceError(429, _global_budget_message(cfg))
            if not actor.is_owner:
                row = _member_row(store, actor, cfg)
                subscribed = bool(sub_start and sub_start["active"])
                plan_left = (
                    sub_start["allowance_remaining"] if subscribed and sub_start else 0
                )
                total = row["free_remaining"] + row["purchased_remaining"] + plan_left
                if total <= 0:
                    raise WorkspaceError(
                        402,
                        _out_of_voice(cfg, sub_start if subscribed else None),
                    )
            if unit_id:
                unit_row = store.start_unit(unit_id, actor.user_id, kind, ceiling)
        else:
            # In progress: start limits and the balance no longer apply,
            # but the cap (and each pool's end, reserve included) is hard.
            reserve = cfg.global_base_pool - cfg.global_start_limit
            if paid_funded or (sub_start and sub_start["active"]):
                if (
                    budget["paid_used"] >= budget["paid_allowances"] + reserve
                    or budget["used"] >= budget["cap"]
                ):
                    raise WorkspaceError(429, _global_budget_message(cfg))
            elif (
                budget["base_used"] >= cfg.global_base_pool
                or budget["used"] >= budget["cap"]
            ):
                raise WorkspaceError(429, _global_budget_message(cfg))
            ceiling = int(unit_row["ceiling"]) if unit_row else ceiling
        already = int(unit_row["chars"]) if unit_row else 0
        remaining = ceiling - already
        if remaining <= 0:
            raise WorkspaceError(402, _out_of_voice(cfg, None))
        spoken_text = cleaned
        truncated = False
        if len(cleaned) > remaining:
            spoken_text = limit_to_ceiling(cleaned, remaining)
            truncated = True
        if not spoken_text:
            raise WorkspaceError(422, "Text to speak must not be empty.")
    except WorkspaceError:
        raise
    except (SqlError, StorageError) as exc:
        raise _unavailable_voice() from exc
    if synthesize_speech is _SYNTHESIZE_SPEECH:
        audio, alignment = synthesize_speech_with_alignment(spoken_text, cfg)
    else:
        audio, alignment = synthesize_speech(spoken_text, cfg), None
    chars = len(spoken_text)
    try:
        store.cache_put(digest, audio)
        if alignment is not None:
            store.cache_put_alignment(digest, json.dumps(alignment).encode("utf-8"))
        if unit_id:
            store.add_unit_chars(unit_id, actor.user_id, chars)
        if actor.is_owner:
            _count_global(store, cfg, chars, paid_chars=0)
            store.record_usage(
                actor.user_id, SPEAK_USAGE_KIND, chars, cached=False, balance=None
            )
            return {
                "audio": audio,
                "cached": False,
                "chars": chars,
                "text": spoken_text,
                "alignment": alignment,
                "balance": None,
                "truncated": truncated,
                "unit_kind": kind,
            }
        sub = current_plan(store, cfg, actor.user_id)
        subscribed = bool(sub and sub["active"])
        # A started unit may run past zero: spend what is left, plan first,
        # then the free trial, and let the balance land on zero. The part
        # the plan paid for is backed by the capacity that plan adds.
        remainder = chars
        paid_chars = 0
        if subscribed:
            paid_chars = store.spend_plan(actor.user_id, remainder)
            remainder -= paid_chars
        _count_global(store, cfg, chars, paid_chars=paid_chars)
        balance = store.account(actor.user_id)
        if remainder > 0:
            balance, _taken = store.spend_up_to(actor.user_id, remainder)
        store.record_usage(
            actor.user_id, SPEAK_USAGE_KIND, chars, cached=False, balance=balance
        )
        return {
            "audio": audio,
            "cached": False,
            "chars": chars,
            "text": spoken_text,
            "alignment": alignment,
            "balance": balance,
            "truncated": truncated,
            "unit_kind": kind,
        }
    except (SqlError, StorageError):
        return {
            "audio": audio,
            "cached": False,
            "chars": chars,
            "text": spoken_text,
            "alignment": alignment,
            "balance": None,
            "truncated": truncated,
            "unit_kind": kind,
        }


def create_checkout_session(
    plan: VoicePlan, actor: Actor, secret: str, base_url: str
) -> dict[str, str]:
    """Open a Stripe Checkout session for the one plan: a monthly subscription."""
    stripe.api_key = secret
    origin = base_url.rstrip("/")
    owner_meta = {"nf_user_id": actor.user_id, "nf_plan_id": plan.id}
    params: dict[str, Any] = {
        "mode": "subscription",
        "line_items": [
            {
                "quantity": 1,
                "price_data": {
                    "currency": "usd",
                    "unit_amount": int(round(plan.price_usd * 100)),
                    "recurring": {"interval": "month"},
                    "product_data": {
                        "name": plan.name,
                        "description": (
                            f"Henad's voice included: {plan.monthly_chars:,} characters "
                            "every month, plus Debate/Synthesis report exports "
                            "(PDF/Markdown and a share link). Text on Henad is always free."
                        ),
                    },
                },
            }
        ],
        "metadata": owner_meta,
        "subscription_data": {"metadata": owner_meta},
        "client_reference_id": actor.user_id,
        # Stripe fills {CHECKOUT_SESSION_ID}; the app uses it to turn voice on
        # the moment the buyer returns, without waiting for the webhook.
        "success_url": f"{origin}/?subscribed={{CHECKOUT_SESSION_ID}}#voice",
        "cancel_url": f"{origin}/#voice",
        # The connected Stripe account has Managed Payments on by default,
        # which rejects inline price_data unless a product tax_code is set.
        # Disable it on the session, as the one-time checkout did.
        "managed_payments": {"enabled": False},
    }
    if "@" in actor.email and actor.user_id != "owner":
        params["customer_email"] = actor.email
    try:
        session = stripe.checkout.Session.create(**params)
    except stripe.StripeError as exc:
        logger.exception("Stripe checkout session failed")
        raise WorkspaceError(502, _safe_stripe_message(exc)) from exc
    url, session_id = _field(session, "url"), _field(session, "id")
    if not url or not session_id:
        raise WorkspaceError(502, "Stripe did not return a checkout URL.")
    return {"id": str(session_id), "url": str(url)}


def _safe_stripe_message(exc: stripe.StripeError) -> str:
    """Surface Stripe's public error text without leaking keys or payloads."""
    raw = ""
    user = getattr(exc, "user_message", None)
    if isinstance(user, str) and user.strip():
        raw = user.strip()
    else:
        body = getattr(exc, "json_body", None) or {}
        error = body.get("error") if isinstance(body, dict) else None
        if isinstance(error, dict) and isinstance(error.get("message"), str):
            raw = error["message"].strip()
        elif exc.args:
            raw = str(exc.args[0]).strip()
    raw = re.sub(r"(sk|rk|pk|whsec)_([a-zA-Z]+_)?[A-Za-z0-9]+", r"\1_[REDACTED]", raw)
    if not raw:
        return "Stripe could not start checkout. Try again in a moment."
    return f"Stripe could not start checkout: {raw}"


def create_checkout(
    actor: Actor,
    config: dict[str, Any] | None,
    base_url: str,
    plan_id: str | None = None,
) -> dict[str, Any]:
    """A Subscribe button per paid plan, each one Stripe Checkout (inline price)."""
    cfg = load_voice_config(config)
    plan = plan_by_id(cfg.plans, plan_id) if plan_id else cfg.plan
    if plan is None or plan.price_usd <= 0:
        raise WorkspaceError(422, "Pick Henad Plus or Henad Pro.")
    if actor.is_owner:
        raise WorkspaceError(409, "The owner account already has unlimited voice.")
    secret = stripe_secret()
    if secret is None:
        return {
            "available": False,
            "detail": (
                f"Subscribing to {plan.name} is coming soon. "
                "Text on the site stays free."
            ),
        }
    if not base_url:
        raise WorkspaceError(503, "Checkout is missing a public site URL.")
    try:
        sub = current_plan(voice_store(), cfg, actor.user_id)
    except (SqlError, StorageError) as exc:
        raise _unavailable_voice() from exc
    if sub is not None and sub["active"]:
        current = _plan_for_row(cfg, sub)
        raise WorkspaceError(
            409, f"You are already subscribed to {current.name}. Voice is included."
        )
    session = create_checkout_session(plan, actor, secret, base_url)
    return {
        "available": True,
        "id": session["id"],
        "url": session["url"],
        "plan": plan.as_dict(),
    }


def create_portal(
    actor: Actor, config: dict[str, Any] | None, base_url: str
) -> dict[str, Any]:
    """Stripe's customer portal: update the card, or cancel."""
    load_voice_config(config)
    secret = stripe_secret()
    if secret is None or not base_url:
        raise WorkspaceError(503, "Subscription management is not available right now.")
    try:
        row = voice_store().plan(actor.user_id)
    except (SqlError, StorageError) as exc:
        raise _unavailable_voice() from exc
    customer = row.get("stripe_customer_id") if row else None
    if not customer:
        raise WorkspaceError(404, "There is no subscription on this account yet.")
    stripe.api_key = secret
    try:
        portal = stripe.billing_portal.Session.create(
            customer=str(customer), return_url=f"{base_url.rstrip('/')}/#voice"
        )
    except stripe.StripeError as exc:
        logger.exception("Stripe portal session failed")
        raise WorkspaceError(502, _safe_stripe_message(exc)) from exc
    url = _field(portal, "url")
    if not url:
        raise WorkspaceError(502, "Stripe did not return a portal URL.")
    return {"url": str(url)}


def sync_checkout(
    actor: Actor, session_id: str | None, config: dict[str, Any] | None
) -> dict[str, Any]:
    """Turn voice on right after checkout, without waiting for the webhook.

    Stripe is asked for the session itself, so a made-up session id gets
    nothing: it must belong to this account and be a completed subscription.
    """
    cfg = load_voice_config(config)
    secret = stripe_secret()
    store = voice_store()
    if session_id and secret is not None and not actor.is_owner:
        stripe.api_key = secret
        try:
            session = _plain(stripe.checkout.Session.retrieve(session_id))
        except stripe.StripeError as exc:
            raise WorkspaceError(404, "That checkout session was not found.") from exc
        owner = (session.get("metadata") or {}).get("nf_user_id")
        if (
            owner == actor.user_id
            and session.get("mode") == "subscription"
            and session.get("status") == "complete"
        ):
            sub_id = _id_of(session.get("subscription"))
            if sub_id:
                try:
                    sub = stripe.Subscription.retrieve(sub_id)
                except stripe.StripeError as exc:
                    raise WorkspaceError(
                        502, "Stripe could not confirm the subscription yet."
                    ) from exc
                apply_stripe_subscription(store, cfg, sub, actor.user_id)
    return voice_status(actor, config)


def _invoice_subscription_id(invoice: dict[str, Any]) -> str | None:
    """Invoices name their subscription directly or, on newer API versions, under parent."""
    direct = _id_of(invoice.get("subscription"))
    if direct:
        return direct
    parent = invoice.get("parent") or {}
    details = parent.get("subscription_details") or {}
    return _id_of(details.get("subscription"))


def handle_webhook(
    payload: bytes, signature: str | None, config: dict[str, Any] | None
) -> dict[str, Any]:
    """Keep subscriptions current. The Stripe signature must verify first."""
    secret = webhook_secret()
    if secret is None:
        raise WorkspaceError(503, "Subscriptions are not configured.")
    if not signature:
        raise WorkspaceError(400, "Missing Stripe signature header.")
    try:
        stripe.Webhook.construct_event(payload, signature, secret)
    except stripe.SignatureVerificationError as exc:
        raise WorkspaceError(400, "Invalid Stripe signature.") from exc
    except ValueError as exc:
        raise WorkspaceError(400, "Invalid webhook payload.") from exc
    try:
        event = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise WorkspaceError(400, "Invalid webhook payload.") from exc
    if not isinstance(event, dict):
        return {"status": "ignored"}
    kind = event.get("type")
    obj = event.get("data", {}).get("object", {})
    if not isinstance(obj, dict) or kind not in _SUBSCRIPTION_EVENTS:
        return {"status": "ignored"}
    cfg = load_voice_config(config)
    store = voice_store()
    stripe.api_key = stripe_secret() or ""
    try:
        if kind in {
            "customer.subscription.created",
            "customer.subscription.updated",
            "customer.subscription.deleted",
        }:
            user_id = apply_stripe_subscription(store, cfg, obj)
        else:
            if kind == "checkout.session.completed":
                if obj.get("mode") != "subscription":
                    return {"status": "ignored"}
                sub_id = _id_of(obj.get("subscription"))
                hint = (obj.get("metadata") or {}).get("nf_user_id")
            else:  # invoice.paid: a renewal
                sub_id = _invoice_subscription_id(obj)
                hint = None
            if not sub_id:
                return {"status": "ignored"}
            sub = stripe.Subscription.retrieve(sub_id)
            user_id = apply_stripe_subscription(
                store, cfg, sub, hint if isinstance(hint, str) else None
            )
    except stripe.StripeError as exc:
        # Stripe retries on a 5xx, so a transient lookup failure heals itself.
        raise WorkspaceError(
            502, "Could not read the subscription from Stripe."
        ) from exc
    if user_id is None:
        return {"status": "ignored"}
    return {"status": "updated", "user_id": user_id}
