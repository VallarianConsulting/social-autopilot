// the articles lane: theme → research → draft → review → SEO → publish-prep, on the core item store.
// One item per article, idempotent, dry run by default (spec line 22). The review gate is the CORE gate (spec line
// 24, mandatory): this lane writes the draft as PENDING with `approval_id: null` and mints no approval of its own
// — an approval is minted only when the approver approves, through the core approve step. Prose comes to the approver first.
//
// Cadence (spec line 52): a theme on Monday, published Thursday. A timer only wakes the agent; nothing here runs
// on a schedule and nothing here posts.

import { collectClaims } from './research.mjs';
import { draftArticle } from './article.mjs';
import { seoPass } from './seo.mjs';
import { publishPrep } from './publish.mjs';
import { renderChartsForCitations } from './charts.mjs';

export function articleRun({ store, theme, claims, body, title, description, site, publication, trailingSlash }) {
  const research = collectClaims(claims);
  // collectClaims([]) is legitimately ok with zero claims, which let an article with NO
  // research all the way through the lane. An article with no sourced claims is not an article.
  if (research.claims.length === 0) {
    return { ok: false, why: 'the article has no research: zero sourced claims, and nothing may publish uncited', research };
  }
  if (!research.ok) {
    return { ok: false, why: `the research is incomplete: ${research.refused.map((r) => r.why).join('; ')}`, research };
  }
  const draft = draftArticle({ title, body, claims: research.claims });
  if (!draft.ok) return { ok: false, why: draft.why, research };
  const seo = seoPass({ title, description, site, trailingSlash });
  if (!seo.ok) return { ok: false, why: seo.why, research, draft };
  // one chart per metric citation. A metric that cannot render refuses the run — an article
  // never publishes with a number its chart cannot show.
  const charts = renderChartsForCitations(draft.citations);
  if (!charts.ok) return { ok: false, why: `the chart step refused: ${charts.why}`, research, draft };
  const item_id = `art-${seo.slug}`;
  const prep = publishPrep({ article: draft, seo, site, publication, item_id });
  const record = {
    kind: 'article',
    theme: String(theme ?? ''),
    title: seo.title,
    slug: seo.slug,
    canonical_url: seo.canonical,
    description: seo.description,
    body: draft.body,
    citations: draft.citations,
    charts: charts.charts,                  // one SVG per metric citation; the publish step rasterises
    uncited_claims: draft.uncited_claims,
    seo,
    state: 'pending',                       // nothing is approved until the approver approves it
    approval_id: null,
    content_hash: prep.content_hash,        // the gate binds the article by this hash
    updated_at: Date.now(),
  };
  if (store) store.writeItem(item_id, 'article', record);

  return { ok: true, dry_run: true, item_id, theme: record.theme, research, draft, seo, prep, approval_id: null };
}
