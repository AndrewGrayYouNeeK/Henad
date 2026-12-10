"""Voice budget rework: plans, the scaling global guard, units, chunking."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import time

import pytest
from fastapi.testclient import TestClient

import src.voice.service as voice_service
from src.api import app, load_model
from src.voice.service import global_period
from src.voice.store import VoiceStore
from src.voice.text import chunk_for_speech, limit_to_ceiling
from src.workspace.runtime import runtime
from tests.owner_session import owner_headers

WEBHOOK_SECRET = "whsec_test_budget"
STRIPE_SECRET = "sk_test_budget"


@pytest.fixture(scope="module")
def budget_client(tmp_path_factory: pytest.TempPathFactory):
    root = tmp_path_factory.mktemp("voice-budget")
    updates = {
        "NEURAL_FORGE_API_TOKEN": "owner-secret",
        "NEURAL_FORGE_WORKSPACE_DIR": str(root),
        "NEURAL_FORGE_QUEUE_RUNNER": "0",
        "NEURAL_FORGE_STORAGE": "local",
        "ELEVENLABS_API_KEY": "sk-test-elevenlabs",
        "NEURAL_FORGE_VOICE_FREE_CHARS": "100",
    }
    previous = {key: os.environ.get(key) for key in updates}
    os.environ.update(updates)
    load_model("config/config.yaml")
    try:
        with TestClient(app) as client:
            yield client
    finally:
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


@pytest.fixture
def fake_speech(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    calls: list[str] = []

    def fake(text: str, cfg: object) -> bytes:
        del cfg
        calls.append(text)
        return b"AUDIO:" + text.encode("utf-8")

    monkeypatch.setattr(voice_service, "synthesize_speech", fake)
    return calls


def _signup(client: TestClient, email: str) -> str:
    client.cookies.clear()
    response = client.post(
        "/auth/signup", json={"email": email, "password": "password-a-ok"}
    )
    assert response.status_code == 201, response.text
    return str(response.json()["id"])


def _speak(client: TestClient, text: str, **extra: object):
    return client.post("/voice/speak", json={"text": text, **extra})


def _signature(payload: bytes) -> str:
    timestamp = str(int(time.time()))
    signed = f"{timestamp}.".encode() + payload
    tag = hmac.new(WEBHOOK_SECRET.encode(), signed, hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={tag}"


def _subscribe(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    user_id: str,
    sub_id: str,
    plan_id: str = "plus",
) -> None:
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET)
    now = int(time.time())
    sub = {
        "id": sub_id,
        "object": "subscription",
        "customer": "cus_budget",
        "status": "active",
        "current_period_start": now,
        "current_period_end": now + 30 * 24 * 60 * 60,
        "cancel_at_period_end": False,
        "metadata": {"nf_user_id": user_id, "nf_plan_id": plan_id},
    }
    payload = json.dumps(
        {
            "id": f"evt_{sub_id}",
            "type": "customer.subscription.created",
            "data": {"object": sub},
        }
    ).encode()
    response = client.post(
        "/voice/stripe/webhook",
        content=payload,
        headers={"Stripe-Signature": _signature(payload)},
    )
    assert response.status_code == 200, response.text


def test_plans_are_one_source_of_truth(budget_client):
    client = budget_client
    client.cookies.clear()
    body = client.get("/voice/status").json()
    plans = {plan["id"]: plan for plan in body["plans"]}
    assert plans["free"]["price_usd"] == 0.0
    assert plans["free"]["trial_chars"] == 100  # fixture override of the 5,000 trial
    assert plans["free"]["monthly_chars"] == 0
    assert plans["plus"]["name"] == "Henad Plus"
    assert plans["plus"]["price_usd"] == 9.0
    assert plans["plus"]["monthly_chars"] == 60000
    assert plans["pro"]["name"] == "Henad Pro"
    assert plans["pro"]["price_usd"] == 19.0
    assert plans["pro"]["monthly_chars"] == 150000
    assert all(plan["features"] for plan in plans.values())
    assert body["unit_ceilings"]["single"] == 4000
    assert body["unit_ceilings"]["expert"] == 6000
    assert body["unit_ceilings"]["debate"] == 12000
    assert body["unit_ceilings"]["live"] == 4000


def test_free_trial_is_one_time_and_never_refills(budget_client, fake_speech):
    client = budget_client
    _signup(client, "trial@example.com")
    assert _speak(client, "a" * 70).status_code == 200
    for _ in range(3):
        body = client.get("/voice/status").json()
        assert body["balance"]["free"] == 30
    assert _speak(client, "b" * 30).status_code == 200
    assert client.get("/voice/status").json()["balance"]["free"] == 0
    denied = _speak(client, "c" * 10)
    assert denied.status_code == 402
    assert "free voice trial is used up" in denied.json()["detail"]
    assert "Henad Pro" in denied.json()["detail"]


def test_pro_checkout_and_allowance(budget_client, fake_speech, monkeypatch):
    client = budget_client
    user_id = _signup(client, "pro@example.com")
    monkeypatch.setenv("STRIPE_SECRET_KEY", STRIPE_SECRET)
    captured: dict = {}

    def fake_session(plan, actor, secret, base_url):
        captured.update(id=plan.id, price=plan.price_usd, chars=plan.monthly_chars)
        return {"id": "cs_pro", "url": "https://checkout.stripe.com/c/pay/cs_pro"}

    monkeypatch.setattr(voice_service, "create_checkout_session", fake_session)
    response = client.post("/voice/checkout", json={"plan_id": "pro"})
    assert response.status_code == 200, response.text
    assert captured == {"id": "pro", "price": 19.0, "chars": 150000}
    assert response.json()["plan"]["id"] == "pro"
    bad = client.post("/voice/checkout", json={"plan_id": "gold"})
    assert bad.status_code == 422
    _subscribe(client, monkeypatch, user_id, "sub_pro_user", plan_id="pro")
    body = client.get("/voice/status").json()
    assert body["subscribed"] is True
    assert body["subscription"]["plan_id"] == "pro"
    assert body["balance"]["plan"] == 150000
    assert body["plan"]["name"] == "Henad Pro"


def _post_subscription_event(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    user_id: str,
    sub_id: str,
    *,
    kind: str,
    status: str,
    plan_id: str = "plus",
):
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET)
    now = int(time.time())
    sub = {
        "id": sub_id,
        "object": "subscription",
        "customer": "cus_budget",
        "status": status,
        "current_period_start": now,
        "current_period_end": now + 30 * 24 * 60 * 60,
        "cancel_at_period_end": False,
        "metadata": {"nf_user_id": user_id, "nf_plan_id": plan_id},
    }
    payload = json.dumps(
        {"id": f"evt_{kind}_{sub_id}_{status}", "type": kind, "data": {"object": sub}}
    ).encode()
    return client.post(
        "/voice/stripe/webhook",
        content=payload,
        headers={"Stripe-Signature": _signature(payload)},
    )


def test_plus_webhook_grants_60000(budget_client, monkeypatch):
    client = budget_client
    user_id = _signup(client, "plusgrant@example.com")
    _subscribe(client, monkeypatch, user_id, "sub_plusgrant", plan_id="plus")
    body = client.get("/voice/status").json()
    assert body["balance"]["plan"] == 60000
    assert body["plan"]["monthly_chars"] == 60000


def test_stale_deleted_event_does_not_revoke_newer_subscription(
    budget_client, monkeypatch
):
    client = budget_client
    user_id = _signup(client, "stale@example.com")
    _subscribe(client, monkeypatch, user_id, "sub_newer", plan_id="pro")
    assert client.get("/voice/status").json()["subscribed"] is True
    stale = _post_subscription_event(
        client,
        monkeypatch,
        user_id,
        "sub_older",
        kind="customer.subscription.deleted",
        status="canceled",
    )
    assert stale.status_code == 200
    assert stale.json()["status"] == "ignored"
    body = client.get("/voice/status").json()
    assert body["subscribed"] is True
    assert body["balance"]["plan"] == 150000
    # The current subscription's own deletion still revokes.
    current = _post_subscription_event(
        client,
        monkeypatch,
        user_id,
        "sub_newer",
        kind="customer.subscription.deleted",
        status="canceled",
        plan_id="pro",
    )
    assert current.json()["status"] == "updated"
    assert client.get("/voice/status").json()["subscribed"] is False


def test_invoice_payment_failed_unhandled_but_past_due_revokes(
    budget_client, monkeypatch
):
    client = budget_client
    user_id = _signup(client, "pastdue@example.com")
    _subscribe(client, monkeypatch, user_id, "sub_pastdue", plan_id="plus")
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET)
    invoice = {
        "id": "in_failed_1",
        "object": "invoice",
        "subscription": "sub_pastdue",
        "metadata": {"nf_user_id": user_id},
    }
    payload = json.dumps(
        {
            "id": "evt_failed",
            "type": "invoice.payment_failed",
            "data": {"object": invoice},
        }
    ).encode()
    response = client.post(
        "/voice/stripe/webhook",
        content=payload,
        headers={"Stripe-Signature": _signature(payload)},
    )
    assert response.status_code == 200
    assert response.json()["status"] == "ignored"
    assert client.get("/voice/status").json()["subscribed"] is True
    # Stripe then reports the subscription itself as past_due, which revokes.
    updated = _post_subscription_event(
        client,
        monkeypatch,
        user_id,
        "sub_pastdue",
        kind="customer.subscription.updated",
        status="past_due",
    )
    assert updated.json()["status"] == "updated"
    assert client.get("/voice/status").json()["subscribed"] is False


def test_pro_checkout_session_builds_inline_price(budget_client, monkeypatch):
    client = budget_client
    _signup(client, "inline@example.com")
    monkeypatch.setenv("STRIPE_SECRET_KEY", STRIPE_SECRET)
    monkeypatch.setenv("NEURAL_FORGE_PUBLIC_URL", "https://henad.youneek.dev")
    captured: dict = {}

    class FakeSession:
        id = "cs_inline_pro"
        url = "https://checkout.stripe.com/c/pay/cs_inline_pro"

        @classmethod
        def create(cls, **kwargs):
            captured.update(kwargs)
            return cls()

    monkeypatch.setattr(
        voice_service.stripe.checkout.Session, "create", FakeSession.create
    )
    response = client.post("/voice/checkout", json={"plan_id": "pro"})
    assert response.status_code == 200, response.text
    item = captured["line_items"][0]
    # Inline price_data only: no persistent Stripe Product/Price ids.
    assert "price" not in item
    assert item["price_data"]["unit_amount"] == 1900
    assert item["price_data"]["recurring"] == {"interval": "month"}
    assert "150,000" in item["price_data"]["product_data"]["description"]
    assert captured["metadata"]["nf_plan_id"] == "pro"
    assert captured["subscription_data"]["metadata"]["nf_plan_id"] == "pro"


def test_global_cap_scales_with_paid_subscriptions(
    budget_client, fake_speech, monkeypatch
):
    client = budget_client
    user_id = _signup(client, "scaler@example.com")
    _subscribe(client, monkeypatch, user_id, "sub_scaler", plan_id="pro")
    body = client.get("/voice/status").json()
    global_budget = body["global"]
    # One Pro subscription adds its whole 150,000 allowance to both numbers.
    assert global_budget["paid_allowances"] >= 150000
    assert global_budget["cap"] == 1250000 + global_budget["paid_allowances"]
    assert global_budget["limit"] == 1100000 + global_budget["paid_allowances"]
    assert global_budget["warn_percent"] == 80


def test_paid_user_is_not_paused_when_free_use_eats_the_base_pool(
    budget_client, fake_speech, monkeypatch
):
    client = budget_client
    paid_id = _signup(client, "paidfirst@example.com")
    _subscribe(client, monkeypatch, paid_id, "sub_paidfirst", plan_id="plus")
    # Fill the base pool past its start limit with a free account.
    _signup(client, "freefiller@example.com")
    used = client.get("/voice/status").json()["global"]["base_used"]
    monkeypatch.setenv("NEURAL_FORGE_VOICE_GLOBAL_START_LIMIT", str(used + 10))
    assert _speak(client, "f" * 50).status_code == 200
    blocked = _speak(client, "f" * 10)
    assert blocked.status_code == 429
    # The subscriber still starts: their allowance backs their own voice.
    client.cookies.clear()
    response = client.post(
        "/auth/login",
        json={"email": "paidfirst@example.com", "password": "password-a-ok"},
    )
    assert response.status_code == 200
    assert _speak(client, "p" * 20).status_code == 200


def test_unit_is_checked_once_and_may_run_past_zero(
    budget_client, fake_speech, monkeypatch
):
    client = budget_client
    _signup(client, "unit@example.com")
    assert _speak(client, "y" * 70).status_code == 200  # 30 trial chars left
    unit = {"unit_id": "unit-test-1", "unit_kind": "debate"}
    assert _speak(client, "z" * 40, **unit).status_code == 200
    assert client.get("/voice/status").json()["balance"]["free"] == 0
    # Same unit: no second balance check, voice keeps playing past zero.
    assert _speak(client, "j" * 40, **unit).status_code == 200
    # A new unit at zero starts nothing.
    denied = _speak(client, "q" * 10, unit_id="unit-test-2", unit_kind="debate")
    assert denied.status_code == 402
    assert fake_speech == ["y" * 70, "z" * 40, "j" * 40]


def test_unit_ceiling_finishes_the_current_sentence(budget_client, fake_speech):
    client = budget_client
    _signup(client, "ceiling@example.com")
    unit = {"unit_id": "unit-ceiling-1", "unit_kind": "single"}  # 4,000 ceiling
    first = _speak(client, "a" * 2500 + ".", **unit)
    assert first.status_code == 200
    # 1,500 chars of ceiling remain; this 2,500-char sentence finishes whole.
    second = _speak(client, "b" * 2499 + ".", **unit)
    assert second.status_code == 200
    assert second.headers["x-neural-forge-voice-chars"] == "2500"
    third = _speak(client, "c" * 10 + ".", **unit)
    assert third.status_code == 402


def test_cached_replay_counts_nowhere(budget_client, fake_speech):
    client = budget_client
    client.cookies.clear()
    first = client.post(
        "/voice/speak", json={"text": "Cache me once please."}, headers=owner_headers()
    )
    assert first.status_code == 200
    before = client.get("/voice/status", headers=owner_headers()).json()["global"][
        "used"
    ]
    second = client.post(
        "/voice/speak", json={"text": "Cache me once please."}, headers=owner_headers()
    )
    assert second.headers["x-neural-forge-voice-cache"] == "hit"
    after = client.get("/voice/status", headers=owner_headers()).json()["global"][
        "used"
    ]
    assert after == before
    assert len(fake_speech) == 1


def test_eighty_percent_warning_is_recorded_once_per_month(
    budget_client, fake_speech, monkeypatch
):
    client = budget_client
    client.cookies.clear()
    store = runtime.store
    assert store is not None
    voice = VoiceStore(store.sql, store.blobs)
    period, _resets = global_period(billing_day=1)
    status = client.get("/voice/status", headers=owner_headers()).json()["global"]
    used, cap = status["used"], status["cap"]
    # Calibrate the warn percent so the threshold sits just above current use.
    percent = (used + 10) * 100 / cap + 0.001
    monkeypatch.setenv("NEURAL_FORGE_VOICE_GLOBAL_WARN_PERCENT", f"{percent:.4f}")
    # An 85-char owner line crosses it (the owner counts toward the budget).
    spoken = client.post(
        "/voice/speak", json={"text": "w" * 85}, headers=owner_headers()
    )
    assert spoken.status_code == 200, spoken.text
    body = client.get("/voice/status", headers=owner_headers()).json()
    assert body["global"]["warning"] is True
    first = voice.budget_warning(period)
    assert first is not None
    assert voice.record_budget_warning(period, 999, 999) is False


def test_long_reply_is_spoken_in_full_not_cut_at_2000(budget_client, fake_speech):
    client = budget_client
    _signup(client, "long@example.com")
    text = " ".join(f"Sentence number {index} here." for index in range(120))
    assert len(text) > 2000
    spoken = _speak(client, text)
    assert spoken.status_code == 200, spoken.text
    assert fake_speech == [text]
    assert spoken.headers["x-neural-forge-voice-chars"] == str(len(text))


def test_chunking_splits_on_sentences_at_most_2000():
    text = " ".join(
        f"This is sentence {index} with a few words in it." for index in range(200)
    )
    chunks = chunk_for_speech(text)
    assert len(chunks) > 2
    assert all(0 < len(chunk) <= 2000 for chunk in chunks)
    assert " ".join(chunks) == text
    long_sentence = "word " * 900 + "end."
    chunks = chunk_for_speech(long_sentence)
    assert all(len(chunk) <= 2000 for chunk in chunks)


def test_limit_to_ceiling_finishes_the_crossing_sentence():
    text = "a" * 100 + ". " + "b" * 100 + ". " + "c" * 100 + "."
    assert limit_to_ceiling(text, 150) == "a" * 100 + ". " + "b" * 100 + "."
    assert limit_to_ceiling("short.", 150) == "short."


def test_global_period_respects_the_billing_day():
    from datetime import datetime, timezone

    start, nxt = global_period(datetime(2026, 12, 10, tzinfo=timezone.utc), 15)
    assert (start, nxt) == ("2026-11-15", "2026-12-15")
    start, nxt = global_period(datetime(2026, 12, 20, tzinfo=timezone.utc), 15)
    assert (start, nxt) == ("2026-12-15", "2027-01-15")
