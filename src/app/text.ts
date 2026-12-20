const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'vs', 'via', 'with']);

// Common marketing and tech terms people type in lowercase.
const KNOWN_CASING = new Map(
  ['SEO', 'SEM', 'PPC', 'CRO', 'CRM', 'CMS', 'SaaS', 'AI', 'LLM', 'API', 'ROI', 'KPI', 'UX', 'UI', 'B2B', 'B2C', 'HR', 'VPN'].map(
    term => [term.toLowerCase(), term] as const
  )
);

/**
 * Title-cases a keyword for use inside generated titles.
 * Words that already contain a capital (SEO, iPhone, HubSpot) are left alone.
 */
export function toTitleCase(text: string): string {
  return text
    .trim()
    .split(/\s+/)
    .map((word, i) => {
      if (/[A-Z]/.test(word)) return word;
      const known = KNOWN_CASING.get(word);
      if (known) return known;
      if (i > 0 && SMALL_WORDS.has(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase();
}

/** Strips "Complete guide to…" style prefixes from a pillar title someone typed. */
export function keywordFromPillarTitle(title: string): string {
  return title.replace(/^(complete guide to|ultimate guide to|guide to|everything about)\s*/i, '').trim() || title;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Loose title identity for duplicate checks: case, punctuation and spacing ignored. */
export function titleKey(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
