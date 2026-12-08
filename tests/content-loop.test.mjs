// Content Loop core step-tools. Red first: every refusal below is a fact, and each one is proven by
// watching the step refuse, with its refusal message quoted. The acceptance bar:
// the signature covers the whole publishable payload, is bound to the item id, is single-use across restarts,
// and the gate fails closed when the key or the store cannot be read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openStore } from '../store.mjs';
import { signPayload, verifyApproval, contentHash } from '../approval.mjs';
import { publish, approve } from '../publish.mjs';
import { find, angles, pickAngle, draft, tune, steer } from '../steps.mjs';
import { BRANDS } from '../brands.mjs';

const KEY = 'test-key-not-a-secret';
const dir = mkdtempSync(join(tmpdir(), 'cl-'));
const store = openStore(join(dir, 'loop.db'));

const payload = (itemId, over = {}) => ({
  item_id: itemId,
  text: 'Running on coffee and charting',
  media: ['https://example.invalid/img.png'],
  links: ['https://example.invalid/post'],
  target_account: 'learn-with-acme',
  scheduled_at: '2026-12-06T09:00:00Z',
  ...over,
});

test('publish refuses when there is no approval record', () => {
  const out = publish(store, { payload: payload('i1'), approval: null, key: KEY, dryRun: false });
  assert.equal(out.ok, false);
  assert.match(out.why, /no approval record/i);
});

test('publish refuses a forged signature', () => {
  // The stored row is the truth, so a forgery has to be IN the row: a record signed by a key the approver path
  // does not hold. An honest attacker computes the right content hash and signs with their own key; the gate
  // still refuses, because the signature is not the one the approver path made.
  const good = signPayload(KEY, payload('i1'));
  const forged = signPayload('some-other-key', payload('i1'));
  assert.notEqual(good, forged);
  const foreign = approve(store, payload('i1'), 'some-other-key');
  const out = publish(store, { payload: payload('i1'), approval: foreign, key: KEY, dryRun: false });
  assert.equal(out.ok, false);
  assert.match(out.why, /signature/i);
});

test('publish refuses a payload edited after approval', () => {
  const approval = approve(store, payload('i1'), KEY);
  const edited = payload('i1', { text: 'Running on coffee and charting — EDITED' });
  const out = publish(store, { payload: edited, approval, key: KEY, dryRun: false });
  assert.equal(out.ok, false);
  assert.match(out.why, /no longer matches|edited/i);
});

test('publish refuses a reused (spent) approval', () => {
  const approval = approve(store, payload('i1'), KEY);
  const first = publish(store, { payload: payload('i1'), approval, key: KEY, dryRun: false });
  assert.equal(first.ok, true);
  const again = publish(store, { payload: payload('i1'), approval, key: KEY, dryRun: false });
  assert.equal(again.ok, false);
  assert.match(again.why, /used|spent/i);
});

test('an approval for item A is not usable on item B', () => {
  const approval = approve(store, payload('i-a'), KEY);
  const out = publish(store, { payload: payload('i-b'), approval, key: KEY, dryRun: false });
  assert.equal(out.ok, false);
  assert.match(out.why, /item/i);
});

test('a spent approval stays spent across a restart', () => {
  const approval = approve(store, payload('i-restart'), KEY);
  assert.equal(publish(store, { payload: payload('i-restart'), approval, key: KEY, dryRun: false }).ok, true);
  const reopened = openStore(join(dir, 'loop.db'));          // a restart: a new handle on the same file
  const again = publish(reopened, { payload: payload('i-restart'), approval, key: KEY, dryRun: false });
  assert.equal(again.ok, false);
  assert.match(again.why, /used|spent/i);
  reopened.close?.();
});

test('a dry run does NOT consume the approval; a real publish does', () => {
  const approval = approve(store, payload('i-dry'), KEY);
  const dry = publish(store, { payload: payload('i-dry'), approval, key: KEY, dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.dry_run, true);
  const real = publish(store, { payload: payload('i-dry'), approval, key: KEY, dryRun: false });
  assert.equal(real.ok, true);
  const third = publish(store, { payload: payload('i-dry'), approval, key: KEY, dryRun: false });
  assert.equal(third.ok, false);
});

test('publish fails closed when the key is missing', () => {
  const approval = approve(store, payload('i-key'), KEY);
  const out = publish(store, { payload: payload('i-key'), approval, key: '', dryRun: false });
  assert.equal(out.ok, false);
  assert.match(out.why, /key/i);
});

test('publish fails closed when the approval has expired', () => {
  // The gate trusts the STORE row, not the object handed to it, so the expired expiry has to be in the store.
  const p = payload('i-exp');
  const expired = { id: 'expired-one', item_id: p.item_id, payload_hash: contentHash(p), signature: signPayload(KEY, p), approved_at: Date.now() - 73 * 3600e3, expires_at: Date.now() - 3600e3 };
  store.writeApproval(expired);
  const out = publish(store, { payload: p, approval: expired, key: KEY, dryRun: false });
  assert.equal(out.ok, false);
  assert.match(out.why, /expir/i);
});

test('the four refusals quote their message and are distinguishable', () => {
  const seen = new Map();
  const refuse = (label, args) => {
    const out = publish(store, args);
    assert.equal(out.ok, false, label);
    seen.set(label, out.why);
  };
  refuse('missing', { payload: payload('i-q1'), approval: null, key: KEY, dryRun: false });
  // A forged signature now means a STORED record signed by a key the approver path does not hold: the row is
  // the truth, so the forgery has to be in the row for the gate to see it.
  const foreign = approve(store, payload('i-q2'), 'other-key');
  refuse('forged', { payload: payload('i-q2'), approval: foreign, key: KEY, dryRun: false });
  refuse('edited', { payload: payload('i-q3', { text: 'changed' }), approval: approve(store, payload('i-q3'), KEY), key: KEY, dryRun: false });
  const spent = approve(store, payload('i-q4'), KEY);
  assert.equal(publish(store, { payload: payload('i-q4'), approval: spent, key: KEY, dryRun: false }).ok, true);
  refuse('used', { payload: payload('i-q4'), approval: spent, key: KEY, dryRun: false });
  assert.equal(new Set(seen.values()).size, 4, 'each refusal has its own message');
});

test('a bad length and a bad signature take the same failure path', () => {
  const short = verifyApproval(KEY, payload('i-l'), 'abcd');
  const wrong = verifyApproval(KEY, payload('i-l'), 'ab'.repeat(32));
  assert.equal(short.ok, false);
  assert.equal(wrong.ok, false);
  assert.equal(short.why, wrong.why, 'same message for a bad length and a bad signature');
});

test('steps: one item per call, dry run by default, idempotent', async () => {
  const item = { id: 's1', kind: 'post', topic: 'nursing humor', record: {} };
  const found = find(store, item, { reader: () => [{ title: 'A study', url: 'https://example.invalid/a' }] });
  assert.equal(found.dry_run, true);
  assert.equal(found.record.sources.length, 1);
  const again = find(store, item, { reader: () => [{ title: 'A study', url: 'https://example.invalid/a' }] });
  assert.equal(again.record.sources.length, 1, 'a re-run does not duplicate');
  // draft and tune now write real text through an injected model; the full social path is in social-text.test.mjs.
  const llm = async ({ task }) => (task === 'angles'
    ? JSON.stringify({ angles: ['one', 'two', 'three'].map((h) => ({ hook: h, why_it_matters: 'w', source_urls: ['https://example.invalid/a'] })) })
    : task === 'draft'
      ? JSON.stringify({ text: 'A study says nurses laugh more on night shifts.', claims: [{ claim: 'x', source_url: 'https://example.invalid/a' }] })
      : JSON.stringify({ text: 'A study says nurses laugh more on night shifts. #nursing' }));
  const angled = await angles(store, { ...item, record: found.record }, { llm });
  assert.equal(angled.record.angles.length, 3);
  assert.equal((await draft(store, { ...item, record: angled.record }, { llm, brand: BRANDS.acme })).ok, false, 'draft refuses without a picked angle');
  const picked = pickAngle(store, { ...item, record: angled.record }, 'a1');
  const drafted = await draft(store, { ...item, record: picked.record }, { llm, brand: BRANDS.acme });
  assert.equal(drafted.dry_run, true);
  assert.ok(drafted.record.draft.length > 0);
  const tuned = await tune(store, { ...item, record: drafted.record }, { platform: 'x', llm });
  assert.ok(tuned.record.tuned.x.text.length <= 280);
  const steered = steer(store, { ...item, record: {} }, { metrics: [{ topic: 'nursing humor', clicks: 10 }, { topic: 'study tips', clicks: 1 }] });
  assert.ok(steered.record.weights['nursing humor'] > steered.record.weights['study tips']);
  assert.ok(steered.record.explore_share > 0, 'steering keeps an explore share');
});

test.after(() => { store.close?.(); rmSync(dir, { recursive: true, force: true }); });

/* A past review found a real hole; reproduced exactly: A's signature plus B's unspent approval id publishes A twice. The
   gate checked the approval OBJECT's fields but consumed the ROW named by approval.id, so a genuine approval for
   A could be spent publishing A again while A's own record stayed unspent. The stored row is the truth: its
   item_id, payload_hash and signature must all match before anything is consumed. Red first. */
test('a genuine approval for A cannot be spent publishing A under B\'s record id', () => {
  const a = payload('i-replay-a');
  const b = payload('i-replay-b');
  const approvalA = approve(store, a, KEY);
  const approvalB = approve(store, b, KEY);
  // A's signature, A's content hash and A's item id — but B's record id, which is unspent.
  const replay = { ...approvalA, id: approvalB.id };
  const out = publish(store, { payload: a, approval: replay, key: KEY, dryRun: false });
  assert.equal(out.ok, false);
  assert.match(out.why, /record|row|match/i);
  // and A's own record must still be unspent afterwards: the replay consumed nothing
  assert.equal(store.readApproval(approvalA.id).spent_at, null);   // node:sqlite reads NULL as null, and nothing was spent
});

test('publish keeps the item kind it was stored with (an article stays an article)', () => {
  store.writeItem('i-kind', 'article', { title: 'kept kind' });
  const approval = approve(store, payload('i-kind'), KEY);
  const real = publish(store, { payload: payload('i-kind'), approval, key: KEY, dryRun: false });
  assert.equal(real.ok, true);
  const after = store.readItem('i-kind');
  assert.equal(after.kind, 'article');
  assert.equal(after.record.title, 'kept kind');
  assert.ok(after.record.published);
});
