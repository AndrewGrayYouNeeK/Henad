"""Out-of-allowance playful replies: barks, then a skit, then voice stays locked."""

from __future__ import annotations

import os

import pytest
from fastapi.testclient import TestClient

import src.voice.service as voice_service
from src.api import app, load_model
from tests.owner_session import owner_headers


@pytest.fixture(scope="module")
def client(tmp_path_factory: pytest.TempPathFactory):
    root = tmp_path_factory.mktemp("voice-degraded")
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
        with TestClient(app) as test_client:
            yield test_client
    finally:
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


@pytest.fixture
def barks_on(monkeypatch: pytest.MonkeyPatch) -> None:
    """The original order (barks, then skit). Barks are on hold by default."""
    monkeypatch.setenv("NEURAL_FORGE_VOICE_DEGRADED_BARKS", "on")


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


def _claim(client: TestClient, unit_id: str):
    return client.post("/voice/degraded", json={"unit_id": unit_id})


def _exhaust(client: TestClient, tag: str = "a") -> None:
    # Distinct text per account: identical text is replayed from the cache for free.
    text = (tag + "-" + "x" * 100)[:100]
    assert _speak(client, text, unit_id="warmup-" + tag).status_code == 200
    assert client.get("/voice/status").json()["balance"]["free"] == 0


def test_two_playful_replies_then_locked(client, fake_speech, barks_on):
    _signup(client, "degraded-a@example.com")
    _exhaust(client, "a")
    spoken = len(fake_speech)
    denied = _speak(client, "b" * 10, unit_id="r1")
    assert denied.status_code == 402
    first = _claim(client, "r1").json()
    assert first["mode"] == "bark"
    assert first["remaining"] == 1
    assert "free voice trial is used up" in first["detail"]
    # Asking again for the same reply never uses another step.
    assert _claim(client, "r1").json()["mode"] == "bark"
    second = _claim(client, "r2").json()
    assert second["mode"] == "skit"
    assert second["skit"] in (1, 2, 3, 4)
    assert second["remaining"] == 0
    assert _claim(client, "r2").json()["skit"] == second["skit"]
    third = _claim(client, "r3").json()
    assert third["mode"] == "locked"
    assert "free voice trial is used up" in third["detail"]
    assert _claim(client, "r4").json()["mode"] == "locked"
    # The first two replies stay playful after a reload (it is stored server-side).
    assert _claim(client, "r1").json()["mode"] == "bark"
    # The playful replies cost nothing: no voice call, no allowance.
    assert len(fake_speech) == spoken
    assert client.get("/voice/status").json()["balance"]["free"] == 0
    assert _speak(client, "d" * 10, unit_id="r5").status_code == 402


def test_steps_are_per_account(client, fake_speech, barks_on):
    _signup(client, "degraded-b@example.com")
    _exhaust(client, "b")
    assert _claim(client, "x1").json()["mode"] == "bark"
    _signup(client, "degraded-c@example.com")
    _exhaust(client, "c")
    assert _claim(client, "x1").json()["mode"] == "bark"
    assert _claim(client, "x2").json()["mode"] == "skit"


def test_a_new_period_starts_over(client, fake_speech, barks_on):
    user_id = _signup(client, "degraded-d@example.com")
    store = voice_service.voice_store()
    steps = [
        store.claim_degraded_unit(user_id, f"p1-{i}", "plan:2027-01-01", 1, 2)
        for i in range(3)
    ]
    assert [row["step"] if row else None for row in steps] == [0, 1, None]
    renewed = store.claim_degraded_unit(user_id, "p2-0", "plan:2027-02-01", 1, 2)
    assert renewed is not None and renewed["step"] == 0


def test_not_out_of_voice_means_no_playful_reply(client, fake_speech, barks_on):
    _signup(client, "degraded-e@example.com")
    assert _claim(client, "u1").json()["mode"] == "none"
    # Guests have no voice at all: still account-only.
    client.cookies.clear()
    assert _claim(client, "u2").status_code == 401
    owner = client.post(
        "/voice/degraded", json={"unit_id": "own1"}, headers=owner_headers()
    )
    assert owner.json()["mode"] == "none"


def test_a_started_reply_finishes_in_full_past_zero(client, fake_speech, barks_on):
    _signup(client, "degraded-f@example.com")
    assert _speak(client, "f" * 70, unit_id="w").status_code == 200
    assert client.get("/voice/status").json()["balance"]["free"] == 30
    # One reply (one unit) of three 70-character parts starts with 30 left:
    # every part is still spoken in the normal voice and the balance lands on zero.
    for part in ("1" * 70, "2" * 70, "3" * 70):
        response = _speak(client, part, unit_id="big", unit_kind="single")
        assert response.status_code == 200, response.text
    assert client.get("/voice/status").json()["balance"]["free"] == 0
    assert fake_speech[-3:] == ["1" * 70, "2" * 70, "3" * 70]
    # That reply was never degraded; the next one is the first playful one.
    assert _claim(client, "big").json()["mode"] == "none"
    assert _speak(client, "n" * 10, unit_id="next").status_code == 402
    assert _claim(client, "next").json()["mode"] == "bark"


# Barks on hold (Andrew, Dec 14, 2026): normal reply, then the skit, then lock.


def test_barks_are_off_by_default():
    import yaml

    cfg = yaml.safe_load(open("config/config.yaml", encoding="utf-8"))
    assert cfg["voice"]["degraded_barks"] is False
    assert voice_service.degraded_barks_enabled(cfg) is False


def test_barks_off_goes_straight_to_the_skit_then_locks(
    client, fake_speech, monkeypatch
):
    monkeypatch.delenv("NEURAL_FORGE_VOICE_DEGRADED_BARKS", raising=False)
    _signup(client, "degraded-nobark@example.com")
    _exhaust(client, "nb")
    spoken = len(fake_speech)
    assert _speak(client, "b" * 10, unit_id="n1").status_code == 402
    first = _claim(client, "n1").json()
    assert first["mode"] == "skit"
    assert first["skit"] in (1, 2, 3, 4)
    assert first["barks"] is False
    # Asking again for the same reply gives the same skit.
    again = _claim(client, "n1").json()
    assert again["mode"] == "skit" and again["skit"] == first["skit"]
    second = _claim(client, "n2").json()
    assert second["mode"] == "locked"
    assert _claim(client, "n3").json()["mode"] == "locked"
    # A reload of the skit reply still gets the skit.
    assert _claim(client, "n1").json()["mode"] == "skit"
    assert len(fake_speech) == spoken


def test_barks_off_user_who_already_heard_barks_gets_the_skit_next(
    client, fake_speech, monkeypatch
):
    monkeypatch.setenv("NEURAL_FORGE_VOICE_DEGRADED_BARKS", "on")
    _signup(client, "degraded-midbark@example.com")
    _exhaust(client, "mb")
    assert _claim(client, "m1").json()["mode"] == "bark"
    # The barks are held before this account's next reply.
    monkeypatch.delenv("NEURAL_FORGE_VOICE_DEGRADED_BARKS", raising=False)
    nxt = _claim(client, "m2").json()
    assert nxt["mode"] == "skit"
    assert nxt["skit"] in (1, 2, 3, 4)
    assert _claim(client, "m3").json()["mode"] == "locked"


def test_env_can_turn_the_barks_back_on(client, fake_speech, monkeypatch):
    monkeypatch.setenv("NEURAL_FORGE_VOICE_DEGRADED_BARKS", "on")
    _signup(client, "degraded-backon@example.com")
    _exhaust(client, "bo")
    assert _claim(client, "b1").json()["mode"] == "bark"
    assert _claim(client, "b2").json()["mode"] == "skit"
    assert _claim(client, "b3").json()["mode"] == "locked"
