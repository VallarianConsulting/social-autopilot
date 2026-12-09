// Per-client config without code edits: the brand (voice + card palette), the network keys —
// given as ENV NAMES, never values — and the Make webhook all come from ONE client config file.
// The red proof this file is about: a second client config, for a client this repo has never
// heard of, runs the whole lane (propose -> prepare -> approve -> send) with zero code changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openStore } from '../store.mjs';
import { loadClient, clientIndex, clientFor, networkKeys, networkSpecFor, webhookUrlFor } from '../client.mjs';
import { buildSvg } from '../media.mjs';
import { find, angles, pickAngle, draft } from '../steps.mjs';
import { propose, prepare, approveCmd, send } from '../social-run.mjs';

const CLIENT_B = {
  client: 'bilbx',
  brand: {
    name: 'Bilbx Books',
    tone: 'calm, literary, precise; a careful bookseller recommending one good book',
    audience: 'readers who want one good recommendation a week',
    banned_words: ['bestseller', 'page-turner'],
    palette: { bg: '#101418', accent: '#C7A66B', accent2: '#7FA8B8', text: '#F2EFE9', muted: '#9AA0A6', font: 'Inter', mono: 'JetBrains Mono' },
  },
  networks: [
    { key_env: 'BILBX_IG_NETWORK', needs_media: true, media: true },
    { key_env: 'BILBX_X_NETWORK', x: true },
  ],
  webhook: { env: 'MAKE_BILBX_WEBHOOK' },
};

const SRC = [
  { title: 'A reader survey', url: 'https://example.invalid/a', published_at: '2026-12-05', summary: 'Readers say short reviews work.' },
  { title: 'Printing data', url: 'https://example.invalid/b', published_at: '2026-12-06', summary: 'One good book beats five mediocre ones.' },
];

function makeLlm() {
  return async ({ task, user }) => {
    if (task === 'angles') {
      return JSON.stringify({ angles: [
        { hook: 'One good book a week', why_it_matters: 'Fewer, better reads.', source_urls: ['https://example.invalid/a'] },
        { hook: 'Short reviews win', why_it_matters: 'Time is the constraint.', source_urls: ['https://example.invalid/b'] },
        { hook: 'Both at once', why_it_matters: 'Compounds.', source_urls: ['https://example.invalid/a', 'https://example.invalid/b'] },
      ] });
    }
    if (task === 'draft') {
      return JSON.stringify({ text: 'One good book a week beats a pile of half-read ones.', claims: [{ claim: 'Readers prefer fewer, better picks', source_url: 'https://example.invalid/a' }] });
    }
    const which = /Instagram caption/.test(user) ? 'instagram' : /Facebook post/.test(user) ? 'facebook' : /LinkedIn post/.test(user) ? 'linkedin' : 'x';
    const text = {
      instagram: 'One good book a week beats a pile of half-read ones, and a short honest review is how you find it without spending the evening.\n\n#books #reading #onegoodbook #smallbusiness #readmore',
      facebook: 'One good book a week beats a pile of half-read ones.',
      linkedin: 'One good book a week.\n\nA short honest review saves an evening.\n\n#books #reading',
      x: 'One good book a week beats half-read piles.',
    }[which];
    return JSON.stringify({ text });
  };
}

function tempClientsDir(config = CLIENT_B) {
  const dir = mkdtempSync(join(tmpdir(), 'cl-client-'));
  writeFileSync(join(dir, `${config.client}.json`), JSON.stringify(config, null, 2));
  return dir;
}

test('loadClient reads and validates one client config file', () => {
  const dir = tempClientsDir();
  const c = loadClient(join(dir, 'bilbx.json'));
  assert.equal(c.client, 'bilbx');
  assert.equal(c.brand.name, 'Bilbx Books');
  assert.equal(c.brand.palette.accent, '#C7A66B');
  assert.deepEqual(c.networks.map((n) => n.key_env), ['BILBX_IG_NETWORK', 'BILBX_X_NETWORK']);
  assert.equal(c.webhook.env, 'MAKE_BILBX_WEBHOOK');
});

test('a network key given as a VALUE, not an env name, is refused', () => {
  const dir = tempClientsDir({ ...CLIENT_B, networks: [{ key: 'bilbx_ig', media: true }] });
  assert.throws(() => loadClient(join(dir, 'bilbx.json')), /env NAMES/i);
});

test('a config with no webhook is refused', () => {
  const dir = tempClientsDir({ ...CLIENT_B, webhook: {} });
  assert.throws(() => loadClient(join(dir, 'bilbx.json')), /webhook/i);
});

test('clientIndex indexes configs by client; lookups are case-insensitive', () => {
  const dir = tempClientsDir();
  const idx = clientIndex({ clientsDir: dir });
  assert.ok(clientFor(idx, 'BILBX'));
  assert.equal(clientFor(idx, 'nope'), null);
});

test('network keys resolve from env NAMES; the webhook resolves from its env name', () => {
  const dir = tempClientsDir();
  const c = loadClient(join(dir, 'bilbx.json'));
  const env = { BILBX_IG_NETWORK: 'bilbx_ig', BILBX_X_NETWORK: 'x', MAKE_BILBX_WEBHOOK: 'https://hook.invalid/bilbx' };
  assert.deepEqual(networkKeys(c, env).map((n) => n.key), ['bilbx_ig', 'x']);
  assert.deepEqual(networkSpecFor(c, 'bilbx_ig', env), { needsMedia: true, media: true, x: false });
  assert.deepEqual(networkSpecFor(c, 'x', env), { needsMedia: false, media: false, x: true });
  assert.equal(networkSpecFor(c, 'nope', env), null);
  assert.equal(webhookUrlFor(c, env), 'https://hook.invalid/bilbx');
  assert.equal(webhookUrlFor({ ...c, webhook: { url: 'https://hook.invalid/direct' } }, env), 'https://hook.invalid/direct');
});

test('the sample clients carry the same networks and send specs the lane always used', () => {
  const idx = clientIndex();
  const env = { VALLARIAN_LI_NETWORK: 'vallarian_li', OWNER_LI_NETWORK: 'owner_li', ACME_IG_NETWORK: 'acme_ig', ACME_FB_NETWORK: 'acme_fb', ACME_X_NETWORK: 'x', GLOBEX_FB_NETWORK: 'globex_fb' };
  const spec = (b, key) => networkSpecFor(clientFor(idx, b), key, env);
  assert.deepEqual(spec('vallarian', 'vallarian_li'), { needsMedia: false, media: true, x: false });
  assert.deepEqual(spec('vallarian', 'owner_li'), { needsMedia: false, media: true, x: false });
  assert.deepEqual(spec('acme', 'acme_ig'), { needsMedia: true, media: true, x: false });
  assert.deepEqual(spec('acme', 'acme_fb'), { needsMedia: false, media: true, x: false });
  assert.deepEqual(spec('acme', 'x'), { needsMedia: false, media: false, x: true });
  assert.deepEqual(spec('globex', 'globex_fb'), { needsMedia: false, media: true, x: false });
});

test('the card palette comes from the config, not from code', () => {
  const dir = tempClientsDir();
  const c = loadClient(join(dir, 'bilbx.json'));
  const svg = buildSvg({ hook: 'One good book a week', source: 'example.com', palette: c.brand.palette, platform: 'x' });
  assert.match(svg, /#C7A66B/);
  // and the repo's own sample clients keep the house brand rendering unchanged
  const svg2 = buildSvg({ hook: 'x', source: 'example.com', brand: 'vallarian', platform: 'x' });
  assert.match(svg2, /#22D3EE/);
});

test('brand voice comes from the config: a banned word from it is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-voice-'));
  const store = openStore(join(dir, 'store.db'));
  const clientsDir = tempClientsDir();
  const c = loadClient(join(clientsDir, 'bilbx.json'));
  const item = { id: 'voice-1', kind: 'post', topic: 'reading', record: {} };
  const found = find(store, item, { reader: () => SRC });
  const angled = await angles(store, { ...item, record: found.record }, { llm: makeLlm() });
  const picked = pickAngle(store, { ...item, record: angled.record }, 'a1');
  const llm = async ({ task }) => (task === 'draft'
    ? JSON.stringify({ text: 'A total bestseller you will not put down.', claims: [{ claim: 'x', source_url: 'https://example.invalid/a' }] })
    : JSON.stringify({ text: 'x' }));
  const out = await draft(store, { ...item, record: picked.record }, { llm, brand: c.brand });
  assert.equal(out.ok, false);
  assert.match(out.why, /bestseller/);
  store.close?.();
});

test('a second client config runs the whole lane with zero code changes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-bilbx-'));
  const clientsDir = tempClientsDir();
  const store = openStore(join(dir, 'store.db'));
  const saved = { ...process.env };
  process.env.BILBX_IG_NETWORK = 'bilbx_ig';
  process.env.BILBX_X_NETWORK = 'x';
  process.env.MAKE_BILBX_WEBHOOK = 'https://hook.invalid/bilbx';
  const posted = [];
  const xPosts = [];
  const deps = {
    store, dir, key: 'test-key-not-a-secret', date: '2026-12-08', outDir: dir, clientsDir,
    reader: async () => SRC,
    llm: makeLlm(),
    host: async ({ itemId, platform }) => ({ ok: true, url: `https://host.invalid/${itemId}-${platform}.png` }),
    fetchImpl: async (url, opts) => { posted.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200 }; },
    runXPost: async (entry) => { xPosts.push(entry); return { code: 0, out: 'POSTED id=1' }; },
  };
  try {
    const p = await propose({ brand: 'bilbx', topic: 'one good book a week' }, deps);
    assert.equal(p.ok, true, p.why);
    assert.equal(p.proposal.brand, 'bilbx');
    const id = p.proposal.item_id;

    const pr = await prepare({ item: id, angle: 'a1' }, deps);
    assert.equal(pr.ok, true, pr.why);
    // every network key the config declares, resolved from its env NAME, and nothing else
    assert.deepEqual(Object.keys(pr.ready_payload.captions), ['bilbx_ig', 'x']);
    assert.deepEqual(pr.ready_payload.media_by_network, {
      bilbx_ig: `https://host.invalid/${id}-instagram.png`,
      x: `https://host.invalid/${id}-x.png`,
    });

    const ap = approveCmd({ item: id, hash: pr.payload_hash, approvedBy: 'the approver', approvedAt: '2026-12-08T10:00:00Z' }, deps);
    assert.equal(ap.ok, true, ap.why);

    const dry = await send({ item: id }, deps);
    assert.equal(dry.ok, true, dry.why);
    assert.equal(dry.dry_run, true);
    assert.deepEqual(dry.would_send.map((s) => s.network), ['bilbx_ig', 'x']);

    const live = await send({ item: id, live: true }, deps);
    assert.equal(live.ok, true, JSON.stringify(live));
    // the webhook URL came from the config's env name; the Make body carries the config's network key
    assert.equal(posted.length, 1, 'one Make request for the one Make network');
    assert.equal(posted[0].url, 'https://hook.invalid/bilbx');
    assert.deepEqual(posted[0].body.networks, ['bilbx_ig']);
    assert.equal(xPosts.length, 1, 'the X network went through the X route, not Make');
  } finally {
    for (const k of ['BILBX_IG_NETWORK', 'BILBX_X_NETWORK', 'MAKE_BILBX_WEBHOOK']) delete process.env[k];
    Object.assign(process.env, saved);
    store.close?.();
  }
});

test('a network key whose env name is not set fails naming that env name', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-missing-'));
  const clientsDir = tempClientsDir();
  const store = openStore(join(dir, 'store.db'));
  const saved = { ...process.env };
  process.env.BILBX_IG_NETWORK = 'bilbx_ig';   // BILBX_X_NETWORK deliberately not set
  process.env.MAKE_BILBX_WEBHOOK = 'https://hook.invalid/bilbx';
  const deps = {
    store, dir, key: 'test-key-not-a-secret', date: '2026-12-08', outDir: dir, clientsDir,
    reader: async () => SRC, llm: makeLlm(),
    host: async ({ itemId, platform }) => ({ ok: true, url: `https://host.invalid/${itemId}-${platform}.png` }),
  };
  try {
    const p = await propose({ brand: 'bilbx', topic: 'one good book a week' }, deps);
    assert.equal(p.ok, true, p.why);
    const pr = await prepare({ item: p.proposal.item_id, angle: 'a1' }, deps);
    assert.equal(pr.ok, false);
    assert.match(pr.why, /BILBX_X_NETWORK/);
  } finally {
    for (const k of ['BILBX_IG_NETWORK', 'MAKE_BILBX_WEBHOOK']) delete process.env[k];
    Object.assign(process.env, saved);
    store.close?.();
  }
});
