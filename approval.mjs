// the approval gate. Built in from day one: the signature covers the WHOLE
// publishable payload (item id + text + media + links + target account + scheduled time), is bound to the item id,
// is compared in constant time, and fails closed. A gate that proceeds when its own inputs cannot be read is not
// a gate.
import { createHmac, createHash, timingSafeEqual, randomUUID } from 'node:crypto';

const APPROVAL_TTL_MS = 72 * 60 * 60 * 1000;          // approvals expire after 72 h

/** Canonical bytes for a payload: keys in a fixed order, so the same content always signs the same bytes. */
export function canonicalPayload(payload) {
  const sorted = {};
  for (const k of Object.keys(payload).sort()) sorted[k] = payload[k];
  return JSON.stringify(sorted);
}

export function contentHash(payload) {
  return createHash('sha256').update(canonicalPayload(payload)).digest('hex');
}

export function signPayload(key, payload) {
  return createHmac('sha256', String(key ?? '')).update(canonicalPayload(payload)).digest('hex');
}

/**
 * Verify a signature. A bad LENGTH and a bad signature take the SAME path: both sides are digested to a fixed
 * width before timingSafeEqual, so a malformed input cannot take a different branch (and cannot become a timing
 * oracle). The message is identical for both.
 */
export function verifyApproval(key, payload, signature) {
  if (!key) return { ok: false, why: 'the approval key is missing; the gate fails closed' };
  const expected = createHash('sha256').update(signPayload(key, payload)).digest();
  const given = createHash('sha256').update(String(signature ?? '')).digest();
  if (!timingSafeEqual(expected, given)) return { ok: false, why: 'the approval signature does not match' };
  return { ok: true };
}

export function newApproval(store, payload, key) {
  if (!key) throw new Error('the approval key is missing; the gate fails closed');
  const now = Date.now();
  const approval = {
    id: randomUUID(),
    item_id: payload.item_id,
    payload_hash: contentHash(payload),
    signature: signPayload(key, payload),
    approved_at: now,
    expires_at: now + APPROVAL_TTL_MS,
  };
  store.writeApproval(approval);
  return approval;
}
