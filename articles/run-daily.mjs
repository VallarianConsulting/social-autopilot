// the daily articles caller. switch the article engine ON —
// one article per brand per day (Acme: language learning; Globex: art/gift guides), the draft PENDING into
// the queue the approver reads, the approver takes it forward; nothing publishes without their yes, skipped drafts archived
// and never deleted.
//
// This file is the CALLER, not the writer. It picks the day's theme (deduped against the store), commits the
// agent's researched draft through the merged lane (articleRun), keeps the dated drafts file, and archives on
// request. It researches nothing and writes no prose: the agent running the lane does both (spec line 23,
// agents-not-scripts), and it fetches nothing and runs no subprocess — the last test reads that off the source.
//
// Modes:
//   node run-daily.mjs next-theme [--dir D]              the day's themes, one per brand (null = agent proposes)
//   node run-daily.mjs commit --brand B --draft F.json   run the lane, write the PENDING item, queue the draft
//   node run-daily.mjs archive --item ID                 state -> archived; the row stays
//   node run-daily.mjs queue [--dir D]                   the pending article queue, for reading
//
// Layout under the content-loop dir (default ~/.content-loop, env CONTENT_LOOP_DIR):
//   brands.json          { "brands": { "<name>": { "site": "https://…", "publication": null } } }
//   themes/<brand>.json  { "themes": [ "…" ] } — human-editable; the caller never rewrites it
//   store.db             the core item store (shared shape with gig-scout's)
//   drafts-<date>.json   the dated queue the approver reads: one entry per committed draft

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { openStore } from '../store.mjs';
import { articleRun } from './lane.mjs';

export function contentLoopDir(dir) {
  return dir ?? process.env.CONTENT_LOOP_DIR ?? join(homedir(), '.content-loop');
}

export function loadBrands(dir) {
  const d = contentLoopDir(dir);
  const file = join(d, 'brands.json');
  if (!existsSync(file)) throw new Error(`no brands config at ${file} — seed it before the caller runs`);
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  const brands = cfg?.brands;
  if (!brands || typeof brands !== 'object') throw new Error(`${file} must carry { brands: { <name>: { site, publication } } }`);
  return brands;
}

function readQueue(dir, brand) {
  const file = join(contentLoopDir(dir), 'themes', `${brand}.json`);
  if (!existsSync(file)) return [];
  const q = JSON.parse(readFileSync(file, 'utf8'));
  return Array.isArray(q?.themes) ? q.themes.map(String) : [];
}

function articleRows(store) {
  return store.db.prepare("SELECT id, record, updated_at FROM items WHERE kind = 'article'").all()
    .map((r) => ({ id: r.id, record: JSON.parse(r.record), updated_at: r.updated_at }));
}

/** Every theme an article item already carries — pending OR archived. A skipped theme is not re-handed-out. */
export function usedThemes(store) {
  return new Set(articleRows(store).map((r) => String(r.record?.theme ?? '')).filter(Boolean));
}

/** The day's themes, one per brand. A brand whose queue is empty or all-used gets null and a why: the AGENT
 *  proposes one (and records it in the queue file); this script never invents a theme. */
export function nextTheme({ store, dir }) {
  const used = usedThemes(store);
  const brands = loadBrands(dir);
  return Object.keys(brands).sort().map((brand) => {
    const queue = readQueue(dir, brand);
    const theme = queue.find((t) => !used.has(t)) ?? null;
    return theme
      ? { brand, theme }
      : { brand, theme: null, why: queue.length ? 'every theme in the queue already has an article — the agent proposes a new one and appends it to the queue file' : 'the queue is empty — the agent proposes a theme and appends it to the queue file' };
  });
}

/** Commit one researched draft through the lane: PENDING item + a dated queue entry. Writes nothing on refusal. */
export function commitDraft({ store, dir, brand, draft }) {
  const brands = loadBrands(dir);
  const cfg = brands?.[brand];
  if (!cfg) return { ok: false, why: `brand "${brand}" is not in brands.json` };
  const d = contentLoopDir(dir);
  const theme = String(draft?.theme ?? '').trim() || readQueue(d, brand).find((t) => !usedThemes(store).has(t)) || '';
  if (!theme) return { ok: false, why: `no theme for ${brand}: the queue is empty or all-used — the agent proposes one first` };
  const existing = articleRows(store).find((r) => String(r.record?.theme ?? '') === theme);
  if (existing) return { ok: false, why: `theme "${theme}" already has article item ${existing.id} (state ${existing.record?.state}) — a skipped draft is archived, its theme is not re-run` };
  const run = articleRun({
    store, theme,
    claims: draft?.claims, body: draft?.body, title: draft?.title, description: draft?.description,
    site: cfg.site, publication: cfg.publication ?? null,
    trailingSlash: typeof cfg.trailing_slash === 'boolean' ? cfg.trailing_slash : undefined,
  });
  if (!run.ok) return { ok: false, why: run.why };
  const day = new Date().toISOString().slice(0, 10);
  const file = join(d, `drafts-${day}.json`);
  const entries = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  if (!entries.some((e) => e.item_id === run.item_id)) {
    entries.push({
      brand, item_id: run.item_id, theme,
      title: run.draft.title, slug: run.seo.slug, canonical_url: run.seo.canonical,
      state: 'pending', approval_id: null, content_hash: run.prep.content_hash, committed_at: Date.now(),
    });
    writeFileSync(file, `${JSON.stringify(entries, null, 1)}\n`);
  }
  return { ok: true, item_id: run.item_id, queue_file: file };
}

/** Archive = the same row moves to state 'archived'. Nothing is ever deleted: the row, its hash and any
 *  approval record stay for the record. */
export function archiveItem({ store }, itemId) {
  const item = store.readItem(itemId);
  if (!item) return { ok: false, why: `no item ${itemId} in the store` };
  const record = { ...item.record, state: 'archived', archived_at: Date.now() };
  store.writeItem(item.id, item.kind, record);
  return { ok: true, item_id: item.id };
}

/** The pending article queue, for reading without sqlite. */
export function queueDump({ store }) {
  return articleRows(store)
    .filter((r) => r.record?.state === 'pending')
    .map((r) => ({ id: r.id, theme: r.record?.theme, title: r.record?.title, slug: r.record?.slug, canonical_url: r.record?.canonical_url, updated_at: r.updated_at }));
}

function flag(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
}

if (process.argv[1] && process.argv[1].endsWith('run-daily.mjs')) {
  const mode = process.argv[2] ?? '';
  const dir = flag('--dir');
  const store = openStore(join(contentLoopDir(dir), 'store.db'));
  if (mode === 'next-theme') {
    console.log(JSON.stringify(nextTheme({ store, dir }), null, 1));
  } else if (mode === 'commit') {
    const brand = flag('--brand');
    const draftFile = flag('--draft');
    if (!brand || !draftFile) { console.error('commit needs --brand and --draft'); process.exit(1); }
    const out = commitDraft({ store, dir, brand, draft: JSON.parse(readFileSync(draftFile, 'utf8')) });
    console.log(JSON.stringify(out, null, 1));
    if (!out.ok) process.exit(1);
  } else if (mode === 'archive') {
    const item = flag('--item');
    if (!item) { console.error('archive needs --item'); process.exit(1); }
    const out = archiveItem({ store }, item);
    console.log(JSON.stringify(out, null, 1));
    if (!out.ok) process.exit(1);
  } else if (mode === 'queue') {
    console.log(JSON.stringify(queueDump({ store }), null, 1));
  } else {
    console.error('modes: next-theme | commit --brand B --draft F | archive --item ID | queue');
    process.exit(1);
  }
  store.close();
}
