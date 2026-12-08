// Social daily wake: propose-only, idempotent, picks up published articles once, names failures. No network, no model:
// runner, nudge poster, article store are all stubs/temp stores. Red before social-daily.mjs exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../store.mjs';
import { articleRun } from '../articles/lane.mjs';
import { approve, publish } from '../publish.mjs';
import { runDaily, topicFor } from '../social-daily.mjs';

const CFG = { brands: ['vallarian'], article_brand_by_canonical: { 'vallaryn.com/vallarian': 'vallarian' }, topics: { vallarian: ['t0', 't1', 't2', 't3', 't4', 't5', 't6'] } };
const KEY = 'test-key-not-a-secret';
const SOURCED = { claim: 'Etsy search cards carry no review counts.', source_url: 'https://example.com/e', source_title: 'Etsy cards', retrieved_at: 1796500000000 };
const ANGLES = (id) => [1, 2, 3].map((n) => ({ id: `a${n}`, hook: `hook ${id} ${n}`, why_it_matters: 'w', source_urls: ['https://example.com/e'] }));

function env({ failPropose = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sd-'));
  const socialStore = openStore(join(dir, 'store.db'));
  const articleStore = openStore(join(dir, 'articles.db'));
  const calls = []; const posts = [];
  const runner = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (failPropose) return { ok: false, why: 'LLM down' };
    if (args[0] === '--brand') {
      const id = `${args[1]}-2026-12-08`;
      socialStore.writeItem(id, 'post', { brand: args[1], topic: args[3], angles: ANGLES(id) });
      return { ok: true, proposal: { item_id: id, brand: args[1], topic: args[3], angles: ANGLES(id) } };
    }
    const rec = socialStore.readItem(args[1]).record;   // --item <id>: the chain seed gets its angles
    socialStore.writeItem(args[1], 'post', { ...rec, angles: ANGLES(args[1]) });
    return { ok: true, proposal: { item_id: args[1], brand: rec.brand, topic: rec.topic ?? null, angles: ANGLES(args[1]) } };
  };
  const post = async (m) => { posts.push(m); };
  return { dir, socialStore, articleStore, calls, posts, runner, post };
}
const run = (e, extra = {}) => runDaily({ cfg: CFG, date: '2026-12-08', dir: e.dir, runner: e.runner, post: e.post, socialStore: e.socialStore, articleStore: e.articleStore, ...extra });

function publishedArticle(articleStore) {
  const r = articleRun({ store: articleStore, theme: 'first workflow', claims: [SOURCED], body: 'One workflow beats five tools [1].', title: 'First workflow', description: 'd', site: 'https://www.vallaryn.com/vallarian/blog' });
  assert.equal(r.ok, true, r.why);
  const approval = approve(articleStore, r.prep.gate_payload, KEY);
  assert.equal(publish(articleStore, { payload: r.prep.gate_payload, approval, key: KEY, dryRun: false }).ok, true);
  return r.item_id;
}

test('topic rotates by weekday', () => {
  assert.equal(topicFor(CFG, 'vallarian', '2026-12-08'), 't2');   // Tuesday
  assert.notEqual(topicFor(CFG, 'vallarian', '2026-12-09'), topicFor(CFG, 'vallarian', '2026-12-08'));
});

test('the wake only ever calls propose: never prepare, approve or send', async () => {
  const e = env(); publishedArticle(e.articleStore);
  const r = await run(e);
  assert.equal(r.ok, true);
  assert.ok(e.calls.length >= 2);
  assert.ok(e.calls.every((c) => c[0] === 'propose'), JSON.stringify(e.calls));
  assert.equal(e.posts.length, 1);
  assert.match(e.posts[0], /vallarian-2026-12-08/); assert.match(e.posts[0], /a1: hook/); assert.match(e.posts[0], /prepare --item/);
  assert.match(e.posts[0], /send --item <item_id> --live/);
});

test('a second run the same day makes no new propose and no new nudge', async () => {
  const e = env(); publishedArticle(e.articleStore);
  await run(e); const n = e.calls.length;
  const r2 = await run(e);
  assert.equal(e.calls.length, n); assert.equal(e.posts.length, 1); assert.equal(r2.nudged, false);
});

test('a published article without a social item is picked up once and only once', async () => {
  const e = env();
  const id = publishedArticle(e.articleStore);
  await run(e);
  const chained = e.calls.filter((c) => c[1] === '--item');
  assert.equal(chained.length, 2);
  assert.ok(e.socialStore.readItem(`soc-${id}-1`) && e.socialStore.readItem(`soc-${id}-2`));
  assert.match(e.posts[0], new RegExp(`soc-${id}-1`));
  // next day: brand propose runs again (new day) but the article is not chained again
  const before = e.calls.length;
  await run(e, { date: '2026-12-09' });
  assert.equal(e.calls.slice(before).filter((c) => c[1] === '--item').length, 0);
});

test('an unpublished article is not chained', async () => {
  const e = env();
  articleRun({ store: e.articleStore, theme: 'x', claims: [SOURCED], body: 'b [1].', title: 'T', description: 'd', site: 'https://www.vallaryn.com/vallarian/blog' });
  await run(e);
  assert.equal(e.calls.filter((c) => c[1] === '--item').length, 0);
});

test('a failure produces a nudge that names it, and a retry the same day re-attempts only the failure', async () => {
  const e = env({ failPropose: true });
  const r = await run(e);
  assert.equal(r.ok, false);
  assert.equal(e.posts.length, 1);
  assert.match(e.posts[0], /FAILED brand vallarian: propose failed: LLM down/);
  assert.ok(e.calls.every((c) => c[0] === 'propose'));
  const good = env(); good.dir = e.dir; good.socialStore = e.socialStore; good.articleStore = e.articleStore;
  const r2 = await run(good);
  assert.equal(r2.ok, true); assert.equal(good.calls.length, 1);
});

test('a nudge post failure is reported as a failure, not swallowed', async () => {
  const e = env();
  const r = await run(e, { post: async () => { throw new Error('backend 503'); } });
  assert.equal(r.ok, false); assert.match(r.why, /503/);
});
