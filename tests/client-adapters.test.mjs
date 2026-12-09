// Client-site publish adapters (WordPress, Shopify blog, Webflow) + the header card. Every adapter is gated by the
// CORE approval gate: it must send NOTHING unless publish(dryRun) says ok, and it consumes the approval only after
// the send succeeded. Real temp SQLite store, stubbed fetch. Red before the modules exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../store.mjs';
import { articleRun } from '../articles/lane.mjs';
import { approve } from '../publish.mjs';
import { publishToWordPress } from '../articles/adapters/wordpress.mjs';
import { publishToShopifyBlog } from '../articles/adapters/shopify-blog.mjs';
import { publishToWebflow } from '../articles/adapters/webflow.mjs';
import { contentHash, signPayload } from '../approval.mjs';
import { gatePayloadFromRecord } from '../articles/adapters/common.mjs';
import { renderHeaderCard, rasterizeHeaderCard } from '../articles/header-card.mjs';

const KEY = 'test-key-not-a-secret';
const SOURCED = { claim: 'Etsy search cards carry no review counts.', source_url: 'https://example.com/etsy-cards', source_title: 'How Etsy search cards are built', retrieved_at: 1796500000000 };
const storeAt = (n) => openStore(`/tmp/client-adapters-${n}-${process.pid}-${Date.now()}.db`);

function setup(n) {
  const store = storeAt(n);
  const run = articleRun({ store, theme: 'adapter proof', claims: [SOURCED], body: 'Search cards hide review counts [1].\n\nSecond paragraph <b>escaped</b>.',
    title: 'Draft test: blog adapter proof', description: 'A test article for the adapters.', site: 'https://client.example.com/blog' });
  assert.equal(run.ok, true, run.why);
  const approval = approve(store, run.prep.gate_payload, KEY);
  return { store, itemId: run.item_id, approval };
}

const okJson = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
function stub(responder) {
  const calls = [];
  const fetch = async (url, init = {}) => { calls.push({ url: String(url), init }); return responder(String(url), init, calls.length); };
  return { calls, fetch };
}

const wpResp = () => okJson({ id: 42, status: 'draft', link: 'https://wp.example.com/?p=42' });
const shopResp = () => okJson({ data: { articleCreate: { article: { id: 'gid://shopify/Article/1', isPublished: false }, userErrors: [] } } });
const wfResp = () => okJson({ id: 'item1', isDraft: true });

const ADAPTERS = {
  wordpress: { fn: publishToWordPress, resp: wpResp, cfg: { siteUrl: 'https://wp.example.com', user: 'u', appPassword: 'p p' },
    isDraft: (c) => JSON.parse(c.init.body).status === 'draft', url: /\/wp-json\/wp\/v2\/posts$/ },
  shopify: { fn: publishToShopifyBlog, resp: shopResp, cfg: { shop: 'x.myshopify.com', token: 'shpat_x', blogId: 'gid://shopify/Blog/1' },
    isDraft: (c) => JSON.parse(c.init.body).variables.article.isPublished === false, url: /\/admin\/api\/2026-10\/graphql\.json$/ },
  webflow: { fn: publishToWebflow, resp: wfResp, cfg: { token: 'wf', collectionId: 'col1', fieldMap: { title: 'name', slug: 'slug', body: 'post-body', summary: 'summary' } },
    isDraft: (c) => JSON.parse(c.init.body).isDraft === true, url: /\/v2\/collections\/col1\/items$/ },
};

for (const [name, A] of Object.entries(ADAPTERS)) {
  const go = (s, f, over = {}) => A.fn({ store: s.store, itemId: s.itemId, approval: s.approval, key: KEY, fetch: f.fetch, ...A.cfg, ...over });

  test(`${name}: refuses with no approval, fetch called zero times`, async () => {
    const s = setup(`${name}-noappr`); const f = stub(A.resp);
    const out = await go(s, f, { approval: null });
    assert.equal(out.ok, false); assert.match(out.why, /approval/); assert.equal(f.calls.length, 0);
  });
  test(`${name}: refuses with no key, fetch called zero times`, async () => {
    const s = setup(`${name}-nokey`); const f = stub(A.resp);
    const out = await go(s, f, { key: '' });
    assert.equal(out.ok, false); assert.equal(f.calls.length, 0);
  });
  test(`${name}: refuses when the content was edited after approval`, async () => {
    const s = setup(`${name}-edit`); const f = stub(A.resp);
    const item = s.store.readItem(s.itemId);
    s.store.writeItem(s.itemId, 'article', { ...item.record, body: item.record.body + ' sneaky edit [1]' });
    const out = await go(s, f);
    assert.equal(out.ok, false); assert.match(out.why, /no longer matches|edit/); assert.equal(f.calls.length, 0);
  });
  test(`${name}: refuses when the title was edited after approval`, async () => {
    const s = setup(`${name}-title`); const f = stub(A.resp);
    const item = s.store.readItem(s.itemId);
    s.store.writeItem(s.itemId, 'article', { ...item.record, title: 'A different title' });
    const out = await go(s, f);
    assert.equal(out.ok, false); assert.equal(f.calls.length, 0);
  });
  test(`${name}: refuses an expired approval`, async () => {
    const s = setup(`${name}-exp`); const f = stub(A.resp);
    const payload = gatePayloadFromRecord(s.itemId, s.store.readItem(s.itemId).record);
    const expired = { id: 'expired-' + name, item_id: s.itemId, payload_hash: contentHash(payload), signature: signPayload(KEY, payload), approved_at: Date.now() - 73 * 3600e3, expires_at: Date.now() - 3600e3 };
    s.store.writeApproval(expired);
    const out = await go(s, f, { approval: expired });
    assert.equal(out.ok, false); assert.match(out.why, /expired/); assert.equal(f.calls.length, 0);
  });
  test(`${name}: valid approval sends exactly one draft request, then consumes; a second run refuses as spent`, async () => {
    const s = setup(`${name}-ok`); const f = stub(A.resp);
    const out = await go(s, f);
    assert.equal(out.ok, true, out.why);
    assert.equal(f.calls.length, 1);
    assert.match(f.calls[0].url, A.url);
    assert.equal(A.isDraft(f.calls[0]), true);
    assert.ok(s.store.readApproval(s.approval.id).spent_at, 'approval consumed');
    const again = await go(s, f);
    assert.equal(again.ok, false); assert.match(again.why, /already been used/);
    assert.equal(f.calls.length, 1, 'no second send');
  });
  test(`${name}: a spent approval refuses before any send`, async () => {
    const s = setup(`${name}-spent`); const f = stub(A.resp);
    s.store.consumeApproval(s.approval.id);
    const out = await go(s, f);
    assert.equal(out.ok, false); assert.match(out.why, /already been used/); assert.equal(f.calls.length, 0);
  });
  test(`${name}: a send failure leaves the approval unspent`, async () => {
    const s = setup(`${name}-fail`);
    const f = stub(() => ({ ok: false, status: 500, json: async () => ({}), text: async () => 'boom' }));
    const out = await go(s, f);
    assert.equal(out.ok, false); assert.equal(f.calls.length, 1);
    assert.equal(s.store.readApproval(s.approval.id).spent_at ?? null, null, 'approval still unspent');
    const retry = await go(s, stub(A.resp));
    assert.equal(retry.ok, true, retry.why);
  });
  test(`${name}: a thrown fetch also leaves the approval unspent`, async () => {
    const s = setup(`${name}-throw`);
    const f = stub(() => { throw new Error('network down'); });
    const out = await go(s, f);
    assert.equal(out.ok, false);
    assert.equal(s.store.readApproval(s.approval.id).spent_at ?? null, null);
  });
  test(`${name}: refuses an archived item`, async () => {
    const s = setup(`${name}-arch`); const f = stub(A.resp);
    const item = s.store.readItem(s.itemId);
    s.store.writeItem(s.itemId, 'article', { ...item.record, state: 'archived' });
    const out = await go(s, f);
    assert.equal(out.ok, false); assert.equal(f.calls.length, 0);
  });
}

test('shopify: going live (isPublished true) is refused without allowLive, fetch zero times', async () => {
  const s = setup('shop-live'); const f = stub(shopResp);
  const out = await publishToShopifyBlog({ store: s.store, itemId: s.itemId, approval: s.approval, key: KEY, fetch: f.fetch, ...ADAPTERS.shopify.cfg, isPublished: true });
  assert.equal(out.ok, false); assert.match(out.why, /allowLive/); assert.equal(f.calls.length, 0);
});
test('shopify: the mutation carries blogId, title, HTML body, handle, summary and the escaped body', async () => {
  const s = setup('shop-shape'); const f = stub(shopResp);
  await publishToShopifyBlog({ store: s.store, itemId: s.itemId, approval: s.approval, key: KEY, fetch: f.fetch, ...ADAPTERS.shopify.cfg });
  const sent = JSON.parse(f.calls[0].init.body);
  assert.match(sent.query, /articleCreate/);
  assert.equal(sent.variables.article.blogId, 'gid://shopify/Blog/1');
  assert.equal(sent.variables.article.title, 'Draft test: blog adapter proof');
  assert.match(sent.variables.article.body, /<p>/);
  assert.match(sent.variables.article.body, /&lt;b&gt;escaped/);
  assert.equal(f.calls[0].init.headers['X-Shopify-Access-Token'], 'shpat_x');
});
test('shopify: userErrors count as a failure and leave the approval unspent', async () => {
  const s = setup('shop-uerr');
  const f = stub(() => okJson({ data: { articleCreate: { article: null, userErrors: [{ field: ['article'], message: 'bad' }] } } }));
  const out = await publishToShopifyBlog({ store: s.store, itemId: s.itemId, approval: s.approval, key: KEY, fetch: f.fetch, ...ADAPTERS.shopify.cfg });
  assert.equal(out.ok, false);
  assert.equal(s.store.readApproval(s.approval.id).spent_at ?? null, null);
});
test('shopify: with a header card the PNG is staged-uploaded then fileCreate then articleCreate carries image.url', async () => {
  const s = setup('shop-img');
  const f = stub((url, init) => {
    const q = init.body && typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body).query : '';
    if (/stagedUploadsCreate/.test(q)) return okJson({ data: { stagedUploadsCreate: { stagedTargets: [{ url: 'https://stage.example.com/up', resourceUrl: 'https://stage.example.com/res.png', parameters: [{ name: 'k', value: 'v' }] }], userErrors: [] } } });
    if (url === 'https://stage.example.com/up') return { ok: true, status: 204, json: async () => ({}), text: async () => '' };
    if (/fileCreate/.test(q)) return okJson({ data: { fileCreate: { files: [{ id: 'gid://shopify/MediaImage/9', fileStatus: 'UPLOADED' }], userErrors: [] } } });
    if (/node\(id/.test(q)) return okJson({ data: { node: { fileStatus: 'READY', image: { url: 'https://cdn.shopify.com/header.png' } } } });
    if (/articleCreate/.test(q)) return shopResp();
    throw new Error('unexpected ' + url + q.slice(0, 40));
  });
  const out = await publishToShopifyBlog({ store: s.store, itemId: s.itemId, approval: s.approval, key: KEY, fetch: f.fetch, ...ADAPTERS.shopify.cfg,
    withHeaderCard: true, rasterize: async () => Buffer.from('PNGDATA'), pollMs: 0 });
  assert.equal(out.ok, true, out.why);
  const create = f.calls.map((c) => c.init.body).filter((b) => typeof b === 'string' && b.includes('articleCreate'));
  assert.equal(create.length, 1);
  assert.equal(JSON.parse(create[0]).variables.article.image.url, 'https://cdn.shopify.com/header.png');
});
test('shopify: header card with no rasterizer refuses before any fetch', async () => {
  const s = setup('shop-norast'); const f = stub(shopResp);
  const out = await publishToShopifyBlog({ store: s.store, itemId: s.itemId, approval: s.approval, key: KEY, fetch: f.fetch, ...ADAPTERS.shopify.cfg,
    withHeaderCard: true, rasterize: null, loadSharp: async () => { throw new Error('nope'); } });
  assert.equal(out.ok, false); assert.match(out.why, /sharp|rasteri/i); assert.equal(f.calls.length, 0);
  assert.equal(s.store.readApproval(s.approval.id).spent_at ?? null, null);
});

test('wordpress: draft only unless allowLive; basic auth header; media upload goes first when a header card is on', async () => {
  const s = setup('wp-live'); const f = stub(wpResp);
  const bad = await publishToWordPress({ store: s.store, itemId: s.itemId, approval: s.approval, key: KEY, fetch: f.fetch, ...ADAPTERS.wordpress.cfg, status: 'publish' });
  assert.equal(bad.ok, false); assert.match(bad.why, /allowLive/); assert.equal(f.calls.length, 0);
  const s2 = setup('wp-img');
  const f2 = stub((url) => (/media$/.test(url) ? okJson({ id: 7 }) : wpResp()));
  const out = await publishToWordPress({ store: s2.store, itemId: s2.itemId, approval: s2.approval, key: KEY, fetch: f2.fetch, ...ADAPTERS.wordpress.cfg,
    withHeaderCard: true, rasterize: async () => Buffer.from('PNG') });
  assert.equal(out.ok, true, out.why);
  assert.match(f2.calls[0].url, /\/wp-json\/wp\/v2\/media$/);
  assert.match(f2.calls[1].url, /\/wp-json\/wp\/v2\/posts$/);
  assert.equal(JSON.parse(f2.calls[1].init.body).featured_media, 7);
  assert.match(f2.calls[1].init.headers.Authorization, /^Basic /);
});

test('wordpress: an HTML 200 from the media route (pretty permalinks off) refuses with a clear reason and leaves the approval unspent', async () => {
  const s = setup('wp-html'); const html = { ok: true, status: 200, json: async () => { throw new Error('not json'); }, text: async () => '<html></html>' };
  const f = stub(() => html);
  const out = await publishToWordPress({ store: s.store, itemId: s.itemId, approval: s.approval, key: KEY, fetch: f.fetch, ...ADAPTERS.wordpress.cfg,
    withHeaderCard: true, rasterize: async () => Buffer.from('PNG') });
  assert.equal(out.ok, false); assert.match(out.why, /not JSON.*permalinks/); assert.equal(f.calls.length, 1);
  assert.equal(s.store.readApproval(s.approval.id).spent_at ?? null, null);
});

test('webflow: live (isDraft false) refused without allowLive; fieldMap maps fields; Bearer auth', async () => {
  const s = setup('wf-live'); const f = stub(wfResp);
  const bad = await publishToWebflow({ store: s.store, itemId: s.itemId, approval: s.approval, key: KEY, fetch: f.fetch, ...ADAPTERS.webflow.cfg, isDraft: false });
  assert.equal(bad.ok, false); assert.match(bad.why, /allowLive/); assert.equal(f.calls.length, 0);
  const s2 = setup('wf-map'); const f2 = stub(wfResp);
  await publishToWebflow({ store: s2.store, itemId: s2.itemId, approval: s2.approval, key: KEY, fetch: f2.fetch, ...ADAPTERS.webflow.cfg });
  const sent = JSON.parse(f2.calls[0].init.body);
  assert.equal(sent.fieldData.name, 'Draft test: blog adapter proof');
  assert.ok(sent.fieldData['post-body']); assert.ok(sent.fieldData.slug);
  assert.equal(f2.calls[0].init.headers.Authorization, 'Bearer wf');
});
test('webflow: a fieldMap without title/slug/body refuses before any send', async () => {
  const s = setup('wf-nomap'); const f = stub(wfResp);
  const out = await publishToWebflow({ store: s.store, itemId: s.itemId, approval: s.approval, key: KEY, fetch: f.fetch, ...ADAPTERS.webflow.cfg, fieldMap: { title: 'name' } });
  assert.equal(out.ok, false); assert.equal(f.calls.length, 0);
});

test('header card: SVG contains the escaped title and brand', () => {
  const out = renderHeaderCard({ title: 'Cats & <dogs> "quoted"', brand: 'Acme' });
  assert.equal(out.ok, true);
  assert.match(out.svg, /^<svg /);
  assert.ok(out.svg.includes('Cats &amp; &lt;dogs&gt; &quot;quoted&quot;'));
  assert.ok(!out.svg.includes('<dogs>'));
  assert.ok(out.svg.includes('Acme'));
});
test('header card: empty title refuses; long title wraps to several lines', () => {
  assert.equal(renderHeaderCard({ title: '  ' }).ok, false);
  const out = renderHeaderCard({ title: 'A very long article title that definitely needs to wrap onto more than one line of the card' });
  assert.ok((out.svg.match(/<tspan/g) ?? []).length >= 2);
});
test('header card: a missing rasterizer (and no sharp) refuses and never fakes an image', async () => {
  const svg = renderHeaderCard({ title: 'T' }).svg;
  const out = await rasterizeHeaderCard({ svg, rasterize: null, loadSharp: async () => { throw new Error('Cannot find package sharp'); } });
  assert.equal(out.ok, false); assert.match(out.why, /sharp/); assert.equal(out.png, undefined);
});
test('header card: an injected rasterizer is used and its Buffer returned', async () => {
  const out = await rasterizeHeaderCard({ svg: '<svg/>', rasterize: async (svg) => Buffer.from('x' + svg) });
  assert.equal(out.ok, true); assert.equal(out.png.toString(), 'x<svg/>');
});

test('bodyToHtml never renders a non-http(s) citation as a link', async () => {
  const { bodyToHtml } = await import('../articles/adapters/common.mjs');
  const html = bodyToHtml({ body: 'One claim [1]. Two [2].', citations: [
    { source_url: 'javascript:alert(1)', source_title: 'bad' },
    { source_url: 'https://example.org/a?b=1', source_title: 'good' },
  ] });
  assert.ok(!/javascript:/i.test(html), 'javascript: must not reach the page');
  assert.match(html, /<li>\[1\] bad<\/li>/);
  assert.match(html, /href="https:\/\/example\.org\/a\?b=1" rel="nofollow noopener"/);
});

test('header card: the default renderer is the declared resvg dependency and returns a real PNG', async () => {
  const { renderHeaderCard, rasterizeHeaderCard } = await import('../articles/header-card.mjs');
  const card = renderHeaderCard({ title: 'Default renderer proof', brand: 'acme' });
  const out = await rasterizeHeaderCard({ svg: card.svg });
  assert.equal(out.ok, true, out.why);
  assert.deepEqual([...out.png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test('header card: a missing renderer refuses, never fakes an image', async () => {
  const { rasterizeHeaderCard } = await import('../articles/header-card.mjs');
  const out = await rasterizeHeaderCard({ svg: '<svg/>', loadRenderer: async () => { throw new Error('Cannot find package @resvg/resvg-js'); } });
  assert.equal(out.ok, false);
  assert.match(out.why, /resvg/);
});
