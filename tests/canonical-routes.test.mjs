// The canonical-route rule, after two drafts went to the approver with root canonicals that do not
// resolve: a brand's blog lives at /blog/<slug>; a brand with no blog route yet carries 'TBD: needs a
// blog route' in brands.json — never a guess. A canonical must resolve to a real route pattern per brand.
//
// The bug class this closes: a bare site origin as the canonical base produced https://host/<slug> — a route
// that does not exist on either brand. The rule now: a brand's canonical base must be an https URL CARRYING a
// path (the blog route), or the explicit TBD marker, which REFUSES to run rather than guess. Every test here is
// red before seo.mjs carries the rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../store.mjs';
import { seoPass } from '../articles/seo.mjs';
import { articleRun } from '../articles/lane.mjs';
import { plannedProbes } from '../scripts/check-brand-routes.mjs';

const tmp = (name) => join('/tmp', `canonical-${name}-${process.pid}-${Date.now()}.db`);
const SOURCED = { claim: 'Etsy search cards carry no review counts.', source_url: 'https://example.com/etsu-cards', source_title: 'How Etsy search cards are built', retrieved_at: 1796500000000 };
const TBD = 'TBD: needs a blog route';

test('fact 1 — seoPass refuses the TBD marker instead of guessing a canonical', () => {
  const out = seoPass({ title: 'A title', description: 'A description.', site: TBD });
  assert.equal(out.ok, false, 'TBD is not a URL; it must refuse');
  assert.match(out.why, /route|TBD/i, 'the refusal names the missing route');
  assert.equal(out.canonical, undefined, 'no canonical is produced');
});

test('fact 2 — seoPass refuses a bare origin: that is exactly the bug class (root canonicals 404)', () => {
  for (const site of ['https://www.acme.example', 'https://www.globex.example/', 'http://example.com']) {
    const out = seoPass({ title: 'A title', description: 'A description.', site });
    assert.equal(out.ok, false, `${site}: a bare origin must be refused`);
    assert.match(out.why, /route|path|origin/i, 'the refusal explains the base must carry the route');
  }
});

test('fact 3 — an https base carrying a path produces canonical = base + / + slug (trailing slash tolerated)', () => {
  const a = seoPass({ title: 'Nurse shirts and trademarks', description: 'What the search cards do not tell you.', site: 'https://www.acme.example/blog' });
  assert.equal(a.ok, true);
  assert.equal(a.canonical, 'https://www.acme.example/blog/nurse-shirts-and-trademarks');
  const b = seoPass({ title: 'Nurse shirts and trademarks', description: 'What the search cards do not tell you.', site: 'https://www.vallaryn.com/vallarian/blog/' });
  assert.equal(b.ok, true);
  assert.equal(b.canonical, 'https://www.vallaryn.com/vallarian/blog/nurse-shirts-and-trademarks/');
});

test('fact 4 — articleRun with a TBD brand refuses and writes NOTHING to the store', () => {
  const store = openStore(tmp('tbd'));
  const run = articleRun({
    store, theme: 'gift guides', claims: [SOURCED], body: 'Gift guides work when they answer a real question [1].',
    title: 'What makes a gift guide useful', description: 'A description.', site: TBD,
  });
  assert.equal(run.ok, false);
  assert.match(run.why, /route|TBD/i);
  const count = store.db.prepare('SELECT COUNT(*) AS c FROM items').get().c;
  assert.equal(count, 0, 'a refused run leaves no row behind');
  store.close();
});

test('fact 5 — articleRun with a routed base writes the canonical into the record AND the seo object', () => {
  const store = openStore(tmp('routed'));
  const run = articleRun({
    store, theme: 'word memory', claims: [SOURCED], body: 'Retrieval practice beats re-reading [1].',
    title: 'How to remember a word you half know', description: 'A description.',
    site: 'https://www.acme.example/blog',
  });
  assert.equal(run.ok, true, run.why);
  const item = store.readItem(run.item_id);
  assert.equal(item.record.canonical_url, 'https://www.acme.example/blog/how-to-remember-a-word-you-half-know');
  assert.equal(item.record.seo.canonical, item.record.canonical_url, 'the seo object cannot disagree with the record');
  store.close();
});

test('fact 6 — the live brands.json: every brand\'s canonical base is a routed URL or the TBD marker, and the two known brands carry a routed URL or the TBD marker', (t) => {
  const file = join(homedir(), '.content-loop', 'brands.json');
  if (!existsSync(file)) {
    t.skip('no live brands.json on this box — hermetic facts above still hold');
    return;
  }
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  const brands = cfg.brands ?? {};
  assert.ok(Object.keys(brands).length > 0, 'brands.json carries brands');
  for (const [name, brand] of Object.entries(brands)) {
    const site = String(brand.site ?? '');
    const okTbd = site === TBD;
    let routed = false;
    try {
      const u = new URL(site);
      routed = (u.protocol === 'https:' || u.protocol === 'http:') && u.pathname.replace(/\/+$/, '').length > 0;
    } catch { /* not a URL: only the TBD marker may look like this */ }
    assert.ok(okTbd || routed, `brand ${name}: canonical base "${site}" is neither the TBD marker nor an https URL carrying a route — this is the bug class`);
  }
  assert.equal(String(brands.acme?.site), 'https://www.acme.example/blog', 'acme: /blog is its real route (18 prerendered posts)');
  // /journal is Globex Gallery's route, confirmed.
  // Until it deploys, check-brand-routes.mjs reports it unresolved — that is the route checker's job, not a
  // reason to go back to guessing.
  assert.equal(String(brands.globex?.site), 'https://www.globex.example/journal', 'globex: /journal is the confirmed route');
  if (brands.vallarian) {
    assert.equal(String(brands.vallarian.site), 'https://www.vallaryn.com/vallarian/blog', 'vallarian: the blog route');
  }
});

// Follow-up (after the Journal section went live and the route checker's gap was flagged — rss.xml and
// the newest article were not in its list): the checker must
// also probe the brand's DECLARED extra routes (brands.json `probe`) and the NEWEST article canonical of
// that brand in the content-loop store. These facts are red before the script carries the rule.
test('fact 7 — plannedProbes: declared routes + the newest same-brand article, TBD and other brands excluded', () => {
  const GLOB = { site: 'https://www.globex.example/journal', probe: ['https://www.globex.example/journal/rss.xml'] };
  const articles = [
    { canonical_url: 'https://www.globex.example/journal/gift-guide', updated_at: 2 },
    { canonical_url: 'https://www.acme.example/blog/word', updated_at: 9 },   // another brand: excluded
    { canonical_url: 'https://www.globex.example/journal/trivet', updated_at: 5 }, // same brand, newer: wins
  ];
  const plan = plannedProbes('globex', GLOB, articles);
  assert.deepEqual(plan.map((p) => p.url), [
    'https://www.globex.example/journal/rss.xml',                    // the declared route
    'https://www.globex.example/journal/trivet',                     // the NEWEST same-brand article
  ]);
  assert.deepEqual(plan.map((p) => p.kind), ['declared', 'newest-article']);
  // A TBD brand has no route to probe — runs are refused by design.
  assert.deepEqual(plannedProbes('globex', { site: TBD }, articles), []);
  // No probe list and no same-brand articles: nothing extra.
  assert.deepEqual(plannedProbes('acme', { site: 'https://www.acme.example/blog' }, [{ canonical_url: 'https://www.globex.example/journal/x', updated_at: 1 }]), []);
  // No probe list but a matching article: the article alone.
  const acmePlan = plannedProbes('acme', { site: 'https://www.acme.example/blog' }, [{ canonical_url: 'https://www.acme.example/blog/word', updated_at: 1 }]);
  assert.deepEqual(acmePlan.map((p) => p.url), ['https://www.acme.example/blog/word']);
  // Junk canonicals (not URLs, or the TBD marker) never break the plan.
  assert.deepEqual(plannedProbes('acme', { site: 'https://www.acme.example/blog' }, [{ canonical_url: 'not a url', updated_at: 1 }, { canonical_url: TBD, updated_at: 2 }]), []);
});

test('fact 8 — the live brands.json: globex carries the Journal rss.xml in its probe list', (t) => {
  const file = join(homedir(), '.content-loop', 'brands.json');
  if (!existsSync(file)) {
    t.skip('no live brands.json on this box — the hermetic facts above still hold');
    return;
  }
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  const probe = cfg.brands?.globex?.probe;
  assert.ok(Array.isArray(probe), 'globex must carry a probe list (rss.xml + the newest article)');
  assert.ok(probe.includes('https://www.globex.example/journal/rss.xml'), `the Journal rss.xml must be in the probe list, got ${JSON.stringify(probe)}`);
});

// the canonical the engine writes must be the exact URL the site serves as canonical.
// vallaryn.com serves /vallarian/blog/<slug>/ (its own <link rel="canonical"> ends in a slash); acme.example
// serves /blog/<slug> with none. One rule for every brand writes the wrong URL for one of them.
import { canonicalFor } from '../articles/seo.mjs';
import { postJsonFromRecord as vallarianPost, publishItem as vallarianPublishItem } from '../articles/vallarian-publish.mjs';

test('vallarian: the engine canonical equals the URL vallarian-publish serves (trailing slash)', () => {
  const seo = seoPass({ title: 'The first workflow to automate', description: 'Where AI automation pays off first.', site: 'https://www.vallaryn.com/vallarian/blog' });
  assert.equal(seo.ok, true);
  assert.equal(seo.canonical, 'https://www.vallaryn.com/vallarian/blog/the-first-workflow-to-automate/');
  const store = openStore(join('/tmp', `cr-vall-${process.pid}-${Date.now()}.db`));
  store.writeItem('art-x', 'article', {
    kind: 'article', state: 'pending', slug: seo.slug, title: seo.title, body: 'b [1]', canonical_url: seo.canonical,
    citations: [{ claim: 'c', source_url: 'https://e.example/a', source_title: 't', retrieved_at: 1 }],
  });
  const plan = vallarianPublishItem({ store, itemId: 'art-x', siteRepo: '/nonexistent', dryRun: true });
  assert.equal(plan.ok, true, plan.why);
  assert.equal(plan.canonical, seo.canonical, 'the engine and the publish step must name the same URL');
  assert.equal(vallarianPost({ kind: 'article', state: 'pending', slug: 's', title: 't', body: 'b', canonical_url: seo.canonical, citations: [{}] }).ok, true);
});

test('acme: the engine canonical has no trailing slash (the live page names /blog/<slug>)', () => {
  const seo = seoPass({ title: 'How to remember a word you half know', description: 'd', site: 'https://www.acme.example/blog/' });
  assert.equal(seo.canonical, 'https://www.acme.example/blog/how-to-remember-a-word-you-half-know');
});

test('a base trailing slash never changes the result, and the brand config can override an unlisted base', () => {
  assert.equal(canonicalFor('https://www.vallaryn.com/vallarian/blog/', 's'), canonicalFor('https://www.vallaryn.com/vallarian/blog', 's'));
  assert.equal(canonicalFor('https://client.example.com/blog', 's'), 'https://client.example.com/blog/s');
  assert.equal(canonicalFor('https://client.example.com/blog', 's', true), 'https://client.example.com/blog/s/');
  const seo = seoPass({ title: 'A title', description: 'd', site: 'https://client.example.com/blog', trailingSlash: true });
  assert.equal(seo.canonical, 'https://client.example.com/blog/a-title/');
});
