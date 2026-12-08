// Content Loop: the writing-model client and the strict-JSON gate. Every model response is UNTRUSTED text: it is
// parsed as JSON and shape-checked by the caller, and nothing in it is ever executed or evaluated.
//
// The default writer is the local cluster behind the OpenAI-compatible router on this box (free; the loop is
// cutting AI spend). Base URL and model are config values (env or the options below); the client is injectable
// so tests never touch the network. An `llm` is `async ({system, user}) => string`.

export const LLM_DEFAULTS = {
  baseUrl: 'http://127.0.0.1:4100/v1',
  model: 'qwen',
};

export function localLlm({ baseUrl, model, fetchImpl = globalThis.fetch, timeoutMs = 180000, env = process.env } = {}) {
  const url = `${String(baseUrl ?? env.CONTENT_LOOP_LLM_URL ?? LLM_DEFAULTS.baseUrl).replace(/\/+$/, '')}/chat/completions`;
  const mdl = model ?? env.CONTENT_LOOP_LLM_MODEL ?? LLM_DEFAULTS.model;
  return async function llm({ system, user }) {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: mdl,
        temperature: 0.4,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`writing model answered HTTP ${res.status}`);
    const body = await res.json();
    const text = body?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('writing model returned no text');
    return text;
  };
}

/** Strict JSON out of a model reply: tolerates a <think> block and one code fence, nothing else. Throws on anything else. */
export function parseStrictJson(text) {
  let t = String(text ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) t = fence[1].trim();
  return JSON.parse(t);
}
