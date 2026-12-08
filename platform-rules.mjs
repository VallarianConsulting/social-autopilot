// Content Loop: per-platform rules for `tune`, enforced IN CODE on whatever the model returns. A model's claim that
// it followed the rules is worth nothing; this file counts.

const HASHTAG = /#[\p{L}\p{N}_]+/gu;
export const hashtagsOf = (t) => String(t).match(HASHTAG) ?? [];
const urlsOf = (t) => String(t).match(/https?:\/\/[^\s)]+/g) ?? [];

/** Text before the first hashtag, and whether everything from the first hashtag on is hashtags only. */
function splitTail(text) {
  const i = text.search(HASHTAG);
  if (i < 0) return { body: text, tailOnlyTags: true };
  return { body: text.slice(0, i), tailOnlyTags: text.slice(i).replace(HASHTAG, '').trim() === '' };
}

export const PLATFORMS = {
  x: {
    describe: 'X post: at most 280 characters, the hook first, 0 to 2 hashtags.',
    check(text) {
      const why = [];
      if (text.length > 280) why.push(`x is over 280 characters (${text.length})`);
      if (/^\s*[#@]/.test(text)) why.push('x must open with the hook, not a hashtag or mention');
      const n = hashtagsOf(text).length;
      if (n > 2) why.push(`x allows at most 2 hashtags (got ${n})`);
      return why;
    },
  },
  linkedin: {
    describe: 'LinkedIn post: at most 3000 characters, short paragraphs separated by blank lines, ends with a question, exactly 3 hashtags in a final line.',
    check(text) {
      const why = [];
      if (text.length > 3000) why.push(`linkedin is over 3000 characters (${text.length})`);
      const { body, tailOnlyTags } = splitTail(text);
      const paras = body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
      if (paras.length < 2) why.push('linkedin needs at least 2 short paragraphs separated by blank lines');
      if (paras.some((p) => p.length > 400)) why.push('linkedin paragraphs must stay under 400 characters');
      if (!paras.length || !paras[paras.length - 1].endsWith('?')) why.push('linkedin must end with a question before the hashtags');
      const n = hashtagsOf(text).length;
      if (n !== 3) why.push(`linkedin needs exactly 3 hashtags (got ${n})`);
      if (!tailOnlyTags) why.push('linkedin hashtags must be in a final block with nothing after them');
      return why;
    },
  },
  instagram: {
    describe: 'Instagram caption: at most 2200 characters, the hook inside the first 125 characters (no hashtags there), 5 to 10 hashtags at the very end.',
    check(text) {
      const why = [];
      if (text.length > 2200) why.push(`instagram caption is over 2200 characters (${text.length})`);
      const head = text.slice(0, 125);
      if (hashtagsOf(head).length) why.push('instagram hook (first 125 characters) must not contain hashtags');
      if (head.trim().length < 20) why.push('instagram needs a real hook in the first 125 characters');
      const n = hashtagsOf(text).length;
      if (n < 5 || n > 10) why.push(`instagram needs 5 to 10 hashtags (got ${n})`);
      if (!splitTail(text).tailOnlyTags) why.push('instagram hashtags must all sit at the end');
      return why;
    },
  },
  facebook: {
    describe: 'Facebook post: at most 500 characters, conversational, includes the source link as a plain URL.',
    check(text, { allowedUrls = [] } = {}) {
      const why = [];
      if (text.length > 500) why.push(`facebook is over 500 characters (${text.length})`);
      if (!urlsOf(text).some((u) => allowedUrls.includes(u))) why.push('facebook post must include one of the cited source links as a plain URL');
      return why;
    },
  },
};
