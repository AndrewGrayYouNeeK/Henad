# Henad LoRA starter kit

Teach a small, fast AI model to talk like **Henad** and/or **Nous** (plain-spoken, short, honest, spoken-friendly), then run the adapter(s) on Cloudflare Workers AI next to the main chat hosts.

**The plan:** keep the large hosts for hard questions. Add small Mistral-7B LoRA adapters for everyday chat and Talk mode — one for Henad, one for Nous — trained from `henad_chat.jsonl` and `nous_chat.jsonl`.

> **Name swap:** if Henad gets renamed (for example Tholun), nothing here breaks. Set `APP_NAME` in the notebook's first cell and it swaps the name in every example before training. See [Renaming](#renaming-the-app).

## What's in this folder

| File | What it is |
| --- | --- |
| `henad_chat.jsonl` | 336 training chats in the Henad voice, one per line |
| `nous_chat.jsonl` | 90 training chats in the Nous voice (standalone LoRA dataset) |
| `system_prompt.txt` | Henad persona prompt every Henad example starts with (use the same one at chat time) |
| `system_prompt_nous.txt` | Nous persona prompt for `nous_chat.jsonl` and the joint examples |
| `henad_nous_joint.jsonl` | 167 chats with Henad and Nous together: independent takes, back-and-forth turns, combined summaries |
| `tools/validate_joint.py` | Checks the joint examples file (no training talk, no model names, no declared winners) |
| `henad_lora_colab.ipynb` | Colab notebook that trains Henad, Nous, or both (`TARGET_HOST`) and exports `henad-lora-adapter.zip` / `nous-lora-adapter.zip` |
| `tools/validate_dataset.py` | Checks a single-host file: `python3 training/tools/validate_dataset.py [path]` |

## Which model, and why

Checked against Cloudflare's docs and model catalog on Nov 27, 2026.

**Workers AI accepts BYO LoRA adapters only on these dedicated base models:**

| Base model on Workers AI | Context window | Notes |
| --- | --- | --- |
| `@cf/mistral/mistral-7b-instruct-v0.2-lora` | 15,000 tokens | No deprecation date listed. **This is the pick.** |
| `@cf/google/gemma-7b-it-lora` | 3,500 tokens | Beta. The catalog lists a planned deprecation date of Nov 20, 2026. |
| `@cf/google/gemma-2b-it-lora` | 8,192 tokens | Beta. Same planned deprecation date. |
| `@cf/meta-llama/llama-2-7b-chat-hf-lora` | 8,192 tokens | Beta. Same planned deprecation date. |

Cloudflare's docs say the base model it runs for LoRA must not be quantized, and that `model_type` in `adapter_config.json` must be `mistral`, `gemma` or `llama`.

**One honest caveat:** the free Colab T4 can't fit a full-precision 7B model for training, so the notebook trains on a 4-bit copy of Mistral (this is called QLoRA). The adapter it saves is the same shape and gets applied to Cloudflare's full-precision Mistral. That's a standard, widely used setup, but it hasn't been tested end to end on Workers AI yet, so do step 4 (test) before routing any real traffic. If the answers come out off, train on a bigger GPU with `load_in_4bit = False` in the notebook.

**GPT-OSS 120B does not support LoRA.** It isn't on the list above, and its catalog entry has no LoRA flag. (Its request schema shows a generic `lora` field, but Cloudflare's docs only promise LoRA on the models in the table.) Don't plan on tuning 120B on Workers AI.

**Limits (from Cloudflare's docs):**
- Rank `r` must be 8 or lower (the docs say larger ranks up to 32 can work, but 8 is the safe value, and the notebook uses 8).
- Adapter file must be under 300 MB. Ours is roughly 15 MB.
- Files must be named exactly `adapter_model.safetensors` and `adapter_config.json`.
- Up to 100 adapters per account.
- LoRA is in open beta and free during the beta.

**Recommendation: Mistral-7B-Instruct-v0.2.** It's the only LoRA-capable model with no deprecation date, it has the biggest context window of the four (15,000 tokens, so Talk mode can keep a long conversation), it's strong for its size at chatty, instruction-following replies, and it's Apache-2.0 licensed. Gemma 2B would be a bit faster, but it's weaker at humor and facts, and it's on Cloudflare's deprecation list.

> Heads up on speed: a 7B model is much faster than 120B, but "fast" depends on Workers AI load. Test it with Talk mode before you switch everyone over.

## Beginner steps

### 1. Train in Colab (free, about 20 minutes)

1. Open the notebook: **[Open in Colab](https://colab.research.google.com/github/AndrewGrayYouNeeK/Henad/blob/main/training/henad_lora_colab.ipynb)**
2. Sign in with a Google account.
3. Top menu: **Runtime → Change runtime type → T4 GPU → Save**.
4. In the Settings cell, set `TARGET_HOST` to `"henad"`, `"nous"`, or `"both"` (default).
5. Top menu: **Runtime → Run all**. Wait for it. When it asks permission to download at the end, allow it.
6. Read the probe chats. Does each host sound right? Download `henad-lora-adapter.zip` and/or `nous-lora-adapter.zip`.

If it doesn't sound right, see [Making it better](#making-it-better).

Note: Colab's free GPU isn't guaranteed, and Unsloth changes often. If the install cell fails, open Unsloth's latest Mistral notebook and copy its install cell over ours.

### 2. Unzip and check the files

```bash
unzip henad-lora-adapter.zip -d henad-lora
unzip nous-lora-adapter.zip -d nous-lora
ls henad-lora nous-lora
# each folder: adapter_config.json  adapter_model.safetensors
grep -E '"r"|model_type' henad-lora/adapter_config.json nous-lora/adapter_config.json
# "r": 8   and   "model_type": "mistral"
```

### 3. Upload the adapter to Cloudflare with wrangler

You'll need to be logged in to Cloudflare once (`npx wrangler login`). The account is `d74b0de637f4d9d9eb3efb9e13142784`.

```bash
export CLOUDFLARE_ACCOUNT_ID=d74b0de637f4d9d9eb3efb9e13142784
npx wrangler ai finetune create @cf/mistral/mistral-7b-instruct-v0.2-lora henad-chat-v1 ./henad-lora
npx wrangler ai finetune create @cf/mistral/mistral-7b-instruct-v0.2-lora nous-chat-v1 ./nous-lora
npx wrangler ai finetune list
```

`henad-chat-v1` / `nous-chat-v1` are the names you'll use in code. You can't edit an adapter after upload, so for a new version upload a new one (`henad-chat-v2`, `nous-chat-v2`) and switch the name.

The same upload also works through Cloudflare's REST API if you prefer curl (token needs `Workers AI: Edit`). Wrangler is simpler.

### 4. Test it before wiring it in

Use the same prompt shape the model was trained on (Mistral's `[INST]` format, with the system prompt at the top of the first user turn). Replace `$TOKEN` with an API token that has Workers AI access (never paste the token in chat or commit it).

```bash
SYSTEM="$(cat training/system_prompt.txt)"
curl -s "https://api.cloudflare.com/client/v4/accounts/d74b0de637f4d9d9eb3efb9e13142784/ai/run/@cf/mistral/mistral-7b-instruct-v0.2-lora" \
  -H "Authorization: Bearer $TOKEN" \
  -d "$(jq -n --arg p "<s>[INST] $SYSTEM

Who made you? [/INST]" '{prompt:$p, raw:true, lora:"henad-chat-v1", max_tokens:160, temperature:0.8}')"
```

In a Worker it looks like this:

```ts
const result = await env.AI.run("@cf/mistral/mistral-7b-instruct-v0.2-lora", {
  prompt: `<s>[INST] ${system}\n\n${question} [/INST]`, // same format as training
  raw: true,                                           // we supply the chat template ourselves
  lora: "henad-chat-v1",                                // the finetune name (or id) from wrangler
  max_tokens: 160,
  temperature: 0.8,
});
```

Cloudflare's docs show `raw: true` together with a `messages` array. We use `prompt` so the text matches training exactly. If the reply is garbled or starts with extra tokens, try removing the leading `<s>` (Workers AI may add it itself) and compare.

## Making it better

- **Too robotic or bland?** Add more natural-voice examples to `henad_chat.jsonl` and train again. 200 to 1,000 good examples beats thousands of sloppy ones.
- **Repeats examples word for word?** It's overtrained. Set `EPOCHS = 2` in the notebook.
- **Barely changed?** Add more examples, or try `EPOCHS = 4`.
- Add examples the same way as the others, as one JSON object per line:
  ```json
  {"messages":[{"role":"system","content":"<paste training/system_prompt.txt>"},{"role":"user","content":"..."},{"role":"assistant","content":"..."}]}
  ```
- Always run validators after editing:
```bash
python3 training/tools/validate_dataset.py training/henad_chat.jsonl
python3 training/tools/validate_dataset.py training/nous_chat.jsonl
python3 training/tools/validate_joint.py
```
They check format, the matching system prompt, the canonical creator answer, adult terms, model/provider leaks in assistant answers, and anything that looks like a secret.

Rules for examples: short and spoken-friendly, honest when unsure, with humor only inside a real answer (never a labeled or unprompted joke), controversial topics from every side with named sources, no hidden reasoning, no secrets, no live weather or prices made up. Serious topics get kindness first.

The creator answer must stay word for word: *created by and is owned by Andrew Gray, founder, owner and CEO of YouNeeK (pronounced "unique")*.

## Collecting examples in the app (owner only)

Signed in as the owner (with a passkey or authenticator code), every Henad reply and every Nous reply gets three buttons:

- **👍 Save**: saves your question and that answer, as-is, as a good example for that host.
- **✏️ Fix it**: opens an editor with the answer filled in. Rewrite it the way that host should have said it and save.
- **👎 That was bad**: one tap saves the question and the bad answer as a **rejected** example. Then **Fix it now?** lets you write the right answer, saved as a good example and linked to the bad one.

The **🧠** button next to the attach buttons opens **Add example**: pick Henad or Nous, type a question and the perfect answer from scratch (add more turns if you want) and save. **See all examples** (also under Account → Owner → Training examples) lists everything with counts, a Good/Rejected filter, search, tags, edit and delete, plus **Export Henad JSONL** (good Henad examples, same format as `henad_chat.jsonl`), **Export Nous JSONL** (good Nous examples, same format as `nous_chat.jsonl`) and **Export rejected**.

Rejected examples are exported separately (`rejected.jsonl`, each line has `"label": "rejected"`) and are never mixed into the SFT data. Don't append them to `henad_chat.jsonl` or `nous_chat.jsonl`.

Examples live in the D1 table `training_examples`, with a `host` column so Henad and Nous stay apart. Anything that looks like a key or token is refused. A weekly GitHub Action in the **private** repo `AndrewGrayYouNeeK/henad-training-data` backs both files up to `training/collected/examples.jsonl` and `training/collected/rejected.jsonl` there. It's a private repo because the examples come from real chats and this repo is public.

To train with them: download **Export Henad JSONL** and run `cat examples-henad.jsonl >> training/henad_chat.jsonl`, or download **Export Nous JSONL** and run `cat examples-nous.jsonl >> training/nous_chat.jsonl` (or upload it to Colab and point `DATA_URL` at it), then run `python3 training/tools/validate_dataset.py`. Keep each host's export on that host's file.

## Renaming the app

1. In the notebook's settings cell, set `APP_NAME` to the new name. The notebook swaps `Henad` for it in every example and in the system prompt before training.
2. Fix by hand in `henad_chat.jsonl` and `system_prompt.txt` any lines that depend on how the old name sounds. Search for `HEN-add`. The "What's your name?" examples spell out the pronunciation. (The app was renamed from Nous to Henad on Nov 27, 2026; the data was updated then.)
3. Train again and upload as a new finetune name (for example `newname-chat-v1`), then change the name in the routing code. Keep the system prompt identical in training and in the Worker.

## What this doesn't cover (on purpose)

- **Unhinged mode** isn't in the training data. It stays on GPT-OSS 120B, off by default, as it is today.
- **Live data answers** (weather, markets, space, forecasts) still come from the app's own tools. The data includes a few examples of rewriting a factual reply in the Henad voice without changing any numbers, but the app should still check that every number survived (it already does for 120B).
- **The chat code is not changed.** Nothing in `deploy/cloudflare/` is touched by this kit.

## Code change needed later (not done yet)

When the adapter is uploaded and tested, the routing change lives in `deploy/cloudflare/src/live/ai.ts` plus its tests:

1. **Add constants** next to `PRIMARY_MODEL` and `FALLBACK_MODEL`: `LORA_MODEL = "@cf/mistral/mistral-7b-instruct-v0.2-lora"`, and read the finetune name from an env var (for example `HENAD_LORA_NAME`, default empty). If the name is empty, routing stays exactly as it is today, so the change ships safely off.
2. **Add a LoRA system prompt:** import the exact text of `training/system_prompt.txt`. The LoRA model must see the same persona text it was trained on, not the long `SYSTEM_PROMPT`. Keep the `HARD_LIMITS` rules too.
3. **Add a branch in `chatInputs`** for `LORA_MODEL`: return `{ prompt: "<s>[INST] " + system + "\n\n" + content + " [/INST]", raw: true, lora: name, max_tokens, temperature }` instead of `messages`. Multi-turn history needs the `[INST] ... [/INST] answer</s>` format, built like `to_mistral_text` in the notebook.
4. **Add a small router**, for example `pickChatModel({ mode, talk, question, hasTools })`:
   - Send to the LoRA model: Talk mode, short everyday questions, small talk, jokes, quick explainers.
   - Keep on GPT-OSS 120B: Unhinged mode, tool and agent-loop calls, code, math and anything that needs live data, long or research-style questions, and controversial topics where sources matter.
5. **Fallback in both directions:** if the LoRA call errors or returns empty text, retry on 120B. Strip stray `[INST]`, `[/INST]`, `<s>` and `</s>` from the output before showing or speaking it.
6. **Quota accounting:** `usageNeurons` and the neuron constants are written for 120B. LoRA inference is free during Cloudflare's open beta, so count it at zero for now and recheck pricing when beta ends. Update `deploy/cloudflare/test/aiQuota.test.ts`, and add tests for the router and for the fallback.
7. **Voice:** Talk mode's speech substitutions (Henad spoken as "Hen-add", Nous as "Noose", YouNeeK as "unique") are applied after the model answers, so they don't change.
8. **Roll out behind the env var,** compare 120B and LoRA answers side by side on the same questions, then turn it on. Don't redeploy an older image to roll back, just clear the env var.

Worker-only changes need no container image or pin, but do follow the normal deploy flow for the Worker.


## Henad and Nous together (`henad_nous_joint.jsonl`)

Same chat format as `henad_chat.jsonl`. Each conversation is two consecutive lines, Henad's first and then Nous's, so the pairs stay together. The eight combined summaries are single lines that start with the neutral summary prompt.

- **Independent takes (26 pairs):** each host answers on their own, in their own voice. Henad goes big picture and logic, Nous goes human and practical.
- **Back-and-forth (12 pairs):** each host reads the other's first take, says where they agree, where they still disagree, and what would change their mind. Nobody wins.
- **Combined summaries (8):** a neutral write-up that keeps disagreements and never picks a winner.
- **Two hosts, small talk (14 pairs):** who they are, how they differ, what happens when they disagree.

**Heart chamber and monad material (Dec 12, 2026):** four chats in `henad_chat.jsonl` and two independent-take pairs in `henad_nous_joint.jsonl` cover the "hidden chamber of the heart" and the monad across Sufism (Qalb, Sirr, dhikr), the Upanishads (Hridaya Guha, Anahata), Gnostic, Hermetic and Kabbalistic sources, Theosophy and Drunvalo Melchizedek, and HeartMath. Each answer presents the teaching as a tradition and says plainly that cardiology finds four chambers and no measured link to a monad. No safety or refusal rules changed.

**Voice-call material (Dec 12, 2026):** sixteen chats in `henad_chat.jsonl` and six independent-take pairs in `henad_nous_joint.jsonl` cover: catching human-sounding word swaps ("astute" and reading the room versus seeing the truth, "earned", "good", "no harm", "uncomfortable"), being wrong versus lying (and hedging that works as a dodge), staying direct under repeated questioning, the Gnostic Monad, Demiurge, Archons, vessels and sparks, the Gospel of Judas (Codex Tchacos pp. 45 to 47), China's student evaluation timeline versus Common Core (no documented link), the Hebrew of Genesis 1:2 and Gap Theory, Solomon's seals versus the 2018 emoji claim, and "efficacy". Only the one quoted "astute" line comes from the call; every other exchange is written fresh from checked facts. No safety or refusal rules changed.

Nothing in them talks about training, datasets or any model or company. `python3 training/tools/validate_joint.py` enforces that. The system prompts also carry the rule to never bring up how they were built or what they were trained on unless asked directly.

**Cost and time (not run):** on the free Colab T4 the existing notebook takes about 20 minutes for the 291 Henad examples. Adding these 112 is roughly 7 more minutes, so about 30 minutes in total and $0 on the free tier (a paid T4 session is around $0.20 to $0.50). Workers AI LoRA hosting is free during the beta.

**Important:** Workers AI only accepts LoRA adapters on the Mistral 7B, Gemma 7B/2B and Llama 2 7B bases listed above. Henad and Nous now run on other models, so a trained adapter would not apply to them. The fix that works today is the prompt rule, and these examples are ready if you later move to a base that accepts adapters.
