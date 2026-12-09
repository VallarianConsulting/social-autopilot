// Per-client configuration: one JSON file per client. Everything that differs between clients
// lives here, so a new client never needs a code change:
//   brand    — voice (name, tone, audience, banned_words, optional ai_topics) and the card palette
//   networks — each network's key is given as the NAME of an environment variable that holds it
//              (never the value itself: values live in the client's environment, not in this file)
//   webhook  — the Make webhook, as a literal https URL or the NAME of an env that holds it
// Sample clients live in clients/*.json; a running lane points CLIENTS_DIR (or deps.clientsDir)
// at the directory of client files it serves.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = dirname(fileURLToPath(import.meta.url));
const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

/** Read and validate ONE client config file. Throws with a message naming the file and the field. */
export function loadClient(path) {
  let raw;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); }
  catch (e) { throw new Error(`client config ${path} is not readable JSON: ${e.message}`); }
  const bad = (why) => { throw new Error(`client config ${path}: ${why}`); };
  if (!isNonEmptyString(raw?.client)) bad('"client" (a non-empty string) is required');
  const b = raw?.brand;
  if (!b || typeof b !== 'object') bad('"brand" object is required');
  if (!isNonEmptyString(b.name)) bad('brand.name is required');
  if (!isNonEmptyString(b.tone)) bad('brand.tone is required');
  const p = b.palette;
  if (!p || typeof p !== 'object') bad('brand.palette object is required (the card colours come from here)');
  for (const f of ['bg', 'accent', 'accent2', 'text', 'muted', 'font', 'mono']) {
    if (!isNonEmptyString(p[f])) bad(`brand.palette.${f} is required`);
  }
  if (!Array.isArray(raw?.networks) || raw.networks.length === 0) bad('"networks" must be a non-empty array');
  for (const [i, n] of raw.networks.entries()) {
    if (!n || typeof n !== 'object') bad(`networks[${i}] must be an object`);
    if (isNonEmptyString(n.key)) bad(`networks[${i}] carries a literal key "${n.key}"; network keys are given as env NAMES, never values (use "key_env")`);
    if (!isNonEmptyString(n.key_env)) bad(`networks[${i}].key_env (the env name that holds this network's key) is required`);
    for (const f of ['needs_media', 'media', 'x']) {
      if (n[f] !== undefined && typeof n[f] !== 'boolean') bad(`networks[${i}].${f} must be a boolean`);
    }
  }
  const w = raw?.webhook;
  if (!w || typeof w !== 'object') bad('"webhook" object is required');
  if (!isNonEmptyString(w.url) && !isNonEmptyString(w.env)) bad('webhook needs "url" (an https URL) or "env" (the env name that holds it)');
  if (w.url !== undefined && !/^https:\/\//.test(String(w.url))) bad('webhook.url must be an https URL');
  return raw;
}

/** Every client config in a directory, keyed by (lowercased) client name. */
export function clientIndex({ clientsDir } = {}) {
  const dir = clientsDir ?? process.env.CLIENTS_DIR ?? join(REPO, 'clients');
  const out = {};
  let files;
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); }
  catch { return out; }
  for (const f of files) {
    const c = loadClient(join(dir, f));
    out[c.client.toLowerCase()] = c;
  }
  return out;
}

/** The client config for a brand key, or null. Lookups are case-insensitive. */
export function clientFor(index, brandKey) {
  return index?.[String(brandKey ?? '').toLowerCase()] ?? null;
}

/** The client's networks with each key resolved from the env name the config declares. */
export function networkKeys(client, env = process.env) {
  return (client?.networks ?? []).map((n) => ({
    key_env: n.key_env,
    key: env[n.key_env] ?? null,
    needsMedia: n.needs_media === true,
    media: n.media === true,
    x: n.x === true,
  }));
}

/** The send spec for one resolved network key: {needsMedia, media, x}, or null when the config has no such key. */
export function networkSpecFor(client, key, env = process.env) {
  const hit = networkKeys(client, env).find((n) => n.key === key);
  return hit ? { needsMedia: hit.needsMedia, media: hit.media, x: hit.x } : null;
}

/** The client's Make webhook URL: the literal url when given, else the value of its env name, else null. */
export function webhookUrlFor(client, env = process.env) {
  if (!client?.webhook) return null;
  if (isNonEmptyString(client.webhook.url)) return client.webhook.url;
  if (isNonEmptyString(client.webhook.env)) return env[client.webhook.env] || null;
  return null;
}
