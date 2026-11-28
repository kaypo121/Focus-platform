/**
 * Restriction categories and their domain mappings.
 *
 * These lists are deliberately curated and small: every domain becomes a
 * declarativeNetRequest rule in the browser, and Chrome caps dynamic rules at
 * 5000. A category list must stay well below that budget so several
 * categories can be active at once. The lists live in one shared module so the
 * backend, dashboard and extension always agree.
 */

export const RESTRICTION_CATEGORIES = ['social_media', 'games', 'streaming', 'shopping'] as const;
export type RestrictionCategory = (typeof RESTRICTION_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<RestrictionCategory, string> = {
  social_media: 'Social media',
  games: 'Games',
  streaming: 'Streaming',
  shopping: 'Shopping',
};

export const CATEGORY_DESCRIPTIONS: Record<RestrictionCategory, string> = {
  social_media: 'Feeds, stories and short-form video networks.',
  games: 'Browser games, game stores and gaming communities.',
  streaming: 'Video and music streaming entertainment.',
  shopping: 'Marketplaces and online stores.',
};

/**
 * Curated domain lists. Wildcards (`*.example.com`) cover subdomains.
 * Keep each list to the highest-traffic properties to respect the DNR budget.
 */
export const CATEGORY_DOMAINS: Record<RestrictionCategory, readonly string[]> = {
  social_media: [
    'facebook.com',
    'instagram.com',
    'tiktok.com',
    'x.com',
    'twitter.com',
    'snapchat.com',
    'reddit.com',
    'pinterest.com',
    'tumblr.com',
    'threads.net',
    'linkedin.com',
    'discord.com',
  ],
  games: [
    'roblox.com',
    'miniclip.com',
    'poki.com',
    'crazygames.com',
    'kongregate.com',
    'armorgames.com',
    'steampowered.com',
    'epicgames.com',
    'twitch.tv',
    'ign.com',
    'chess.com',
    'addictinggames.com',
  ],
  streaming: [
    'netflix.com',
    'hulu.com',
    'disneyplus.com',
    'primevideo.com',
    'max.com',
    'hbomax.com',
    'spotify.com',
    'soundcloud.com',
    'dailymotion.com',
    'vimeo.com',
    'crunchyroll.com',
    'bilibili.com',
  ],
  shopping: [
    'amazon.com',
    'ebay.com',
    'aliexpress.com',
    'alibaba.com',
    'etsy.com',
    'walmart.com',
    'target.com',
    'shein.com',
    'temu.com',
    'asos.com',
    'jumia.com',
    'flipkart.com',
  ],
};

/** Sites that must never be blocked by a category rule (mixed/utility sites). */
export const CATEGORY_EXCLUSIONS: readonly string[] = [
  'youtube.com',
  'google.com',
  'github.com',
  'stackoverflow.com',
  'wikipedia.org',
  'docs.python.org',
];

export function isRestrictionCategory(value: unknown): value is RestrictionCategory {
  return typeof value === 'string' && (RESTRICTION_CATEGORIES as readonly string[]).includes(value);
}

export function domainsForCategory(category: RestrictionCategory): string[] {
  return [...CATEGORY_DOMAINS[category]];
}

/** Expands a mixed set of domain and category restrictions into domain rules. */
export function expandRestrictions(
  rules: ReadonlyArray<{ kind: 'domain' | 'category'; value: string }>,
): string[] {
  const out = new Set<string>();
  for (const rule of rules) {
    if (rule.kind === 'domain') {
      out.add(rule.value);
    } else if (isRestrictionCategory(rule.value)) {
      for (const domain of CATEGORY_DOMAINS[rule.value]) out.add(domain);
    }
  }
  return [...out];
}
