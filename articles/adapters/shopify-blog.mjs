// Shopify blog adapter: Admin GraphQL articleCreate (2026-10), isPublished:false by default; isPublished:true is
// refused unless allowLive is set. Header card: stagedUploadsCreate -> POST the PNG -> fileCreate -> poll until the
// file is READY, and its URL becomes article.image.url. Gate order: see common.mjs (dry-run gate, send, THEN
// consume; a failed send, including the image upload, leaves the approval unspent).
//
// CLI: node shopify-blog.mjs --item art-<slug> --approval <id> --blog gid://shopify/Blog/... --shop x.myshopify.com
//        [--header-card] [--store path]     env: SHOPIFY_TOKEN, APPROVAL_KEY  (secrets never go on argv)
import { gatedSend, bodyToHtml, readBody } from './common.mjs';
import { renderHeaderCard, rasterizeHeaderCard } from '../header-card.mjs';
import { openStore } from '../../store.mjs';

export const API_VERSION = '2026-10';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const Q_ARTICLE = `mutation($article: ArticleCreateInput!) { articleCreate(article: $article) { article { id handle isPublished title } userErrors { field message } } }`;
const Q_STAGED = `mutation($input: [StagedUploadInput!]!) { stagedUploadsCreate(input: $input) { stagedTargets { url resourceUrl parameters { name value } } userErrors { field message } } }`;
const Q_FILE = `mutation($files: [FileCreateInput!]!) { fileCreate(files: $files) { files { id fileStatus } userErrors { field message } } }`;
const Q_NODE = `query($id: ID!) { node(id: $id) { ... on MediaImage { fileStatus image { url } } } }`;

export async function publishToShopifyBlog({ store, itemId, approval, key, fetch = globalThis.fetch, shop, token, blogId,
  isPublished = false, allowLive = false, authorName = 'Editorial', withHeaderCard = false, brand = '', rasterize = null, loadSharp, pollMs = 1500, pollTries = 20 }) {
  if (!shop || !token || !blogId) return { ok: false, why: 'shop, token and blogId are required' };
  if (isPublished !== false && !allowLive) return { ok: false, why: 'isPublished:true would go live: refused without an explicit allowLive flag' };
  const endpoint = `https://${shop}/admin/api/${API_VERSION}/graphql.json`;
  const gql = async (query, variables) => {
    const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token }, body: JSON.stringify({ query, variables }) });
    const j = await readBody(res);
    if (!res.ok) throw new Error(`Shopify HTTP ${res.status}`);
    if (j?.errors) throw new Error(`Shopify errors: ${JSON.stringify(j.errors).slice(0, 200)}`);
    return j?.data;
  };
  return gatedSend({ store, itemId, approval, key, send: async (record) => {
    let image;
    if (withHeaderCard) {
      const card = renderHeaderCard({ title: record.title, brand });
      if (!card.ok) return card;
      const png = await rasterizeHeaderCard({ svg: card.svg, rasterize, ...(loadSharp ? { loadSharp } : {}) });
      if (!png.ok) return png;
      const filename = `${record.slug}-header.png`;
      const st = await gql(Q_STAGED, { input: [{ resource: 'FILE', filename, mimeType: 'image/png', httpMethod: 'POST', fileSize: String(png.png.length) }] });
      const target = st?.stagedUploadsCreate?.stagedTargets?.[0];
      if (!target || st.stagedUploadsCreate.userErrors?.length) return { ok: false, why: `stagedUploadsCreate: ${JSON.stringify(st?.stagedUploadsCreate?.userErrors ?? 'no target')}` };
      const form = new FormData();
      for (const p of target.parameters) form.append(p.name, p.value);
      form.append('file', new Blob([png.png], { type: 'image/png' }), filename);
      const up = await fetch(target.url, { method: 'POST', body: form });
      if (!up.ok) return { ok: false, why: `staged upload HTTP ${up.status}` };
      const fc = await gql(Q_FILE, { files: [{ originalSource: target.resourceUrl, contentType: 'IMAGE', alt: record.title }] });
      const file = fc?.fileCreate?.files?.[0];
      if (!file || fc.fileCreate.userErrors?.length) return { ok: false, why: `fileCreate: ${JSON.stringify(fc?.fileCreate?.userErrors ?? 'no file')}` };
      let url = null;
      for (let i = 0; i < pollTries && !url; i++) {
        if (i) await sleep(pollMs);
        const n = (await gql(Q_NODE, { id: file.id }))?.node;
        if (n?.fileStatus === 'FAILED') return { ok: false, why: 'Shopify failed to process the header image' };
        if (n?.fileStatus === 'READY' && n.image?.url) url = n.image.url;
      }
      if (!url) return { ok: false, why: 'the header image never became READY' };
      image = { url, altText: record.title };
    }
    const article = { blogId, title: record.title, body: bodyToHtml(record), handle: record.slug, summary: record.description ?? '', isPublished,
      author: { name: authorName }, ...(image ? { image } : {}) };
    const data = await gql(Q_ARTICLE, { article });
    const made = data?.articleCreate;
    if (!made?.article || made.userErrors?.length) return { ok: false, why: `articleCreate: ${JSON.stringify(made?.userErrors ?? 'no article')}` };
    return { ok: true, result: { platform: 'shopify', id: made.article.id, handle: made.article.handle, isPublished: made.article.isPublished, image: image?.url ?? null } };
  } });
}

// CLI
if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
  const store = openStore(arg('store', `${process.env.HOME}/.content-loop/store.db`));
  const out = await publishToShopifyBlog({ store, itemId: arg('item'), approval: { id: arg('approval') }, key: process.env.APPROVAL_KEY,
    shop: arg('shop'), token: process.env.SHOPIFY_TOKEN, blogId: arg('blog'), withHeaderCard: argv.includes('--header-card'), brand: arg('brand', '') });
  store.close();
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
}
