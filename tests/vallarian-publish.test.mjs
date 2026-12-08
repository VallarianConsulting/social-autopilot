// the vallarian publish step. the article engine grows a third
// brand, "vallarian" (practical AI automation for small business), and its publish step opens a PR on
// the site repo adding the post — the MERGE of that PR is the approval gate. The post it writes is exactly
// the shape scripts/build-blog.mjs in the site repo consumes (vallarian/blog/posts/<slug>.json), so the engine
// and the human author the same file.
//
// The step publishes NOTHING by itself: it writes a post file, runs the site's generator, and opens a DRAFT PR.
// Every shell command goes through an injected runner so the tests never touch a real repo, and refusals are
// loud: archived items, uncited items, and anything that is not a vallarian blog article (including the TBD
// marker) never reach a PR. Every test here is red before the module exists.
//
// Facts 6-8 pin the gate note: the step runs with a team-member git identity and refuses a bot
// identity fail-closed — Vercel blocks the draft PR's preview for a commit author it cannot match to
// a team account.
import { test } from 'node:test';
process.env.SITE_GH_REPO = 'org/test-site'; // the live path requires the target repo
process.env.CI_BOT_EMAIL = 'ci-bot@example.com'; // the gate refuses this bot identity
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../store.mjs';
import { articleRun } from '../articles/lane.mjs';
import { postJsonFromRecord, publishItem } from '../articles/vallarian-publish.mjs';

const tmp = (name) => join('/tmp', `vallarian-publish-${name}-${process.pid}-${Date.now()}`);
const storeAt = (name) => openStore(join('/tmp', `vp-${name}-${process.pid}-${Date.now()}.db`));
const SOURCED = { claim: 'Etsy search cards carry no review counts.', source_url: 'https://example.com/etsu-cards', source_title: 'How Etsy search cards are built', retrieved_at: 1796500000000 };
const VALL_BASE = 'https://www.vallaryn.com/vallarian/blog';

const vallarianRun = (store, over = {}) => articleRun({
  store, theme: 'first workflow to automate', claims: [SOURCED],
  body: 'One measurable workflow beats five tools [1].',
  title: 'The first workflow to automate', description: 'Where AI automation pays off first.',
  site: VALL_BASE, ...over,
});

// A fake site repo: the posts dir plus a generator stub that records that it was invoked.
const fakeSiteRepo = () => {
  const repo = tmp('repo');
  mkdirSync(join(repo, 'vallarian', 'blog', 'posts'), { recursive: true });
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  writeFileSync(join(repo, 'scripts', 'build-blog.mjs'),
    '// stub: the real generator lives in the site repo; this only proves the step invokes it\nconsole.log("generator ran");\n');
  return repo;
};

const recorder = (results = {}) => {
  const calls = [];
  const run = (cmd, args, opts) => {
    calls.push({ cmd, args: [...(args ?? [])], cwd: opts?.cwd ?? null });
    const key = `${cmd} ${(args ?? []).join(' ')}`;
    if (key.startsWith('git status')) return results.status ?? '';
    // the default models a correctly configured box (a box with a team-member git identity)
    if (key === 'git config user.email') return results['git config user.email'] ?? 'team-account@example.com';
    return results[key] ?? '';
  };
  return { calls, run };
};

const cmdOf = (calls, needle) => calls.find((c) => c.args.join(' ').includes(needle) || c.cmd.includes(needle));

test('fact 1 — a store record becomes exactly the post-JSON shape the site generator consumes', () => {
  const store = storeAt('shape');
  const run = vallarianRun(store);
  assert.equal(run.ok, true, run.why);
  const item = store.readItem(run.item_id);
  const out = postJsonFromRecord(item.record, { publishedAt: '2026-12-06' });
  assert.equal(out.ok, true, out.why);
  const post = out.post;
  assert.deepEqual(Object.keys(post).sort(), ['body', 'brand', 'citations', 'date_modified', 'date_published', 'description', 'slug', 'title']);
  assert.equal(post.brand, 'vallarian');
  assert.equal(post.slug, item.record.slug);
  assert.equal(post.title, item.record.title);
  assert.equal(post.body, item.record.body);
  assert.equal(post.date_published, '2026-12-06');
  assert.equal(post.date_modified, '2026-12-06');
  assert.deepEqual(post.citations, item.record.citations, 'citations pass through untouched (n, claim, source_url, source_title, retrieved_at)');
  store.close();
});

test('fact 2 — refusals are loud: archived, uncited, not-vallarian, TBD — and none of them produce a post', () => {
  const store = storeAt('refuse');
  const run = vallarianRun(store);
  assert.equal(run.ok, true, run.why);
  const item = store.readItem(run.item_id);

  const archived = postJsonFromRecord({ ...item.record, state: 'archived' });
  assert.equal(archived.ok, false);
  assert.match(archived.why, /archived/i);

  const uncited = postJsonFromRecord({ ...item.record, citations: [] });
  assert.equal(uncited.ok, false);
  assert.match(uncited.why, /cited|citation|research/i);

  const acme = vallarianRun(store, { site: 'https://www.acme.example/blog' });
  const acmeItem = store.readItem(acme.item_id);
  const wrongBrand = postJsonFromRecord(acmeItem.record);
  assert.equal(wrongBrand.ok, false);
  assert.match(wrongBrand.why, /vallarian/i);

  const tbd = postJsonFromRecord({ ...item.record, canonical_url: 'TBD: needs a blog route' });
  assert.equal(tbd.ok, false);
  assert.match(tbd.why, /route|TBD/i);
  store.close();
});

test('fact 3 — the publish step writes the post, runs the generator, and opens a DRAFT PR through the injected runner', () => {
  const store = storeAt('publish');
  const run = vallarianRun(store);
  const item = store.readItem(run.item_id);
  const repo = fakeSiteRepo();
  const { calls, run: fakeRun } = recorder();

  const out = publishItem({ store, itemId: run.item_id, siteRepo: repo, run: fakeRun, publishedAt: '2026-12-06' });
  assert.equal(out.ok, true, out.why);

  // the post file on disk is exactly the generator's shape
  const postFile = join(repo, 'vallarian', 'blog', 'posts', `${item.record.slug}.json`);
  assert.ok(existsSync(postFile), 'the post file was written');
  const onDisk = JSON.parse(readFileSync(postFile, 'utf8'));
  assert.equal(onDisk.brand, 'vallarian');
  assert.equal(onDisk.slug, item.record.slug);

  // the command sequence: clean base, generator, commit, push, DRAFT PR
  assert.ok(cmdOf(calls, 'fetch origin'), 'fetches origin first');
  assert.ok(cmdOf(calls, 'status --porcelain'), 'refuses a dirty tree');
  const co = cmdOf(calls, 'checkout -b');
  assert.ok(co, 'creates a branch');
  assert.match(co.args.join(' '), new RegExp(`post/${item.record.slug}`), 'branch is post/<slug>');
  const gen = cmdOf(calls, 'build-blog.mjs');
  assert.ok(gen, 'runs the site generator');
  assert.equal(gen.cwd, repo, 'the generator runs inside the site repo');
  assert.ok(cmdOf(calls, 'push'), 'pushes the branch');
  const pr = cmdOf(calls, 'pr create');
  assert.ok(pr, 'opens a PR');
  assert.ok(pr.args.includes('--draft'), 'the PR is a DRAFT: the approver sees the preview before merge');
  assert.ok(pr.args.includes('--base'), 'PR carries a base');
  assert.ok(pr.args.includes('main'), 'base is main');
  store.close();
});

test('fact 4 — a dirty site tree is refused before anything is written', () => {
  const store = storeAt('dirty');
  const run = vallarianRun(store);
  const repo = fakeSiteRepo();
  const { calls, run: fakeRun } = recorder({ status: ' M vallarian/index.html\n' });
  const out = publishItem({ store, itemId: run.item_id, siteRepo: repo, run: fakeRun });
  assert.equal(out.ok, false);
  assert.match(out.why, /dirty|uncommitted/i);
  assert.equal(readdirSync(join(repo, 'vallarian', 'blog', 'posts')).length, 0, 'nothing written into a dirty tree');
  assert.ok(!cmdOf(calls, 'pr create'), 'no PR from a dirty tree');
  store.close();
});

test('fact 5 — a missing item is refused; a dry run plans without writing or shelling', () => {
  const store = storeAt('missing');
  const missing = publishItem({ store, itemId: 'art-nope', siteRepo: fakeSiteRepo(), run: recorder().run });
  assert.equal(missing.ok, false);
  assert.match(missing.why, /not in the store|no item/i);

  const run = vallarianRun(store);
  const repo = fakeSiteRepo();
  const { calls, run: fakeRun } = recorder();
  const dry = publishItem({ store, itemId: run.item_id, siteRepo: repo, run: fakeRun, dryRun: true });
  assert.equal(dry.ok, true, dry.why);
  assert.equal(dry.dry_run, true);
  assert.ok(dry.post && dry.post.brand === 'vallarian', 'the dry run returns the post it would write');
  assert.equal(calls.length, 0, 'a dry run shells out nothing');
  assert.equal(readdirSync(join(repo, 'vallarian', 'blog', 'posts')).length, 0, 'a dry run writes nothing');
  store.close();
});

// A CI bot identity — pinned to match CI_BOT_EMAIL below: if the bot address ever changes, these
// facts must change with it, because the whole point is THAT identity on a commit Vercel will refuse.
const BOT_EMAIL = 'ci-bot@example.com';

test('fact 6 — under a bot identity nothing runs: Vercel would block the preview the approver reviews', () => {
  const store = storeAt('bot-identity');
  const run = vallarianRun(store);
  const repo = fakeSiteRepo();
  const { calls, run: fakeRun } = recorder({ 'git config user.email': BOT_EMAIL });
  const out = publishItem({ store, itemId: run.item_id, siteRepo: repo, run: fakeRun });
  assert.equal(out.ok, false);
  assert.match(out.why, /bot|vercel/i);
  assert.equal(calls[0].args.join(' '), 'config user.email', 'the identity is checked before a single other command');
  assert.ok(!cmdOf(calls, 'fetch origin'), 'not even a fetch under the bot identity');
  assert.ok(!cmdOf(calls, 'pr create'), 'no PR under the bot identity');
  assert.equal(readdirSync(join(repo, 'vallarian', 'blog', 'posts')).length, 0, 'nothing written under the bot identity');
  store.close();
});

test('fact 7 — an unset or unconfirmable git identity is refused too (fail-closed)', () => {
  const store = storeAt('unset-identity');
  const run = vallarianRun(store);
  const repo = fakeSiteRepo();
  const unset = publishItem({ store, itemId: run.item_id, siteRepo: repo, run: recorder({ 'git config user.email': '' }).run });
  assert.equal(unset.ok, false);
  assert.match(unset.why, /identity|user\.email/i);
  const errored = publishItem({ store, itemId: run.item_id, siteRepo: repo, run: (cmd, args) => {
    if ((args ?? []).join(' ') === 'config user.email') throw new Error('exit status 1');
    return '';
  } });
  assert.equal(errored.ok, false);
  assert.match(errored.why, /identity|author/i);
  assert.equal(readdirSync(join(repo, 'vallarian', 'blog', 'posts')).length, 0, 'nothing written when the identity cannot be confirmed');
  store.close();
});

test('fact 8 — the module header says this step runs from a box with a team-member git identity (the gate note)', () => {
  const src = readFileSync(new URL('../articles/vallarian-publish.mjs', import.meta.url), 'utf8');
  assert.match(src, /team-member git identity/, 'the header carries the gate note');
});
