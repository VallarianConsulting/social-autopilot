#!/usr/bin/env node
// Content Loop social side as a daily service: three subcommands, no hand-written glue.
//   propose --brand <b> --topic "<t>"            find + angles; writes proposals-<date>.json; prints it
//   prepare --item <id> --angle <aN> [--video-url U]   pickAngle, draft, tune for EVERY network, cards, ready_payload
//   approve --item <id> --hash <payload-hash> --approved-by "<n>" --approved-at <iso>   mints the approval (approver's account only)
//   send    --item <id> [--live]   uses an existing approval only; sendApproved, dry run unless --live
// It writes files and prints JSON/text. It never messages anyone: an agent reads the output and decides.
// Common: [--store PATH] [--dir DIR] [--date YYYY-MM-DD]. Default dir ~/.content-loop/social.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore } from './store.mjs';
import { find, angles, pickAngle, draft, tune } from './steps.mjs';
import { newsReader } from './reader.mjs';
import { localLlm } from './llm.mjs';
import { clientIndex, clientFor, networkKeys } from './client.mjs';
import { media, hostCard } from './media.mjs';
import { newApproval, contentHash } from './approval.mjs';
import { sendApproved } from './adapters/send.mjs';

// Brand, networks, palette and webhook are not hardcoded here: each client's config file
// (clients/*.json, see client.mjs) carries them. CLIENTS_DIR (or deps.clientsDir) points at the
// directory of client files this lane serves.
/** The client config for a brand key, or null. */
export function clientForBrand(brandKey, deps = {}) {
  return clientFor(clientIndex(deps), brandKey);
}

/** Resolve a client's network keys from the env names its config declares. {networks, why}. */
export function networksFor(client) {
  const keys = networkKeys(client);
  const missing = keys.filter((k) => !k.key).map((k) => k.key_env);
  if (missing.length) return { networks: [], why: `client "${client.client}" network key env ${missing.join(', ')} is not set` };
  return { networks: keys.map((k) => k.key), why: null };
}

/** Network key -> platform rules/card size. *_li linkedin, *_ig instagram, *_fb facebook, x x. */
export function platformFor(network) {
  if (network === 'x') return 'x';
  if (/_li$/.test(network)) return 'linkedin';
  if (/_ig$/.test(network)) return 'instagram';
  if (/_fb$/.test(network)) return 'facebook';
  throw new Error(`no platform for network ${network}`);
}

const DEFAULT_DIR = () => process.env.CONTENT_LOOP_SOCIAL_DIR ?? join(homedir(), '.content-loop', 'social');
const today = () => new Date().toISOString().slice(0, 10);

function ctx(deps) {
  const dir = deps.dir ?? DEFAULT_DIR();
  mkdirSync(dir, { recursive: true });
  const store = deps.store ?? openStore(deps.storePath ?? join(dir, 'store.db'));
  return { dir, store, date: deps.date ?? today() };
}

const readRec = (store, id) => store.readItem(id)?.record ?? null;
const fail = (why) => ({ ok: false, why });

export async function propose({ brand, topic }, deps = {}) {
  const { dir, store, date } = ctx(deps);
  if (!clientForBrand(brand, deps)) return fail(`no client config for brand "${brand}"; add clients/<name>.json or point CLIENTS_DIR at the client files`);
  if (!String(topic ?? '').trim()) return fail('propose needs --topic');
  const file = join(dir, `proposals-${date}.json`);
  const body = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { date, proposals: [] };
  const prior = body.proposals.find((p) => p.brand === brand);
  const priorRec = prior && readRec(store, prior.item_id);
  if (prior && priorRec && !priorRec.published && Array.isArray(priorRec.angles) && priorRec.angles.length === 3) {
    return { ok: true, reused: true, file, proposal: prior, proposals: body };
  }
  // item id brand-date; never reuse an id whose post already went out
  let id = `${brand}-${date}`;
  for (let n = 2; readRec(store, id)?.published; n += 1) id = `${brand}-${date}-${n}`;
  const item = { id, kind: 'post', topic };
  const reader = deps.reader ?? ((it) => newsReader({ topic: it.topic, fetchImpl: deps.fetchImpl }));
  const f = await find(store, item, { reader });
  if (!f.ok) return fail(f.why ?? 'find failed');
  const a = await angles(store, item, { llm: deps.llm ?? localLlm() });
  if (!a.ok) return fail(`angles: ${a.why}`);
  const rec = readRec(store, id);
  rec.brand = brand;
  store.writeItem(id, 'post', rec);
  const proposal = {
    item_id: id, brand, topic,
    angles: rec.angles.map((x) => ({ id: x.id, hook: x.hook, why_it_matters: x.why_it_matters, source_urls: x.source_urls })),
  };
  body.proposals = [...body.proposals.filter((p) => p.brand !== brand), proposal];
  writeFileSync(file, JSON.stringify(body, null, 2));
  return { ok: true, reused: false, file, proposal, proposals: body };
}

/** Angles for an item that already exists (an article-chain seed): same output shape as propose, no new find. */
export async function proposeItem({ item: id }, deps = {}) {
  const { store } = ctx(deps);
  const rec = readRec(store, id);
  if (!rec) return fail(`no item "${id}"`);
  if (!clientForBrand(rec.brand, deps)) return fail(`item "${id}" has no client config (brand "${rec.brand}")`);
  const a = await angles(store, { id, kind: 'post' }, { llm: deps.llm ?? localLlm() });
  if (!a.ok) return fail(`angles: ${a.why}`);
  const r = readRec(store, id);
  const proposal = { item_id: id, brand: r.brand, topic: r.topic ?? null, angles: r.angles.map((x) => ({ id: x.id, hook: x.hook, why_it_matters: x.why_it_matters, source_urls: x.source_urls })) };
  return { ok: true, reused: false, proposal };
}

export async function prepare({ item: id, angle, videoUrl }, deps = {}) {
  const { dir, store } = ctx(deps);
  const rec0 = readRec(store, id);
  if (!rec0) return fail(`no item "${id}"; run propose first`);
  const brandKey = rec0.brand;
  const client = clientForBrand(brandKey, deps);
  if (!client) return fail(`item "${id}" has no client config (got "${brandKey}")`);
  const brand = client.brand;
  const nf = networksFor(client);
  if (nf.why) return fail(nf.why);
  const networks = nf.networks;
  if (videoUrl && !/^https:\/\/\S+$/.test(videoUrl)) return fail('--video-url must be a public https URL');
  const llm = deps.llm ?? localLlm();
  const it = { id, kind: 'post' };
  const clearReady = () => { const r = readRec(store, id); delete r.ready_payload; delete r.ready_payload_hash; store.writeItem(id, 'post', r); };
  const stop = (why) => { clearReady(); return fail(why); };

  const pk = pickAngle(store, it, angle);
  if (!pk.ok) return fail(pk.why);
  const d = await draft(store, it, { llm, brand });
  if (!d.ok) return stop(`draft: ${d.why}`);
  // one tune per distinct platform; a failure names every network that needed it
  const platforms = [...new Set(networks.map(platformFor))];
  for (const platform of platforms) {
    const t = await tune(store, it, { platform, llm, brand });
    if (!t.ok) return stop(`${networks.filter((n) => platformFor(n) === platform).join('/')} (${platform}) refused: ${t.why}`);
  }
  const rec = readRec(store, id);
  const captions = {};
  for (const n of networks) {
    const text = rec.tuned?.[platformFor(n)]?.text;
    if (!text) return stop(`no caption for ${n}; nothing is dropped silently`);
    captions[n] = text;
  }
  const picked = rec.angles.find((a) => a.id === rec.angle);
  const mediaByNetwork = {};
  if (videoUrl) {
    for (const n of networks) mediaByNetwork[n] = videoUrl;
  } else {
    const host = deps.host ?? ((a) => hostCard({ ...a, fetchImpl: deps.fetchImpl ?? fetch }));
    const urls = {};
    for (const platform of platforms) {
      const m = media(store, { id, kind: 'post', hook: picked.hook }, { brand: brandKey, palette: client.brand.palette, platform, outDir: deps.outDir ?? join(dir, 'out'), fontDir: deps.fontDir });
      if (!m.ok) return stop(`card for ${platform}: ${m.why}`);
      const h = await host({ path: m.media.path, itemId: id, platform });
      if (!h.ok) return stop(`card for ${platform} not hosted: ${h.why}`);
      urls[platform] = h.url;
    }
    for (const n of networks) mediaByNetwork[n] = urls[platformFor(n)];
  }
  const payload = {
    item_id: id,
    text: rec.draft,
    captions,
    media: [...new Set(Object.values(mediaByNetwork))],
    media_by_network: mediaByNetwork,
    media_type: videoUrl ? 'reel' : 'photo',
    links: [picked.source_urls[0]],
    target_account: brandKey,
  };
  const final = readRec(store, id);
  final.ready_payload = payload;
  final.ready_payload_hash = contentHash(payload);
  final.prepared_at = new Date().toISOString();
  store.writeItem(id, 'post', final);
  return { ok: true, item_id: id, payload_hash: final.ready_payload_hash, ready_payload: payload, preview: previewOf(payload, picked) };
}

export function previewOf(p, picked) {
  const out = [`ITEM ${p.item_id}  brand ${p.target_account}  angle: ${picked?.hook ?? '?'}  media_type ${p.media_type}`, `link ${p.links[0]}`, `PAYLOAD HASH ${contentHash(p)}   (the approver passes this as --hash)`];
  for (const [n, text] of Object.entries(p.captions)) {
    out.push('', `=== ${n} (${platformFor(n)}, ${text.length} chars) ===`, text, `media: ${p.media_by_network[n] ?? '(none)'}`);
  }
  return out.join('\n');
}

const unspentFor = (store, id, hash) => store.db.prepare('SELECT * FROM approvals WHERE item_id = ? AND payload_hash = ? AND spent_at IS NULL AND expires_at > ? ORDER BY approved_at DESC LIMIT 1').get(id, hash, Date.now());

/**
 * The human gate. Only the approver's account runs this. It mints the approval ONLY when --hash equals the
 * current ready_payload's content hash, so the approval is bound to exactly the text the human saw in the preview.
 */
export function approveCmd({ item: id, hash, approvedBy, approvedAt }, deps = {}) {
  const { dir, store } = ctx(deps);
  const rec = readRec(store, id);
  if (!rec?.ready_payload) return fail(`item "${id}" has no ready_payload; run prepare first`);
  if (!String(approvedBy ?? '').trim()) return fail('approve needs --approved-by "<name>"');
  if (!String(approvedAt ?? '').trim() || !Number.isFinite(Date.parse(approvedAt))) return fail('approve needs --approved-at <ISO time>');
  const current = contentHash(rec.ready_payload);
  if (current !== rec.ready_payload_hash) return fail('the payload changed since prepare (hash mismatch); run prepare again');
  if (!hash || hash !== current) return fail('hash does not match: re-run prepare and review the preview. Nothing approved.');
  const key = deps.key ?? readFileSync(deps.keyFile ?? join(dir, 'approval.key'), 'utf8').trim();
  const approval = newApproval(store, rec.ready_payload, key);
  store.annotateApproval(approval.id, String(approvedBy).trim(), approvedAt);
  const r2 = readRec(store, id);
  r2.approvals = [...(r2.approvals ?? []), { approval_id: approval.id, approved_by: approvedBy, approved_at: approvedAt, payload_hash: current }];
  store.writeItem(id, 'post', r2);
  return { ok: true, item_id: id, approval_id: approval.id, payload_hash: current, approved_by: approvedBy, approved_at: approvedAt, expires_at: new Date(approval.expires_at).toISOString() };
}

/** Sends with an EXISTING approval only. It never mints one: `approve` is a separate step run by the approver. */
export async function send({ item: id, live = false }, deps = {}) {
  const { dir, store } = ctx(deps);
  const rec = readRec(store, id);
  if (!rec?.ready_payload) return fail(`item "${id}" has no ready_payload; run prepare first`);
  const payload = rec.ready_payload;
  const hash = contentHash(payload);
  if (hash !== rec.ready_payload_hash) return fail('the payload changed since prepare (hash mismatch); run prepare again and get a fresh approval');
  const approval = unspentFor(store, id, hash);
  if (!approval) return fail('no approval for this item');
  const key = deps.key ?? readFileSync(deps.keyFile ?? join(dir, 'approval.key'), 'utf8').trim();
  const client = clientForBrand(rec.brand ?? payload.target_account, deps);
  if (!client) return fail(`no client config for brand "${rec.brand ?? payload.target_account}"`);
  const networks = Object.keys(payload.captions);
  const res = await sendApproved(store, { payload, approval, key, networks, client, dryRun: !live, fetchImpl: deps.fetchImpl ?? fetch, ...(deps.getWebhookUrl ? { getWebhookUrl: deps.getWebhookUrl } : {}), ...(deps.runXPost ? { runXPost: deps.runXPost } : {}) });
  return { ...res, approval_id: approval.id, approved_by: approval.approved_by ?? null, approved_at: approval.approved_at_iso ?? null };
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const o = { _: cmd };
  const map = { '--brand': 'brand', '--topic': 'topic', '--item': 'item', '--angle': 'angle', '--video-url': 'videoUrl', '--hash': 'hash', '--approved-by': 'approvedBy', '--approved-at': 'approvedAt', '--store': 'storePath', '--dir': 'dir', '--date': 'date' };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--live') o.live = true;
    else if (map[rest[i]] && rest[i + 1] !== undefined) { o[map[rest[i]]] = rest[i + 1]; i += 1; }
    else throw new Error(`unknown or incomplete argument: ${rest[i]}`);
  }
  return o;
}

export async function main(argv) {
  const o = parseArgs(argv);
  const deps = { storePath: o.storePath, dir: o.dir, date: o.date };
  let r;
  if (o._ === 'propose' && o.item) r = await proposeItem(o, deps);
  else if (o._ === 'propose') r = await propose(o, deps);
  else if (o._ === 'prepare') r = await prepare(o, deps);
  else if (o._ === 'approve') r = approveCmd(o, deps);
  else if (o._ === 'send') r = await send(o, deps);
  else throw new Error('usage: social-run.mjs propose|prepare|approve|send ...');
  if (o._ === 'prepare' && r.ok) console.log(r.preview);
  else console.log(JSON.stringify(o._ === 'propose' && r.ok ? (r.proposals ?? r.proposal) : r, null, 2));
  return r.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`social-run: ${e.message}`); process.exit(2); });
}
