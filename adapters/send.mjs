// sendApproved: the only way an approved post leaves the Content Loop. The gate is publish()'s, not ours:
//   1. publish(dryRun:true) must say ok (no approval, edited, forged, spent, expired all refuse here, nothing sent)
//   2. every network is validated (caption present, hosted media where the network needs it, webhook URL known,
//      X text <= 280) BEFORE the approval is spent, so a bad payload does not burn an approval
//   3. dryRun (the DEFAULT) stops here and returns what WOULD be sent
//   4. only then publish(dryRun:false) spends the approval, and each network gets ONE request with ITS caption.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { publish } from '../publish.mjs';
import { buildXEntry, postToX } from './x.mjs';

// Make "Social poster" network keys. needsMedia: Instagram requires a public media_url; LinkedIn company now takes media too (Make route, 12-07); without a media_url each network falls back to a text/link post.
export const NETWORKS = {
  acme_ig: { needsMedia: true, media: true },
  acme_fb: { media: true },
  globex_fb: { media: true },
  vallarian_li: { media: true },
  owner_li: { media: true },
  x: { x: true },
};

export function defaultGetWebhookUrl() {
  if (process.env.MAKE_SOCIAL_POSTER_WEBHOOK) return process.env.MAKE_SOCIAL_POSTER_WEBHOOK;
  const helper = process.env.SECRETS_HELPER;
  if (!helper) return null;
  try {
    return execFileSync(helper, ['get', 'MAKE_SOCIAL_POSTER_WEBHOOK'], { encoding: 'utf8' }).trim() || null;
  } catch { return null; }
}

function plan(payload, networks, getWebhookUrl) {
  const out = [];
  for (const n of networks) {
    const spec = NETWORKS[n];
    if (!spec) return { why: `unknown network: ${n}` };
    const caption = payload.captions?.[n];
    if (!caption) return { why: `no caption for network ${n}; each network needs its own tuned caption` };
    if (spec.x) {
      if (caption.length > 280) return { why: `the X caption is ${caption.length} chars, over 280` };
      out.push({ network: n, x: true, caption });
      continue;
    }
    const mediaUrl = payload.media_by_network?.[n] ?? payload.media?.[0];
    if (spec.needsMedia && !mediaUrl) return { why: `${n} needs a hosted media_url and the payload has no media` };
    const body = { networks: [n], media_type: payload.media_type ?? 'photo', caption, link: payload.links?.[0] };
    if (spec.media && mediaUrl) body.media_url = mediaUrl;
    out.push({ network: n, body });
  }
  if (out.some((o) => !o.x) && !getWebhookUrl()) return { why: 'the Make webhook URL is not available; nothing sent' };
  return { items: out };
}

export async function sendApproved(store, { payload, approval, key, network, networks, dryRun = true, fetchImpl = fetch, getWebhookUrl = defaultGetWebhookUrl, runXPost } = {}) {
  const nets = networks ?? (network ? [network] : []);
  if (!nets.length) return { ok: false, why: 'no network named' };

  const gate = publish(store, { payload, approval, key, dryRun: true });
  if (!gate.ok) return { ok: false, why: gate.why, sent: [] };

  const p = plan(payload, nets, getWebhookUrl);
  if (p.why) return { ok: false, why: p.why, sent: [] };

  if (dryRun) {
    return { ok: true, dry_run: true, item_id: payload.item_id, sent: [], would_send: p.items.map((i) => ({ network: i.network, ...(i.body ? { body: i.body } : { x_text: i.caption }) })) };
  }

  const real = publish(store, { payload, approval, key, dryRun: false });
  if (!real.ok || real.dry_run) return { ok: false, why: real.why ?? 'the gate did not allow a real send', sent: [] };

  const url = getWebhookUrl();
  const results = [];
  for (const i of p.items) {
    try {
      if (i.x) {
        const r = await postToX(buildXEntry(payload, approval), { dryRun: false, runXPost });
        results.push({ network: i.network, ok: r.ok });
      } else {
        const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(i.body) });
        results.push({ network: i.network, ok: !!res.ok, status: res.status });
      }
    } catch (e) {
      results.push({ network: i.network, ok: false, error: e.message });
    }
  }
  return { ok: results.every((r) => r.ok), dry_run: false, item_id: payload.item_id, sent: results };
}
