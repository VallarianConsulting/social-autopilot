// Article -> social chain. An approved AND published article seeds 2-3 social items that cite the article URL as
// their source; they then take the normal social path. Every test here is red before articles/social-chain.mjs exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openStore } from '../store.mjs';
import { articleRun } from '../articles/lane.mjs';
import { approve, publish } from '../publish.mjs';
import { find, angles, pickAngle, draft, tune } from '../steps.mjs';
import { sendApproved } from '../adapters/send.mjs';
import { BRANDS } from '../brands.mjs';
import { clientForBrand } from '../social-run.mjs';
import { chainArticleToSocial, mediumImportChecklist } from '../articles/social-chain.mjs';

// The vallarian sample client resolves its network keys from these env names.
process.env.VALLARIAN_LI_NETWORK = 'vallarian_li';
process.env.OWNER_LI_NETWORK = 'owner_li';

const VALL_BASE = 'https://www.example.com/vallarian/blog';
const SOURCED = { claim: 'Etsy search cards carry no review counts.', source_url: 'https://example.com/etsu-cards', source_title: 'How Etsy search cards are built', retrieved_at: 1796500000000 };
const KEY = 'test-key-not-a-secret';
const dbAt = (n) => openStore(join('/tmp', `asc-${n}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`));

function makeArticle(articleStore, over = {}) {
  const run = articleRun({
    store: articleStore, theme: 'first workflow to automate', claims: [SOURCED],
    body: 'One measurable workflow beats five tools [1].',
    title: 'The first workflow to automate', description: 'Where AI automation pays off first.',
    site: VALL_BASE, ...over,
  });
  assert.equal(run.ok, true, run.why);
  return run;
}
// Approve + really publish the article through the CORE gate (consumes the approval, writes record.published).
function approveAndPublish(articleStore, run) {
  const payload = run.prep.gate_payload;
  const approval = approve(articleStore, payload, KEY);
  const out = publish(articleStore, { payload, approval, key: KEY, dryRun: false });
  assert.equal(out.ok, true, out.why);
  return approval;
}
const socialCount = (s) => s.db.prepare('SELECT COUNT(*) AS n FROM items').get().n;

function ready() {
  const articleStore = dbAt('art'); const socialStore = dbAt('soc');
  const run = makeArticle(articleStore);
  approveAndPublish(articleStore, run);
  return { articleStore, socialStore, articleId: run.item_id, canonical: run.seo.canonical, run };
}

test('refuses a missing article and writes nothing', () => {
  const articleStore = dbAt('a'); const socialStore = dbAt('s');
  const out = chainArticleToSocial({ articleStore, socialStore, articleId: 'art-nope', brand: 'vallarian' });
  assert.equal(out.ok, false); assert.match(out.why, /no such article|not found/i);
  assert.equal(socialCount(socialStore), 0);
});

test('refuses a non-article item and writes nothing', () => {
  const articleStore = dbAt('a'); const socialStore = dbAt('s');
  articleStore.writeItem('p1', 'post', { canonical_url: `${VALL_BASE}/x`, published: { at: 1 } });
  const out = chainArticleToSocial({ articleStore, socialStore, articleId: 'p1', brand: 'vallarian' });
  assert.equal(out.ok, false); assert.match(out.why, /not an article/i);
  assert.equal(socialCount(socialStore), 0);
});

test('refuses an archived article even if it was published', () => {
  const { articleStore, socialStore, articleId } = ready();
  const rec = articleStore.readItem(articleId).record;
  articleStore.writeItem(articleId, 'article', { ...rec, state: 'archived' });
  const out = chainArticleToSocial({ articleStore, socialStore, articleId, brand: 'vallarian' });
  assert.equal(out.ok, false); assert.match(out.why, /archived/i);
  assert.equal(socialCount(socialStore), 0);
});

test('refuses an unapproved, unpublished article (pending)', () => {
  const articleStore = dbAt('a'); const socialStore = dbAt('s');
  const run = makeArticle(articleStore);
  const out = chainArticleToSocial({ articleStore, socialStore, articleId: run.item_id, brand: 'vallarian' });
  assert.equal(out.ok, false); assert.match(out.why, /not published|approv/i);
  assert.equal(socialCount(socialStore), 0);
});

test('refuses an approved-but-not-yet-published article (approval unspent)', () => {
  const articleStore = dbAt('a'); const socialStore = dbAt('s');
  const run = makeArticle(articleStore);
  approve(articleStore, run.prep.gate_payload, KEY);
  const out = chainArticleToSocial({ articleStore, socialStore, articleId: run.item_id, brand: 'vallarian' });
  assert.equal(out.ok, false); assert.match(out.why, /not published|approv/i);
  assert.equal(socialCount(socialStore), 0);
});

test('refuses a forged published flag with no consumed approval', () => {
  const articleStore = dbAt('a'); const socialStore = dbAt('s');
  const run = makeArticle(articleStore);
  const rec = articleStore.readItem(run.item_id).record;
  articleStore.writeItem(run.item_id, 'article', { ...rec, published: { at: Date.now() } });
  const out = chainArticleToSocial({ articleStore, socialStore, articleId: run.item_id, brand: 'vallarian' });
  assert.equal(out.ok, false); assert.match(out.why, /approv/i);
  assert.equal(socialCount(socialStore), 0);
});

test('refuses a TBD canonical and a non-URL canonical', () => {
  for (const bad of ['TBD: needs a blog route', 'not a url', `${'https://www.example.com'}`]) {
    const { articleStore, socialStore, articleId } = ready();
    const rec = articleStore.readItem(articleId).record;
    articleStore.writeItem(articleId, 'article', { ...rec, canonical_url: bad });
    const out = chainArticleToSocial({ articleStore, socialStore, articleId, brand: 'vallarian' });
    assert.equal(out.ok, false, bad); assert.match(out.why, /canonical/i);
    assert.equal(socialCount(socialStore), 0);
  }
});

test('refuses a count outside 2..3 and writes nothing', () => {
  const { articleStore, socialStore, articleId } = ready();
  for (const count of [0, 1, 4]) {
    const out = chainArticleToSocial({ articleStore, socialStore, articleId, count, brand: 'vallarian' });
    assert.equal(out.ok, false); assert.match(out.why, /count/i);
  }
  assert.equal(socialCount(socialStore), 0);
});

test('creates 2-3 items, each citing the canonical URL as sources[0], with a distinct angle seed', () => {
  for (const count of [2, 3]) {
    const { articleStore, socialStore, articleId, canonical } = ready();
    const out = chainArticleToSocial({ articleStore, socialStore, articleId, count, brand: 'vallarian' });
    assert.equal(out.ok, true, out.why);
    assert.equal(out.item_ids.length, count);
    assert.deepEqual(out.item_ids, Array.from({ length: count }, (_, i) => `soc-${articleId}-${i + 1}`));
    const seeds = new Set();
    for (const id of out.item_ids) {
      const it = socialStore.readItem(id);
      assert.equal(it.kind, 'post');
      assert.equal(it.record.sources[0].url, canonical);
      assert.equal(it.record.sources.length, 1);
      assert.equal(it.record.source_article_id, articleId);
      assert.ok(it.record.angle_seed, 'angle seed stored');
      seeds.add(it.record.angle_seed);
      assert.equal(it.record.published, undefined, 'never marked published');
    }
    assert.equal(seeds.size, count);
    assert.equal(socialCount(socialStore), count);
  }
});

test('a re-run makes no duplicates and leaves existing items untouched', () => {
  const { articleStore, socialStore, articleId } = ready();
  const first = chainArticleToSocial({ articleStore, socialStore, articleId, count: 3, brand: 'vallarian' });
  const before = socialStore.readItem(first.item_ids[0]);
  const again = chainArticleToSocial({ articleStore, socialStore, articleId, count: 3, brand: 'vallarian' });
  assert.equal(again.ok, true);
  assert.deepEqual(again.created, []); assert.deepEqual(again.existing, first.item_ids);
  assert.equal(socialCount(socialStore), 3);
  assert.deepEqual(socialStore.readItem(first.item_ids[0]), before);
});

test('no llm, no fetch, no approval: the chain only writes items', () => {
  const { articleStore, socialStore, articleId } = ready();
  const realFetch = globalThis.fetch; let fetched = 0;
  globalThis.fetch = () => { fetched += 1; throw new Error('fetch must not run'); };
  try {
    const out = chainArticleToSocial({ articleStore, socialStore, articleId, brand: 'vallarian' });
    assert.equal(out.ok, true);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(fetched, 0);
  assert.equal(socialStore.db.prepare('SELECT COUNT(*) AS n FROM approvals').get().n, 0);
  for (const id of ['soc-' + articleId + '-1']) {
    const r = socialStore.readItem(id).record;
    assert.equal(r.angles, undefined); assert.equal(r.draft, undefined);
  }
});

test('END TO END: chained item -> angles/pick/draft/tune (stub llm) -> approve -> sendApproved dryRun sends nothing, approval unspent', async () => {
  const { articleStore, socialStore, articleId, canonical } = ready();
  const chain = chainArticleToSocial({ articleStore, socialStore, articleId, brand: 'vallarian' });
  const id = chain.item_ids[0];
  const brand = BRANDS.vallarian ?? { name: 'Vallarian', tone: 'plain' };
  const llm = async ({ task }) => {
    if (task === 'angles') return JSON.stringify({ angles: [1, 2, 3].map((n) => ({ hook: `Hook number ${n} about one workflow`, why_it_matters: `Reason ${n} for owners.`, source_urls: [canonical] })) });
    if (task === 'draft') return JSON.stringify({ text: `Pick one workflow you can measure. It beats five tools. ${canonical}`, claims: [{ claim: 'One measurable workflow beats five tools', source_url: canonical }] });
    if (task === 'tune') return JSON.stringify({ text: `One measurable workflow beats five tools. ${canonical}` });
    throw new Error(`unexpected task ${task}`);
  };
  const item = () => ({ id, kind: 'post', topic: socialStore.readItem(id).record.topic });
  assert.equal((await angles(socialStore, item(), { llm })).ok, true);
  assert.equal(pickAngle(socialStore, item(), 'a1').ok, true);
  const d = await draft(socialStore, item(), { llm, brand });
  assert.equal(d.ok, true, d.why);
  const t1 = await tune(socialStore, item(), { platform: 'x', llm, brand });
  assert.equal(t1.ok, true, t1.why);
  const rec = socialStore.readItem(id).record;
  const payload = { item_id: id, text: rec.draft, links: [canonical], target_account: 'vallarian', scheduled_at: null, media_type: 'photo', captions: { vallarian_li: rec.draft, owner_li: rec.draft } };
  const approval = approve(socialStore, payload, KEY);
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: true, status: 200 }; };
  const res = await sendApproved(socialStore, { payload, approval, key: KEY, networks: ['vallarian_li', 'owner_li'], client: clientForBrand('vallarian'), dryRun: true, fetchImpl, getWebhookUrl: () => 'https://hook.invalid/x' });
  assert.equal(res.ok, true, res.why);
  assert.equal(res.dry_run, true); assert.deepEqual(res.sent, []);
  assert.equal(calls, 0);
  assert.equal(socialStore.isSpent(approval.id), false);
});

test('the Medium checklist carries the canonical URL, the import URL, tags, and the draft-first step', () => {
  const { articleStore, articleId, canonical } = ready();
  const rec = articleStore.readItem(articleId).record;
  const out = mediumImportChecklist({ ...rec, tags: ['ai', 'small business'] });
  assert.equal(out.ok, true);
  assert.equal(out.import_url, 'https://medium.com/import-a-story');
  assert.equal(out.canonical_url, canonical);
  assert.deepEqual(out.tags, ['ai', 'small business']);
  const text = out.steps.join('\n');
  assert.ok(text.includes(canonical));
  assert.match(text, /https:\/\/medium\.com\/import-a-story/);
  assert.match(text, /canonical link/i);
  assert.match(text, /draft/i);
  assert.match(text, /tag/i);
  assert.match(out.text, new RegExp(canonical.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')));
  assert.equal(mediumImportChecklist({ canonical_url: 'TBD: x' }).ok, false);
});
