// Header image card: one SVG per article (title plus brand), pure string building like charts.mjs, no network.
// PNG rasterising goes through an injected `rasterize(svg) -> Buffer`. The default tries a dynamic import of
// `sharp`; if it is not installed the step REFUSES with a clear message. It never fakes an image.

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function wrap(text, maxChars, maxLines) {
  const lines = [];
  let cur = '';
  for (const w of String(text).trim().split(/\s+/)) {
    if (cur && (cur + ' ' + w).length > maxChars) { lines.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].replace(/.{0,1}$/, '') + '…';
    return kept;
  }
  return lines;
}

export function renderHeaderCard({ title, brand = '', width = 1200, height = 630, colors = { bg: '#0f172a', fg: '#f8fafc', accent: '#0ea5e9' } } = {}) {
  if (!String(title ?? '').trim()) return { ok: false, why: 'no title: a header card needs the article title' };
  const lines = wrap(title, 28, 4);
  const size = lines.length > 3 ? 56 : 68;
  const startY = Math.round(height / 2 - ((lines.length - 1) * size * 1.2) / 2);
  const tspans = lines.map((l, i) => `<tspan x="80" y="${Math.round(startY + i * size * 1.2)}">${esc(l)}</tspan>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}">`
    + `<rect width="${width}" height="${height}" fill="${colors.bg}"/>`
    + `<rect x="80" y="70" width="120" height="8" fill="${colors.accent}"/>`
    + `<text font-family="Helvetica, Arial, sans-serif" font-size="${size}" font-weight="700" fill="${colors.fg}">${tspans}</text>`
    + (brand ? `<text x="80" y="${height - 70}" font-family="Helvetica, Arial, sans-serif" font-size="32" fill="${colors.accent}">${esc(brand)}</text>` : '')
    + `</svg>`;
  return { ok: true, svg, width, height };
}

// The default renderer is @resvg/resvg-js, the content loop's declared dependency (media.mjs draws the social
// cards with it). `sharp` was never declared, so a default that needed it refused on every box that installs
// from package.json. `loadSharp` stays injectable for callers and tests that pass it.
const defaultLoadRenderer = async () => {
  const { Resvg } = await import('@resvg/resvg-js');
  return (svg) => new Resvg(svg).render().asPng();
};

/** SVG -> PNG Buffer. Injected `rasterize(svg)` wins; then an injected `loadSharp`; then resvg; otherwise a loud refusal. */
export async function rasterizeHeaderCard({ svg, rasterize = null, loadSharp = null, loadRenderer = defaultLoadRenderer }) {
  try {
    if (typeof rasterize === 'function') {
      const png = await rasterize(svg);
      if (!Buffer.isBuffer(png) || png.length === 0) return { ok: false, why: 'the rasterizer returned no image bytes' };
      return { ok: true, png };
    }
    if (typeof loadSharp === 'function') {
      let sharp;
      try { sharp = await loadSharp(); } catch (e) {
        return { ok: false, why: `no rasterizer: pass rasterize(svg)->Buffer or install the "sharp" package (${String(e.message ?? e).slice(0, 120)}); refusing rather than faking an image` };
      }
      return { ok: true, png: await sharp(Buffer.from(svg)).png().toBuffer() };
    }
    let render;
    try { render = await loadRenderer(); } catch (e) {
      return { ok: false, why: `no rasterizer: @resvg/resvg-js is not installed (run npm i in machinery/content-loop) (${String(e.message ?? e).slice(0, 120)}); refusing rather than faking an image` };
    }
    const png = Buffer.from(render(svg));
    if (png.length === 0) return { ok: false, why: 'the rasterizer returned no image bytes' };
    return { ok: true, png };
  } catch (e) {
    return { ok: false, why: `rasterising failed: ${String(e.message ?? e).slice(0, 200)}` };
  }
}
