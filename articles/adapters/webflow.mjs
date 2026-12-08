// Webflow adapter: Data API v2 POST /v2/collections/{id}/items with isDraft:true and a Bearer token. Collections
// differ per client, so a fieldMap says which collection field holds the title, slug, body and (optionally) summary.
// Gate order: see common.mjs (dry-run gate, send, THEN consume; a failed send leaves the approval unspent).
import { gatedSend, bodyToHtml, readBody } from './common.mjs';

export async function publishToWebflow({ store, itemId, approval, key, fetch = globalThis.fetch, token, collectionId, fieldMap,
  isDraft = true, allowLive = false, cmsLocaleId }) {
  if (!token || !collectionId) return { ok: false, why: 'token and collectionId are required' };
  if (!fieldMap?.title || !fieldMap?.slug || !fieldMap?.body) return { ok: false, why: 'fieldMap must name the collection fields for title, slug and body' };
  if (isDraft !== true && !allowLive) return { ok: false, why: 'isDraft:false queues the item for the next site publish: refused without an explicit allowLive flag' };
  return gatedSend({ store, itemId, approval, key, send: async (record) => {
    const fieldData = { [fieldMap.title]: record.title, [fieldMap.slug]: record.slug, [fieldMap.body]: bodyToHtml(record) };
    if (fieldMap.summary) fieldData[fieldMap.summary] = record.description ?? '';
    const res = await fetch(`https://api.webflow.com/v2/collections/${encodeURIComponent(collectionId)}/items`, { method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ isArchived: false, isDraft, ...(cmsLocaleId ? { cmsLocaleId } : {}), fieldData }) });
    const j = await readBody(res);
    if (!res.ok || !j?.id) return { ok: false, why: `Webflow HTTP ${res.status}` };
    return { ok: true, result: { platform: 'webflow', id: j.id, isDraft: j.isDraft ?? isDraft } };
  } });
}
