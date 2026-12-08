// WordPress adapter: POST /wp-json/wp/v2/posts with status 'draft' (application-password basic auth). A header
// card goes through POST /wp-json/wp/v2/media first and becomes featured_media. Gate order: see common.mjs
// (dry-run gate, send, THEN consume; a failed send leaves the approval unspent).
import { gatedSend, bodyToHtml, readBody } from './common.mjs';
import { renderHeaderCard, rasterizeHeaderCard } from '../header-card.mjs';

export async function publishToWordPress({ store, itemId, approval, key, fetch = globalThis.fetch, siteUrl, user, appPassword,
  status = 'draft', allowLive = false, withHeaderCard = false, brand = '', rasterize = null, loadSharp }) {
  if (!siteUrl || !user || !appPassword) return { ok: false, why: 'siteUrl, user and appPassword are required' };
  if (status !== 'draft' && !allowLive) return { ok: false, why: `status "${status}" goes live: refused without an explicit allowLive flag` };
  const base = String(siteUrl).replace(/\/+$/, '');
  const auth = `Basic ${Buffer.from(`${user}:${appPassword}`).toString('base64')}`;
  return gatedSend({ store, itemId, approval, key, send: async (record) => {
    let featured;
    if (withHeaderCard) {
      const card = renderHeaderCard({ title: record.title, brand });
      if (!card.ok) return card;
      const png = await rasterizeHeaderCard({ svg: card.svg, rasterize, ...(loadSharp ? { loadSharp } : {}) });
      if (!png.ok) return png;
      const m = await fetch(`${base}/wp-json/wp/v2/media`, { method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'image/png', 'Content-Disposition': `attachment; filename="${record.slug}-header.png"` }, body: png.png });
      const mj = await readBody(m);
      if (!m.ok || !mj?.id) return { ok: false, why: `media upload HTTP ${m.status}${mj ? '' : ' (not JSON: /wp-json is probably not routed, enable pretty permalinks)'}` };
      featured = mj.id;
    }
    const body = { title: record.title, slug: record.slug, content: bodyToHtml(record), excerpt: record.description ?? '', status, ...(featured ? { featured_media: featured } : {}) };
    const res = await fetch(`${base}/wp-json/wp/v2/posts`, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await readBody(res);
    if (!res.ok || !j?.id) return { ok: false, why: `WordPress HTTP ${res.status}${j ? '' : ' (not JSON: /wp-json is probably not routed, enable pretty permalinks)'}` };
    return { ok: true, result: { platform: 'wordpress', id: j.id, status: j.status, link: j.link ?? null, featured_media: featured ?? null } };
  } });
}
