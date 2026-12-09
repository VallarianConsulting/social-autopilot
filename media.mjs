// Content Loop `media` step: draws a branded image card per post (SVG -> PNG with resvg, no browser, no AI image),
// stores record.media[platform] = {path, width, height, sha256}. hostCard() puts the PNG in the public Supabase
// bucket so networks that need a media_url (Instagram via Make) can fetch it. Fonts: see README (fetch-fonts.sh).
import { Resvg } from '@resvg/resvg-js';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientIndex } from './client.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// Palettes are not hardcoded: each client config file carries its brand palette (client.mjs).
// brandPalettes() indexes them by client name; a caller with its own client dir passes a palette
// straight into buildSvg/media instead.
export function brandPalettes(deps = {}) {
  return Object.fromEntries(Object.entries(clientIndex(deps)).map(([k, c]) => [k, { ...c.brand.palette, name: c.brand.name }]));
}
export const SIZES = {
  instagram: { width: 1080, height: 1350 },
  x: { width: 1200, height: 675 },
  linkedin: { width: 1200, height: 675 },
  facebook: { width: 1200, height: 630 },
};
const CHAR_W = 0.6;       // conservative average glyph width in em (Inter semi-bold is ~0.56)
const LINE_H = 1.2;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function wrap(text, perLine) {
  const lines = [];
  let cur = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let w = word;
    while (w.length > perLine) {              // a single over-long word is hard-split
      if (cur) { lines.push(cur); cur = ''; }
      lines.push(w.slice(0, perLine)); w = w.slice(perLine);
    }
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= perLine) cur += ' ' + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Shrink then wrap so the hook never leaves the text box; at the minimum size it is truncated with an ellipsis. */
export function fitHook(text, { width, height, maxFont = 76, minFont = 28 }) {
  const margin = Math.round(width * 0.07);
  const boxW = width - 2 * margin, boxH = height * 0.7;
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  for (let fs = maxFont; fs >= minFont; fs -= 2) {
    const per = Math.floor(boxW / (fs * CHAR_W));
    const maxLines = Math.floor(boxH / (fs * LINE_H));
    const lines = wrap(clean, per);
    if (lines.length <= maxLines) return { fontSize: fs, lines, margin, lineHeight: fs * LINE_H };
  }
  const fs = minFont, per = Math.floor(boxW / (fs * CHAR_W)), maxLines = Math.floor(boxH / (fs * LINE_H));
  const lines = wrap(clean, per).slice(0, maxLines);
  const last = lines[lines.length - 1] ?? '';
  lines[lines.length - 1] = (last.length >= per ? last.slice(0, per - 1) : last).replace(/\s+$/, '') + '…';
  return { fontSize: fs, lines, margin, lineHeight: fs * LINE_H };
}

export function buildSvg({ hook, source, brand = 'vallarian', palette, platform = 'x' }) {
  const b = palette ?? brandPalettes()[brand]; const size = SIZES[platform];
  if (!b) throw new Error(`unknown brand: ${brand}`);
  if (!size) throw new Error(`unknown platform: ${platform}`);
  const { width: W, height: H } = size;
  const f = fitHook(hook, size);
  const top = Math.round(H * 0.2);
  const hookSvg = f.lines.map((l, i) => `<text x="${f.margin}" y="${(top + (i + 1) * f.lineHeight).toFixed(1)}" font-family="${b.font}" font-weight="600" font-size="${f.fontSize}" fill="${b.text}">${esc(l)}</text>`).join('');
  const credit = source ? `Source: ${source}` : '';
  const creditFs = Math.max(16, Math.min(24, (W - 2 * f.margin) / (Math.max(credit.length, 1) * CHAR_W)));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs><radialGradient id="glow" cx="85%" cy="0%" r="75%"><stop offset="0" stop-color="${b.accent}" stop-opacity=".2"/><stop offset="1" stop-color="${b.accent}" stop-opacity="0"/></radialGradient></defs>
<rect width="${W}" height="${H}" fill="${b.bg}"/><rect width="${W}" height="${H}" fill="url(#glow)"/>
<text x="${f.margin}" y="${Math.round(H * 0.1)}" font-family="${b.mono}" font-size="22" fill="${b.accent}" letter-spacing="6">${esc(b.name)}</text>
<rect x="${f.margin}" y="${Math.round(H * 0.125)}" width="64" height="4" rx="2" fill="${b.accent2}"/>
${hookSvg}
<text x="${f.margin}" y="${H - Math.round(H * 0.07)}" font-family="${b.mono}" font-size="${creditFs.toFixed(1)}" fill="${b.muted}">${esc(credit)}</text>
</svg>`;
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
}

function fontOptions(fontDir) {
  const files = ['Inter.ttf', 'JetBrainsMono.ttf'].map((f) => join(fontDir, f)).filter(existsSync);
  return { fontFiles: files, loadSystemFonts: files.length === 0, defaultFontFamily: 'Inter' };
}

/** One item in, a PNG card out. Hook = item.hook, else the first line of record.tuned/draft. */
export function media(store, item, { brand = 'vallarian', palette, platform = 'x', outDir = join(HERE, 'out'), fontDir = join(HERE, 'fonts') } = {}) {
  const stored = store.readItem(item.id);
  const record = { ...(stored?.record ?? {}), ...(item.record ?? {}) };
  // record.tuned is per platform ({[platform]: {text}}) and record.draft is {text, claims} since the social text steps
  const textOf = (v) => (typeof v === 'string' ? v : v?.text ?? '');
  const hook = item.hook ?? record.hook ?? (textOf(typeof record.tuned === 'string' ? record.tuned : record.tuned?.[platform]) || textOf(record.draft)).split('\n')[0];
  if (!String(hook).trim()) return { ok: false, why: 'the item has no hook line to draw' };
  // credit the source the post is actually built on: the picked angle's first cited URL, then the first source
  const picked = (record.angles ?? []).find((a) => a.id === record.angle);   // record.angle holds the picked angle's id
  const source = hostOf(picked?.source_urls?.[0] ?? record.sources?.[0]?.url);
  const size = SIZES[platform];
  if (!size) return { ok: false, why: `unknown platform: ${platform}` };
  const png = new Resvg(buildSvg({ hook, source, brand, palette, platform }), { font: fontOptions(fontDir) }).render().asPng();
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, `${item.id}-${platform}.png`);
  writeFileSync(path, png);
  const entry = { path, width: size.width, height: size.height, hook, source, sha256: createHash('sha256').update(png).digest('hex') };
  record.media = { ...(record.media ?? {}), [platform]: entry };
  store.writeItem(item.id, item.kind ?? 'post', record);
  return { ok: true, item_id: item.id, media: entry };
}

const supabaseUrl = () => {
  const u = process.env.SUPABASE_URL;
  if (!u) throw new Error('SUPABASE_URL is not set (the project URL, e.g. https://<project>.supabase.co)');
  return u.replace(/\/$/, '');
};
const supabaseProject = () => {
  const p = process.env.SUPABASE_PROJECT;
  if (!p) throw new Error('SUPABASE_PROJECT is not set');
  return p;
};
const bucket = () => process.env.SUPABASE_BUCKET ?? 'social-cards';

/** Print a secret for `name` from SECRETS_HELPER (a command that takes the secret's name),
 *  or '' when no helper is configured. The value is never printed or logged. */
function secretsGet(name) {
  const helper = process.env.SECRETS_HELPER;
  if (!helper) return '';
  return execFileSync(helper, ['get', name], { encoding: 'utf8', timeout: 20000 }).trim();
}

/** Runtime JWT: the service_role key from the Management API. The Management token comes from
 *  SUPABASE_MCP_ACCESS_TOKEN in the environment, or from SECRETS_HELPER. Never printed. */
export async function defaultGetJwt(fetchImpl = fetch) {
  const tok = process.env.SUPABASE_MCP_ACCESS_TOKEN || secretsGet('SUPABASE_MCP_ACCESS_TOKEN');
  if (!tok) throw new Error('SUPABASE_MCP_ACCESS_TOKEN is not set (env or SECRETS_HELPER)');
  const res = await fetchImpl(`https://api.supabase.com/v1/projects/${supabaseProject()}/api-keys`, { headers: { Authorization: `Bearer ${tok}` } });
  if (!res.ok) throw new Error(`api-keys lookup failed (${res.status})`);
  const keys = await res.json();
  const k = keys.find((x) => String(x.name).includes('service_role'));
  if (!k?.api_key) throw new Error('no service_role key in the api-keys response');
  return k.api_key;
}

/** Upload the card to the public bucket and return its URL only after a 200 GET of that URL. */
export async function hostCard({ path, itemId, platform, fetchImpl = fetch, getJwt = defaultGetJwt }) {
  try {
    const objectPath = `social/${itemId}-${platform}.png`;
    const jwt = await getJwt(fetchImpl);
    const up = await fetchImpl(`${supabaseUrl()}/storage/v1/object/${bucket()}/${objectPath}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt}`, apikey: jwt, 'Content-Type': 'image/png', 'x-upsert': 'true' },
      body: readFileSync(path),
    });
    if (!up.ok) return { ok: false, why: `upload failed (HTTP ${up.status})` };
    const url = `${supabaseUrl()}/storage/v1/object/public/${bucket()}/${objectPath}`;
    const chk = await fetchImpl(url, { method: 'GET' });
    if (!chk.ok) return { ok: false, why: `the public URL did not return 200 (HTTP ${chk.status})` };
    return { ok: true, url };
  } catch (e) {
    return { ok: false, why: `hosting failed: ${e.message}` };
  }
}
