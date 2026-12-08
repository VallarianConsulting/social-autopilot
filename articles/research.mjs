// research, with sources. Spec line 33: "Sources cited on every factual claim in articles." A claim
// without a source is not research, it is an assertion, so it is REFUSED here rather than fixed later.
//
// This module does not fetch anything: the agent running the lane does the research (spec line 23, agents-not-
// scripts) and hands the claims over. What the tool guarantees is the shape — every claim carries the URL it came
// from, the title of what was read, and when it was read, because a source nobody can date is a source nobody can
// re-check.

/**
 * @param {Array} records candidate claims
 * @returns {{ok: boolean, claims: Array, refused: Array<{index: number, why: string}>}}
 */
export function collectClaims(records) {
  const claims = [];
  const refused = [];
  (Array.isArray(records) ? records : []).forEach((r, i) => {
    const n = i + 1;
    if (!r?.claim || !String(r.claim).trim()) {
      refused.push({ index: i, why: `claim ${n} has no wording — a claim needs its own words, not a pointer` });
      return;
    }
    if (!r.source_url || !/^https?:\/\//i.test(String(r.source_url))) {
      refused.push({ index: i, why: `claim ${n} has no source url; nothing publishes uncited` });
      return;
    }
    if (!r.source_title || !String(r.source_title).trim()) {
      refused.push({ index: i, why: `claim ${n} has no source title, so a reader cannot tell what was actually read` });
      return;
    }
    // the old code filled this in with Date.now(), which INVENTS the date the source
    // was read — the one thing this module exists to prevent. A claim with no read date is refused, not dated.
    const read = Number(r.retrieved_at);
    if (!Number.isFinite(read) || read <= 0) {
      refused.push({ index: i, why: `claim ${n} has no retrieved_at; the date the source was read cannot be invented` });
      return;
    }
    // Standing rule: research captures each cited metric as structured data — value, unit,
    // comparison, source URL, quote. A metric is optional, but when a claim carries one it is validated here
    // so a chart can never be rendered from numbers that disagree with the claim they illustrate.
    let metric = null;
    if (r.metric != null) {
      const m = r.metric;
      if (typeof m !== 'object' || Array.isArray(m)) {
        refused.push({ index: i, why: `claim ${n} metric is not an object` });
        return;
      }
      if (!Number.isFinite(Number(m.value))) {
        refused.push({ index: i, why: `claim ${n} metric has no numeric value` });
        return;
      }
      if (!String(m.unit ?? '').trim()) {
        refused.push({ index: i, why: `claim ${n} metric has no unit` });
        return;
      }
      if (!String(m.quote ?? '').trim()) {
        refused.push({ index: i, why: `claim ${n} metric has no quote — the chart's source line must be checkable` });
        return;
      }
      if (!/^https?:\/\//i.test(String(m.source_url ?? ''))) {
        refused.push({ index: i, why: `claim ${n} metric source_url must be an http(s) URL` });
        return;
      }
      if (String(m.source_url).trim() !== String(r.source_url).trim()) {
        refused.push({ index: i, why: `claim ${n} metric source_url does not match the claim's source_url` });
        return;
      }
      let bars = null;
      if (Array.isArray(m.bars)) {
        bars = m.bars.map((b, bi) => {
          if (!Number.isFinite(Number(b?.value))) {
            refused.push({ index: i, why: `claim ${n} metric bar ${bi + 1} has no numeric value` });
            return null;
          }
          return { label: String(b?.label ?? ''), value: Number(b.value) };
        });
        if (bars.some((b) => b === null)) return;
      }
      metric = {
        value: Number(m.value),
        unit: String(m.unit).trim(),
        comparison: m.comparison != null ? String(m.comparison) : '',
        source_url: String(m.source_url).trim(),
        quote: String(m.quote).trim(),
        ...(Number.isFinite(Number(m.page)) && Number(m.page) > 0 ? { page: Number(m.page) } : {}),
        ...(m.caption != null && String(m.caption).trim() ? { caption: String(m.caption).trim() } : {}),
        ...(bars ? { bars } : {}),
      };
    }
    claims.push({
      claim: String(r.claim).trim(),
      source_url: String(r.source_url).trim(),
      source_title: String(r.source_title).trim(),
      retrieved_at: read,
      ...(metric ? { metric } : {}),
    });
  });
  return { ok: refused.length === 0, claims, refused };
}
