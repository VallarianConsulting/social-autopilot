// Content Loop brand-voice configs. A brand is plain data handed to `draft`: name, tone, audience,
// banned words. These are NOT hardcoded any more: each brand lives in its client config file
// (clients/*.json, see client.mjs) and is indexed by client name. Real values live with the client;
// the samples in clients/ are examples.
import { clientIndex } from './client.mjs';

/** Every client's brand voice, keyed by client name. */
export function brandIndex(deps = {}) {
  return Object.fromEntries(Object.entries(clientIndex(deps)).map(([k, c]) => [k, c.brand]));
}

export const BRANDS = brandIndex();

export function getBrand(key) {
  return BRANDS[String(key ?? '').toLowerCase()] ?? null;
}
