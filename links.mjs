// Content Loop: link detection the way platforms linkify. A post may carry ONLY links the item cited; anything a
// platform would turn into a clickable link (scheme URLs of any scheme, www. hosts, bare domains, emails) that is
// not on the allowlist is refused. Fail-closed: when in doubt it counts as a link.

// Any alphabetic TLD counts (there are hundreds, and new ones appear); that over-refuses "great.Thanks", on purpose.
const SCHEME = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s<>"'`]+/gi;               // any scheme with //
const OPAQUE = /\b(?:mailto|tel|sms|javascript|data|file|magnet|skype|callto):[^\s<>"'`]+/gi;
const WWW = /\bwww\d{0,3}\.[^\s<>"'`]+/gi;
const BARE = new RegExp(`(?<![\\w@.-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,24}(?![a-z0-9-])(?::\\d+)?(?:[/?#][^\\s<>"'\`]*)?`, 'gi');
const EMAIL = /[^\s<>"'`@]+@(?:[a-z0-9-]+\.)+[a-z]{2,}/gi;
const TRAIL = /[.,;:!?)\]}>'"”’…]+$/;

/** Every link-like token in the text, trailing sentence punctuation trimmed. */
export function findLinks(text) {
  let t = String(text ?? '').normalize('NFKC').replace(/[。．｡]/g, '.');
  const found = [];
  for (const re of [SCHEME, OPAQUE, EMAIL, WWW, BARE]) {
    t = t.replace(re, (m) => { found.push(m.replace(TRAIL, '')); return ' '; });
  }
  return found.filter(Boolean);
}

/** Links in `text` that are not exactly one of `allowed` (compared as written, scheme and case included). */
export function disallowedLinks(text, allowed = []) {
  const ok = new Set(allowed.map((u) => String(u).trim()));
  return findLinks(text).filter((l) => !ok.has(l));
}
