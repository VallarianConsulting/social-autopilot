// Article -> social chain. Once an article is approved AND published, seed 2-3 social items that cite the article's
// canonical URL as their source; they then take the normal social path (angles, pickAngle, draft, tune, media,
// approve, sendApproved). This module only writes items to the social store through `find`. It never calls a model,
// never sends, never approves, and does no network I/O.
//
// "Approved and published" (defensible from publish.mjs + store.mjs): the core publish() with dryRun:false consumes
// the approval row atomically (approvals.spent_at set) and THEN writes `record.published = {at,...}` on the item.
// So the article counts only if BOTH hold: record.published.at is a number AND the article store has an approval
// row for this item whose spent_at is set. The record flag alone is forgeable by any writer; the spent row alone
// means "approved" but a publish could have failed after it. An approved-but-unpublished article (unspent row, no
// flag) is refused too. The lane's `state` (pending/archived) is only used for the archived refusal.
import { find } from '../steps.mjs';
import { MEDIUM_IMPORT } from './publish.mjs';

// One seed per chained item; the writing steps still propose, pick and draft the actual angles.
export const ANGLE_SEEDS = [
  'the key finding: the one result a reader should remember',
  'a practical how-to: what a reader can do this week',
  'a question to readers: ask them to compare it to their own experience',
];

const no = (why) => ({ ok: false, why });

function realCanonical(url) {
  const s = String(url ?? '').trim();
  if (!s || /^TBD\b/i.test(s)) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.pathname === '/' || u.pathname === '') return null;   // a bare origin is not an article route
  return s;
}

function spentApproval(articleStore, itemId) {
  try {
    return !!articleStore.db.prepare('SELECT 1 FROM approvals WHERE item_id = ? AND spent_at IS NOT NULL LIMIT 1').get(itemId);
  } catch { return false; }
}

/** Check the article is chainable. Returns {ok:true, article, canonical} or {ok:false, why}. Reads only. */
function checkArticle(articleStore, articleId) {
  const item = articleStore?.readItem?.(articleId);
  if (!item) return no(`no such article "${articleId}" in the article store`);
  if (item.kind !== 'article') return no(`"${articleId}" is a ${item.kind}, not an article`);
  const r = item.record ?? {};
  if (r.state === 'archived') return no('the article is archived; archived drafts never reach social');
  if (typeof r.published?.at !== 'number') return no('the article is not published (no publish record); approve and publish it first');
  if (!spentApproval(articleStore, articleId)) return no('the article has no consumed approval; it was not approved through the gate');
  const canonical = realCanonical(r.canonical_url);
  if (!canonical) return no(`the article has no real canonical URL ("${r.canonical_url ?? ''}"); refusing to cite a guess`);
  return { ok: true, article: { id: articleId, ...r }, canonical };
}

/**
 * Create `count` (2..3) social items from one published article. Deterministic ids `soc-<articleId>-<n>`, so a
 * re-run creates nothing new and leaves existing items untouched. Refusals are loud and write nothing.
 */
export function chainArticleToSocial({ articleStore, socialStore, articleId, count = 2, brand } = {}) {
  if (!Number.isInteger(count) || count < 2 || count > 3) return no(`count must be 2 or 3, got ${count}`);
  if (!socialStore) return no('no social store supplied');
  const chk = checkArticle(articleStore, articleId);
  if (!chk.ok) return chk;
  const { article, canonical } = chk;
  const reader = () => [{ title: article.title ?? null, url: canonical, published_at: new Date(article.published.at).toISOString(), summary: article.description ?? null }];
  const item_ids = []; const created = []; const existing = [];
  for (let n = 1; n <= count; n += 1) {
    const id = `soc-${articleId}-${n}`;
    item_ids.push(id);
    if (socialStore.readItem(id)) { existing.push(id); continue; }
    const out = find(socialStore, {
      id, kind: 'post', topic: article.title ?? article.theme ?? articleId,
      record: { source_article_id: articleId, angle_seed: ANGLE_SEEDS[n - 1], brand: brand ?? null, seeded_from: 'article-social-chain' },
    }, { reader });
    if (!out.ok) return no(`find failed for ${id}`);
    created.push(id);
  }
  return { ok: true, dry_run: true, article_id: articleId, canonical_url: canonical, item_ids, created, existing };
}

/** The by-hand Medium "Import a story" steps. Pure; Medium has no supported API so nothing is sent. */
export function mediumImportChecklist(article) {
  const canonical = realCanonical(article?.canonical_url);
  if (!canonical) return no(`the article has no real canonical URL ("${article?.canonical_url ?? ''}"); publish it on our site first`);
  const tags = (Array.isArray(article.tags) ? article.tags : []).map(String).filter(Boolean);
  const steps = [
    `Open ${MEDIUM_IMPORT} while signed in to the target Medium account.`,
    `Paste the canonical URL of the live article: ${canonical}`,
    'Press Import and wait. The import creates a DRAFT, not a published story; nothing is public yet.',
    `Open the draft and check the canonical link survived: story settings > Advanced settings should show "This story was originally published at" ${canonical}. If it is missing or different, fix it before publishing.`,
    tags.length ? `Set the tags (Medium allows up to 5): ${tags.slice(0, 5).join(', ')}.` : 'Set up to 5 tags (the article record carries none).',
    'Skim the draft for lost formatting (headings, lists, links, the chart images) and fix by hand.',
    'Publish the draft only after the canonical check passes, and only when the owner says so.',
  ];
  return {
    ok: true, import_url: MEDIUM_IMPORT, canonical_url: canonical, tags, publishes_as: 'draft', steps,
    text: `Medium import checklist for ${article.title ?? canonical}\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
  };
}
