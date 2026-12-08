// X adapter: builds the approved library entry the X posting script expects and runs it. The posting
// script lives OUTSIDE this repo: set X_POST_SCRIPT to its path. It must accept --dry-run (upload the
// media, print the body, no POST). The caller (send.mjs) only reaches here after publish() said ok, and
// runs the real post only when dryRun is false.
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const xPostScript = () => process.env.X_POST_SCRIPT ?? null;

export function buildXEntry(payload, approval) {
  const text = payload.captions?.x ?? null;
  return {
    id: payload.item_id,
    x_text: text,
    card_image_url: payload.media_by_network?.x ?? payload.media?.[0] ?? undefined,
    approved_by: `content-loop approval ${approval.id}`,
    approved_at: new Date(approval.approved_at).toISOString(),
  };
}

export function defaultRunXPost(args) {
  const script = xPostScript();
  if (!script) return Promise.resolve({ code: 1, out: 'X_POST_SCRIPT is not set (path to the X posting script)' });
  return new Promise((resolve) => {
    execFile('python3', ['-I', script, ...args], { timeout: 180000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, out: `${stdout}${stderr}` });
    });
  });
}

/** Writes the one-entry library to a temp file and runs x_post.py post <lib> <id> [--dry-run]. */
export async function postToX(entry, { dryRun = true, runXPost = defaultRunXPost } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'cl-x-'));
  const lib = join(d, 'library.json');
  writeFileSync(lib, JSON.stringify({ posts: [entry] }));
  const args = ['post', lib, entry.id, ...(dryRun ? ['--dry-run'] : [])];
  const r = await runXPost(args);
  return { ok: r.code === 0, out: r.out };
}
