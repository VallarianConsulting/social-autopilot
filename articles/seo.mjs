// the SEO pass and the links (spec line 10: "SEO pass + links"). Limits are the ones a search result
// actually truncates at, so a title that survives this pass survives the snippet.

export const TITLE_MAX = 60;
export const DESC_MAX = 155;
// a brand whose blog route does not exist yet carries this marker as its canonical base.
// It REFUSES the run instead of guessing a URL — guessing is how today's two drafts shipped root canonicals
// that 404 (Acme's posts live at /blog/<slug>; the Globex has no blog route at all yet).
export const CANONICAL_TBD = 'TBD: needs a blog route';

// Each site decides whether its post URLs end in a slash, and the canonical must be the exact URL the site serves
// as canonical, or search engines and the Medium import see two URLs for one article. Measured 2026-12-07 from
// each live page's own <link rel="canonical">: the site's generator (the site repo's scripts/build-blog.mjs)
// emits /vallarian/blog/<slug>/ ; acme.example emits /blog/<slug> with no slash. Globex Gallery has no blog
// route yet (TBD). An unlisted base keeps the no-slash form unless the brand config says otherwise.
export const ROUTE_TRAILING_SLASH = {
  'https://www.vallaryn.com/vallarian/blog': true,
  'https://www.acme.example/blog': false,
};

/** The canonical URL a post with this slug is served at under this blog base. */
export function canonicalFor(base, slug, trailingSlash) {
  const b = String(base).trim().replace(/\/+$/, '');
  const slash = typeof trailingSlash === 'boolean' ? trailingSlash : (ROUTE_TRAILING_SLASH[b] ?? false);
  return `${b}/${slug}${slash ? '/' : ''}`;
}

const slugify = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export function seoPass({ title, description, site, slug, trailingSlash }) {
  const t = String(title ?? '');
  const d = String(description ?? '');
  if (!t || t.length > TITLE_MAX) return { ok: false, why: `the title must be 1-${TITLE_MAX} characters; this one is ${t.length}` };
  if (!d || d.length > DESC_MAX) return { ok: false, why: `the meta description must be 1-${DESC_MAX} characters; this one is ${d.length}` };
  if (!site) return { ok: false, why: 'the SEO pass needs the site origin to build a canonical link' };
  // The canonical-route rule: the base must be an http(s) URL CARRYING a path — the
  // blog route — or the explicit TBD marker. A bare origin is the bug class: https://host/<slug> is a route
  // that does not exist, and an article's canonical that 404s poisons the Medium import and the index alike.
  const s0 = String(site).trim();
  if (s0 === CANONICAL_TBD || /^TBD\b/i.test(s0)) {
    return { ok: false, why: `the brand has no blog route yet ("${s0}") — refusing to guess a canonical; build the route, then set the brand's canonical base to it` };
  }
  let u;
  try { u = new URL(s0); } catch { return { ok: false, why: `the canonical base "${s0}" is not a URL` }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, why: `the canonical base "${s0}" must be an http(s) URL` };
  const base = s0.replace(/\/+$/, '');
  if (!new URL(base).pathname.replace(/\/+$/, '')) {
    return { ok: false, why: `the canonical base "${s0}" is a bare origin — a root canonical is the bug class (the route does not exist); the base must carry the blog route, e.g. https://host/blog` };
  }
  const s = slug || slugify(t);
  if (!s) return { ok: false, why: 'the title yields no slug; a URL needs words' };
  return {
    ok: true,
    title: t,
    description: d,
    slug: s,
    canonical: canonicalFor(base, s, trailingSlash),
  };
}
