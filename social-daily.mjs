#!/usr/bin/env node
// Social daily: propose-only. For each configured brand, run `social-run propose` with the weekday's topic; also pick up
// published articles that have no social item yet (article-social-chain), then compose ONE nudge for the approver.
// It NEVER runs prepare/approve/send, never messages the operator: the runner it is given is only ever asked for `propose`.
// Idempotent per day via social-daily-<date>.json in the social dir: a clean second run does nothing and nudges nothing.
import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { openStore } from './store.mjs';
import { chainArticleToSocial } from './articles/social-chain.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SOCIAL_DIR = () => process.env.CONTENT_LOOP_SOCIAL_DIR ?? join(homedir(), '.content-loop', 'social');
const ARTICLE_STORE = () => process.env.ARTICLE_STORE ?? join(homedir(), '.content-loop', 'store.db');
const todayStr = () => new Date().toISOString().slice(0, 10);

export function topicFor(cfg, brand, date) {
  const list = cfg.topics?.[brand];
  if (!Array.isArray(list) || !list.length) return null;
  return list[new Date(`${date}T12:00:00Z`).getUTCDay() % list.length];
}

/** Default runner: shells out to social-run.mjs. runDaily only ever passes `propose`. */
export function shellRunner() {
  return async (cmd, args) => {
    try {
      const out = JSON.parse(execFileSync('node', [join(HERE, 'social-run.mjs'), cmd, ...args], { encoding: 'utf8', timeout: 300000 }));
      const brand = args[args.indexOf('--brand') + 1];
      return { ok: true, proposal: Array.isArray(out.proposals) ? out.proposals.find((p) => p.brand === brand) : out };
    } catch (e) { return { ok: false, why: String(e.stdout || e.message).slice(0, 300) }; }
  };
}

const brandOfArticle = (cfg, rec) => rec.brand ?? Object.entries(cfg.article_brand_by_canonical ?? {}).find(([k]) => String(rec.canonical_url ?? '').includes(k))?.[1] ?? null;

function loadState(file, date) {
  if (existsSync(file)) { try { const s = JSON.parse(readFileSync(file, 'utf8')); if (s.date === date) return s; } catch { /* rebuild */ } }
  return { date, items: {}, failures: {}, notes: [], nudged: false };
}

export function composeNudge(state, date) {
  const items = Object.values(state.items);
  const lines = [`SOCIAL-DAILY ${date}: ${items.length} social item(s) proposed; nothing prepared, approved or sent.`];
  for (const it of items) {
    lines.push(`- ${it.item_id} (${it.brand}${it.source_article ? `, from article ${it.source_article}` : ''}, topic: ${it.topic ?? 'n/a'})`);
    for (const a of it.angles) lines.push(`    ${a.id}: ${a.hook}`);
  }
  for (const [k, why] of Object.entries(state.failures)) lines.push(`FAILED ${k}: ${why}`);
  for (const n of state.notes) lines.push(`NOTE: ${n}`);
  if (items.length) {
    lines.push('Next, per item (workdir: the root of this repo), after you and the approver pick an angle:');
    lines.push('1. node social-run.mjs prepare --item <item_id> --angle <aN>   (prints the preview and the PAYLOAD HASH)');
    lines.push('2. Show the approver the preview and the card; wait for their explicit yes.');
    lines.push('3. node social-run.mjs approve --item <item_id> --hash <hash> --approved-by "<approver-name>" --approved-at <iso>   (approver account only)');
    lines.push('4. node social-run.mjs send --item <item_id> --live');
  }
  lines.push('You decide what to tell the approver; this wake never messages them and never sends.');
  return lines.join('\n');
}

export async function runDaily({ cfg, date = todayStr(), dir = SOCIAL_DIR(), runner, post, socialStore, articleStore } = {}) {
  mkdirSync(dir, { recursive: true });
  const stateFile = join(dir, `social-daily-${date}.json`);
  const state = loadState(stateFile, date);
  const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 2));
  if (state.nudged && !Object.keys(state.failures).length) return { ok: true, skipped: 'already ran today', nudged: false };
  state.failures = {}; state.notes = [];
  const record = (p, extra = {}) => { state.items[p.item_id] = { item_id: p.item_id, brand: p.brand, topic: p.topic, angles: p.angles, ...extra }; };

  for (const brand of cfg.brands ?? []) {
    if (Object.values(state.items).some((i) => i.brand === brand && !i.source_article)) continue;
    const topic = topicFor(cfg, brand, date);
    if (!topic) { state.failures[`brand ${brand}`] = 'no topic configured'; continue; }
    try {
      const r = await runner('propose', ['--brand', brand, '--topic', topic]);
      if (r?.ok && r.proposal) record(r.proposal); else state.failures[`brand ${brand}`] = `propose failed: ${r?.why ?? 'no result'}`;
    } catch (e) { state.failures[`brand ${brand}`] = `propose threw: ${e.message}`; }
  }

  // Article chain: published articles whose social seeds are missing or have no angles yet.
  try {
    const store = socialStore ?? openStore(join(dir, 'store.db'));
    let aStore = articleStore;
    if (!aStore) {
      if (existsSync(ARTICLE_STORE())) aStore = openStore(ARTICLE_STORE());
      else state.notes.push(`article store not found at ${ARTICLE_STORE()}; article->social chain skipped`);
    }
    if (aStore) {
      const hasAngles = (id) => { const a = store.readItem(id)?.record?.angles; return Array.isArray(a) && a.length === 3; };
      for (const row of aStore.db.prepare("SELECT id, record FROM items WHERE kind = 'article'").all()) {
        const rec = JSON.parse(row.record);
        if (typeof rec.published?.at !== 'number') continue;
        const brand = brandOfArticle(cfg, rec);
        if (!brand || !(cfg.article_brands ?? cfg.brands ?? []).includes(brand)) continue; // article_brands: brands whose ARTICLES get social posts, without running the daily news proposal for them
        const ids = [1, 2].map((n) => `soc-${row.id}-${n}`);
        if (ids.every(hasAngles)) continue;
        const c = chainArticleToSocial({ articleStore: aStore, socialStore: store, articleId: row.id, count: 2, brand });
        if (!c.ok) { state.notes.push(`article ${row.id} not chained: ${c.why}`); continue; }
        for (const id of ids) {
          if (hasAngles(id)) continue;
          try {
            const r = await runner('propose', ['--item', id]);
            if (r?.ok && r.proposal) record(r.proposal, { source_article: row.id }); else state.failures[`chain ${id}`] = `propose failed: ${r?.why ?? 'no result'}`;
          } catch (e) { state.failures[`chain ${id}`] = `propose threw: ${e.message}`; }
        }
      }
    }
  } catch (e) { state.failures['article chain'] = e.message; }

  const message = composeNudge(state, date);
  try { await post(message); state.nudged = true; } catch (e) { state.failures['nudge post'] = e.message; save(); return { ok: false, nudged: false, why: e.message, message }; }
  save();
  return { ok: !Object.keys(state.failures).length, nudged: true, message, state };
}

export function defaultPost(log = join(homedir(), '.content-loop', 'wake.log')) {
  return async (message) => {
    const script = process.env.NUDGE_SCRIPT;
    if (!script) {
      appendFileSync(log, `${new Date().toISOString()} nudge skipped: NUDGE_SCRIPT not set\n`);
      return;
    }
    // NUDGE_SCRIPT: a bash script receiving (message, log) — wire it to your own messenger.
    execFileSync('bash', [script, message, log], { stdio: 'inherit', timeout: 60000 });
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const cfg = JSON.parse(readFileSync(process.env.SOCIAL_DAILY_CONFIG ?? join(HERE, 'social-daily.json'), 'utf8'));
  const test = process.argv.includes('--test');
  runDaily({ cfg, runner: shellRunner(), post: test ? async (m) => console.log(m) : defaultPost() }).then((r) => {
    console.log(JSON.stringify({ ok: r.ok, skipped: r.skipped ?? null, nudged: r.nudged }));
    process.exit(r.ok ? 0 : 1);
  }, (e) => { console.error(`social-daily: ${e.message}`); process.exit(2); });
}
