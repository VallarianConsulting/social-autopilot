// publish, and the gate inside it. the gate lives INSIDE publish, not in
// the agent path and not in a UI, so a direct call to the step-tool hits the same refusal. Four refusals, each
// with its own message: no record, a bad signature, a payload edited after approval, a spent record. A dry run
// does NOT consume the approval; a real publish consumes it atomically.
//
// A past review found a real hole; the fix is the principle below: the approval OBJECT handed to
// publish is untrusted input. A genuine approval for A could be paired with B's unspent record id, and the gate
// would spend B's record publishing A — A's own record stayed unspent, so A published twice. The STORED ROW is
// the truth: its item_id, payload_hash and signature must all match before anything is consumed.
import { timingSafeEqual, createHash } from 'node:crypto';
import { contentHash, newApproval, signPayload } from './approval.mjs';

/** The human gate: record an approval bound to this payload, signed, expiring in 72 h. */
export function approve(store, payload, key) {
  return newApproval(store, payload, key);
}

export function publish(store, { payload, approval, key, dryRun = false }) {
  if (!key) return { ok: false, why: 'the approval key is missing; the gate fails closed' };
  if (!payload?.item_id) return { ok: false, why: 'the payload names no item' };
  if (!approval?.id) return { ok: false, why: 'no approval record for this item' };

  const row = store.readApproval(approval.id);
  if (!row) return { ok: false, why: 'no approval record for this item' };

  // The row is the truth, checked in this order so each refusal names the real fact:
  // the record is bound to the item, the content still matches what was approved, and the signature is genuine.
  if (row.item_id !== payload.item_id) {
    return { ok: false, why: `the stored approval record is bound to a different item (${row.item_id}), not ${payload.item_id}` };
  }
  if (contentHash(payload) !== row.payload_hash) {
    return { ok: false, why: 'the item content no longer matches the approved hash; an edit after approval needs a new approval' };
  }
  // Constant time, and a bad LENGTH takes the same path as a bad signature: both sides digested to a fixed width.
  const expected = createHash('sha256').update(String(row.signature ?? '')).digest();
  const presented = createHash('sha256').update(signPayload(key, payload)).digest();
  if (!timingSafeEqual(expected, presented)) return { ok: false, why: 'the approval signature does not match' };

  if (row.expires_at < Date.now()) return { ok: false, why: 'the approval has expired (72 h)' };
  if (row.spent_at !== null && row.spent_at !== undefined) return { ok: false, why: 'the approval has already been used' };

  if (dryRun) return { ok: true, dry_run: true, item_id: payload.item_id };   // a dry run does NOT consume
  if (!store.consumeApproval(approval.id)) return { ok: false, why: 'the approval has already been used' };

  const prior = store.readItem(payload.item_id)?.record ?? {};
  store.writeItem(payload.item_id, 'post', { ...prior, published: { at: Date.now(), target_account: payload.target_account, scheduled_at: payload.scheduled_at } });
  return { ok: true, dry_run: false, item_id: payload.item_id };
}
