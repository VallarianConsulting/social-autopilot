// Shared by the client-site adapters. The ORDER every adapter follows (and why):
//   1. publish(dryRun:true)  - the CORE gate checks key, approval, item binding, hash, signature, expiry, spent.
//                              Anything but ok:true means NOTHING is sent.
//   2. the network send      - through the injected fetch.
//   3. publish(real)         - consumes the approval, only AFTER the send succeeded. If the send fails the
//                              approval stays unspent so the operator can retry.
// The gate payload is rebuilt from the STORED record the same way articles/publish.mjs publishPrep builds it, so
// a title or body edited after approval changes the hash and the dry run refuses.
import { publish } from '../../publish.mjs';
import { TARGET_ACCOUNT } from '../publish.mjs';

export function gatePayloadFromRecord(itemId, record) {
  return {
    item_id: String(itemId ?? ''),
    text: `# ${record.title ?? ''}\n\n${record.body}`,
    links: (record.citations ?? []).map((c) => c.source_url),
    target_account: TARGET_ACCOUNT,
    scheduled_at: null,
  };
}

export const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Article record -> HTML: escaped paragraphs, [n] markers kept as text, plus a Sources list. */
export function bodyToHtml(record) {
  const paras = String(record.body ?? '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p>${escHtml(p).replace(/\n/g, '<br>')}</p>`);
  // research.mjs already refuses non-http(s) sources at storage; the sink checks again (defence in depth): a record
  // edited after research must not put a javascript: or data: link into a client's published page.
  const safeUrl = (u) => { try { const p = new URL(String(u)); return p.protocol === 'https:' || p.protocol === 'http:' ? p.href : null; } catch { return null; } };
  const cites = (record.citations ?? []).map((c, i) => {
    const href = safeUrl(c.source_url);
    return href
      ? `<li>[${i + 1}] <a href="${escHtml(href)}" rel="nofollow noopener">${escHtml(c.source_title ?? href)}</a></li>`
      : `<li>[${i + 1}] ${escHtml(c.source_title ?? '')}</li>`;
  });
  return paras.join('\n') + (cites.length ? `\n<h2>Sources</h2>\n<ol>${cites.join('')}</ol>` : '');
}

/**
 * gatedSend: the gate-send-consume sequence. `send(record)` does the network work and returns {ok, ...} or
 * throws; it is only ever called after the dry-run gate said ok.
 */
export async function gatedSend({ store, itemId, approval, key, send }) {
  const item = store?.readItem?.(itemId);
  if (!item) return { ok: false, why: `no item "${itemId}" in the store` };
  const record = item.record;
  if (record.kind !== 'article') return { ok: false, why: `${itemId} is a ${record.kind ?? item.kind}, not an article` };
  if (record.state === 'archived') return { ok: false, why: 'the item is archived; archived drafts are never published' };
  const payload = gatePayloadFromRecord(itemId, record);
  const gate = publish(store, { payload, approval, key, dryRun: true });
  if (!gate.ok) return { ok: false, why: `gate refused: ${gate.why}` };

  let sent;
  try {
    sent = await send(record);
  } catch (e) {
    return { ok: false, why: `send failed (approval NOT consumed): ${String(e.message ?? e).slice(0, 300)}` };
  }
  if (!sent?.ok) return { ok: false, why: `send failed (approval NOT consumed): ${sent?.why ?? 'unknown'}` };

  const spent = publish(store, { payload, approval, key });
  if (!spent.ok) return { ok: false, why: `sent, but consuming the approval failed: ${spent.why}`, sent };
  return { ok: true, item_id: itemId, approval_consumed: true, ...sent.result };
}

export async function readBody(res) {
  try { return await res.json(); } catch { return null; }
}
