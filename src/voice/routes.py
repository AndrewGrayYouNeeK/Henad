"""HTTP routes for Henad voice status, playback, the subscription, and the Stripe webhook."""

from __future__ import annotations

import base64
import json
from typing import Any, NoReturn

from fastapi import APIRouter, Header, HTTPException, Request, Response
from pydantic import BaseModel, Field

from src.accounts.actor import Actor
from src.voice.config import load_voice_config, resolve_checkout_base_url
from src.voice.service import (
    claim_degraded_reply,
    create_checkout,
    create_portal,
    handle_webhook,
    speak,
    sync_checkout,
    voice_status,
)
from src.voice.sounds import library_catalog
from src.workspace.errors import WorkspaceError
from src.workspace.runtime import runtime
from src.workspace.service import resolve_actor

router = APIRouter()

_SIGN_UP_PROMPT = "Create a free account to hear Henad. Text on Henad stays free."


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1)
    voice: str | None = Field(default=None, max_length=20)
    # Finish-what-you-started unit: segments sharing a unit_id are checked
    # once at the first segment and share that unit kind's ceiling.
    unit_id: str | None = Field(default=None, max_length=80)
    unit_kind: str | None = Field(default=None, max_length=20)
    # When set, the reply is JSON carrying the audio plus the character
    # timing that came back with the same synthesis call, so the page can
    # highlight words as they are spoken. Without it the reply stays the
    # plain audio clip it has always been.
    timestamps: bool = False


class DegradedRequest(BaseModel):
    unit_id: str = Field(min_length=1, max_length=80)


class SyncRequest(BaseModel):
    session_id: str | None = Field(default=None, max_length=200)


class CheckoutRequest(BaseModel):
    plan_id: str | None = Field(default=None, max_length=20)


def _raise(exc: WorkspaceError) -> NoReturn:
    headers: dict[str, str] = {}
    if exc.status == 401:
        headers["WWW-Authenticate"] = "Bearer"
    if exc.upstream:
        headers["X-Voice-Upstream"] = exc.upstream[:80]
    raise HTTPException(
        status_code=exc.status, detail=exc.detail, headers=headers or None
    ) from exc


def _voice_actor(request: Request, authorization: str | None) -> Actor:
    """Resolve the caller, with a sign-up prompt instead of a bare 401."""
    try:
        return resolve_actor(request, authorization)
    except WorkspaceError as exc:
        if exc.status == 401:
            _raise(WorkspaceError(401, _SIGN_UP_PROMPT))
        _raise(exc)


def _optional_actor(request: Request, authorization: str | None) -> Actor | None:
    try:
        return resolve_actor(request, authorization)
    except WorkspaceError:
        return None


def _app_config() -> dict[str, Any] | None:
    config = runtime.config
    return config if isinstance(config, dict) else None


@router.get("/voice/status", tags=["voice"])
def get_voice_status(
    request: Request,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    try:
        return voice_status(_optional_actor(request, authorization), _app_config())
    except WorkspaceError as exc:
        _raise(exc)


@router.get("/voice/sounds", tags=["voice"])
def get_voice_sounds() -> dict[str, Any]:
    """The little human sounds the page may play, resolved for the voice in use.

    Just the catalogue of short spoken phrases and volumes; the clips
    themselves come from the normal cached speak path, synthesized once.
    """
    cfg = load_voice_config(_app_config())
    return library_catalog(cfg.model_id)


@router.post("/voice/speak", tags=["voice"])
def voice_speak(
    body: SpeakRequest,
    request: Request,
    authorization: str | None = Header(default=None),
) -> Response:
    actor = _voice_actor(request, authorization)
    try:
        result = speak(
            actor, body.text, _app_config(), body.voice, body.unit_id, body.unit_kind
        )
    except WorkspaceError as exc:
        _raise(exc)
    headers = {
        "X-Neural-Forge-Voice-Cache": "hit" if result["cached"] else "miss",
        "X-Neural-Forge-Voice-Chars": str(result["chars"]),
        "Cache-Control": "no-store",
    }
    if body.timestamps:
        payload = {
            "audio_base64": base64.b64encode(result["audio"]).decode("ascii"),
            "alignment": result.get("alignment"),
            "text": result.get("text"),
            "cached": bool(result["cached"]),
            "chars": result["chars"],
            "truncated": bool(result.get("truncated")),
            "unit_kind": result.get("unit_kind"),
        }
        return Response(
            content=json.dumps(payload),
            media_type="application/json",
            headers=headers,
        )
    return Response(content=result["audio"], media_type="audio/mpeg", headers=headers)


@router.post("/voice/degraded", tags=["voice"])
def voice_degraded(
    body: DegradedRequest,
    request: Request,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """Out of voice allowance: is this reply a playful one (barks, skit) or locked?

    Calls no voice service and uses no allowance. Accounts only.
    """
    actor = _voice_actor(request, authorization)
    try:
        return claim_degraded_reply(actor, body.unit_id, _app_config())
    except WorkspaceError as exc:
        _raise(exc)


def _base_url(request: Request) -> str:
    return (
        resolve_checkout_base_url(
            forwarded_proto=request.headers.get("x-forwarded-proto"),
            forwarded_host=request.headers.get("x-forwarded-host"),
            request_base_url=str(request.base_url).rstrip("/"),
        )
        or ""
    )


@router.post("/voice/checkout", tags=["voice"])
def voice_checkout(
    request: Request,
    body: CheckoutRequest | None = None,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """Start a Henad Plus or Henad Pro checkout (Plus when no plan is named)."""
    actor = _voice_actor(request, authorization)
    try:
        return create_checkout(
            actor, _app_config(), _base_url(request), body.plan_id if body else None
        )
    except WorkspaceError as exc:
        _raise(exc)


@router.post("/voice/portal", tags=["voice"])
def voice_portal(
    request: Request,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """Stripe's customer portal, to update the card or cancel."""
    actor = _voice_actor(request, authorization)
    try:
        return create_portal(actor, _app_config(), _base_url(request))
    except WorkspaceError as exc:
        _raise(exc)


@router.post("/voice/sync", tags=["voice"])
def voice_sync(
    body: SyncRequest,
    request: Request,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """Confirm a finished checkout so voice works the moment the buyer is back."""
    actor = _voice_actor(request, authorization)
    try:
        return sync_checkout(actor, body.session_id, _app_config())
    except WorkspaceError as exc:
        _raise(exc)


@router.post("/voice/stripe/webhook", tags=["voice"])
async def voice_stripe_webhook(request: Request) -> dict[str, Any]:
    payload = await request.body()
    signature = request.headers.get("stripe-signature")
    try:
        return handle_webhook(payload, signature, _app_config())
    except WorkspaceError as exc:
        _raise(exc)
