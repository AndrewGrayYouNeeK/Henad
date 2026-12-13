# Cloudflare Containers front door

This directory is a Worker named `real-neural-forge-api`. It is not the
dashboard Worker `real-neural-forge` or `real-neural-forge-frontend`.
Do not deploy this repository as `youneek-xyz`. `henad.youneek.*` (the app) and
the old hosts `nous.youneek.*` and `forge.youneek.*` are routes only in this directory.

The live API is https://real-neural-forge-api.youneekartifacts.workers.dev.
`wrangler.jsonc` pins `main-<sha>` in the Cloudflare registry. It does not
follow `:latest`. Redeploy steps, the Workers Paid plan, and the required
secrets are in the repository README under **Live hosting**. Run Wrangler
from this directory after `npm install`. Do not move `wrangler.jsonc` to
the repository root, and do not delete the `v1` Durable Object migration.
Do not add a Durable Object `exports` entry next to that migration.

Visitor accounts, sessions, and workspace metadata are in the D1 database
`neural-forge-workspaces` (`WORKSPACES_DB`). Dataset and checkpoint bytes are
in the R2 bucket of the same name (`WORKSPACES`). Create them once with the
commands in the repository README under **Live hosting**. The container
reaches those bindings only through `/_bindings/sql` and `/_bindings/object`,
which require `NEURAL_FORGE_STORAGE_SECRET`.

`routes` attach `henad.youneek.dev`, `henad.youneek.xyz`, and the old hosts
`nous.youneek.*` and `forge.youneek.*`, which 301 to henad.* (see `src/auth/gate.ts`). `workers_dev`
stays true. Session cookies are host-only; this Worker does not set a cookie
`Domain`.

`NeuralForgeContainer` sleeps after 10 minutes without activity. After a
`POST /train` is accepted (or returns 409 because training is already
running), the class schedules `watchTraining` every three minutes. That
callback renews the activity timeout and polls `GET /training/status` until
the run is no longer `running`. Do not replace `Container.alarm()`; the base
class uses it to apply `sleepAfter`.

## What each host sees (Independent / Debate / Collaborative / Synthesis)

Isolation is enforced in `src/dual/independent.ts`, `src/dual/orchestrator.ts`,
`src/agent/handle.ts` and the `isolated` flag in `src/agent/loop.ts`.

- **Independent** (default "both" mode, Talk included): each host's model call
  gets only (1) the user's current message, (2) a per-host snapshot of the
  shared conversation history from *before* this turn, and (3) its own persona
  prompt. Both calls run in parallel. Neither host gets anything the other
  produced this turn: no opener (there is no opener), no draft, no answer, no
  follow-up brief, and no summary. There is no synthesis in an Independent turn.
  Answers are shown to the user as each finishes, but are saved to the thread
  only after both are final, in Henad-then-Nous order.
- **Debate / Collaborative**: the first takes follow the same blind, parallel
  rule and are locked once written. Only then do the discussion rounds show
  each host the other's locked take (challenge / rebuttal / revision briefs).
- **Synthesis** (and Collaborative/Debate's closing step, plus the user-opened
  "Compare both answers"): a separate model call may read both answers, but
  only *after* both are final. Its result is never fed back into a host's
  current-turn call. Compare results are cached per account keyed by the exact
  question and both final answers.
- **Earlier turns**: prior-turn answers from both hosts inside the history
  snapshot are visible to both hosts in every mode. That is intentional — the
  user already saw them side by side. Current-turn answers join that history
  only for the next turn. The shared memory prompt and any attached-file text
  are likewise pre-turn snapshots built from the user's own message/files and
  stored facts, never from a host's current-turn output.
- **Tools and caching while isolated**: memory/scenario/workspace/report/alert
  tools (`SHARED_STATE_TOOL_NAMES` in `src/agent/protocol.ts`) are blocked
  during Independent turns and blind first takes, so one host cannot write
  state mid-turn that the other reads back. Remaining tools (live data,
  forecasts on named series, web/wiki) return external or deterministic data
  keyed by their arguments — not by a host's answer — and knowledge/tool
  caches are keyed the same way, so a cache hit cannot carry one host's
  current-turn text to the other.

## Live knowledge and safety (chat)

- `src/agent/knowledge.ts`: `web_search`, `wiki_summary`, `read_page` tools. Free, keyless
  sources only: Wikipedia Action API search, Wikipedia REST summaries, and Wikipedia
  "Portal:Current events" daily pages (news items link their outlet). Results are cached
  (in-isolate LRU + Cache API). Daily lookups per user live in D1 `knowledge_usage`
  (migration `0015_knowledge_usage.sql`): visitors 60, signed-in 200, owner 1000, global 6000.
- `src/agent/safety.ts`: Llama Guard 3 (`@cf/meta/llama-guard-3-8b`) runs only when a keyword
  prefilter sees a possibly dangerous ask, and only blocks S1/S4/S9/S11. Controversial,
  political, conspiracy, medical and legal topics are never blocked.

## Account emails, memory and the owner dashboard

- **Email** (confirm address, reset password) goes through the Cloudflare
  Email Sending binding `EMAIL` from `no-reply@youneek.dev` (`HENAD_EMAIL_FROM`).
  Sending stays **off** (`app_settings.email_sending`) until the owner opens
  Settings → Usage dashboard → **Send test & turn on**, which mails only the
  owner's own address and turns email on only if that send works. Setup errors
  (domain not onboarded, etc.) switch it back off by themselves. While email is
  off, confirming an email is skipped and "Forgot password?" says reset by
  email is not working yet — the same answer for every address.
  One-time setup: onboard `youneek.dev` under Compute → Email Service →
  Email Sending in the dashboard (adds `cf-bounce` MX/SPF/DKIM and `_dmarc`).
- Reset links are one-time, stored as sha256 hashes, expire in 30 minutes,
  and are rate-limited per network and per address. A reset signs the account
  out everywhere. The owner account still needs an authenticator code or a
  recovery code to reset, and an unclaimed owner never gets a reset link.
- **Memory** (`user_memory`, `memory_settings`) is per signed-in account only.
  Users see, delete and turn it off in Settings (`/agent/memory`,
  `/agent/memory/settings`).
- **Usage dashboard** (`GET /owner/usage`, `POST /owner/email`) returns counts
  only and answers 404 to anyone but a role=owner session with a fresh second
  factor.
- **What's changed** (`GET /owner/changes`, same owner gate) lists open PRs
  (pending, not live) and recently merged PRs for the public
  `AndrewGrayYouNeeK/Henad` repo from the unauthenticated GitHub API,
  cached for ten minutes. No token or secret is needed.

## Durable conversation memory (Henad and Nous)

Both hosts load a short shared block, "## Durable Conversation Memory", at the start of every conversation, guests and signed-in users alike. It sits in front of the per-user memory (`user_memory`) and never replaces it.

- Source of truth: `src/agent/durableMemory.ts` (full form for agent chat, compact form for Dual Thinking rounds).
- D1: migration `0028_durable_memory.sql` creates `durable_memory` and seeds the same text with INSERT OR IGNORE. A row is used only if its version is at least `DURABLE_MEMORY_VERSION` and it passes the loader checks (length, no model or provider names, no override wording); otherwise the code text is used. Bump the version whenever the code text changes. `enabled = 0` is the off switch.
- It adds lessons only. Safety limits and refusal boundaries live in the base prompts and are not touched.


## Dual Thinking Phase 3

- **Side by side** (`frontend/dual-lab.js`): every two-host answer gets a *Side by side* button. It shows Henad™ (amber) and Nous (rose) in two columns, with a switch between *Two independent answers* and *One answer (synthesis)*, a sources and evidence panel, and confidence and uncertainty meters for each answer.
- **Three ways to think**: Independent, Challenge and Synthesis. Challenge is the engine's `debate`; `collaborative` is the *Challenge + build* variant.
- **Meters** (`POST /agent/dual/meters`, account required, no AI call): each meter is low, medium or high (never a percentage) and comes with the reason for that level.
- **Third Opinion** (`POST /agent/dual/evaluate`, account required): a separate reviewer that sees the answers as A and B in random order. Any sentence that picks a winner is dropped, and `winner_declared` is always false. It makes at most one lite call per pair of answers, and the result is cached in `dual_compare_cache` under an `eval_` key.
- **Labs** (`dual_lab` on `/agent/chat`):
  - `live_research` forces web search for both hosts.
  - `investigation` adds an evidence block for both hosts. Secrets are redacted from it, and the hosts treat it as data, not instructions.
  - Both labs run as Independent turns, so Fast and Expert are off.
- **History** (`/agent/dual/history`, migration `0032`): saved disagreements and how the person resolved them, in their own words.
- **Memory sharing** (`/agent/memory-sharing`, migration `0033`): each saved fact is set to `both`, `henad`, `nous` or `none`. Each host's memory prompt, and `recall_memory` for that host, only include the facts shared with it. Facts with no row are shared with both, so behavior is unchanged until someone sets this.
- **Backup takeover**: when a host's backup engine answers, the reply carries `backup: true` and a plain-language `backup_note`. Dual messages carry `backup`. The engine is never named.
