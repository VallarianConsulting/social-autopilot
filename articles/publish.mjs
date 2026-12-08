// publish PREP, and nothing else. Spec line 26: Medium's API is officially unsupported, so articles
// publish on our own site first and Medium gets them through "Import a story" with the canonical link back. The
// owners table puts our publish adapters with the publishing operator, so this module hands over a payload and sends nothing: there
// is no fetch in this file, and fact 7 of the lane tests asserts that stays true.
//
// the payload carries `canonical_url` and a CONTENT HASH for the gate, so the approval is
// bound to this exact article. The hash is the CORE gate's own hash of the payload it will be asked to sign, so an
// edit after approval changes it and a new approval is needed — the same refusal the core proves for a post.

import { contentHash } from '../approval.mjs';

export const MEDIUM_IMPORT = 'https://medium.com/import-a-story';
export const TARGET_ACCOUNT = 'approver-account';   // prose comes to the approver first (the spec)

export function publishPrep({ article, seo, site, publication, item_id }) {
  // The payload the core gate will be asked to sign. Built here so the hash in the report IS the hash the gate
  // checks, rather than a second computation that can drift from it.
  // the title was OUTSIDE the hashed text, so a title or slug edited after approval
  // kept the same hash. The title is part of what the gate signs now.
  const gate_payload = {
    item_id: String(item_id ?? ''),
    text: `# ${article.title ?? seo.title ?? ''}\n\n${article.body}`,
    links: (article.citations ?? []).map((c) => c.source_url),
    target_account: TARGET_ACCOUNT,
    scheduled_at: null,
  };
  return {
    ok: true,
    dry_run: true,
    site_payload: {
      title: seo.title,
      slug: seo.slug,
      canonical_url: seo.canonical,
      description: seo.description,
      body: article.body,
      citations: article.citations,
      site: String(site ?? ''),
      published_at: null,
    },
    content_hash: contentHash(gate_payload),
    gate_payload,
    medium_payload: {
      import_route: MEDIUM_IMPORT,
      canonical_link: seo.canonical,
      publication: publication ?? null,
      note: 'Medium imports the story with the canonical link back; its API is unsupported (spec line 26), so nothing is posted from here',
    },
    will_not: 'post or send anything: the publishing operator owns our publish adapters, and Medium has no supported API',
  };
}
