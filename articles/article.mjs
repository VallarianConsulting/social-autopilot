// the draft. The writer marks every factual sentence with a reference `[n]` into the research list, and
// the tool proves each marker resolves to a CLAIM THAT HAS A SOURCE. That is the half a tool can prove.
//
// The half it cannot prove, said plainly so nobody mistakes this for a completeness check: a sentence that should
// have carried a marker and did not looks exactly like a sentence that needed none. That stays with the writer and
// with the approver at the gate (the spec).

import { hasNumericFinding } from './charts.mjs';

const MARKER = /\[(\d+)\]/g;

export function draftArticle({ title, body, claims }) {
  const list = Array.isArray(claims) ? claims : [];
  const markers = [...String(body ?? '').matchAll(MARKER)].map((m) => Number(m[1]));
  // a body with no [n] markers cites nothing, and an uncited article is not a cited
  // one. The old code passed it and only listed the claims as uncited.
  if (markers.length === 0) {
    return { ok: false, why: 'the body carries no [n] markers, so nothing in it is cited; every factual sentence needs one' };
  }
  const unresolved = [...new Set(markers.filter((n) => !(n >= 1 && n <= list.length && list[n - 1]?.source_url)))];
  if (unresolved.length) {
    return { ok: false, why: `the body cites [${unresolved.join('], [')}] and no sourced claim carries that number` };
  }
  // Standing rule: an article that cites a numeric finding without its chart is REFUSED. A numeric
  // finding is a number carrying a unit or a percent (a bare year is a date, not a finding); the chart comes
  // from the claim's metric, and the chart step (charts.mjs) renders it or refuses the run.
  const chartless = list
    .map((c, i) => ({ c, n: i + 1 }))
    .filter(({ c }) => hasNumericFinding(c?.claim) && !c?.metric);
  if (chartless.length) {
    return {
      ok: false,
      why: `citations [${chartless.map(({ n }) => n).join('], [')}] carry a numeric finding with no metric — every number needs a chart`,
    };
  }
  const used = new Set(markers);
  const uncited_claims = list.map((c, i) => i + 1).filter((n) => !used.has(n));
  return {
    ok: true,
    title: String(title ?? ''),
    body: String(body ?? ''),
    markers: markers.length,
    uncited_claims,
    citations: list.map((c, i) => ({
      n: i + 1,
      claim: c.claim,
      source_url: c.source_url,
      source_title: c.source_title,
      retrieved_at: c.retrieved_at,
      ...(c.metric ? { metric: c.metric } : {}),
    })),
  };
}
