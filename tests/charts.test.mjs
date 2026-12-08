// Standing rule: "virtually every article should have at least one
// chart per metric and citation." These facts pin the three pieces: research captures each cited metric as
// structured data (value, unit, comparison, source URL, quote); the chart step renders one simple SVG per
// metric with a source line underneath; and the draft REFUSES an article that cites a numeric finding without
// its chart. The first real metric is Roediger & Karpicke 2006 (Psychological Science 17(3), p. 251, DOI
// 10.1111/j.1467-9280.2006.01693.x) — the numbers below are the paper's own, Experiment 1, final recall.

import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMetricChart, renderChartsForCitations, hasNumericFinding } from '../articles/charts.mjs';
import { collectClaims } from '../articles/research.mjs';
import { draftArticle } from '../articles/article.mjs';

const DOI = 'https://doi.org/10.1111/j.1467-9280.2006.01693.x';
const RK_CAPTION = 'Rereading wins at five minutes. Testing yourself wins at two days and at one week.';

// Roediger & Karpicke 2006, Experiment 1, mean proportion of idea units recalled on the final test (p. 251).
// The 5-minute pair is the HONEST part: rereading wins there, and the chart shows it as-is (81 vs 75).
const RK_METRIC = {
  label: 'Mean proportion of idea units recalled on the final test (Experiment 1)',
  value: 56,
  unit: '%',
  comparison: 'additional studying: 42 after 1 week',
  source_url: DOI,
  quote: 'The tested group recalled 56% of the material, whereas the restudy group recalled only 42% (p. 251).',
  page: 251,
  caption: RK_CAPTION,
  bars: [
    { label: '5 min · rereading', value: 81 },
    { label: '5 min · testing', value: 75 },
    { label: '2 days · rereading', value: 54 },
    { label: '2 days · testing', value: 68 },
    { label: '1 week · rereading', value: 42 },
    { label: '1 week · testing', value: 56 },
  ],
};

test('fact 1 — the R&K metric renders one honest SVG: every value labelled, the axis carries the unit, the source line carries the DOI and page, and the caption is verbatim', () => {
  const r = renderMetricChart(RK_METRIC);
  assert.equal(r.ok, true, r.why);
  assert.match(r.svg, /^<svg[^>]*viewBox="0 0 640 400"/);
  for (const v of ['81', '75', '54', '68', '42', '56']) {
    assert.ok(r.svg.includes(`>${v}<`), `the chart labels the value ${v}`);
  }
  assert.ok(r.svg.includes('%'), 'the y axis carries the unit');
  assert.ok(r.svg.includes(DOI), 'the source line under the chart carries the DOI');
  assert.ok(r.svg.includes('p. 251'), 'the source line carries the page');
  assert.ok(r.svg.includes(RK_CAPTION), 'the caption sits under the chart, verbatim');
  assert.ok(r.svg.includes('#0ea5e9'), 'the brand colour (primary-500) is on the bars');
  // the honest part: the 5-minute rereading bar (81) is drawn TALLER than the 5-minute testing bar (75)
  const h81 = Number(r.svg.match(/5 min · rereading[\s\S]*?height="([\d.]+)"/)?.[1] ?? NaN);
  const h75 = Number(r.svg.match(/5 min · testing[\s\S]*?height="([\d.]+)"/)?.[1] ?? NaN);
  assert.ok(h81 > h75, 'rereading wins at five minutes and the chart shows that bar as-is');
});

test('fact 2 — a metric with no value, no unit, no quote, no source, or a non-numeric bar is refused, not guessed', () => {
  const noValue = renderMetricChart({ ...RK_METRIC, value: undefined });
  assert.equal(noValue.ok, false);
  assert.match(noValue.why, /value/);
  const noUnit = renderMetricChart({ ...RK_METRIC, unit: '' });
  assert.equal(noUnit.ok, false);
  assert.match(noUnit.why, /unit/);
  const noQuote = renderMetricChart({ ...RK_METRIC, quote: '  ' });
  assert.equal(noQuote.ok, false);
  assert.match(noQuote.why, /quote/);
  const noSource = renderMetricChart({ ...RK_METRIC, source_url: 'doi.org/...' });
  assert.equal(noSource.ok, false);
  assert.match(noSource.why, /source/);
  const badBar = renderMetricChart({ ...RK_METRIC, bars: [{ label: 'x', value: 'lots' }] });
  assert.equal(badBar.ok, false);
  assert.match(badBar.why, /bar/i);
});

test('fact 3 — without bars, the chart falls back to value plus the number parsed out of the comparison', () => {
  const { value, comparison, ...rest } = RK_METRIC;
  const r = renderMetricChart({ ...rest, value: 56, comparison: 'additional studying: 42' });
  assert.equal(r.ok, true, r.why);
  assert.ok(r.svg.includes('>56<'), 'the headline value is labelled');
  assert.ok(r.svg.includes('>42<'), 'the comparison value is labelled');
});

test('fact 4 — the draft REFUSES a numeric finding with no chart, and passes a year that is not a finding', () => {
  const numericClaim = { claim: 'The tested group recalled 56% of the material after 1 week.', source_url: DOI, source_title: 'Roediger & Karpicke 2006', retrieved_at: 1796500000000 };
  const yearClaim = { claim: 'The effect was first reported in 2010 by a different lab.', source_url: DOI, source_title: 'Roediger & Karpicke 2006', retrieved_at: 1796500000000 };
  const body = 'Recall is not recognition [1]. It was reported in 2010 [2].';

  const chartless = draftArticle({ title: 'T', body, claims: [numericClaim, yearClaim] });
  assert.equal(chartless.ok, false, 'a 56% finding with no metric must be refused');
  assert.match(chartless.why, /chart|metric/);

  const withMetric = draftArticle({ title: 'T', body, claims: [{ ...numericClaim, metric: RK_METRIC }, yearClaim] });
  assert.equal(withMetric.ok, true, withMetric.why);
  assert.equal(withMetric.citations[0].metric.caption, RK_CAPTION, 'the metric rides through onto the citation');

  assert.equal(hasNumericFinding('recalled 56% of the material'), true);
  assert.equal(hasNumericFinding('first reported in 2010'), false, 'a bare year is not a numeric finding');
  assert.equal(hasNumericFinding('no numbers here'), false);
});

test('fact 5 — research captures the metric as structured data and refuses a metric that does not match its claim source', () => {
  const good = collectClaims([{ claim: 'Testing beat restudy after 1 week (56% vs 42%).', source_url: DOI, source_title: 'Roediger & Karpicke 2006', retrieved_at: 1796500000000, metric: RK_METRIC }]);
  assert.equal(good.ok, true, good.refused?.map((r) => r.why).join('; '));
  assert.equal(good.claims[0].metric.unit, '%');
  assert.equal(good.claims[0].metric.page, 251);
  assert.equal(good.claims[0].metric.bars.length, 6);

  const mismatch = collectClaims([{ claim: 'x', source_url: 'https://example.com/other', source_title: 'Other', retrieved_at: 1796500000000, metric: RK_METRIC }]);
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.refused[0].why, /match/);

  const noQuote = collectClaims([{ claim: 'x', source_url: DOI, source_title: 'RK', retrieved_at: 1796500000000, metric: { ...RK_METRIC, quote: '' } }]);
  assert.equal(noQuote.ok, false);
  assert.match(noQuote.refused[0].why, /quote/);
});

test('fact 6 — the chart step renders one SVG per metric citation and refuses the run on a broken metric', () => {
  const ok = renderChartsForCitations([
    { n: 1, claim: 'a', source_url: 'https://example.com/a' },
    { n: 2, claim: 'b 56%', source_url: DOI, metric: RK_METRIC },
  ]);
  assert.equal(ok.ok, true, ok.why);
  assert.equal(ok.charts.length, 1, 'only the metric citation gets a chart');
  assert.equal(ok.charts[0].n, 2);
  assert.ok(ok.charts[0].svg.includes('<svg'));

  const broken = renderChartsForCitations([{ n: 1, claim: 'b 56%', source_url: DOI, metric: { ...RK_METRIC, value: 'lots' } }]);
  assert.equal(broken.ok, false);
  assert.match(broken.why, /value/);
});
