// Content Loop: the news READER for `find`. One xAI Responses call (Grok with live x_search + web_search), roughly
// $0.08 a call, asked for STRICT JSON. The answer is a LEAD list, not truth: every item must carry a URL (no URL,
// no item) and a date is kept only when the model gave a real one; a date is never invented.
//
// `fetchImpl` is injected so tests have no network. The key is read at runtime from the secrets helper (its stdout
// goes to a variable, never a command line, never a log); `apiKey` can be injected for tests.
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseStrictJson } from './llm.mjs';

const ENDPOINT = 'https://api.x.ai/v1/responses';

function keyFromSecrets() {
  if (process.env.XAI_API_KEY) return process.env.XAI_API_KEY;
  const helper = process.env.SECRETS_HELPER;
  if (helper) {
    const out = execFileSync(helper, ['get', 'XAI_API_KEY'], { encoding: 'utf8', timeout: 20000 }).trim();
    if (out) return out;
    throw new Error('XAI_API_KEY is not set (SECRETS_HELPER returned nothing)');
  }
  throw new Error('XAI_API_KEY is not set (env or SECRETS_HELPER)');
}

const isHttp = (u) => /^https?:\/\/\S+$/i.test(String(u ?? '').trim());

/** A real calendar date only: YYYY-MM-DD (optionally with a time). Anything else is null, never a guess. */
function cleanDate(v) {
  const s = String(v ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? s : null;
}

export function buildPrompt(topic, since) {
  return [
    `Find the most important recent news and posts about: ${topic}.`,
    since ? `Only items published on or after ${since}.` : 'Only items from the last 7 days.',
    'Use live search. Prefer primary sources (company announcements, reputable outlets, the original post).',
    'Reply with STRICT JSON only, no prose and no code fence: an array of up to 8 objects',
    '{"title": string, "url": string (the exact page), "published_at": "YYYY-MM-DD" or null if you are not sure, "summary": one or two plain sentences of what the item says}.',
    'Never invent a URL or a date. If you cannot find an item, leave it out.',
  ].join('\n');
}

/**
 * @returns {Promise<Array<{title: string|null, url: string, published_at: string|null, summary: string|null}>>}
 */
export async function newsReader({ topic, since, fetchImpl = globalThis.fetch, apiKey, model = 'grok-4', onUsage, timeoutMs = 240000 } = {}) {
  if (!String(topic ?? '').trim()) throw new Error('newsReader needs a topic');
  const key = apiKey ?? keyFromSecrets();
  const res = await fetchImpl(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, input: buildPrompt(topic, since), tools: [{ type: 'x_search' }, { type: 'web_search' }] }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`news search answered HTTP ${res.status}`);
  const body = await res.json();
  if (body?.error) throw new Error(`news search error: ${typeof body.error === 'string' ? body.error : (body.error.message ?? 'unknown')}`);
  if (typeof onUsage === 'function') onUsage(body?.usage ?? null);

  let text = '';
  for (const o of body?.output ?? []) {
    if (o?.type !== 'message') continue;
    for (const c of o.content ?? []) if (typeof c?.text === 'string') text += c.text;
  }
  let parsed;
  try { parsed = parseStrictJson(text); } catch { throw new Error('news search did not return strict JSON'); }
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : null;
  if (!list) throw new Error('news search JSON is not an array of items');

  const sinceMs = since ? Date.parse(since) : NaN;
  const seen = new Set();
  const out = [];
  for (const r of list) {
    if (!r || typeof r !== 'object' || !isHttp(r.url)) continue;           // no URL, no item
    const url = String(r.url).trim();
    if (seen.has(url)) continue;
    const published_at = cleanDate(r.published_at);
    if (published_at && Number.isFinite(sinceMs) && Date.parse(published_at) < sinceMs) continue;
    seen.add(url);
    out.push({
      title: String(r.title ?? '').trim() || null,
      url,
      published_at,
      summary: String(r.summary ?? '').trim() || null,
    });
  }
  return out;
}
