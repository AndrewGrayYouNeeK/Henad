"""Henad voice settings. Environment overrides config ``voice:`` which overrides defaults."""

from __future__ import annotations

import os
import urllib.parse
from dataclasses import dataclass, replace
from typing import Any

# Andrew's professional voice clone, shown to listeners as "Henad".
DEFAULT_VOICE_ID = "QMnwdN2oOwNXPcl9oXIl"

# The second choice: Andrew's ElevenLabs voice "Nous", used for the co-host.
# Both voices share the same character quota.
DEFAULT_ALT_VOICE_ID = "0zA1BzlspMnbYnY0uY0n"
DEFAULT_ALT_VOICE_NAME = "Nous"
GQ_KEY = "gq"
ALT_KEY = "female"

VOICE_ID_ENV = "NEURAL_FORGE_VOICE_ID"
MODEL_ID_ENV = "NEURAL_FORGE_VOICE_MODEL_ID"
# Both hosts speak with Eleven v4 Turbo. Flash v2.5 is the one-shot fallback
# if a v4 Turbo request errors, so voice never goes silent.
DEFAULT_MODEL_ID = "eleven_v4_turbo"
FALLBACK_MODEL_ID = "eleven_flash_v2_5"
FREE_CHARS_ENV = "NEURAL_FORGE_VOICE_FREE_CHARS"
ENABLED_ENV = "NEURAL_FORGE_VOICE_ENABLED"
PLAN_CHARS_ENV = "NEURAL_FORGE_VOICE_PLAN_CHARS"
PRO_CHARS_ENV = "NEURAL_FORGE_VOICE_PRO_CHARS"
GLOBAL_BASE_POOL_ENV = "NEURAL_FORGE_VOICE_GLOBAL_BASE_POOL"
GLOBAL_START_LIMIT_ENV = "NEURAL_FORGE_VOICE_GLOBAL_START_LIMIT"
GLOBAL_WARN_PERCENT_ENV = "NEURAL_FORGE_VOICE_GLOBAL_WARN_PERCENT"
GLOBAL_BILLING_DAY_ENV = "NEURAL_FORGE_VOICE_GLOBAL_BILLING_DAY"

_API_KEY_ENV = "ELEVENLABS_API_KEY"
_STRIPE_SECRET_ENV = "STRIPE_SECRET_KEY"
_STRIPE_WEBHOOK_SECRET_ENV = "STRIPE_WEBHOOK_SECRET"
_PUBLIC_URL_ENV = "NEURAL_FORGE_PUBLIC_URL"


# Paid plans. Henad's voice is included with each: a monthly allowance of
# characters, with no add-ons to buy. ElevenLabs Flash v2.5 costs about $0.04
# per 1,000 characters, so the Plus allowance costs at most about $2.40 a month
# against a $9.00 subscription and Pro at most about $6.00 against $19.00.
# Replayed clips come from the cache and cost nothing. Every value is
# configurable in config.yaml ``voice.plans:`` or by environment. This list is
# the single source of truth: /voice/status exposes it as ``plans`` so any
# frontend (including the plans popup) renders exactly what is sold here.
@dataclass(frozen=True)
class VoicePlan:
    """One voice plan: Free (one-time trial), Henad Plus, or Henad Pro."""

    id: str = "plus"
    name: str = "Henad Plus"
    monthly_chars: int = 60_000
    price_usd: float = 9.0
    trial_chars: int = 0
    features: tuple[str, ...] = ()

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "monthly_chars": self.monthly_chars,
            "price_usd": self.price_usd,
            "interval": "month",
            "trial_chars": self.trial_chars,
            "features": list(self.features),
        }


FREE_PLAN = VoicePlan(
    id="free",
    name="Free",
    monthly_chars=0,
    price_usd=0.0,
    trial_chars=5_000,
    features=(
        "Text on Henad is always free",
        "5,000 voice characters, one time (no monthly refill)",
        "Both hosts in text",
    ),
)
DEFAULT_PLAN = VoicePlan(
    features=(
        "60,000 voice characters every month",
        "Both hosts in voice (Henad and Nous share the allowance)",
        "Debate/Synthesis report exports (PDF/Markdown and a share link)",
        "Text on Henad is always free",
    ),
)
PRO_PLAN = VoicePlan(
    id="pro",
    name="Henad Pro",
    monthly_chars=150_000,
    price_usd=19.0,
    features=(
        "150,000 voice characters every month",
        "Both hosts in voice (Henad and Nous share the allowance)",
        "Debate/Synthesis report exports (PDF/Markdown and a share link)",
        "Text on Henad is always free",
    ),
)
PAID_PLANS: tuple[VoicePlan, ...] = (DEFAULT_PLAN, PRO_PLAN)
ALL_PLANS: tuple[VoicePlan, ...] = (FREE_PLAN, DEFAULT_PLAN, PRO_PLAN)


def plan_by_id(plans: tuple[VoicePlan, ...], plan_id: str | None) -> VoicePlan | None:
    """The plan with ``plan_id`` in ``plans``, or None."""
    if not plan_id:
        return None
    for plan in plans:
        if plan.id == plan_id:
            return plan
    return None


# Finish-what-you-started units. The balance (and the global budget) is
# checked once, when a unit starts; a started unit may run past zero up to
# its ceiling, finishing its current sentence at the ceiling.
UNIT_CEILINGS: dict[str, int] = {
    "single": 4_000,
    "fast": 4_000,
    "speaker": 4_000,
    "expert": 6_000,
    "both": 6_000,
    "debate": 12_000,
    "collaborative": 12_000,
    "synthesis": 12_000,
    "podcast": 12_000,
    "dual": 12_000,
    "live": 4_000,
    "talk": 4_000,
}
DEFAULT_UNIT_KIND = "single"


def normalize_unit_kind(kind: str | None) -> str:
    """A known unit kind, falling back to a single reply."""
    key = str(kind or "").strip().lower()
    return key if key in UNIT_CEILINGS else DEFAULT_UNIT_KIND


def unit_ceiling(kind: str | None) -> int:
    return UNIT_CEILINGS[normalize_unit_kind(kind)]


@dataclass(frozen=True)
class VoiceSettings:
    """ElevenLabs delivery settings.

    High stability and no style exaggeration keep every word crisp (no slur or
    drift), high similarity keeps it sounding like Andrew, and speed 1.0 is
    ElevenLabs' default conversational pace for both Henad and Nous.
    """

    stability: float = 0.75
    similarity_boost: float = 0.9
    style: float = 0.0
    use_speaker_boost: bool = True
    speed: float = 1.0

    def as_dict(self) -> dict[str, Any]:
        return {
            "stability": self.stability,
            "similarity_boost": self.similarity_boost,
            "style": self.style,
            "use_speaker_boost": self.use_speaker_boost,
            "speed": self.speed,
        }

    def as_v4_dict(self) -> dict[str, Any]:
        """Eleven v4 accepts stability and similarity only.

        Style, speed, and speaker boost are not v4 settings. Similarity is
        named ``similarity`` on the Text to Dialogue API.
        """
        return {
            "stability": self.stability,
            "similarity": self.similarity_boost,
        }

    def cache_token(self) -> str:
        boost = "1" if self.use_speaker_boost else "0"
        return (
            f"{self.stability}:{self.similarity_boost}:{self.style}:"
            f"{boost}:{self.speed}"
        )


@dataclass(frozen=True)
class VoiceConfig:
    """Resolved Henad voice limits and catalogue."""

    voice_id: str = DEFAULT_VOICE_ID
    alt_voice_id: str = DEFAULT_ALT_VOICE_ID
    alt_voice_name: str = DEFAULT_ALT_VOICE_NAME
    model_id: str = DEFAULT_MODEL_ID
    free_chars: int = 5_000
    # Global ElevenLabs budget guard (characters actually sent, cached
    # replays excluded). The monthly cap grows with paying subscribers:
    # cap = global_base_pool + sum of active paid monthly allowances, and
    # no new unit starts at/above global_start_limit + the same allowances
    # (the gap is the reserve that lets in-progress units finish). Free
    # trials and the owner draw from the base pool; paid users draw first
    # from their own allowance, backed by the capacity it adds. The window
    # resets monthly on ``global_billing_day``; the owner is warned once
    # per window at ``global_warn_percent`` of the cap.
    global_base_pool: int = 1_250_000
    global_start_limit: int = 1_100_000
    global_warn_percent: float = 80.0
    global_billing_day: int = 1
    plan: VoicePlan = DEFAULT_PLAN
    plans: tuple[VoicePlan, ...] = ALL_PLANS
    settings: VoiceSettings = VoiceSettings()
    apply_text_normalization: str = "on"

    @property
    def paid_plans(self) -> tuple[VoicePlan, ...]:
        return tuple(plan for plan in self.plans if plan.price_usd > 0)

    def plan_for(self, plan_id: str | None) -> VoicePlan | None:
        return plan_by_id(self.plans, plan_id)

    def plans_list(self) -> list[dict[str, Any]]:
        """The plan catalogue (name, price, monthly chars, features) for any frontend."""
        return [plan.as_dict() for plan in self.plans]

    def choices(self) -> list[dict[str, str]]:
        """The voices a person can pick from. Henad is always first, the default."""
        return [
            {"key": GQ_KEY, "name": "Henad"},
            {"key": ALT_KEY, "name": self.alt_voice_name},
        ]

    def voice_id_for(self, key: str | None) -> str | None:
        """ElevenLabs voice id for a picker key, or None when the key is unknown."""
        if key is None or key == "" or key == GQ_KEY:
            return self.voice_id
        if key == ALT_KEY:
            return self.alt_voice_id
        return None

    def as_dict(self) -> dict[str, Any]:
        return {
            "voice_id": self.voice_id,
            "alt_voice_id": self.alt_voice_id,
            "free_chars": self.free_chars,
            "global_base_pool": self.global_base_pool,
            "global_start_limit": self.global_start_limit,
            "global_warn_percent": self.global_warn_percent,
            "global_billing_day": self.global_billing_day,
            "unit_ceilings": dict(UNIT_CEILINGS),
            "plan": self.plan.as_dict(),
            "plans": self.plans_list(),
        }


def api_key() -> str | None:
    """The ElevenLabs key. Never hard-coded; only from the environment."""
    raw = os.environ.get(_API_KEY_ENV, "").strip()
    return raw or None


def stripe_secret() -> str | None:
    raw = os.environ.get(_STRIPE_SECRET_ENV, "").strip()
    return raw or None


def stripe_is_test_mode() -> bool:
    """True only when a Stripe test secret is configured. Never logs the secret."""
    secret = stripe_secret()
    return secret is not None and secret.startswith("sk_test_")


def webhook_secret() -> str | None:
    raw = os.environ.get(_STRIPE_WEBHOOK_SECRET_ENV, "").strip()
    return raw or None


# Hosts that must not be sent to Stripe as success/cancel URLs.
_INTERNAL_HOSTS = {"0.0.0.0", "bindings.neuralforge", "::", "[::]"}
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1", "[::1]"}


def public_base_url() -> str | None:
    raw = os.environ.get(_PUBLIC_URL_ENV, "").strip()
    return raw.rstrip("/") or None


def resolve_checkout_base_url(
    *,
    forwarded_proto: str | None = None,
    forwarded_host: str | None = None,
    request_base_url: str | None = None,
) -> str | None:
    """Public site origin for Stripe success/cancel URLs.

    The FastAPI process inside the Cloudflare container is plain HTTP, and
    uvicorn is not started with --proxy-headers unless the image opts in.
    ``request.base_url`` is therefore often ``http://forge.youneek.dev``.
    Stripe live mode rejects non-HTTPS URLs, which surfaces as an unhandled
    500 from Session.create. Prefer the Worker's forwarded host, then the
    configured public URL, then the request base, and upgrade http to https
    for non-loopback hosts.
    """
    host = (forwarded_host or "").split(",")[0].strip()
    proto = (forwarded_proto or "").split(",")[0].strip().lower()
    candidates = []
    if host and proto:
        candidates.append(f"{proto}://{host}")
    configured = public_base_url()
    if configured:
        candidates.append(configured)
    if request_base_url:
        candidates.append(request_base_url)
    for raw in candidates:
        resolved = normalize_public_url(raw)
        if resolved:
            return resolved
    return None


def normalize_public_url(raw: str) -> str | None:
    """Return a Stripe-safe origin, or None when the host is internal."""
    text = raw.strip()
    if not text:
        return None
    if "://" not in text:
        text = f"https://{text}"
    parsed = urllib.parse.urlparse(text)
    host = (parsed.hostname or "").lower().strip("[]")
    if not host or host in _INTERNAL_HOSTS:
        return None
    scheme = (parsed.scheme or "https").lower()
    if scheme not in {"http", "https"}:
        return None
    if scheme == "http" and host not in _LOOPBACK_HOSTS:
        scheme = "https"
    netloc = parsed.netloc
    # Keep userinfo/port if present, but swap the scheme only.
    path = parsed.path.rstrip("/")
    return f"{scheme}://{netloc}{path}"


def voice_enabled(config: dict[str, Any] | None = None) -> bool:
    """Voice is on when it is not switched off and an API key exists."""
    raw = os.environ.get(ENABLED_ENV, "").strip().lower()
    if raw in {"0", "false", "off", "no"}:
        return False
    return api_key() is not None


def _unit_float(name: str, value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        raise ValueError(f"voice.{name} must be a number from 0 to 1.")
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"voice.{name} must be a number from 0 to 1.") from exc
    if not 0.0 <= number <= 1.0:
        raise ValueError(f"voice.{name} must be from 0 to 1, got {number}.")
    return number


def _speed(name: str, value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        raise ValueError(f"voice.{name} must be a number from 0.7 to 1.2.")
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"voice.{name} must be a number from 0.7 to 1.2.") from exc
    if not 0.7 <= number <= 1.2:
        raise ValueError(f"voice.{name} must be from 0.7 to 1.2, got {number}.")
    return number


def _bool_value(name: str, value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.strip().lower() in {"1", "true", "yes", "on"}:
        return True
    if isinstance(value, str) and value.strip().lower() in {"0", "false", "no", "off"}:
        return False
    raise ValueError(f"voice.{name} must be true or false.")


def _int_value(name: str, value: Any, minimum: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        raise ValueError(f"voice.{name} must be an integer.")
    try:
        number = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"voice.{name} must be an integer.") from exc
    env_name = {
        "free_chars": FREE_CHARS_ENV,
        "global_base_pool": GLOBAL_BASE_POOL_ENV,
        "global_start_limit": GLOBAL_START_LIMIT_ENV,
        "global_warn_percent": GLOBAL_WARN_PERCENT_ENV,
        "global_billing_day": GLOBAL_BILLING_DAY_ENV,
    }.get(name)
    if env_name:
        override = os.environ.get(env_name, "").strip()
        if override:
            try:
                number = int(override)
            except ValueError as exc:
                raise ValueError(f"{env_name} must be an integer.") from exc
    if number < minimum:
        raise ValueError(f"voice.{name} must be at least {minimum}, got {number}.")
    return number


def _warn_percent(value: Any) -> float:
    raw = os.environ.get(GLOBAL_WARN_PERCENT_ENV, "").strip()
    candidate: Any = raw if raw else value
    if isinstance(candidate, bool) or not isinstance(candidate, int | float | str):
        raise ValueError("voice.global_warn_percent must be a number.")
    try:
        percent = float(candidate)
    except ValueError as exc:
        raise ValueError("voice.global_warn_percent must be a number.") from exc
    if not 0 < percent <= 100:
        raise ValueError("voice.global_warn_percent must be in (0, 100].")
    return percent


def _env_int(env_name: str) -> int | None:
    override = os.environ.get(env_name, "").strip()
    if not override:
        return None
    try:
        return int(override)
    except ValueError as exc:
        raise ValueError(f"{env_name} must be an integer.") from exc


def _one_plan(value: Any, base: VoicePlan, chars_env: str) -> VoicePlan:
    if value is None:
        value = {}
    if not isinstance(value, dict):
        raise ValueError("voice.plans entries must be mappings.")
    name = str(value.get("name", base.name)).strip() or base.name
    chars = value.get("monthly_chars", base.monthly_chars)
    price = value.get("price_usd", base.price_usd)
    trial = value.get("trial_chars", base.trial_chars)
    features_raw = value.get("features", base.features)
    if isinstance(chars, bool) or not isinstance(chars, int) or chars < 0:
        raise ValueError("voice plan monthly_chars must be a non-negative integer.")
    if isinstance(price, bool) or not isinstance(price, int | float) or price < 0:
        raise ValueError("voice plan price_usd must not be negative.")
    if base.price_usd > 0 and (chars < 1 or price <= 0):
        raise ValueError("paid voice plans need positive monthly_chars and price_usd.")
    if isinstance(trial, bool) or not isinstance(trial, int) or trial < 0:
        raise ValueError("voice plan trial_chars must be a non-negative integer.")
    if not isinstance(features_raw, (list, tuple)) or not all(
        isinstance(item, str) for item in features_raw
    ):
        raise ValueError("voice plan features must be a list of strings.")
    env_chars = _env_int(chars_env) if chars_env else None
    if env_chars is not None:
        if env_chars < 1:
            raise ValueError(f"{chars_env} must be at least 1.")
        chars = env_chars
    return VoicePlan(
        id=base.id,
        name=name,
        monthly_chars=int(chars),
        price_usd=float(price),
        trial_chars=int(trial),
        features=tuple(features_raw),
    )


def _plans(section: dict[str, Any]) -> tuple[VoicePlan, ...]:
    """All plans from ``voice.plans:`` (legacy ``voice.plan:`` overrides Plus)."""
    raw = section.get("plans")
    by_id: dict[str, Any] = {}
    if raw is not None:
        if not isinstance(raw, list):
            raise ValueError("voice.plans must be a list.")
        for entry in raw:
            if not isinstance(entry, dict) or not str(entry.get("id", "")).strip():
                raise ValueError("voice.plans entries need an id.")
            by_id[str(entry["id"]).strip()] = entry
    free = _one_plan(by_id.get("free"), FREE_PLAN, "")
    # Env free_chars is applied by the caller to FREE_PLAN's trial as well.
    plus = _one_plan(
        by_id.get("plus", section.get("plan")), DEFAULT_PLAN, PLAN_CHARS_ENV
    )
    pro = _one_plan(by_id.get("pro"), PRO_PLAN, PRO_CHARS_ENV)
    return (free, plus, pro)


def load_voice_config(config: dict[str, Any] | None = None) -> VoiceConfig:
    """Resolve voice settings from defaults, optional config, then environment."""
    section: dict[str, Any] = {}
    if isinstance(config, dict):
        raw = config.get("voice")
        if isinstance(raw, dict):
            section = raw
    voice_id = (
        str(section.get("voice_id", DEFAULT_VOICE_ID)).strip() or DEFAULT_VOICE_ID
    )
    env_voice_id = os.environ.get(VOICE_ID_ENV, "").strip()
    if env_voice_id:
        voice_id = env_voice_id
    alt_voice_id = (
        str(section.get("alt_voice_id", DEFAULT_ALT_VOICE_ID)).strip()
        or DEFAULT_ALT_VOICE_ID
    )
    alt_voice_name = (
        str(section.get("alt_voice_name", DEFAULT_ALT_VOICE_NAME)).strip()
        or DEFAULT_ALT_VOICE_NAME
    )
    model_id = str(section.get("model_id", DEFAULT_MODEL_ID)).strip()
    env_model_id = os.environ.get(MODEL_ID_ENV, "").strip()
    if env_model_id:
        model_id = env_model_id
    normalization = str(section.get("apply_text_normalization", "on")).strip().lower()
    if normalization not in {"on", "off", "auto"}:
        raise ValueError("voice.apply_text_normalization must be on, off, or auto.")
    free_chars = _int_value("free_chars", section.get("free_chars", 5_000), 0)
    resolved_plans = tuple(
        replace(plan, trial_chars=free_chars) if plan.id == "free" else plan
        for plan in _plans(section)
    )
    return VoiceConfig(
        voice_id=voice_id,
        alt_voice_id=alt_voice_id,
        alt_voice_name=alt_voice_name,
        model_id=model_id or DEFAULT_MODEL_ID,
        free_chars=free_chars,
        global_base_pool=_int_value(
            "global_base_pool", section.get("global_base_pool", 1_250_000), 0
        ),
        global_start_limit=_int_value(
            "global_start_limit", section.get("global_start_limit", 1_100_000), 0
        ),
        global_warn_percent=_warn_percent(section.get("global_warn_percent", 80)),
        global_billing_day=min(
            28,
            max(
                1,
                _int_value(
                    "global_billing_day", section.get("global_billing_day", 1), 1
                ),
            ),
        ),
        plan=resolved_plans[1],
        plans=resolved_plans,
        settings=VoiceSettings(
            stability=_unit_float(
                "stability", section.get("stability", VoiceSettings.stability)
            ),
            similarity_boost=_unit_float(
                "similarity_boost",
                section.get("similarity_boost", VoiceSettings.similarity_boost),
            ),
            style=_unit_float("style", section.get("style", 0)),
            use_speaker_boost=_bool_value(
                "use_speaker_boost", section.get("use_speaker_boost", True)
            ),
            speed=_speed("speed", section.get("speed", VoiceSettings.speed)),
        ),
        apply_text_normalization=normalization,
    )
