"""The hosts' little human sounds: a one-time, cached clip library.

Breaths, sighs, fillers, listener sounds, laughs and playful-skeptical
reactions are each a few spoken characters. Synthesized once through the
normal voice path, a clip is cached by its text and voice forever, so the
whole library costs a few hundred characters *once* and nothing after
that — well inside the monthly voice budget. This module is the catalogue
the warm-up script and the page agree on (mirrored in
``frontend/conversation.js``); it never names a model or provider to users.

Audio tags: bracket tags such as ``[laughs]`` only work on the newest
tag-aware model family. The model this site runs does not support them —
it would read the brackets aloud — so on that model every sound is a
plain spoken vocalization ("Ha ha ha.", "Mm-hm."), which it performs
naturally. If the configured model ever changes to a tag-aware one, the
tagged variants below are used instead, with no other change.
"""

from __future__ import annotations

from typing import Any

# kind -> spoken variants, how loud under the speaker (0-1), tagged variant.
SOUND_LIBRARY: dict[str, dict[str, Any]] = {
    "breath": {"texts": ["Hhh.", "Hh.", "Hhh..."], "volume": 0.5, "tag": "[breath]"},
    "sigh": {
        "texts": ["Ahh...", "Hhh, yeah.", "Ohh..."],
        "volume": 0.55,
        "tag": "[sigh]",
    },
    "uh": {"texts": ["Uh...", "Uh, well...", "Er..."], "volume": 0.7, "tag": None},
    "um": {"texts": ["Um...", "Umm...", "Um, so..."], "volume": 0.7, "tag": None},
    "hmm": {"texts": ["Hmm.", "Hmmm.", "Hmm hmm."], "volume": 0.6, "tag": None},
    "mmhm": {"texts": ["Mm-hm.", "Mm hmm.", "Mhm."], "volume": 0.6, "tag": None},
    "right": {
        "texts": ["Right.", "Right, right.", "Yeah, right."],
        "volume": 0.6,
        "tag": None,
    },
    "yeah": {
        "texts": ["Yeah yeah yeah.", "Yeah, yeah.", "Yeah!"],
        "volume": 0.65,
        "tag": None,
    },
    "oh": {"texts": ["Oh.", "Oh!", "Ohh."], "volume": 0.65, "tag": None},
    "huh": {"texts": ["Huh?", "Hmm?", "Wait, huh?"], "volume": 0.65, "tag": None},
    "ahh": {"texts": ["Ahh.", "Ah, okay.", "Ahh, I see."], "volume": 0.6, "tag": None},
    "whoa": {
        "texts": ["Whoa.", "Whoa, okay.", "Oh, whoa."],
        "volume": 0.7,
        "tag": None,
    },
    "chuckle": {
        "texts": ["Ha.", "Heh.", "Haha, sorry."],
        "volume": 0.7,
        "tag": "[chuckles]",
    },
    "laugh": {
        "texts": ["Ha ha ha.", "Haha!", "Ha, ha ha."],
        "volume": 0.8,
        "tag": "[laughs]",
    },
    "scoff": {"texts": ["Pfft.", "Hmph.", "Tch."], "volume": 0.6, "tag": "[scoffs]"},
    "tsk": {"texts": ["Tsk.", "Tsk tsk.", "Ah, tsk."], "volume": 0.55, "tag": None},
    "thinking": {
        "texts": ["Hmm, let me think...", "Hmm...", "Let me think..."],
        "volume": 0.7,
        "tag": None,
    },
    "gasp": {
        "texts": ["Ah!", "Oh!", "Hah!"],
        "volume": 0.7,
        "tag": None,
    },
    "well": {
        "texts": ["Well...", "Well, so...", "Okay, well..."],
        "volume": 0.7,
        "tag": None,
    },
    "mm": {"texts": ["Mm-mm.", "Mm mm.", "Mm-mm, no."], "volume": 0.6, "tag": None},
    "nah": {"texts": ["Nah.", "Nah, nah.", "Eh, nah."], "volume": 0.65, "tag": None},
    "ugh": {
        "texts": ["Ugh.", "Ugh, okay.", "Oh, ugh."],
        "volume": 0.6,
        "tag": "[sighs]",
    },
    "exhale": {
        "texts": ["Hhh...", "Ohh, come on...", "Haaa..."],
        "volume": 0.6,
        "tag": "[exhales]",
    },
    "comeon": {
        "texts": ["Come on.", "Oh, come on.", "Come on, really?"],
        "volume": 0.7,
        "tag": None,
    },
    "eh": {"texts": ["Eh...", "Eh?", "Ehh..."], "volume": 0.6, "tag": None},
    "waitwhat": {
        "texts": ["Wait, what?", "What?", "Hold on, what?"],
        "volume": 0.7,
        "tag": None,
    },
    "nonono": {
        "texts": ["No no no.", "No, no.", "Nope, no."],
        "volume": 0.7,
        "tag": None,
    },
    "okaay": {
        "texts": ["Okaaay...", "Okayy...", "Okaaay."],
        "volume": 0.65,
        "tag": None,
    },
}

# Playful-skeptical listener sounds, used only when the listening host's
# own coming line actually disagrees with the claim being made.
SKEPTICAL_KINDS = (
    "mm",
    "nah",
    "ugh",
    "exhale",
    "comeon",
    "eh",
    "waitwhat",
    "nonono",
    "okaay",
    "scoff",
)

SOUND_KINDS = tuple(SOUND_LIBRARY)


def model_supports_audio_tags(model_id: str) -> bool:
    """Bracket audio tags work only on the tag-aware (v3) model family.

    The Flash model in use has no tag support, so tagged text must never
    reach it: it would be read aloud as words.
    """
    return "v3" in str(model_id or "").lower()


def sound_text(kind: str, variant: int, model_id: str) -> str:
    """The exact string to synthesize for one sound on the given model."""
    entry = SOUND_LIBRARY[kind]
    texts: list[str] = entry["texts"]
    text = texts[abs(int(variant)) % len(texts)]
    tag = entry.get("tag")
    if tag and model_supports_audio_tags(model_id):
        return f"{tag} {text}"
    return text


def library_catalog(model_id: str) -> dict[str, Any]:
    """What the page may ask for, per kind, resolved for the current model."""
    return {
        "kinds": {
            kind: {
                "volume": entry["volume"],
                "skeptical": kind in SKEPTICAL_KINDS,
                "texts": [
                    sound_text(kind, i, model_id) for i in range(len(entry["texts"]))
                ],
            }
            for kind, entry in SOUND_LIBRARY.items()
        },
    }


def one_time_char_cost(model_id: str, hosts: int = 2) -> int:
    """Characters to synthesize the whole library once, per host voice."""
    total = sum(
        len(sound_text(kind, i, model_id))
        for kind, entry in SOUND_LIBRARY.items()
        for i in range(len(entry["texts"]))
    )
    return total * hosts
