// Content Loop social text steps: news reader, angles + pickAngle, draft, tune. Stub fetch and stub LLM only: no
// network, no model. Each refusal path is proven by watching the step refuse and quoting why.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openStore } from '../store.mjs';
import { find, angles, pickAngle, draft, tune } from '../steps.mjs';
import { newsReader } from '../reader.mjs';
import { localLlm, LLM_DEFAULTS } from '../llm.mjs';
import { BRANDS } from '../brands.mjs';

const dir = mkdtempSync(join(tmpdir(), 'cl-social-'));
const store = openStore(join(dir, 'loop.db'));
test.after(() => { store.close?.(); rmSync(dir, { recursive: true, force: true }); });

const U1 = 'https://example.invalid/news-1';
const U2 = 'https://example.invalid/news-2';
const U3 = 'https://example.invalid/news-3';
const SOURCES = [
  { title: 'Tool A ships invoicing', url: U1, published_at: '2026-12-03', summary: 'Tool A now drafts invoices.' },
  { title: 'Survey on owners', url: U2, published_at: null, summary: 'Half of owners tried a tool.' },
  { title: 'Pricing change', url: U3, published_at: '2026-12-04', summary: 'Tool B cut its price.' },
];

const grokReply = (items) => ({ ok: true, status: 200, json: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: typeof items === 'string' ? items : JSON.stringify(items) }] }], usage: { cost_in_usd_ticks: 800000000 } }) });
const fetchReturning = (reply) => { const calls = []; const f = async (url, init) => { calls.push({ url, init }); return reply; }; f.calls = calls; return f; };

// ---------- reader ----------
test('newsReader: strict JSON in, items out; no-URL items rejected, dates never invented', async () => {
  const f = fetchReturning(grokReply([
    { title: 'Good', url: 'https://example.invalid/a', published_at: '2026-12-05', summary: 'S' },
    { title: 'No url', url: '', published_at: '2026-12-05', summary: 'S' },
    { title: 'Missing url', published_at: '2026-12-05' },
    { title: 'Not http', url: 'ftp://x/y', published_at: '2026-12-05' },
    { title: 'Vague date', url: 'https://example.invalid/b', published_at: 'last week', summary: null },
    { title: 'Dup', url: 'https://example.invalid/a', published_at: '2026-12-05' },
  ]));
  const out = await newsReader({ topic: 'AI tools for small business', since: '2026-12-01', fetchImpl: f, apiKey: 'test-key' });
  assert.deepEqual(out.map((o) => o.url), ['https://example.invalid/a', 'https://example.invalid/b']);
  assert.equal(out[1].published_at, null, 'a vague date becomes null, never a guess');
  const sent = JSON.parse(f.calls[0].init.body);
  assert.equal(f.calls[0].url, 'https://api.x.ai/v1/responses');
  assert.equal(sent.model, 'grok-4');
  assert.deepEqual(sent.tools, [{ type: 'x_search' }, { type: 'web_search' }]);
  assert.match(sent.input, /AI tools for small business/);
  assert.equal(f.calls[0].init.headers.authorization, 'Bearer test-key');
});

test('newsReader: drops items dated before `since`; refuses non-JSON and HTTP errors', async () => {
  const old = await newsReader({ topic: 't', since: '2026-12-01', apiKey: 'k', fetchImpl: fetchReturning(grokReply([{ title: 'Old', url: 'https://example.invalid/o', published_at: '2026-11-01' }])) });
  assert.deepEqual(old, []);
  await assert.rejects(newsReader({ topic: 't', apiKey: 'k', fetchImpl: fetchReturning(grokReply('Here are some links: https://x')) }), /strict JSON/);
  await assert.rejects(newsReader({ topic: 't', apiKey: 'k', fetchImpl: fetchReturning({ ok: false, status: 500, json: async () => ({}) }) }), /HTTP 500/);
  await assert.rejects(newsReader({ topic: '', apiKey: 'k', fetchImpl: fetchReturning(grokReply([])) }), /topic/);
});

test('find accepts an async reader and stores date + summary, idempotently', async () => {
  const item = { id: 'f1', kind: 'post', topic: 'AI tools for small business', record: {} };
  const reader = async () => newsReader({ topic: item.topic, apiKey: 'k', fetchImpl: fetchReturning(grokReply([{ title: 'A', url: U1, published_at: '2026-12-03', summary: 'sum' }])) });
  const first = await find(store, item, { reader });
  assert.equal(first.record.sources.length, 1);
  assert.equal(first.record.sources[0].published_at, '2026-12-03');
  assert.equal(first.record.sources[0].summary, 'sum');
  const again = await find(store, item, { reader });
  assert.equal(again.record.sources.length, 1);
});

// ---------- helpers ----------
const goodAngles = () => JSON.stringify({ angles: [
  { hook: 'Invoices that write themselves', why_it_matters: 'Saves owners an evening a week.', source_urls: [U1] },
  { hook: 'Half of owners already tried one', why_it_matters: 'You are not behind.', source_urls: [U2] },
  { hook: 'Prices are falling', why_it_matters: 'The cost excuse is gone.', source_urls: [U3, U1] },
] });
const seed = (id, extra = {}) => { const item = { id, kind: 'post', topic: 'AI tools for small business', record: { sources: SOURCES, ...extra } }; store.writeItem(id, 'post', item.record); return item; };
const stubLlm = (replies) => { const calls = []; const q = [...replies]; const f = async (req) => { calls.push(req); const r = q.length > 1 ? q.shift() : q[0]; if (r instanceof Error) throw r; return typeof r === 'function' ? r(req) : r; }; f.calls = calls; return f; };

// ---------- angles ----------
test('angles: exactly 3 distinct angles, each citing the item sources, stored on the record', async () => {
  const item = seed('a1');
  const llm = stubLlm([goodAngles()]);
  const out = await angles(store, item, { llm });
  assert.equal(out.ok, true);
  assert.equal(out.record.angles.length, 3);
  assert.deepEqual(out.record.angles.map((a) => a.id), ['a1', 'a2', 'a3']);
  for (const a of out.record.angles) { assert.ok(a.hook && a.why_it_matters); assert.ok(a.source_urls.length >= 1); }
  assert.deepEqual(store.readItem('a1').record.angles, out.record.angles, 'written through the store');
});

test('angles: idempotent, the second call does not call the model again', async () => {
  const item = seed('a-idem');
  const llm = stubLlm([goodAngles()]);
  await angles(store, item, { llm });
  const again = await angles(store, item, { llm });
  assert.equal(again.ok, true);
  assert.equal(llm.calls.length, 1);
});

test('angles refuses: no sources; wrong count; uncited angle; foreign URL; duplicate hooks; non-JSON', async () => {
  const none = await angles(store, { id: 'a-none', kind: 'post', record: {} }, { llm: stubLlm([goodAngles()]) });
  assert.equal(none.ok, false); assert.match(none.why, /no sources/i);

  const mk = (list) => JSON.stringify({ angles: list });
  const a = (hook, urls) => ({ hook, why_it_matters: 'w', source_urls: urls });
  const cases = [
    ['count', mk([a('one', [U1]), a('two', [U2])]), /exactly 3/i],
    ['uncited', mk([a('one', [U1]), a('two', []), a('three', [U3])]), /cite/i],
    ['foreign', mk([a('one', [U1]), a('two', ['https://elsewhere.invalid/x']), a('three', [U3])]), /not one of the item/i],
    ['dupes', mk([a('Same hook', [U1]), a('same  hook', [U2]), a('three', [U3])]), /distinct/i],
    ['nonjson', 'Sure! Here are three angles: ...', /strict JSON/i],
  ];
  for (const [label, reply, re] of cases) {
    const out = await angles(store, seed(`a-bad-${label}`), { llm: stubLlm([reply]) });
    assert.equal(out.ok, false, label);
    assert.match(out.why, re, label);
    assert.equal(store.readItem(`a-bad-${label}`).record.angles, undefined, `${label}: nothing stored on refusal`);
  }
});

test('angles retries once on a bad reply, then succeeds', async () => {
  const llm = stubLlm(['not json', goodAngles()]);
  const out = await angles(store, seed('a-retry'), { llm });
  assert.equal(out.ok, true);
  assert.equal(llm.calls.length, 2);
});

// ---------- pickAngle ----------
test('pickAngle records the angle, refuses an unknown id, refuses when there are no angles', async () => {
  const item = seed('p1');
  assert.match(pickAngle(store, item, 'a1').why, /no angles/i);
  await angles(store, item, { llm: stubLlm([goodAngles()]) });
  const bad = pickAngle(store, item, 'a9');
  assert.equal(bad.ok, false); assert.match(bad.why, /unknown angle/i);
  assert.equal(store.readItem('p1').record.angle, undefined);
  const ok = pickAngle(store, item, 'a2');
  assert.equal(ok.ok, true);
  assert.equal(store.readItem('p1').record.angle, 'a2');
  assert.equal(pickAngle(store, item, 'a2').ok, true, 'idempotent');
});

// ---------- draft ----------
const draftReply = (over = {}) => JSON.stringify({ text: 'Tool A now drafts your invoices for you. That is one less evening spent at the kitchen table. Worth a look this week.', claims: [{ claim: 'Tool A now drafts invoices.', source_url: U1 }], ...over });
const picked = async (id, pick = 'a1') => { const item = seed(id); await angles(store, item, { llm: stubLlm([goodAngles()]) }); pickAngle(store, item, pick); return item; };

test('draft refuses without a picked angle (and does not call the model)', async () => {
  const item = seed('d-noangle');
  await angles(store, item, { llm: stubLlm([goodAngles()]) });
  const llm = stubLlm([draftReply()]);
  const out = await draft(store, item, { llm, brand: BRANDS.vallarian });
  assert.equal(out.ok, false); assert.match(out.why, /no angle/i);
  assert.equal(llm.calls.length, 0);
});

test('draft refuses without a brand', async () => {
  const item = await picked('d-nobrand');
  const out = await draft(store, item, { llm: stubLlm([draftReply()]) });
  assert.equal(out.ok, false); assert.match(out.why, /brand/i);
});

test('draft happy path: text from the picked angle, brand voice in the prompt, claims cited to the angle sources', async () => {
  const item = await picked('d1');
  const llm = stubLlm([draftReply()]);
  const out = await draft(store, item, { llm, brand: BRANDS.vallarian });
  assert.equal(out.ok, true);
  assert.match(out.record.draft, /drafts your invoices/);
  assert.deepEqual(out.record.draft_claims, [{ claim: 'Tool A now drafts invoices.', source_url: U1 }]);
  assert.equal(out.record.draft_angle_id, 'a1');
  const prompt = `${llm.calls[0].system}\n${llm.calls[0].user}`;
  assert.match(prompt, /plain-spoken/);
  assert.match(prompt, /small business owners/);
  assert.match(prompt, /revolutionary/, 'banned words are given to the writer');
  assert.match(prompt, /Invoices that write themselves/);
  assert.match(prompt, /Tool A now drafts invoices/, 'the cited source summary is the only fact base');
  assert.doesNotMatch(prompt, /Half of owners/, 'uncited sources are not offered to the writer');
});

test('draft is idempotent, and redrafts when a different angle is picked (clearing stale tuned text)', async () => {
  const item = await picked('d-idem');
  const llm = stubLlm([draftReply()]);
  await draft(store, item, { llm, brand: BRANDS.vallarian });
  await draft(store, item, { llm, brand: BRANDS.vallarian });
  assert.equal(llm.calls.length, 1);
  const rec = store.readItem('d-idem').record; rec.tuned = { x: { text: 'old' } }; store.writeItem('d-idem', 'post', rec);
  pickAngle(store, item, 'a2');
  const second = await draft(store, item, { llm: stubLlm([draftReply({ text: 'Half of owners have tried one already. You are not behind. Start small.', claims: [{ claim: 'Half of owners tried a tool.', source_url: U2 }] })]), brand: BRANDS.vallarian });
  assert.equal(second.ok, true);
  assert.equal(second.record.draft_angle_id, 'a2');
  assert.equal(second.record.tuned, undefined);
});

test('draft refuses: a claim with no source, a claim from an uncited source, no claims, banned word, AI/agent talk, non-JSON', async () => {
  const cases = [
    ['nosrc', draftReply({ claims: [{ claim: 'x', source_url: '' }] }), /source/i],
    ['foreign', draftReply({ claims: [{ claim: 'x', source_url: U3 }] }), /not cited by the picked angle/i],
    ['noclaims', draftReply({ claims: [] }), /no claims/i],
    ['banned', draftReply({ text: 'A revolutionary way to bill your clients this week.' }), /banned word/i],
    ['agents', draftReply({ text: 'Our agents wrote this invoice tool review for you.' }), /agent|AI tooling/i],
    ['empty', draftReply({ text: '   ' }), /text/i],
    ['nonjson', 'Here is your post: Tool A is great', /strict JSON/i],
  ];
  for (const [label, reply, re] of cases) {
    const item = await picked(`d-bad-${label}`);
    const out = await draft(store, item, { llm: stubLlm([reply]), brand: BRANDS.vallarian });
    assert.equal(out.ok, false, label);
    assert.match(out.why, re, label);
    assert.equal(store.readItem(`d-bad-${label}`).record.draft, undefined, `${label}: nothing stored on refusal`);
  }
});

test('example brand configs exist for acme, vallarian, globex', () => {
  for (const k of ['acme', 'vallarian', 'globex']) {
    const b = BRANDS[k];
    assert.ok(b.name && b.tone && b.audience && Array.isArray(b.banned_words), k);
  }
});

// ---------- tune ----------
const drafted = async (id) => { const item = await picked(id); await draft(store, item, { llm: stubLlm([draftReply()]), brand: BRANDS.vallarian }); return item; };
const tuneReply = (text) => JSON.stringify({ text });
const X_OK = 'Invoices that write themselves are here. Tool A drafts them in seconds. #SmallBusiness';
const LI_OK = 'Invoices that write themselves are here.\n\nTool A now drafts invoices, which can give owners an evening back each week.\n\nWhat is the one task you would hand off first?\n\n#SmallBusiness #Invoicing #Tools';
const IG_OK = `Invoices that write themselves are finally here, and owners are noticing the difference.\n\nTool A now drafts invoices in seconds, so the evenings are yours again.\n\n#smallbusiness #invoicing #owners #tools #time #work`;
const FB_OK = `Tool A now drafts invoices for you, an evening saved each week. Details: ${U1}`;

test('tune happy path for x, linkedin, instagram, facebook; stored under record.tuned[platform]', async () => {
  const item = await drafted('t1');
  const replies = { x: X_OK, linkedin: LI_OK, instagram: IG_OK, facebook: FB_OK };
  for (const [platform, text] of Object.entries(replies)) {
    const out = await tune(store, item, { platform, llm: stubLlm([tuneReply(text)]) });
    assert.equal(out.ok, true, `${platform}: ${out.why}`);
    assert.equal(out.record.tuned[platform].text, text);
  }
  const rec = store.readItem('t1').record;
  assert.deepEqual(Object.keys(rec.tuned).sort(), ['facebook', 'instagram', 'linkedin', 'x']);
});

test('tune passes the platform rules and the draft to the model', async () => {
  const item = await drafted('t-prompt');
  const llm = stubLlm([tuneReply(X_OK)]);
  await tune(store, item, { platform: 'x', llm });
  const prompt = `${llm.calls[0].system}\n${llm.calls[0].user}`;
  assert.match(prompt, /280/);
  assert.match(prompt, /drafts your invoices/);
});

test('tune is idempotent per platform and re-tunes when the draft changes', async () => {
  const item = await drafted('t-idem');
  const llm = stubLlm([tuneReply(X_OK)]);
  await tune(store, item, { platform: 'x', llm });
  await tune(store, item, { platform: 'x', llm });
  assert.equal(llm.calls.length, 1);
  const rec = store.readItem('t-idem').record; rec.draft = `${rec.draft} Edited by a human.`; store.writeItem('t-idem', 'post', rec);
  await tune(store, item, { platform: 'x', llm });
  assert.equal(llm.calls.length, 2);
});

test('tune refuses with a reason after a rule violation twice (retries exactly once)', async () => {
  const cases = [
    ['x', 'x'.repeat(300), /280/],
    ['x', `${X_OK} #a #b #c`, /hashtags/],
    ['linkedin', 'One paragraph only that is not a question.\n\n#a #b #c', /question|paragraph/],
    ['linkedin', LI_OK.replace('What is the one task you would hand off first?', 'Hand off your first task today.'), /must end with a question/],
    ['linkedin', LI_OK.replace('#SmallBusiness #Invoicing #Tools', '#SmallBusiness'), /exactly 3 hashtags/],
    ['instagram', `Short.\n\n#a #b`, /hook|hashtags/],
    ['facebook', 'Tool A drafts invoices, no link here.', /link/],
  ];
  for (const [platform, text, re] of cases) {
    const item = await drafted(`t-bad-${platform}-${text.length}`);
    const llm = stubLlm([tuneReply(text)]);
    const out = await tune(store, item, { platform, llm });
    assert.equal(out.ok, false, `${platform}`);
    assert.match(out.why, re, platform);
    assert.equal(llm.calls.length, 2, 'one retry, then refuse');
    assert.equal(store.readItem(item.id).record.tuned?.[platform], undefined, 'nothing stored on refusal');
  }
});

test('tune recovers when the retry passes; retry prompt names the violation', async () => {
  const item = await drafted('t-recover');
  const llm = stubLlm([tuneReply('y'.repeat(400)), tuneReply(X_OK)]);
  const out = await tune(store, item, { platform: 'x', llm });
  assert.equal(out.ok, true);
  assert.match(llm.calls[1].user, /280/);
});

test('tune refuses: no draft, unknown platform, a link the draft never cited, non-JSON', async () => {
  const nodraft = await tune(store, seed('t-nodraft'), { platform: 'x', llm: stubLlm([tuneReply(X_OK)]) });
  assert.equal(nodraft.ok, false); assert.match(nodraft.why, /no draft/i);
  const item = await drafted('t-misc');
  const unk = await tune(store, item, { platform: 'myspace', llm: stubLlm([tuneReply(X_OK)]) });
  assert.equal(unk.ok, false); assert.match(unk.why, /unknown platform/i);
  const foreign = await tune(store, item, { platform: 'x', llm: stubLlm([tuneReply('Read this: https://evil.invalid/x #a')]) });
  assert.equal(foreign.ok, false); assert.match(foreign.why, /link/i);
  const nj = await tune(store, item, { platform: 'x', llm: stubLlm(['just text, no json']) });
  assert.equal(nj.ok, false); assert.match(nj.why, /strict JSON/i);
});

// ---------- llm client ----------
test('localLlm: defaults point at the local router and model qwen; fetch is injected; config overrides', async () => {
  assert.equal(LLM_DEFAULTS.baseUrl, 'http://127.0.0.1:4100/v1');
  assert.equal(LLM_DEFAULTS.model, 'qwen');
  const f = fetchReturning({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'hi' } }] }) });
  assert.equal(await localLlm({ fetchImpl: f, env: {} })({ system: 's', user: 'u' }), 'hi');
  assert.equal(f.calls[0].url, 'http://127.0.0.1:4100/v1/chat/completions');
  assert.equal(JSON.parse(f.calls[0].init.body).model, 'qwen');
  await localLlm({ fetchImpl: f, baseUrl: 'http://h:1/v1/', model: 'm2' })({ system: 's', user: 'u' });
  assert.equal(f.calls[1].url, 'http://h:1/v1/chat/completions');
  await assert.rejects(localLlm({ fetchImpl: fetchReturning({ ok: false, status: 502 }) })({ system: 's', user: 'u' }), /HTTP 502/);
});

// ---------- link allowlist (security review): draft and tune refuse any link the item did not cite ----------
const BAD_LINKS = [
  ['bare domain', 'Read more at evil.example/x today.'],
  ['bare domain no path', 'Visit evil.com for the details.'],
  ['www link', 'Details at www.evil.example/page for you.'],
  ['trailing punctuation', 'Details: https://evil.example/page.'],
  ['trailing paren and comma', 'See (https://evil.example/page), it helps.'],
  ['other scheme', 'Open ftp://evil.example/file now.'],
  ['mailto', 'Write to mailto:a@evil.example now.'],
  ['email', 'Ask me at someone@evil.example for details.'],
  ['uppercase scheme', 'See HTTPS://EVIL.EXAMPLE/x now.'],
];

test('draft refuses any link that is not one of the angle\'s cited sources', async () => {
  for (const [label, extra] of BAD_LINKS) {
    const item = await picked(`dl-${label}`);
    const out = await draft(store, item, { llm: stubLlm([draftReply({ text: `Tool A now drafts your invoices. ${extra}` })]), brand: BRANDS.vallarian });
    assert.equal(out.ok, false, label);
    assert.match(out.why, /link/i, label);
    assert.equal(store.readItem(`dl-${label}`).record.draft, undefined, label);
  }
  // an uncited-but-real item source is also not allowed in the text of angle a1
  const item = await picked('dl-other-source');
  const out = await draft(store, item, { llm: stubLlm([draftReply({ text: `Tool A drafts invoices. ${U2}` })]), brand: BRANDS.vallarian });
  assert.equal(out.ok, false);
});

test('draft passes with an allowed source URL (also followed by a full stop)', async () => {
  for (const [id, text] of [['dl-ok', `Tool A drafts invoices. Details: ${U1}`], ['dl-ok-dot', `Tool A drafts invoices. Details: ${U1}.`]]) {
    const out = await draft(store, await picked(id), { llm: stubLlm([draftReply({ text })]), brand: BRANDS.vallarian });
    assert.equal(out.ok, true, out.why);
  }
});

test('tune refuses any link that is not on the allowlist, however the platform would linkify it', async () => {
  for (const [label, extra] of BAD_LINKS) {
    const item = await drafted(`tl-${label}`);
    const out = await tune(store, item, { platform: 'x', llm: stubLlm([tuneReply(`Invoices that write themselves. ${extra} #SmallBusiness`)]) });
    assert.equal(out.ok, false, label);
    assert.match(out.why, /link/i, label);
  }
});

test('tune passes with an allowed source URL, with and without trailing punctuation', async () => {
  const item = await drafted('tl-ok');
  assert.equal((await tune(store, item, { platform: 'x', llm: stubLlm([tuneReply(`Invoices that write themselves. ${U1}`)]) })).ok, true);
  const item2 = await drafted('tl-ok2');
  assert.equal((await tune(store, item2, { platform: 'x', llm: stubLlm([tuneReply(`Invoices that write themselves (${U1}).`)]) })).ok, true);
});

test('AI-topic brand may name third-party AI tools; others may not; nobody may talk about our own agents', async () => {
  const toolPost = 'ChatGPT and Claude both now draft invoices for small shops this week.';
  const ok = await draft(store, await picked('d-ai-ok'), { llm: stubLlm([draftReply({ text: toolPost })]), brand: BRANDS.vallarian });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const nonAi = { ...BRANDS.vallarian, ai_topics: false };
  const blocked = await draft(store, await picked('d-ai-blocked'), { llm: stubLlm([draftReply({ text: toolPost }), draftReply({ text: toolPost })]), brand: nonAi });
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason ?? JSON.stringify(blocked), /AI tooling/i);
  const self = 'Our agents compared ChatGPT and Claude for invoicing this week.';
  const selfOut = await draft(store, await picked('d-ai-self'), { llm: stubLlm([draftReply({ text: self }), draftReply({ text: self })]), brand: BRANDS.vallarian });
  assert.equal(selfOut.ok, false);
  assert.match(selfOut.reason ?? JSON.stringify(selfOut), /our own agents/i);
});
