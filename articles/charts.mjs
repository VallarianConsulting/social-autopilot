// Standing rule: "virtually every article should have at least one
// chart per metric and citation." This module is the chart step: research hands over each cited metric as
// structured data (value, unit, comparison, source URL, quote — plus an optional page, caption and bars), and
// this renders ONE simple SVG per metric: flat bars, the unit on the y axis, every value labelled, a source
// line under the chart, and the caption under that. No chart library, no network, no secrets — pure string
// building over validated numbers, so a chart can never quietly disagree with the metric it came from.
//
// The honest part is load-bearing: whatever the data says, the bars say it too. Roediger & Karpicke 2006
// (Experiment 1, p. 251) is the first metric: rereading WINS at five minutes (81 vs 75), and the chart shows
// that bar as-is.
//
// SVG→PNG rasterising is the publish step's job (sharp, on the box that builds the site); this module only
// renders the SVG and the data behind it.

// Sample chart palette: tailwind primary-500 and slate-500.
export const CHART_COLORS = ['#0ea5e9', '#64748b'];

// A numeric FINDING is a number carrying a unit or a percent — "56%", "0.95 standard deviations", "3 times".
// A bare year ("first reported in 2010") is a date, not a finding, and does not demand a chart. (The \b sits
// inside the word-unit alternatives: "%" and "σ" are non-word characters and cannot carry a boundary of
// their own — that bug made "56%" stop matching.)
const NUMERIC_FINDING = /\d+(?:\.\d+)?\s*(?:%|percent\b|points?\b|pts?\b|times\b|seconds?\b|secs?\b|minutes?\b|mins?\b|hours?\b|hrs?\b|days?\b|weeks?\b|months?\b|years?\b|sd\b|σ)/i;

export function hasNumericFinding(text) {
  return NUMERIC_FINDING.test(String(text ?? ''));
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const trunc = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s ?? ''));

/**
 * Render ONE metric as a simple SVG chart. Bars come from metric.bars when present, else from value plus the
 * number parsed out of comparison (a two-bar chart), else a single bar. Refuses — never guesses — when the
 * metric carries no finite value, no unit, no quote, no http(s) source, or a non-numeric bar.
 */
export function renderMetricChart(metric, { width = 640, height = 400, colors = CHART_COLORS } = {}) {
  if (!metric || typeof metric !== 'object' || Array.isArray(metric)) {
    return { ok: false, why: 'no metric object — a chart needs the numbers it came from' };
  }
  const value = Number(metric.value);
  if (!Number.isFinite(value)) return { ok: false, why: 'the metric has no numeric value — a chart axis cannot be guessed' };
  if (!String(metric.unit ?? '').trim()) return { ok: false, why: 'the metric has no unit — the y axis needs one' };
  if (!String(metric.quote ?? '').trim()) return { ok: false, why: 'the metric has no quote — the source line must be checkable' };
  if (!/^https?:\/\//i.test(String(metric.source_url ?? ''))) return { ok: false, why: 'the metric source_url must be an http(s) URL' };

  let bars;
  if (Array.isArray(metric.bars) && metric.bars.length) {
    bars = metric.bars.map((b, i) => {
      const v = Number(b?.value);
      if (!Number.isFinite(v)) return { bad: `bar ${i + 1}` };
      return { label: String(b?.label ?? `bar ${i + 1}`), value: v, color: b?.color ?? colors[i % colors.length] };
    });
    const bad = bars.find((b) => b.bad);
    if (bad) return { ok: false, why: `the metric has a ${bad.bad} with no numeric value — a bar cannot be guessed` };
  } else {
    const m = String(metric.comparison ?? '').match(/(-?\d+(?:\.\d+)?)/);
    bars = [{ label: String(metric.label ?? 'value'), value, color: colors[0] }];
    if (m) bars.push({ label: String(metric.comparison), value: Number(m[1]), color: colors[1 % colors.length] });
  }

  // Layout: y axis on the left, category labels + caption + source line stacked under the plot.
  const mL = 56; const mR = 24; const mT = 28; const axisY = height - 96;
  const plotW = width - mL - mR; const plotH = axisY - mT;
  const maxV = Math.max(...bars.map((b) => b.value), 0);
  const scale = maxV > 0 ? maxV * 1.15 : 1;
  const slot = plotW / bars.length;
  const barW = slot * 0.6;

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" font-family="system-ui, sans-serif">`);
  parts.push(`<rect width="${width}" height="${height}" fill="#ffffff"/>`);
  // y axis: unit label on top, 0 and max ticks, axis lines
  parts.push(`<text x="${mL}" y="${mT - 10}" font-size="13" fill="#0f172a">${esc(trunc(metric.unit, 20))}</text>`);
  parts.push(`<text x="${mL - 8}" y="${axisY + 4}" font-size="11" fill="#64748b" text-anchor="end">0</text>`);
  parts.push(`<text x="${mL - 8}" y="${mT + 4}" font-size="11" fill="#64748b" text-anchor="end">${esc(String(Math.round(maxV)))}</text>`);
  parts.push(`<line x1="${mL}" y1="${mT}" x2="${mL}" y2="${axisY}" stroke="#94a3b8" stroke-width="1"/>`);
  parts.push(`<line x1="${mL}" y1="${axisY}" x2="${width - mR}" y2="${axisY}" stroke="#94a3b8" stroke-width="1"/>`);

  bars.forEach((b, i) => {
    const h = (b.value / scale) * plotH;
    const x = mL + i * slot + (slot - barW) / 2;
    const y = axisY - h;
    parts.push(`<g>`);
    parts.push(`<text x="${(x + barW / 2).toFixed(1)}" y="${axisY + 18}" font-size="11" fill="#334155" text-anchor="middle">${esc(trunc(b.label, 26))}</text>`);
    parts.push(`<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 6).toFixed(1)}" font-size="12" font-weight="600" fill="#0f172a" text-anchor="middle">${esc(String(b.value))}</text>`);
    parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${b.color}"/>`);
    parts.push(`</g>`);
  });

  // caption under the chart (verbatim — the writer's words, not a summary), then the source line underneath.
  let cy = axisY + 40;
  if (String(metric.caption ?? '').trim()) {
    parts.push(`<text x="${mL}" y="${cy}" font-size="12.5" fill="#0f172a">${esc(String(metric.caption).trim())}</text>`);
    cy += 22;
  }
  const page = Number.isFinite(Number(metric.page)) && Number(metric.page) > 0 ? ` · p. ${Number(metric.page)}` : '';
  parts.push(`<text x="${mL}" y="${cy}" font-size="11" fill="#64748b">Source: ${esc(String(metric.source_url).trim())}${page}</text>`);
  parts.push(`</svg>`);

  return { ok: true, svg: parts.join(''), bars };
}

/**
 * The chart step for a lane run: one SVG per citation that carries a metric. Citations without a metric are
 * skipped (a citation with no numbers needs no chart); a metric that cannot render REFUSES the whole run —
 * an article never publishes with a number its chart cannot show.
 */
export function renderChartsForCitations(citations) {
  const charts = [];
  for (const c of citations ?? []) {
    if (!c?.metric) continue;
    const r = renderMetricChart(c.metric);
    if (!r.ok) return { ok: false, why: `citation ${c.n ?? '?'}: ${r.why}` };
    charts.push({ n: c.n ?? null, svg: r.svg, caption: String(c.metric.caption ?? '').trim() || null });
  }
  return { ok: true, charts };
}
