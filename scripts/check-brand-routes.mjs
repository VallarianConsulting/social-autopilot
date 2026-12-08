// Does each brand's canonical base resolve to a REAL route pattern on the live site?
// "Add a test that a canonical resolves to a real route pattern per brand."
// The unit test (tests/canonical-routes.test.mjs facts 6-8) pins the CONFIG rule offline.
// This script is the live half: for every brand it resolves the route the way a crawler would —
//   1. fetch the site's sitemap.xml and look for URLs under the canonical base path;
//   2. fetch one such URL and report its status;
//   3. with no sitemap match, fetch the base path itself and report what serves there;
//   4. probe the brand's DECLARED extra routes (brands.json `probe`, e.g. the Journal's rss.xml) and the
//      NEWEST article canonical of that brand in the content-loop store (after the
//      Journal went live on staging and these two were flagged missing from the checker's list). A declared
//      route that does not resolve makes the brand unresolved, same as the base. The store is opened READ-ONLY
//      (no DDL — the store's own openStore() would run CREATE TABLE IF NOT EXISTS, which is a write); if it is
//      unreadable that is reported honestly in the detail and does NOT fail the run.
// A brand carrying the TBD marker is reported as "no route yet — runs refused by design" (that is the point
// of the marker, not a failure). Exit code: 0 when every brand either resolves or is honestly TBD; 1 when a
// routed brand's route does not resolve, so a cron can alert on it. Read-only: a few GETs per brand and a
// read-only open of the item store, nothing written.
//
// Usage: node scripts/check-brand-routes.mjs   (brands.json + store.db: ~/.content-loop/, env CONTENT_LOOP_DIR)

import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const LOOP_DIR = () => process.env.CONTENT_LOOP_DIR ?? join(homedir(), '.content-loop');
const BRANDS_FILE = join(LOOP_DIR(), 'brands.json');
const STORE_FILE = join(LOOP_DIR(), 'store.db');
const TBD = 'TBD: needs a blog route';

async function getStatus(url) {
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
    return res.status;
  } catch (e) {
    return `ERR ${e.message?.slice(0, 60) ?? e}`;
  }
}

// The extra routes this brand must be probed on: its declared `probe` list (literal URLs in brands.json),
// plus the NEWEST article of THIS brand in the store. Items carry no brand column (id, kind, record,
// updated_at), so "this brand's article" is keyed by the canonical's origin matching the brand's base
// origin; the TBD marker is not a URL and never matches. Exported for the hermetic test (fact 7).
export function plannedProbes(brandName, brand, articles) {
  const site = String(brand?.site ?? '');
  if (site === TBD || /^TBD\b/i.test(site)) return []; // no route: article runs are refused by design
  let baseOrigin;
  try { baseOrigin = new URL(site.replace(/\/+$/, '')).origin; } catch { return []; }
  const plan = (Array.isArray(brand?.probe) ? brand.probe : [])
    .filter((u) => typeof u === 'string' && u.trim().length > 0)
    .map((u) => ({ url: u.trim(), kind: 'declared' }));
  const newest = (Array.isArray(articles) ? articles : [])
    .filter((a) => { try { return new URL(String(a?.canonical_url ?? '')).origin === baseOrigin; } catch { return false; } })
    .sort((a, b) => Number(b?.updated_at ?? 0) - Number(a?.updated_at ?? 0))[0];
  if (newest) plan.push({ url: String(newest.canonical_url), kind: 'newest-article' });
  return plan;
}

// Read-only look at the item store: the newest article canonical per record. null when the store is
// unreadable (missing, locked, corrupt) — the checker reports that honestly and does not fail on it.
function newestArticles() {
  try {
    const db = new DatabaseSync(STORE_FILE, { readOnly: true });
    const rows = db.prepare("SELECT record, updated_at FROM items WHERE kind = 'article' ORDER BY updated_at DESC").all();
    db.close();
    return rows.map((r) => { try { return { canonical_url: JSON.parse(r.record).canonical_url, updated_at: Number(r.updated_at ?? 0) }; } catch { return null; } }).filter(Boolean);
  } catch {
    return null;
  }
}

async function checkBrand(name, brand, articles) {
  const site = String(brand?.site ?? '');
  if (site === TBD || /^TBD\b/i.test(site)) {
    return { name, state: 'tbd', detail: 'no blog route yet — article runs are refused by design (seoPass), not guessed' };
  }
  const base = new URL(site.replace(/\/+$/, ''));
  const basePath = base.pathname.replace(/\/+$/, '');
  // 1. sitemap: find a real URL under the route
  const smStatus = await getStatus(`${base.origin}/sitemap.xml`);
  let sample = null;
  if (typeof smStatus === 'number' && smStatus === 200) {
    try {
      const xml = await (await fetch(`${base.origin}/sitemap.xml`, { signal: AbortSignal.timeout(15000) })).text();
      const locs = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1]);
      sample = locs.find((u) => { try { return new URL(u).pathname.startsWith(basePath + '/'); } catch { return false; } }) ?? null;
    } catch { /* sitemap unreadable: fall through to the base check */ }
  }
  // 2/3. resolve the sample post, else the base itself
  const probeUrl = sample ?? `${base.origin}${basePath}/`;
  const probeStatus = await getStatus(probeUrl);
  const baseOk = probeStatus === 200;
  // 4. the declared extra routes + the newest same-brand article . Every one that was
  // actually probed must be 200; an unreadable store is a note, never a failure.
  const notes = [];
  let extrasOk = true;
  for (const p of plannedProbes(name, brand, articles ?? [])) {
    const st = await getStatus(p.url);
    if (st !== 200) extrasOk = false;
    notes.push(`${p.url} -> ${st} (${p.kind})`);
  }
  if (articles === null) notes.push('newest article: the content-loop store was unreadable — not probed');
  const resolved = baseOk && extrasOk;
  const detail = (sample
    ? `sitemap has posts under ${basePath}; ${probeUrl} -> ${probeStatus}`
    : `no sitemap match for ${basePath} (sitemap.xml -> ${smStatus}); ${probeUrl} -> ${probeStatus}${baseOk ? '' : ' — the canonical route does not resolve'}`)
    + (notes.length ? `; probes: ${notes.join('; ')}` : '')
    + (!resolved && baseOk ? ' — a declared route does not resolve' : '');
  return { name, state: resolved ? 'resolved' : 'unresolved', detail };
}

// Exported for tests: the CLI below runs only when this file is executed directly (never on import).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!existsSync(BRANDS_FILE)) {
    console.error(`no brands.json at ${BRANDS_FILE} — nothing to check`);
    process.exit(1);
  }
  const cfg = JSON.parse(readFileSync(BRANDS_FILE, 'utf8'));
  const brands = cfg.brands ?? {};
  const articles = newestArticles();
  let bad = 0;
  console.log(`brand canonical-route check — ${new Date().toISOString()}`);
  for (const [name, brand] of Object.entries(brands)) {
    const r = await checkBrand(name, brand, articles);
    if (r.state === 'unresolved') bad++;
    console.log(`  ${r.state === 'resolved' ? 'OK ' : r.state === 'tbd' ? 'TBD' : 'BAD'}  ${r.name}: ${r.detail}`);
  }
  process.exit(bad === 0 ? 0 : 1);
}