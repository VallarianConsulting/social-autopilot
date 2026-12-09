// Social side: media cards + approved-only posting adapters. All network is stubbed (fetch, Supabase, webhook, X).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openStore } from '../store.mjs';
import { approve } from '../publish.mjs';
import { fitHook, buildSvg, media, hostCard, SIZES } from '../media.mjs';
import { sendApproved } from '../adapters/send.mjs';
import { clientForBrand } from '../social-run.mjs';

// The acme sample client resolves its network keys from these env names.
process.env.ACME_IG_NETWORK = 'acme_ig';
process.env.ACME_FB_NETWORK = 'acme_fb';
process.env.ACME_X_NETWORK = 'x';
const ACME = clientForBrand('acme');

// Hermetic Supabase config for the hostCard tests (the code reads these from env).
process.env.SUPABASE_URL = 'https://test-project.supabase.co';
process.env.SUPABASE_PROJECT = 'test-project';
process.env.SUPABASE_BUCKET = 'test-cards';
import { buildXEntry } from '../adapters/x.mjs';

const KEY = 'test-key-not-a-secret';
const dir = mkdtempSync(join(tmpdir(), 'cl-social-'));
const store = openStore(join(dir, 'loop.db'));
const PNG_URL = 'https://example.invalid/storage/v1/object/public/test-cards/social/i1-instagram.png';

const payload = (over = {}) => ({
  item_id: 'i1',
  text: 'Base text',
  captions: { acme_ig: 'IG caption #a', acme_fb: 'FB caption long form', globex_fb: 'Globex FB', vallarian_li: 'LI company caption', owner_li: 'Owner personal LI', x: 'X caption' },
  media: [PNG_URL],
  links: ['https://example.invalid/post'],
  target_account: 'multi',
  scheduled_at: '2026-12-08T09:00:00Z',
  ...over,
});

function stubFetch() {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    return { ok: true, status: 200, text: async () => 'ok', json: async () => ({}), headers: { get: () => 'image/png' } };
  };
  impl.calls = calls;
  return impl;
}
const hook300 = ('Vallarian agents now draft, review and ship the daily AI news digest on their own ').repeat(4).slice(0, 300);

// ---- media card ----
test('a 300-character hook is fitted: every line stays inside the canvas width estimate', () => {
  for (const [platform, { width, height }] of Object.entries(SIZES)) {
    const f = fitHook(hook300, { width, height });
    assert.ok(f.lines.length >= 1);
    for (const line of f.lines) {
      assert.ok(line.length * f.fontSize * 0.6 <= width - 2 * f.margin, `${platform}: line "${line}" overflows`);
    }
    assert.ok(f.lines.length * f.fontSize * 1.2 <= height * 0.7, `${platform}: block is taller than the text area`);
  }
});

test('buildSvg keeps all hook text within the canvas and escapes markup', () => {
  const svg = buildSvg({ hook: hook300 + ' <b>&', source: 'example.com', brand: 'vallarian', platform: 'linkedin' });
  assert.match(svg, /width="1200" height="675"/);
  assert.ok(!svg.includes('<b>'));
  assert.match(svg, /Source: example\.com/);
});

test('media renders a PNG of the right size and records path, width, height, sha256', () => {
  const item = { id: 'i1', kind: 'post', record: { tuned: 'Agents now ship the news digest.\nmore body', sources: [{ url: 'https://www.example.com/a/b', title: 't' }] } };
  const out = media(store, item, { brand: 'vallarian', platform: 'instagram', outDir: dir });
  assert.equal(out.ok, true);
  const m = store.readItem('i1').record.media.instagram;
  assert.equal(m.width, 1080); assert.equal(m.height, 1350);
  assert.ok(existsSync(m.path));
  const bytes = readFileSync(m.path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), m.sha256);
  assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test('hostCard uploads to the configured bucket and returns the public URL only after a 200 GET', async () => {
  const f = stubFetch();
  const png = join(dir, 'x.png'); (await import('node:fs')).writeFileSync(png, Buffer.from([1, 2, 3]));
  const r = await hostCard({ path: png, itemId: 'i1', platform: 'instagram', fetchImpl: f, getJwt: async () => 'JWT' });
  assert.equal(r.ok, true);
  assert.equal(r.url, 'https://test-project.supabase.co/storage/v1/object/public/test-cards/social/i1-instagram.png');
  const up = f.calls.find((c) => c.method === 'POST');
  assert.equal(up.url, 'https://test-project.supabase.co/storage/v1/object/test-cards/social/i1-instagram.png');
  assert.equal(up.headers.Authorization, 'Bearer JWT');
  assert.equal(up.headers.apikey, 'JWT');
  assert.equal(f.calls.at(-1).method, 'GET');
});

test('a failed upload returns ok:false with no url, and nothing is verified or posted', async () => {
  const calls = [];
  const f = async (url, init = {}) => { calls.push(init.method ?? 'GET'); return { ok: false, status: 500, text: async () => 'boom' }; };
  const png = join(dir, 'y.png'); (await import('node:fs')).writeFileSync(png, Buffer.from([1]));
  const r = await hostCard({ path: png, itemId: 'i1', platform: 'instagram', fetchImpl: f, getJwt: async () => 'JWT' });
  assert.equal(r.ok, false); assert.equal(r.url, undefined);
  assert.deepEqual(calls, ['POST']);
});

test('an upload that never serves a 200 public URL is not returned', async () => {
  const f = async (url, init = {}) => ((init.method ?? 'GET') === 'POST' ? { ok: true, status: 200, text: async () => '' } : { ok: false, status: 404, text: async () => '' });
  const png = join(dir, 'z.png'); (await import('node:fs')).writeFileSync(png, Buffer.from([1]));
  const r = await hostCard({ path: png, itemId: 'i1', platform: 'instagram', fetchImpl: f, getJwt: async () => 'JWT' });
  assert.equal(r.ok, false);
});

// ---- approved-only sending ----
const WEBHOOK = 'https://hook.invalid/abc';
const base = (over) => ({ key: KEY, client: ACME, fetchImpl: stubFetch(), getWebhookUrl: () => WEBHOOK, ...over });

test('no approval: nothing is sent, reason returned', async () => {
  const f = stubFetch();
  const r = await sendApproved(store, base({ payload: payload(), approval: null, networks: ['acme_ig'], dryRun: false, fetchImpl: f }));
  assert.equal(r.ok, false); assert.match(r.why, /no approval record/i);
  assert.equal(f.calls.length, 0);
});

test('edited after approval: nothing is sent', async () => {
  const f = stubFetch();
  const approval = approve(store, payload(), KEY);
  const r = await sendApproved(store, base({ payload: payload({ text: 'EDITED' }), approval, networks: ['acme_ig'], dryRun: false, fetchImpl: f }));
  assert.equal(r.ok, false); assert.match(r.why, /no longer matches|edited/i);
  assert.equal(f.calls.length, 0);
});

test('dry run (the default) sends nothing and does not spend the approval', async () => {
  const f = stubFetch();
  const approval = approve(store, payload(), KEY);
  const r = await sendApproved(store, { payload: payload(), approval, key: KEY, client: ACME, networks: ['acme_ig', 'x'], fetchImpl: f, getWebhookUrl: () => WEBHOOK });
  assert.equal(r.ok, true); assert.equal(r.dry_run, true);
  assert.equal(f.calls.length, 0);
  assert.equal(store.isSpent(approval.id), false);
  assert.equal(r.would_send.length, 2);
});

test('real send: one request per network, each with its own caption; approval spent once', async () => {
  const f = stubFetch();
  const approval = approve(store, payload(), KEY);
  const nets = ['acme_ig', 'acme_fb'];
  const r = await sendApproved(store, base({ payload: payload(), approval, networks: nets, dryRun: false, fetchImpl: f }));
  assert.equal(r.ok, true);
  assert.equal(f.calls.length, 2);
  const bodies = f.calls.map((c) => JSON.parse(c.body));
  assert.ok(f.calls.every((c) => c.url === WEBHOOK && c.method === 'POST'));
  for (const [i, n] of nets.entries()) {
    assert.deepEqual(bodies[i].networks, [n]);
    assert.equal(bodies[i].caption, payload().captions[n]);
    assert.equal(bodies[i].link, 'https://example.invalid/post');
    assert.equal(bodies[i].media_url, PNG_URL, `${n} takes the hosted card`);
  }
  assert.equal(bodies[0].media_type, 'photo');
  assert.equal(store.isSpent(approval.id), true);
  const again = await sendApproved(store, base({ payload: payload(), approval, networks: nets, dryRun: false, fetchImpl: f }));
  assert.equal(again.ok, false); assert.equal(f.calls.length, 2);
});

test('an instagram post with no hosted media is refused before the approval is spent', async () => {
  const f = stubFetch();
  const p = payload({ media: [] });
  const approval = approve(store, p, KEY);
  const r = await sendApproved(store, base({ payload: p, approval, networks: ['acme_ig'], dryRun: false, fetchImpl: f }));
  assert.equal(r.ok, false); assert.match(r.why, /media/i);
  assert.equal(f.calls.length, 0);
  assert.equal(store.isSpent(approval.id), false);
});

test('an unknown network, or one with no caption, is refused and sends nothing', async () => {
  const f = stubFetch();
  const p = payload({ captions: { acme_fb: 'x' } });
  const approval = approve(store, p, KEY);
  const r1 = await sendApproved(store, base({ payload: p, approval, networks: ['acme_ig'], dryRun: false, fetchImpl: f }));
  assert.equal(r1.ok, false); assert.match(r1.why, /caption/i);
  const r2 = await sendApproved(store, base({ payload: p, approval, networks: ['myspace'], dryRun: false, fetchImpl: f }));
  assert.equal(r2.ok, false); assert.match(r2.why, /unknown network/i);
  assert.equal(f.calls.length, 0);
});

test('a missing webhook URL sends nothing', async () => {
  const f = stubFetch();
  const approval = approve(store, payload(), KEY);
  const r = await sendApproved(store, { payload: payload(), approval, key: KEY, client: ACME, networks: ['acme_fb'], dryRun: false, fetchImpl: f, getWebhookUrl: () => null });
  assert.equal(r.ok, false); assert.match(r.why, /webhook/i);
  assert.equal(f.calls.length, 0);
});

test('X: the entry carries approval fields and the card; real mode runs x_post, dry run never does', async () => {
  const approval = approve(store, payload(), KEY);
  const entry = buildXEntry(payload(), approval);
  assert.equal(entry.x_text, 'X caption'); assert.equal(entry.card_image_url, PNG_URL);
  assert.ok(entry.approved_by && entry.approved_at);
  const runs = [];
  const runner = async (args) => { runs.push(args); return { code: 0, out: 'POSTED id=1' }; };
  const dry = await sendApproved(store, { payload: payload(), approval, key: KEY, client: ACME, networks: ['x'], runXPost: runner });
  assert.equal(runs.length, 0); assert.equal(dry.dry_run, true);
  const real = await sendApproved(store, { payload: payload(), approval, key: KEY, client: ACME, networks: ['x'], dryRun: false, runXPost: runner, fetchImpl: stubFetch() });
  assert.equal(real.ok, true); assert.equal(runs.length, 1);
  assert.ok(!runs[0].includes('--dry-run'));
});

test('X text over 280 characters is refused before anything runs', async () => {
  const p = payload({ captions: { x: 'a'.repeat(281) } });
  const approval = approve(store, p, KEY);
  const runs = [];
  const r = await sendApproved(store, { payload: p, approval, key: KEY, client: ACME, networks: ['x'], dryRun: false, runXPost: async (a) => { runs.push(a); return { code: 0, out: '' }; } });
  assert.equal(r.ok, false); assert.equal(runs.length, 0);
  assert.equal(store.isSpent(approval.id), false);
});

test('media credits the picked angle\'s source and reads the per-platform tuned text', async () => {
  const { openStore } = await import('../store.mjs');
  const { media } = await import('../media.mjs');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const d = mkdtempSync(join(tmpdir(), 'cl-media-'));
  const s = openStore(join(d, 'x.db'));
  s.writeItem('m1', 'post', {
    sources: [{ url: 'https://first.example/a' }, { url: 'https://picked.example/b' }],
    angles: [{ id: 'a1', source_urls: ['https://picked.example/b'] }], angle: 'a1',
    tuned: { linkedin: { text: 'Hook line from the tuned post\nmore' } }, draft: { text: 'draft text' },
  });
  const r = media(s, { id: 'm1' }, { brand: 'vallarian', platform: 'linkedin', outDir: d });
  assert.equal(r.ok, true, r.why);
  assert.equal(r.media.source, 'picked.example');
  assert.equal(r.media.hook, 'Hook line from the tuned post');
});

test('media_by_network: each network gets its own card URL', async () => {
  const f = stubFetch();
  const p = payload({ media: undefined, media_by_network: { acme_ig: 'https://h.invalid/ig.png', acme_fb: 'https://h.invalid/fb.png' } });
  const approval = approve(store, p, KEY);
  const r = await sendApproved(store, base({ payload: p, approval, networks: ['acme_ig', 'acme_fb'], dryRun: true, fetchImpl: f }));
  assert.equal(r.ok, true, r.why);
  assert.equal(r.would_send.find((w) => w.network === 'acme_ig').body.media_url, 'https://h.invalid/ig.png');
  assert.equal(r.would_send.find((w) => w.network === 'acme_fb').body.media_url, 'https://h.invalid/fb.png');
});
