// the articles lane. Spec line 10: theme → research WITH sources → write → human approves → SEO +
// links → our site, then Medium. Line 33: sources cited on every factual claim. Line 26: Medium's API is
// unsupported, so our site first and Medium via "Import a story" with the canonical link back. Line 24: the
// review gate is mandatory and prose comes to the approver first.
//
// Every test here is red before the module exists. The last one is the safety read: this lane posts nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openStore } from '../store.mjs';
import { contentHash, signPayload } from '../approval.mjs';
import { approve, publish } from '../publish.mjs';
import { collectClaims } from '../articles/research.mjs';
import { draftArticle } from '../articles/article.mjs';
import { seoPass, TITLE_MAX, DESC_MAX } from '../articles/seo.mjs';
import { publishPrep } from '../articles/publish.mjs';
import { articleRun } from '../articles/lane.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const tmp = (name) => join('/tmp', `articles-${name}-${process.pid}-${Date.now()}.db`);

const SOURCED = { claim: 'Etsy search cards carry no review counts.', source_url: 'https://example.com/etsu-cards', source_title: 'How Etsy search cards are built', retrieved_at: 1796500000000 };

test('fact 1 — a factual claim with no source is refused, and says why', () => {
  const out = collectClaims([
    SOURCED,
    { claim: 'Medium has no public API.', source_url: '', source_title: '' },
    { source_url: 'https://example.com/x', source_title: 'x' },   // sourced, but no claim wording
  ]);
  assert.equal(out.ok, false);
  assert.equal(out.claims.length, 1, 'the one sourced claim survives');
  assert.equal(out.refused.length, 2);
  assert.match(out.refused[0].why, /source url/i);
  assert.match(out.refused[1].why, /source title|wording/i);
});

test('fact 2 — a draft refuses a marker that no sourced claim carries', () => {
  const claims = collectClaims([SOURCED]).claims;
  const bad = draftArticle({ title: 'Nurse shirts and trademarks', body: 'Etsy cards carry no counts [2].', claims });
  assert.equal(bad.ok, false);
  assert.match(bad.why, /\[2\]/);
  const good = draftArticle({ title: 'Nurse shirts and trademarks', body: 'Etsy cards carry no counts [1].', claims });
  assert.equal(good.ok, true);
  assert.equal(good.markers, 1);
});

test('fact 3 — an uncited claim is reported, not silently published', () => {
  // the second claim carries a retrieved_at because fact 10 now refuses one without it; this fact is about the
  // uncited claim being REPORTED, not about the read date
  const claims = collectClaims([SOURCED, { claim: 'A second sourced claim.', source_url: 'https://example.com/two', source_title: 'Two', retrieved_at: 1796500000000 }]).claims;
  assert.equal(claims.length, 2, 'both claims are sourced and dated, so both survive research');
  const out = draftArticle({ title: 'Two claims, one cited', body: 'Only the first is cited [1].', claims });
  assert.equal(out.ok, true);
  assert.deepEqual(out.uncited_claims, [2], 'the writer is told, so nothing publishes with an unsourced assertion');
});

test('fact 4 — the SEO pass enforces the limits and yields a slug and a canonical link', () => {
  assert.equal(TITLE_MAX, 60);
  assert.equal(DESC_MAX, 155);
  const long = seoPass({ title: 'x'.repeat(61), description: 'fine', site: 'https://vallarian.example/blog' });
  assert.equal(long.ok, false);
  assert.match(long.why, /60/);
  const longDesc = seoPass({ title: 'fine title', description: 'y'.repeat(156), site: 'https://vallarian.example/blog' });
  assert.equal(longDesc.ok, false);
  assert.match(longDesc.why, /155/);
  const ok = seoPass({ title: 'Nurse shirts and trademarks', description: 'What the search cards do not tell you.', site: 'https://vallarian.example/blog' });
  assert.equal(ok.ok, true);
  assert.equal(ok.slug, 'nurse-shirts-and-trademarks');
  assert.equal(ok.canonical, 'https://vallarian.example/blog/nurse-shirts-and-trademarks');
});

test('fact 5 — the gate works on an ARTICLE: an edit after approval needs a new approval', () => {
  const store = openStore(tmp('gate'));
  const key = 'test-key';
  const payload = { item_id: 'art-1', text: 'the approved draft', links: ['https://example.com/one'], target_account: 'approver-account', scheduled_at: null };
  const approval = approve(store, payload, key);
  const edited = publish(store, { payload: { ...payload, text: 'edited after approval' }, approval, key, dryRun: false });
  assert.equal(edited.ok, false);
  assert.match(edited.why, /no longer matches the approved hash|edit after approval/i);
  store.close();
});

test('fact 6 — publish-prep carries the canonical link and the Medium import route, and posts nothing', () => {
  const store = openStore(tmp('prep'));
  const run = articleRun({
    store, theme: 'nurse shirts and trademarks',
    claims: [SOURCED],
    body: 'Etsy cards carry no counts [1].',
    title: 'Nurse shirts and trademarks',
    description: 'What the search cards do not tell you.',
    site: 'https://vallarian.example/blog',
    key: 'test-key',
  });
  assert.equal(run.ok, true);
  assert.equal(run.dry_run, true, 'dry run by default: nothing is sent');
  // the payload carries canonical_url and a CONTENT HASH for the gate, so the approval is
  // bound to this exact article and an edit after approval cannot slip through.
  assert.equal(run.prep.site_payload.canonical_url, 'https://vallarian.example/blog/nurse-shirts-and-trademarks');
  assert.equal(run.prep.medium_payload.canonical_link, run.prep.site_payload.canonical_url, 'Medium imports the story with the canonical link back');
  assert.match(run.prep.content_hash, /^[0-9a-f]{64}$/, 'the gate binds the article by content hash');
  assert.equal(run.prep.content_hash, contentHash(run.prep.gate_payload), 'and the hash is the core gate\'s own hash of the payload');
  const edited = { ...run.prep.gate_payload, text: `${run.prep.gate_payload.text} (an edit after approval)` };
  assert.notEqual(contentHash(edited), run.prep.content_hash, 'an edit changes the hash, so a new approval is needed');
  assert.match(run.prep.medium_payload.import_route, /medium\.com\/import-a-story|medium\.com\/me\/stories/);
  assert.match(run.prep.will_not, /post|send/i);
  assert.equal(run.approval_id, null, 'the lane does not approve its own draft');
  store.close();
});

test('fact 7 — SAFETY: the articles lane source contains no HTTP post of any kind', () => {
  const files = ['../articles/research.mjs', '../articles/article.mjs', '../articles/seo.mjs', '../articles/publish.mjs', '../articles/lane.mjs'];
  for (const f of files) {
    const src = readFileSync(join(HERE, f), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.equal(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/i.test(code), false, `${f} must not post`);
    assert.equal(/fetch\s*\(/.test(code), false, `${f} must not reach the network; the adapters publish`);
    assert.equal(/sendMessage|postMessage|sendDM|\bdm\s*\(|sendEmail/i.test(code), false, `${f} must not message anyone`);
  }
});

/* A gate review found four ways an article could reach the gate with less proof than
   the spec asks for. One test per point, red on fbcc914. */
test('fact 8 — an article with ZERO research is refused, not carried through the lane', () => {
  const store = openStore(tmp('zero'));
  const run = articleRun({ store, theme: 'nurse shirts', claims: [], body: 'An article with no research at all.', title: 'No research', description: 'Nothing behind it.', site: 'https://vallarian.example/blog' });
  assert.equal(run.ok, false);
  assert.match(run.why, /research|claim/i);
  store.close();
});

test('fact 9 — a body with no [n] markers is refused: an uncited article is not a cited one', () => {
  const claims = collectClaims([SOURCED]).claims;
  const out = draftArticle({ title: 'Everything uncited', body: 'A body that makes assertions and cites nothing.', claims });
  assert.equal(out.ok, false);
  assert.match(out.why, /marker|\[n\]|cited/i);
});

test('fact 10 — a claim with no retrieved_at is refused, not given today\'s date', () => {
  // research.mjs says a source must be dateable; filling in Date.now() invents the date the source was read.
  const out = collectClaims([{ claim: 'A claim with a source but no read date.', source_url: 'https://example.com/x', source_title: 'X' }]);
  assert.equal(out.ok, false);
  assert.equal(out.claims.length, 0);
  assert.match(out.refused[0].why, /retrieved|date|read/i);
});

test('fact 11 — the title is inside the hashed gate text, so editing it needs a new approval', () => {
  const store = openStore(tmp('titlehash'));
  const run = articleRun({
    store, theme: 'nurse shirts', claims: [SOURCED], body: 'Etsy cards carry no counts [1].',
    title: 'Nurse shirts and trademarks', description: 'What the search cards do not tell you.', site: 'https://vallarian.example/blog',
  });
  assert.equal(run.ok, true);
  assert.match(run.prep.gate_payload.text, /Nurse shirts and trademarks/, 'the title is part of what the gate hashes');
  assert.match(run.prep.gate_payload.text, /Etsy cards carry no counts/, 'and so is the body');
  const titleEdited = { ...run.prep.gate_payload, text: run.prep.gate_payload.text.replace('Nurse shirts and trademarks', 'A different title') };
  assert.notEqual(contentHash(titleEdited), run.prep.content_hash, 'an edited title changes the hash');
  store.close();
});
