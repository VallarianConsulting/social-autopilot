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
  caption, to your Make "social poster" webhook (`MAKE_SOCIAL_POSTER_WEBHOOK`) — or nothing,
  on a dry run. `adapters/x.mjs` builds the approved entry for an external X posting script
  (`X_POST_SCRIPT`, which must support `--dry-run`).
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
   `MAKE_SOCIAL_POSTER_WEBHOOK` (or `SECRETS_HELPER`); `X_POST_SCRIPT` for the X adapter.
5. **Articles**: `SITE_GH_REPO` (the repo the draft PR targets), plus per-adapter client
   credentials from env (`SHOPIFY_TOKEN`, WordPress application password, Webflow token).
6. **Wake**: `node social-daily.mjs` (the cron wrapper is install-specific; the module is the
   whole logic). `NUDGE_SCRIPT` optional — without it the wake logs and moves on.
7. **Tests**: `npm test` (`node --test`, hermetic — stubbed fetch, no network, no real
   credentials).

## Measured results

- Full suite: **178 passed, 0 failed, 2 skipped of 180** (`node --test`, Node 24.21, clean
  install). The 2 skips are the live-state facts — they run only when a live brands file and
  store exist, which is the hermetic design. Every network call in the suite is stubbed and
  every store is a temp SQLite file.
- The approval gate's refusal paths are tested by watching them block: wrong hash, edited
  after approval, expired, spent, bad signature, unknown item — each sends nothing and leaves
  the approval unspent.
- Card rendering is proven byte-wise: sizes, auto-fit and the resvg output are asserted in
  `tests/social-media.test.mjs` and `tests/charts.test.mjs`.

## Layout

```
social-run.mjs  social-daily.mjs  social-daily.json   the social lane + daily wake
media.mjs  brands.mjs  brand-palettes.json  platform-rules.mjs   cards, voices, palettes
approval.mjs  publish.mjs  store.mjs  steps.mjs  links.mjs  llm.mjs  reader.mjs   the gate + core
adapters/       send.mjs (Make webhook)  x.mjs (external X script)
articles/       the articles lane + client-site draft adapters
tests/          the hermetic suite (node --test)
```

---

© Vallarian. All rights reserved.