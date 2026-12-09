// sendApproved: the only way an approved post leaves the Content Loop. The gate is publish()'s, not ours:
//   1. publish(dryRun:true) must say ok (no approval, edited, forged, spent, expired all refuse here, nothing sent)
//   2. every network is validated (caption present, hosted media where the network needs it, webhook URL known,
//      X text <= 280) BEFORE the approval is spent, so a bad payload does not burn an approval
//   3. dryRun (the DEFAULT) stops here and returns what WOULD be sent
//   4. only then publish(dryRun:false) spends the approval, and each network gets ONE request with ITS caption.
// The networks and the webhook are NOT hardcoded: they come from the client config (client.mjs).
// needsMedia: Instagram requires a public media_url; LinkedIn company takes media too (Make route);
// without a media_url each network falls back to a text/link post. Which is which is the config's call.
import { publish } from '../publish.mjs';
import { networkSpecFor, webhookUrlFor } from '../client.mjs';
import { buildXEntry, postToX } from './x.mjs';

function plan(payload, networks, getWebhookUrl, client) {
  const out = [];
  for (const n of networks) {
    const spec = networkSpecFor(client, n);
    if (!spec) return { why: `unknown network: ${n}; it is not in the client config` };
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

export async function sendApproved(store, { payload, approval, key, network, networks, client, dryRun = true, fetchImpl = fetch, getWebhookUrl, runXPost } = {}) {
  const nets = networks ?? (network ? [network] : []);
  if (!nets.length) return { ok: false, why: 'no network named' };
  if (!client) return { ok: false, why: 'no client config: the networks and the webhook come from it (loadClient)' };

  const gate = publish(store, { payload, approval, key, dryRun: true });
  if (!gate.ok) return { ok: false, why: gate.why, sent: [] };

  const getWh = getWebhookUrl ?? (() => webhookUrlFor(client));
  const p = plan(payload, nets, getWh, client);
  if (p.why) return { ok: false, why: p.why, sent: [] };

  if (dryRun) {
    return { ok: true, dry_run: true, item_id: payload.item_id, sent: [], would_send: p.items.map((i) => ({ network: i.network, ...(i.body ? { body: i.body } : { x_text: i.caption }) })) };
  }

  const real = publish(store, { payload, approval, key, dryRun: false });
  if (!real.ok || real.dry_run) return { ok: false, why: real.why ?? 'the gate did not allow a real send', sent: [] };

  const url = getWh();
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
