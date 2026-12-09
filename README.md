# social-autopilot

The social and articles lane of a content operation: daily proposals, branded media cards,
a human approval gate bound to the exact payload, dry-run-first posting — and an articles
lane that researches, drafts with sourced claims, and prepares draft PRs. **Nothing posts
without a named human approving the exact text they saw.**

## The safety model (the point of the whole thing)

- `propose` → `prepare` → `approve` → `send`, one step per call, each idempotent.
- `prepare` prints a **payload hash**; `approve --item <id> --hash <that hash> --approved-by
  "<name>" --approved-at <iso>` mints an approval only if the hash equals the current payload
  — the approval is bound to the exact text the human saw, and records who approved.
- `send` never mints an approval: it uses an existing unspent one or refuses. It is a **dry
  run unless `--live`**. Approvals expire after 72 h. The approval key stays mode 600.
- The trust model, stated plainly: the gate proves a named person approved this exact text.
  It does not defend against someone who already controls the operator account.

## What's inside

- **Cards** (`media.mjs`): branded SVG → PNG via resvg, no browser. Platform sizes
  (instagram 1080x1350, x/linkedin 1200x675, facebook 1200x630), hook text auto-fit.
  `hostCard()` uploads to your Supabase bucket and returns the public URL only after a 200 GET.
- **Sending** (`adapters/send.mjs`): one request per network, each with that network's
  caption, to the client's Make "social poster" webhook — taken from the client's config file,
  never hardcoded — or nothing, on a dry run. `adapters/x.mjs` builds the approved entry for an
  external X posting script (`X_POST_SCRIPT`, which must support `--dry-run`).
- **Daily wake** (`social-daily.mjs`): for each brand in `social-daily.json`, proposes angles
  and chains published articles into social seeds — **propose only**. It writes files and
  prints JSON; it never messages anyone and never posts. The nudge goes to a script you wire
  (`NUDGE_SCRIPT`, receives message + log path). Idempotent per day; failures are named.
- **Articles lane** (`articles/`): theme → research with sources (every claim needs wording,
  URL, title and read-date — missing any, it is refused, never filled in) → draft whose body
  must carry `[n]` markers resolving to sourced claims → SEO (title ≤60, description ≤155) →
  publish prep. The content hash covers title and body: any edit after approval needs a new
  approval. `articles/vallarian-publish.mjs` opens a **draft PR** against your site repo
  (`SITE_GH_REPO`) with a fail-closed git-identity gate; `articles/adapters/{wordpress,
  shopify-blog,webflow}.mjs` send an approved article to a client site as a **draft** —
  going live is refused unless `allowLive` is set.

## Client config (per-client, no code edits)

Everything that differs between clients lives in ONE config file per client —
`clients/<name>.json`; the three samples in `clients/` ship with the repo:

```json
{
  "client": "acme",
  "brand": {
    "name": "Acme Courses",
    "tone": "friendly, encouraging, practical",
    "audience": "adults learning a new language",
    "banned_words": ["guaranteed", "effortless"],
    "palette": {
      "bg": "#000000", "accent": "#E08A4A", "accent2": "#6BA3BE",
      "text": "#F5F0EB", "muted": "#A6A29F", "font": "Inter", "mono": "JetBrains Mono"
    }
  },
  "networks": [
    { "key_env": "ACME_IG_NETWORK", "needs_media": true, "media": true },
    { "key_env": "ACME_X_NETWORK", "x": true }
  ],
  "webhook": { "env": "MAKE_ACME_WEBHOOK" }
}
```

- **Network keys are env NAMES, never values**: the config says which environment variable holds
  each network's key (`ACME_IG_NETWORK`); the value itself lives in the client's environment. A
  literal `"key"` in a config file is refused at load.
- **The webhook** comes from the same file: a literal https `url` or an `env` name. Never hardcoded.
- The brand voice (name, tone, audience, banned_words, optional `ai_topics`) and the card palette
  come from the same file: onboarding a client is a new JSON file, not a code change.
- `CLIENTS_DIR` (or `deps.clientsDir`) points a lane at the directory of client files it serves;
  the repo's `clients/` samples are the default. An unset network-key env fails by name
  (`client "acme" network key env ACME_X_NETWORK is not set`).
- The proof that this is real, not aspirational: `tests/client-config.test.mjs` writes a second
  client the repo has never heard of and runs the whole lane — propose → prepare → approve →
  send, dry run and live — with zero code changes.

## Setup

1. **Prereqs**: Node ≥ 22 (`node --test`, built-in SQLite), an npm install, and
   `bash fetch-fonts.sh` once (Inter + JetBrains Mono from google/fonts, OFL; fonts are not
   committed).
2. **State paths** (all env-overridable): `CONTENT_LOOP_DIR` (default `~/.content-loop`),
   `CONTENT_LOOP_SOCIAL_DIR` (default `~/.content-loop/social`), `ARTICLE_STORE` (the SQLite
   store), `APPROVAL_KEY` (mode 600).
3. **Writing model** (`llm.mjs`): every model response is untrusted text behind a strict-JSON
   gate. Point `CONTENT_LOOP_LLM_MODEL` / the injectable client at your provider.
4. **Cards + sending**: `SUPABASE_URL`, `SUPABASE_PROJECT`, `SUPABASE_BUCKET`, and
   `SUPABASE_MCP_ACCESS_TOKEN` (or `SECRETS_HELPER` — a command that prints a secret by name);
   the Make webhook comes from each client config (`webhook.url` or `webhook.env`); `X_POST_SCRIPT`
   for the X adapter; the client config directory via `CLIENTS_DIR` (default `clients/`).
5. **Articles**: `SITE_GH_REPO` (the repo the draft PR targets), plus per-adapter client
   credentials from env (`SHOPIFY_TOKEN`, WordPress application password, Webflow token).
6. **Wake**: `node social-daily.mjs` (the cron wrapper is install-specific; the module is the
   whole logic). `NUDGE_SCRIPT` optional — without it the wake logs and moves on.
7. **Tests**: `npm test` (`node --test`, hermetic — stubbed fetch, no network, no real
   credentials).

## Measured results

- Full suite: **188 passed, 0 failed, 2 skipped of 190** (`node --test`, Node 24.21, clean
  install). The 2 skips are the live-state facts — they run only when a live brands file and
  store exist, which is the hermetic design. Every network call in the suite is stubbed and
  every store is a temp SQLite file.
- Per-client config is proven with a second client the repo has never heard of: the whole lane
  runs from its config file alone (brand voice, network keys from env names, webhook) with zero
  code changes — `tests/client-config.test.mjs`.
- The approval gate's refusal paths are tested by watching them block: wrong hash, edited
  after approval, expired, spent, bad signature, unknown item — each sends nothing and leaves
  the approval unspent.
- Card rendering is proven byte-wise: sizes, auto-fit and the resvg output are asserted in
  `tests/social-media.test.mjs` and `tests/charts.test.mjs`.

## Layout

```
social-run.mjs  social-daily.mjs  social-daily.json   the social lane + daily wake
client.mjs  clients/*.json                        per-client config: brand, network keys, webhook
media.mjs  brands.mjs  platform-rules.mjs          cards, voices (from client config), platform rules
approval.mjs  publish.mjs  store.mjs  steps.mjs  links.mjs  llm.mjs  reader.mjs   the gate + core
adapters/       send.mjs (Make webhook)  x.mjs (external X script)
articles/       the articles lane + client-site draft adapters
tests/          the hermetic suite (node --test)
```

---

© Vallarian. All rights reserved.