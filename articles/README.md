# content-loop / articles

The articles lane of the Content Loop: theme, then research with sources, then a draft, review, SEO and publish prep. **It publishes nothing.** It produces a payload for our own site plus Medium's "Import a story" route, and the approval gate is the core Content Loop gate: prose goes to the approver first.

- `research.mjs`: `collectClaims`. Every claim needs its wording, a source URL, a source title and the date it was read. Missing any of them means the claim is refused, never filled in.
- `article.mjs`: `draftArticle`. The body must carry `[n]` markers that resolve to sourced claims. A body with no markers is refused.
- `seo.mjs`: title ≤60 and description ≤155 characters, slug and canonical link.
- `publish.mjs`: `publishPrep`. The site payload plus the gate payload. The content hash covers the title and the body, so any edit after approval needs a new approval.
- `lane.mjs`: `articleRun` ties it together and writes the item PENDING with `approval_id: null`.

Tests: `npm test` (node --test, from this directory).

## Client-site publish adapters

`adapters/{wordpress,shopify-blog,webflow}.mjs` send an approved article to a client's site as a **draft**. Each one is gated by the core gate (`publish.mjs`): the sequence is dry-run gate, then the network send, then a real `publish()` that consumes the approval. Anything the gate refuses (no key, no approval, wrong item, edited after approval, bad signature, expired, spent) sends nothing. A failed send leaves the approval unspent. Going live (`isPublished:true`, `status:'publish'`, `isDraft:false`) is refused unless `allowLive` is set.

- `wordpress.mjs`: `POST /wp-json/wp/v2/posts`, `status:'draft'`, application-password basic auth. With `withHeaderCard`, the PNG goes to `/wp-json/wp/v2/media` first and becomes `featured_media`.
- `shopify-blog.mjs`: Admin GraphQL 2026-10 `articleCreate`, `isPublished:false`. With `withHeaderCard`: `stagedUploadsCreate`, upload, `fileCreate`, poll until READY, then `image.url`. Has a CLI (token from env `SHOPIFY_TOKEN`, key from `APPROVAL_KEY`).
- `webflow.mjs`: Data API v2 `POST /v2/collections/{id}/items`, `isDraft:true`, Bearer token, `fieldMap` names the collection fields for title, slug, body and summary. No header image yet (Webflow asset upload is not wired).
- `header-card.mjs`: `renderHeaderCard` builds an SVG (title plus brand, no network). `rasterizeHeaderCard` takes an injected `rasterize(svg)->Buffer`; the default renders with `@resvg/resvg-js` (the declared dependency media.mjs also uses) and refuses clearly if it is missing; an injected `loadSharp` still works.

**Live-proof status.**
- WordPress: LIVE-PROVEN 2026-12-07 against a throwaway WordPress 6 (docker, localhost only, torn down). Draft created with a header-card `featured_media`, read back (`status=draft`, matching title, `image/png` media), a second run refused as spent, post and media deleted with `?force=true` and both then returned 404. Needs pretty permalinks (`/wp-json/` must return JSON).
- Shopify blog: live draft proof (#916).
- Webflow: STUB ONLY. No Webflow account exists, so it is untested against the real API. It is not a blocker. It has no header image (asset upload is not wired).

Tests: `tests/client-adapters.test.mjs`.

## Article to social chain

`social-chain.mjs`: `chainArticleToSocial({articleStore, socialStore, articleId, count=2..3, brand})` turns ONE approved and published article into 2-3 social items. It writes items only: it never calls a model, never sends, never approves.

- Refuses loudly, writing nothing, unless the item exists, is kind `article`, is not archived, has `record.published.at` (written by core `publish()` after it consumes the approval) AND a consumed approval row in the article store, and has a real http(s) canonical URL with a path (a `TBD` marker or a bare origin is refused). `count` must be 2 or 3.
- Items are `soc-<articleId>-<n>`, written through `find` with the article as the single source (`{title, url: canonical, summary: description}`), so `sources[0].url` is the canonical. Each carries a different `angle_seed` (key finding, practical how-to, question to readers) plus `source_article_id`. A re-run reports them under `existing` and creates nothing.
- Then the normal social path: `angles`, `pickAngle`, `draft`, `tune`, `media`, `approve`, `sendApproved` (dry run by default).
- `mediumImportChecklist(articleRecord)` returns `{import_url, canonical_url, tags, publishes_as:'draft', steps, text}`: the by-hand Medium "Import a story" steps (https://medium.com/import-a-story), including the check that the canonical link survived.

Tests: `tests/article-social-chain.test.mjs`.
