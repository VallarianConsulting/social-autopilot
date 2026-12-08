// Content Loop: example brand-voice configs. A brand is plain data handed to `draft`: name, tone, audience, banned
// words. These are examples; real values live with the lane that runs the brand.

export const BRANDS = {
  acme: {
    name: 'Acme Courses',
    tone: 'friendly, encouraging, practical; a patient tutor who celebrates small wins',
    audience: 'adults learning a new language who want to speak with confidence',
    banned_words: ['guaranteed', 'fluent in days', 'hack', 'effortless'],
  },
  vallarian: {
    name: 'Vallarian',
    tone: 'plain-spoken, concrete, no hype; an engineer explaining to a busy owner what it means for their business',
    audience: 'small business owners who want practical AI engineering without jargon',
    ai_topics: true, // its subject is AI work: may name third-party AI tools (never our own agents)
    banned_words: ['revolutionary', 'game-changer', 'synergy', 'unlock', 'disrupt', 'leverage'],
  },
  globex: {
    name: 'Globex Gallery',
    tone: 'warm, visual, quietly confident; speaks about art and rooms rather than features',
    audience: 'people who love art and want it on their walls and in their homes',
    banned_words: ['cheap', 'bargain', 'must-have', 'viral'],
  },
};

export function getBrand(key) {
  return BRANDS[String(key ?? '').toLowerCase()] ?? null;
}
