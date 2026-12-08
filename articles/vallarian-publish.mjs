// the vallarian publish step. the article engine grows a third
// brand, "vallarian" (practical AI automation for small business), and its publish step opens a PR on
// the site repo adding the post — the MERGE of that PR is the approval gate. This module is the step.
//
// It writes the post in exactly the shape scripts/build-blog.mjs in the site repo consumes
// (vallarian/blog/posts/<slug>.json), runs that generator in the site repo, and opens a DRAFT PR. It publishes
// nothing itself: no merge, no deploy, no post — the draft PR and its Vercel preview are what the approver sees, and
// merging is his yes.
//
// Refusals are loud, lane-style: archived items, uncited items, and anything that is not a vallarian blog
// article (a acme canonical, the TBD marker, a non-article kind) never reach a PR. A dirty site tree is
// refused before a single file is written. Every shell command goes through the injected `run` so the tests
// never touch a real repo (fact 3 of the lane tests pins the sequence).
//
// THIS STEP RUNS WITH A TEAM-MEMBER GIT IDENTITY (gate note): Vercel refuses a commit whose author is
// not a team member, and the draft PR's preview is the one thing the approver reviews. Under a bot
// identity (or an identity we cannot confirm) nothing runs: the check is fail-closed and happens
// before a single command.
//
// Usage (CLI): node articles/vallarian-publish.mjs --item art-<slug>
//                [--site-repo ~/repos/<site-repo>] [--store ~/.content-loop/store.db]
//                [--dry-run] [--published-at YYYY-MM-DD]

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { openStore } from '../store.mjs';
import { canonicalFor } from './seo.mjs';

export const VALL_BASE = 'https://www.vallaryn.com/vallarian/blog';
export const SITE_REPO_DEFAULT = join(homedir(), 'repos', 'your-site-repo');
export const STORE_DEFAULT = join(homedir(), '.content-loop', 'store.db');
// A CI bot's git identity — the kind Vercel will not match to a team account. Set CI_BOT_EMAIL to
// your own bot address; the gate refuses commits made under it. Read lazily (at call time).
export const defaultBotEmail = () => process.env.CI_BOT_EMAIL ?? 'ci-bot@users.noreply.github.com';

const defaultRun = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { ...opts, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

/**
 * The store record of an article becomes the post-JSON the site generator consumes — same shape a human author
 * writes. Refuses: non-articles, archived items, anything without sourced citations, anything whose canonical
 * is not under the vallarian blog route (including the TBD marker), and empty bodies.
 */
export function postJsonFromRecord(record, { publishedAt } = {}) {
  if (!record || typeof record !== 'object') return { ok: false, why: 'no record to publish' };
  if (record.kind !== 'article') return { ok: false, why: `a ${record.kind} is not an article` };
  if (record.state === 'archived') return { ok: false, why: 'the item is archived — archived drafts are never published' };
  if (!['pending', 'approved'].includes(String(record.state))) {
    return { ok: false, why: `the item is in state "${record.state}" — only pending or approved articles publish` };
  }
  if (!Array.isArray(record.citations) || record.citations.length === 0) {
    return { ok: false, why: 'the article has no cited sources — nothing uncited reaches the page' };
  }
  const canonical = String(record.canonical_url ?? '');
  if (/^TBD\b/i.test(canonical)) {
    return { ok: false, why: `the brand has no blog route yet ("${canonical}") — refusing to guess a canonical` };
  }
  if (!canonical.startsWith(`${VALL_BASE}/`)) {
    return { ok: false, why: `the canonical "${canonical}" is not under the vallarian blog route (${VALL_BASE}/) — this publish step only publishes vallarian articles` };
  }
  if (!String(record.slug ?? '').trim() || !String(record.title ?? '').trim() || !String(record.body ?? '').trim()) {
    return { ok: false, why: 'the record is missing a slug, title, or body' };
  }
  const day = publishedAt ? String(publishedAt) : new Date().toISOString().slice(0, 10);
  return {
    ok: true,
    post: {
      slug: record.slug,
      title: record.title,
      description: record.description ?? '',
      date_published: day,
      date_modified: day,
      brand: 'vallarian',
      body: record.body,
      citations: record.citations,
    },
  };
}

/**
 * Publish one store item as a draft PR on the site repo. `run(cmd, args, {cwd})` is injected (the tests use a
 * recorder); `dryRun` plans and returns the post without writing a file or shelling out once.
 */
export function publishItem({ store, itemId, siteRepo, run = defaultRun, publishedAt, dryRun = false }) {
  const item = store.readItem(itemId);
  if (!item) return { ok: false, why: `no item "${itemId}" in the store` };
  if (item.kind !== 'article') return { ok: false, why: `${itemId} is a ${item.kind}, not an article` };
  const out = postJsonFromRecord(item.record, { publishedAt });
  if (!out.ok) return out;
  const post = out.post;

  const branch = `post/${post.slug}`;
  const canonical = canonicalFor(VALL_BASE, post.slug);
  const commitMsg = `Vallarian blog: ${post.title} — article engine draft for review`;
  const prBody = [
    post.description,
    '',
    `Canonical: ${canonical}`,
    `Item: ${itemId} (content_hash ${String(item.record.content_hash ?? '').slice(0, 16)}…)`,
    '',
    'Generated by the article engine: the post file is vallarian/blog/posts/' + post.slug + '.json and the page, feed.xml and sitemap.xml were rebuilt with scripts/build-blog.mjs.',
    '**DRAFT — merge is the approval.** The Vercel preview on this PR is what the approver reviews; nothing goes live without their merge.',
  ].join('\n');

  // The GitHub repo the draft PR targets. The dry-run plan shows a placeholder; the live path
  // requires SITE_GH_REPO (fail-closed gate below).
  const ghRepo = process.env.SITE_GH_REPO ?? 'your-org/your-site';

  const steps = [
    ['git', ['fetch', 'origin'], siteRepo],
    ['git', ['status', '--porcelain'], siteRepo],
    ['git', ['checkout', '-b', branch, 'origin/main'], siteRepo],
    ['node', ['scripts/build-blog.mjs'], siteRepo],
    ['git', ['add', 'vallarian/blog', 'feed.xml', 'sitemap.xml'], siteRepo],
    ['git', ['commit', '-m', commitMsg], siteRepo],
    ['git', ['push', '-u', 'origin', branch], siteRepo],
    ['gh', ['pr', 'create', '--repo', ghRepo, '--base', 'main', '--head', branch, '--draft', '--title', post.title, '--body', prBody], siteRepo],
  ];

  if (dryRun) {
    return { ok: true, dry_run: true, post, branch, canonical, planned: steps.map(([c, a]) => `${c} ${a.join(' ')}`) };
  }

  if (!process.env.SITE_GH_REPO) {
    return { ok: false, why: 'SITE_GH_REPO is not set (the GitHub repo the draft PR targets, e.g. org/site)' };
  }

  const step = (cmd, args, opts) => {
    try {
      return run(cmd, args, opts);
    } catch (e) {
      return { failed: `${cmd} ${args.join(' ')}: ${String(e.message ?? e).slice(0, 300)}` };
    }
  };

  // Fail-closed identity gate: Vercel refuses a commit whose author
  // is not a team member, so a commit made under a bot identity would block the draft PR's preview —
  // the one thing the approver reviews. This step must run with a team-member git identity.
  const idCheck = step('git', ['config', 'user.email'], { cwd: siteRepo });
  if (idCheck?.failed) {
    return { ok: false, why: `cannot confirm the git identity in the site repo — refusing to run under an unknown commit author (Vercel refuses a commit whose author is not a team member): ${idCheck.failed}` };
  }
  const who = String(idCheck).trim();
  if (!who) {
    return { ok: false, why: 'the site repo has no git identity (user.email unset) — refusing: run this step with a team-member git identity (Vercel refuses a commit whose author is not a team member)' };
  }
  if (who.toLowerCase() === defaultBotEmail().toLowerCase()) {
    return { ok: false, why: `the site repo's git identity is a bot identity (${who}) — Vercel blocks the draft PR's preview for a commit author it cannot match to a team account; run this step with a team-member git identity` };
  }

  const fetched = step('git', ['fetch', 'origin'], { cwd: siteRepo });
  if (fetched?.failed) return { ok: false, why: fetched.failed };
  const status = step('git', ['status', '--porcelain'], { cwd: siteRepo });
  if (status?.failed) return { ok: false, why: status.failed };
  if (String(status).trim()) {
    return { ok: false, why: `the site repo tree is dirty — refusing to publish over uncommitted changes: ${String(status).trim().slice(0, 200)}` };
  }
  const co = step('git', ['checkout', '-b', branch, 'origin/main'], { cwd: siteRepo });
  if (co?.failed) return { ok: false, why: `${co.failed} (branch ${branch} may already exist)` };

  const postFile = join(siteRepo, 'vallarian', 'blog', 'posts', `${post.slug}.json`);
  mkdirSync(dirname(postFile), { recursive: true });
  writeFileSync(postFile, JSON.stringify(post, null, 2) + '\n');

  const gen = step('node', ['scripts/build-blog.mjs'], { cwd: siteRepo });
  if (gen?.failed) return { ok: false, why: gen.failed };
  for (const [cmd, args] of [
    ['git', ['add', 'vallarian/blog', 'feed.xml', 'sitemap.xml']],
    ['git', ['commit', '-m', commitMsg]],
    ['git', ['push', '-u', 'origin', branch]],
    ['gh', ['pr', 'create', '--repo', ghRepo, '--base', 'main', '--head', branch, '--draft', '--title', post.title, '--body', prBody]],
  ]) {
    const r = step(cmd, args, { cwd: siteRepo });
    if (r?.failed) return { ok: false, why: r.failed };
  }
  return { ok: true, item_id: itemId, slug: post.slug, branch, canonical, post_file: postFile };
}

// CLI
if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
  };
  const itemId = arg('item', null);
  if (!itemId) {
    console.error('usage: vallarian-publish.mjs --item art-<slug> [--site-repo <path>] [--store <path>] [--dry-run] [--published-at YYYY-MM-DD]');
    process.exit(2);
  }
  const store = openStore(arg('store', STORE_DEFAULT));
  const out = publishItem({
    store,
    itemId,
    siteRepo: arg('site-repo', SITE_REPO_DEFAULT),
    publishedAt: arg('published-at', null),
    dryRun: argv.includes('--dry-run'),
  });
  store.close();
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
}
