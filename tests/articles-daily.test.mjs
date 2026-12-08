// the daily articles caller one article per brand per day,
// PENDING into the queue the approver reads, nothing publishes without the approver's yes, skipped drafts archived not
// deleted. The caller picks the theme, commits the agent's researched draft through the merged lane, and keeps
// the dated drafts file. It researches nothing and writes no prose: agents-not-scripts (spec line 23).
//
// Every test here is red before the module exists. The last is the safety read: this caller posts nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openStore } from '../store.mjs';
import { loadBrands, usedThemes, nextTheme, commitDraft, archiveItem, queueDump } from '../articles/run-daily.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, '..', 'articles', 'run-daily.mjs'), 'utf8');

const tmpdir = (name) => {
  const d = join('/tmp', `articles-daily-${name}-${process.pid}-${Date.now()}`);
  mkdirSync(join(d, 'themes'), { recursive: true });
  return d;
};
const seed = (d, brands = {
  // The canonical-route rule (#903) refuses bare origins, so the fixtures carry the confirmed bases —
  // the same ones the live brands.json carries (acme /blog, globex /journal).
  acme: { site: 'https://www.acme.example/blog', publication: null },
  globex: { site: 'https://www.globex.example/journal', publication: null },
}, themes = {
  acme: ['how to remember a word you half-know', 'the immersion myth'],
  globex: ['what makes a gift guide actually useful'],
}) => {
  writeFileSync(join(d, 'brands.json'), JSON.stringify({ brands }, null, 1));
  for (const [b, list] of Object.entries(themes)) writeFileSync(join(d, 'themes', `${b}.json`), JSON.stringify({ themes: list }, null, 1));
  return openStore(join(d, 'store.db'));
};
const DRAFT = (theme, over = {}) => ({
  theme,
  title: 'Remember the words you half-know',
  description: 'A method for the words just out of reach, with the sources that back it.',
  claims: [{ claim: 'Retrieval practice beats rereading for durable memory.', source_url: 'https://example.com/retrieval', source_title: 'Testing effect studies', retrieved_at: 1796500000000 }],
  body: 'The words just out of reach come back when you retrieve them [1], not when you reread them.',
  ...over,
});

test('fact 1 — a committed draft lands as ONE pending item per brand, approval_id null, and the dated queue file carries it', () => {
  const d = tmpdir('one-per-brand');
  const store = seed(d);
  const a = commitDraft({ store, dir: d, brand: 'acme', draft: DRAFT('how to remember a word you half-know') });
  assert.equal(a.ok, true, a.why ?? '');
  const item = store.readItem(a.item_id);
  assert.ok(item, 'the item is in the store');
  assert.equal(item.record.state, 'pending');
  assert.equal(item.record.approval_id, null, 'the caller mints no approval: only the approver\'s yes does');
  const b = commitDraft({ store, dir: d, brand: 'globex', draft: DRAFT('what makes a gift guide actually useful', { title: 'What makes a gift guide useful', description: 'The checks that separate a real gift guide from a list.' }) });
  assert.equal(b.ok, true, b.why ?? '');
  assert.notEqual(a.item_id, b.item_id);
  const day = new Date().toISOString().slice(0, 10);
  const file = join(d, `drafts-${day}.json`);
  assert.ok(existsSync(file), 'the dated queue file exists for the approver to read');
  const entries = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((e) => e.brand).sort(), ['acme', 'globex']);
  assert.ok(entries.every((e) => e.state === 'pending' && e.content_hash));
  store.close(); rmSync(d, { recursive: true, force: true });
});

test('fact 2 — a theme with an article item is never handed out again, archived or not', () => {
  const d = tmpdir('dedupe');
  const store = seed(d);
  const used = usedThemes(store);
  assert.equal(used.has('how to remember a word you half-know'), false);
  const a = commitDraft({ store, dir: d, brand: 'acme', draft: DRAFT('how to remember a word you half-know') });
  assert.equal(a.ok, true, a.why ?? '');
  const after = nextTheme({ store, dir: d });
  const acme = after.find((x) => x.brand === 'acme');
  assert.notEqual(acme.theme, 'how to remember a word you half-know', 'the used theme is not re-handed');
  assert.equal(acme.theme, 'the immersion myth', 'the next one in the queue is');
  store.close(); rmSync(d, { recursive: true, force: true });
});

test('fact 3 — an empty or all-used queue hands out null and says why; the script never invents a theme', () => {
  const d = tmpdir('empty-queue');
  const store = seed(d, undefined, { acme: [], globex: ['only theme'] });
  const out = nextTheme({ store, dir: d });
  const acme = out.find((x) => x.brand === 'acme');
  assert.equal(acme.theme, null);
  assert.match(acme.why, /propose/i, 'the empty queue says the agent proposes, it does not fabricate');
  const globex = out.find((x) => x.brand === 'globex');
  assert.equal(globex.theme, 'only theme');
  store.close(); rmSync(d, { recursive: true, force: true });
});

test('fact 4 — archiving keeps the row: the item still reads back, state archived, nothing deleted', () => {
  const d = tmpdir('archive');
  const store = seed(d);
  const a = commitDraft({ store, dir: d, brand: 'acme', draft: DRAFT('how to remember a word you half-know') });
  const r = archiveItem({ store }, a.item_id);
  assert.equal(r.ok, true, r.why ?? '');
  const item = store.readItem(a.item_id);
  assert.ok(item, 'the row is still there — archived, not deleted');
  assert.equal(item.record.state, 'archived');
  assert.ok(item.record.archived_at > 0);
  const missing = archiveItem({ store }, 'art-nope');
  assert.equal(missing.ok, false);
  store.close(); rmSync(d, { recursive: true, force: true });
});

test('fact 5 — a draft the lane refuses writes nothing, and says why', () => {
  const d = tmpdir('refused');
  const store = seed(d);
  const bad = commitDraft({ store, dir: d, brand: 'acme', draft: DRAFT('the immersion myth', { body: 'No markers here, so nothing is cited.' }) });
  assert.equal(bad.ok, false);
  assert.match(bad.why, /marker|claim|research/i);
  const items = store.db.prepare('SELECT id FROM items WHERE kind = ?').all('article');
  assert.equal(items.length, 0, 'a refused draft leaves no row behind');
  store.close(); rmSync(d, { recursive: true, force: true });
});

test('fact 6 — the caller posts nothing: no fetch, no http, no exec in its source', () => {
  assert.equal(/fetch\s*\(/.test(SRC), false, 'the caller fetches nothing');
  assert.equal(/\bexec(Sync|File)?\s*\(/.test(SRC), false, 'the caller runs no subprocess');
  assert.equal(/https?:\/\/(?!www\.acme\.example|www\.globex\.example)[a-z0-9.-]+/i.test(SRC.replace(/\/\/[^\n]*/g, '')), false, 'no host in code but the two brand sites');
});
