// social-run CLI: propose / prepare / send. Every dependency is stubbed (reader, writing model, Supabase hosting,
// webhook, X). Red before social-run.mjs exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';

import { openStore } from '../store.mjs';
import { platformFor, networksFor, clientForBrand, propose, prepare, approveCmd, send } from '../social-run.mjs';
import { clientIndex, clientFor, networkKeys } from '../client.mjs';

// The sample client configs resolve their network keys from env NAMES; set them for these tests.
process.env.VALLARIAN_LI_NETWORK = 'vallarian_li';
process.env.OWNER_LI_NETWORK = 'owner_li';
process.env.ACME_IG_NETWORK = 'acme_ig';
process.env.ACME_FB_NETWORK = 'acme_fb';
process.env.ACME_X_NETWORK = 'x';
process.env.GLOBEX_FB_NETWORK = 'globex_fb';

const KEY = 'test-key-not-a-secret';
const SRC = [
  { title: 'Tool A ships', url: 'https://example.invalid/a', published_at: '2026-12-05', summary: 'Tool A now does X.' },
  { title: 'Tool B ships', url: 'https://example.invalid/b', published_at: '2026-12-06', summary: 'Tool B now does Y.' },
];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'cl-run-'));
  const store = openStore(join(dir, 'store.db'));
  let readerCalls = 0, llmCalls = 0;
  const deps = {
    store, dir, key: KEY, date: '2026-12-08', outDir: dir,
    reader: async () => { readerCalls += 1; return SRC; },
    llm: makeLlm(() => { llmCalls += 1; }),
    host: async ({ itemId, platform }) => ({ ok: true, url: `https://host.invalid/${itemId}-${platform}.png` }),
    fetchImpl: async () => ({ ok: true, status: 200 }),
    getWebhookUrl: () => 'https://hook.invalid/x',
  };
  return { dir, store, deps, counts: () => ({ readerCalls, llmCalls }) };
}

function makeLlm(tick, { badPlatform } = {}) {
  return async ({ task, user }) => {
    tick();
    if (task === 'angles') {
      return JSON.stringify({ angles: [
        { hook: 'Tool A does X now', why_it_matters: 'Saves an hour.', source_urls: ['https://example.invalid/a'] },
        { hook: 'Tool B does Y now', why_it_matters: 'Cuts cost.', source_urls: ['https://example.invalid/b'] },
        { hook: 'Both tools together', why_it_matters: 'Compounds.', source_urls: ['https://example.invalid/a', 'https://example.invalid/b'] },
      ] });
    }
    if (task === 'draft') {
      const u = /Tool B does Y/.test(user) ? 'https://example.invalid/b' : 'https://example.invalid/a';
      return JSON.stringify({ text: 'Tool A now does X. That saves a small team about an hour a day.', claims: [{ claim: 'Tool A now does X', source_url: u }] });
    }
    const which = /LinkedIn post/.test(user) ? 'linkedin' : /Instagram caption/.test(user) ? 'instagram' : /Facebook post/.test(user) ? 'facebook' : 'x';
    if (which === badPlatform) return JSON.stringify({ text: 'no hashtags, no question, one paragraph' });
    const text = {
      linkedin: 'Tool A now does X.\n\nThat saves a small team an hour a day. Would that help you?\n\n#ai #smallbusiness #tools',
      instagram: 'Tool A now does X and it saves a small team an hour every single day, which adds up to a full working week over a year of use.\n\n#ai #tools #smallbiz #work #time',
      facebook: `Tool A now does X, saving small teams an hour a day. ${user.match(/copy exactly\): (\S+)/)[1]}`,
      x: 'Tool A now does X. Saves an hour a day.',
    }[which];
    return JSON.stringify({ text });
  };
}

test('client configs carry the brand-to-network maps; platform rules come from key suffixes', () => {
  const idx = clientIndex();
  const keysOf = (b) => networksFor(clientFor(idx, b)).networks;
  assert.deepEqual(keysOf('vallarian'), ['vallarian_li', 'owner_li']);
  assert.deepEqual(keysOf('acme'), ['acme_ig', 'acme_fb', 'x']);
  assert.deepEqual(keysOf('globex'), ['globex_fb']);
  // and the keys resolve from the env NAMES the configs declare, never from values in the files
  const env = { VALLARIAN_LI_NETWORK: 'vallarian_li', OWNER_LI_NETWORK: 'owner_li', ACME_IG_NETWORK: 'acme_ig', ACME_FB_NETWORK: 'acme_fb', ACME_X_NETWORK: 'x', GLOBEX_FB_NETWORK: 'globex_fb' };
  assert.deepEqual(networkKeys(clientFor(idx, 'acme'), env).map((n) => n.key), ['acme_ig', 'acme_fb', 'x']);
  assert.equal(platformFor('vallarian_li'), 'linkedin');
  assert.equal(platformFor('owner_li'), 'linkedin');
  assert.equal(platformFor('acme_ig'), 'instagram');
  assert.equal(platformFor('acme_fb'), 'facebook');
  assert.equal(platformFor('globex_fb'), 'facebook');
  assert.equal(platformFor('x'), 'x');
});

test('propose writes the proposals file with 3 angles and is idempotent per brand+date', async () => {
  const { dir, deps, counts } = setup();
  const a = await propose({ brand: 'vallarian', topic: 'AI tools' }, deps);
  assert.equal(a.ok, true);
  const file = join(dir, 'proposals-2026-12-08.json');
  assert.ok(existsSync(file));
  const body = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(body.proposals.length, 1);
  const p = body.proposals[0];
  assert.equal(p.brand, 'vallarian'); assert.equal(p.item_id, 'vallarian-2026-12-08');
  assert.equal(p.angles.length, 3);
  assert.deepEqual(Object.keys(p.angles[0]).sort(), ['hook', 'id', 'source_urls', 'why_it_matters']);
  const after1 = counts();
  const b = await propose({ brand: 'vallarian', topic: 'AI tools' }, deps);
  assert.equal(b.ok, true); assert.equal(b.reused, true);
  assert.deepEqual(counts(), after1, 'a repeat makes no search and no model call');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).proposals.length, 1);
  // another brand the same day appends
  await propose({ brand: 'acme', topic: 'AI tools' }, deps);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).proposals.length, 2);
});

test('propose does not clobber an item that was already published: it takes the next free id', async () => {
  const { deps, store } = setup();
  store.writeItem('vallarian-2026-12-08', 'post', { published: { at: 1 } });
  const a = await propose({ brand: 'vallarian', topic: 'AI tools' }, deps);
  assert.equal(a.proposal.item_id, 'vallarian-2026-12-08-2');
  assert.deepEqual(store.readItem('vallarian-2026-12-08').record, { published: { at: 1 } });
});

test('prepare builds one caption per network, hosts cards, and writes ready_payload', async () => {
  const { deps, store } = setup();
  await propose({ brand: 'acme', topic: 'AI tools' }, deps);
  const r = await prepare({ item: 'acme-2026-12-08', angle: 'a1' }, deps);
  assert.equal(r.ok, true, r.why);
  const rec = store.readItem('acme-2026-12-08').record;
  const p = rec.ready_payload;
  assert.deepEqual(Object.keys(p.captions).sort(), ['acme_fb', 'acme_ig', 'x']);
  assert.match(p.captions.acme_ig, /#ai/);
  assert.match(p.captions.acme_fb, /example\.invalid\/a/);
  assert.ok(p.captions.x.length <= 280);
  assert.equal(p.item_id, 'acme-2026-12-08'); assert.equal(p.media_type, 'photo');
  assert.deepEqual(p.links, ['https://example.invalid/a']);
  assert.equal(p.media_by_network.acme_ig, 'https://host.invalid/acme-2026-12-08-instagram.png');
  assert.equal(p.media_by_network.acme_fb, 'https://host.invalid/acme-2026-12-08-facebook.png');
  assert.ok(p.media_by_network.x);
  assert.ok(p.text && p.target_account);
  assert.match(rec.ready_payload_hash, /^[0-9a-f]{64}$/);
  assert.match(r.preview, /acme_ig/); assert.match(r.preview, /acme_fb/); assert.match(r.preview, /\bx\b/);
});

test('prepare for vallarian carries the hosted card on BOTH LinkedIn networks (Make accepts media now)', async () => {
  const { deps, store } = setup();
  await propose({ brand: 'vallarian', topic: 'AI tools' }, deps);
  const r = await prepare({ item: 'vallarian-2026-12-08', angle: 'a1' }, deps);
  assert.equal(r.ok, true, r.why);
  const p = store.readItem('vallarian-2026-12-08').record.ready_payload;
  assert.deepEqual(Object.keys(p.captions).sort(), ['owner_li', 'vallarian_li']);
  assert.equal(p.media_by_network.vallarian_li, 'https://host.invalid/vallarian-2026-12-08-linkedin.png');
  assert.equal(p.media_by_network.owner_li, 'https://host.invalid/vallarian-2026-12-08-linkedin.png');
  assert.equal(p.media_type, 'photo');
});

test('prepare --video-url sets media_type reel and that URL on every network, no cards rendered', async () => {
  const { deps, store } = setup();
  await propose({ brand: 'acme', topic: 'AI tools' }, deps);
  let hosted = 0;
  const r = await prepare({ item: 'acme-2026-12-08', angle: 'a1', videoUrl: 'https://host.invalid/v.mp4' }, { ...deps, host: async () => { hosted += 1; return { ok: true, url: 'x' }; } });
  assert.equal(r.ok, true, r.why);
  const p = store.readItem('acme-2026-12-08').record.ready_payload;
  assert.equal(p.media_type, 'reel');
  assert.deepEqual(p.media, ['https://host.invalid/v.mp4']);
  for (const n of ['acme_ig', 'acme_fb', 'x']) assert.equal(p.media_by_network[n], 'https://host.invalid/v.mp4');
  assert.equal(hosted, 0);
});

test('prepare refuses with the reason when a network fails its rules twice, and drops nothing silently', async () => {
  const { deps, store } = setup();
  await propose({ brand: 'acme', topic: 'AI tools' }, deps);
  const bad = { ...deps, llm: makeLlm(() => {}, { badPlatform: 'instagram' }) };
  const r = await prepare({ item: 'acme-2026-12-08', angle: 'a1' }, bad);
  assert.equal(r.ok, false);
  assert.match(r.why, /acme_ig/); assert.match(r.why, /instagram/); assert.match(r.why, /twice/);
  assert.equal(store.readItem('acme-2026-12-08').record.ready_payload, undefined);
});

test('prepare refuses when card hosting fails', async () => {
  const { deps } = setup();
  await propose({ brand: 'globex', topic: 'art' }, deps);
  const r = await prepare({ item: 'globex-2026-12-08', angle: 'a2' }, { ...deps, host: async () => ({ ok: false, why: 'upload failed (HTTP 500)' }) });
  assert.equal(r.ok, false); assert.match(r.why, /upload failed/);
});

async function prepared(brand = 'vallarian') {
  const s = setup();
  await propose({ brand, topic: 'AI tools' }, s.deps);
  const id = `${brand}-2026-12-08`;
  const r = await prepare({ item: id, angle: 'a1' }, s.deps);
  assert.equal(r.ok, true, r.why);
  return { ...s, id };
}

const APPROVE = (id, hash) => ({ item: id, hash, approvedBy: 'Approver', approvedAt: '2026-12-08T08:00:00Z' });

test('prepare prints the payload hash in the preview and returns it', async () => {
  const s = setup();
  await propose({ brand: 'vallarian', topic: 'AI tools' }, s.deps);
  const r = await prepare({ item: 'vallarian-2026-12-08', angle: 'a1' }, s.deps);
  assert.match(r.preview, /PAYLOAD HASH [0-9a-f]{64}/);
  assert.equal(r.payload_hash, s.store.readItem('vallarian-2026-12-08').record.ready_payload_hash);
});

test('send without a prior approve refuses, and never creates an approval', async () => {
  const { deps, store, id } = await prepared();
  const r = await send({ item: id }, deps);
  assert.equal(r.ok, false); assert.match(r.why, /no approval for this item/);
  const r2 = await send({ item: id, live: true, approvedBy: 'Approver', approvedAt: '2026-12-08T08:00:00Z' }, deps);
  assert.equal(r2.ok, false);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM approvals').get().n, 0);
});

test('approve refuses a stale or missing hash and a missing name/time; nothing is minted', async () => {
  const { deps, store, id } = await prepared();
  assert.match((await approveCmd(APPROVE(id, 'deadbeef'), deps)).why, /hash does not match/);
  assert.match(approveCmd({ ...APPROVE(id, 'x'), hash: undefined }, deps).why, /hash does not match/);
  const hash = store.readItem(id).record.ready_payload_hash;
  assert.match(approveCmd({ ...APPROVE(id, hash), approvedBy: '' }, deps).why, /approved-by/);
  assert.match(approveCmd({ ...APPROVE(id, hash), approvedAt: 'nope' }, deps).why, /approved-at/);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM approvals').get().n, 0);
});

test('no error output ever contains the current payload hash or an approve command', async () => {
  const { deps, store, id } = await prepared();
  const hash = store.readItem(id).record.ready_payload_hash;
  const outs = [
    await send({ item: id }, deps),
    approveCmd(APPROVE(id, 'stale'), deps),
    approveCmd({ ...APPROVE(id, hash), approvedBy: '' }, deps),
  ];
  const rec = store.readItem(id).record; rec.ready_payload.text = 'edited'; store.writeItem(id, 'post', rec);
  outs.push(approveCmd(APPROVE(id, hash), deps), await send({ item: id }, deps));
  for (const o of outs) {
    assert.equal(o.ok, false);
    const t = JSON.stringify(o);
    assert.ok(!t.includes(hash), `leaked the hash: ${t}`);
    assert.ok(!/approve --item/.test(t), `printed an approve command: ${t}`);
  }
});

test('approve refuses when the payload was edited after prepare, even with the old hash', async () => {
  const { deps, store, id } = await prepared();
  const rec = store.readItem(id).record;
  const hash = rec.ready_payload_hash;
  rec.ready_payload.captions.vallarian_li = 'EDITED after prepare';
  store.writeItem(id, 'post', rec);
  const r = approveCmd(APPROVE(id, hash), deps);
  assert.equal(r.ok, false); assert.match(r.why, /changed since prepare/);
  const s = await send({ item: id }, deps);
  assert.equal(s.ok, false); assert.match(s.why, /changed since prepare/);
});

test('approve records who approved inside the approval record; send dry run sends nothing', async () => {
  const { deps, store, id } = await prepared();
  const hash = store.readItem(id).record.ready_payload_hash;
  const a = approveCmd(APPROVE(id, hash), deps);
  assert.equal(a.ok, true, a.why);
  const row = store.readApproval(a.approval_id);
  assert.equal(row.approved_by, 'Approver'); assert.equal(row.approved_at_iso, '2026-12-08T08:00:00Z');
  assert.equal(row.payload_hash, hash);
  const calls = [];
  const r = await send({ item: id }, { ...deps, fetchImpl: async (...x) => { calls.push(x); return { ok: true, status: 200 }; } });
  assert.equal(r.ok, true, r.why);
  assert.equal(r.dry_run, true); assert.deepEqual(r.sent, []); assert.equal(calls.length, 0);
  assert.deepEqual(r.would_send.map((w) => w.network).sort(), ['owner_li', 'vallarian_li']);
  assert.equal(r.approved_by, 'Approver');
  assert.equal(store.isSpent(a.approval_id), false);
  assert.equal(store.readItem(id).record.published, undefined);
});

test('approve, dry run, then send --live works once; a second live send is refused', async () => {
  const { deps, store, id } = await prepared();
  const a = approveCmd(APPROVE(id, store.readItem(id).record.ready_payload_hash), deps);
  await send({ item: id }, deps);
  const calls = [];
  const fetchImpl = async (u, i) => { calls.push(JSON.parse(i.body)); return { ok: true, status: 200 }; };
  const r = await send({ item: id, live: true }, { ...deps, fetchImpl });
  assert.equal(r.ok, true, r.why);
  assert.equal(calls.length, 2);
  assert.equal(calls.find((c) => c.networks[0] === 'owner_li').media_url, 'https://host.invalid/vallarian-2026-12-08-linkedin.png');
  assert.equal(calls.find((c) => c.networks[0] === 'vallarian_li').media_url, 'https://host.invalid/vallarian-2026-12-08-linkedin.png');
  assert.equal(calls.find((c) => c.networks[0] === 'vallarian_li').media_type, 'photo');
  assert.equal(store.isSpent(a.approval_id), true);
  const again = await send({ item: id, live: true }, { ...deps, fetchImpl });
  assert.equal(again.ok, false); assert.equal(calls.length, 2);
});
