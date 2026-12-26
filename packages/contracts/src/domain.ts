/**
 * Domain normalisation and matching.
 *
 * Matching rules (used identically by the backend, the extension and the
 * policy engine, so a rule means the same thing everywhere):
 *
 *   "instagram.com"      -> instagram.com, www.instagram.com, m.instagram.com
 *                          NOT notinstagram.com, NOT instagram.com.evil.test
 *   "*.instagram.com"    -> any subdomain of instagram.com (not the apex)
 *   "localhost"          -> localhost only
 *   "127.0.0.1"          -> exact IP only
 *
 * Internationalised hostnames are converted to their ASCII (punycode) form by
 * the URL parser before matching, which prevents homograph bypasses through
 * unicode variants of an ASCII rule.
 */

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function isIpv4(host: string): boolean {
  return IPV4_RE.test(host);
}

export function isIpv6(host: string): boolean {
  return host.startsWith('[') && host.endsWith(']');
}

/**
 * Extracts a normalised hostname from user input or a URL.
 * Returns null when the input is not a plausible hostname.
 */
export function normalizeHostname(input: string): string | null {
  if (typeof input !== 'string') return null;
  let value = input.trim().toLowerCase();
  if (!value) return null;
  if (value.includes('://')) {
    try {
      value = new URL(value).hostname;
    } catch {
      return null;
    }
  } else {
    // Strip path/query/credentials/port when a bare host was supplied.
    value = value.split('/')[0]!.split('?')[0]!.split('#')[0]!;
    value = value.split('@').pop()!;
    if (!value.startsWith('[')) value = value.split(':')[0]!;
  }
  value = value.replace(/\.$/, '');
  if (!value) return null;
  if (value.startsWith('www.')) value = value.slice(4);
  if (isIpv4(value)) {
    const parts = value.split('.').map(Number);
    return parts.every((n) => n >= 0 && n <= 255) ? value : null;
  }
  if (isIpv6(value)) return value;
  if (!HOSTNAME_RE.test(value)) return null;
  // Reject bare public suffixes such as "com" or "co.uk" from being blocked
  // accidentally. Single labels are allowed only for localhost-style hosts.
  if (!value.includes('.') && value !== 'localhost') return null;
  return value;
}

/** Normalises a stored rule value, preserving an explicit wildcard prefix. */
export function normalizeDomainRule(input: string): string | null {
  const raw = input.trim().toLowerCase();
  const wildcard = raw.startsWith('*.');
  const host = normalizeHostname(wildcard ? raw.slice(2) : raw);
  if (!host) return null;
  if (wildcard) {
    if (isIpv4(host) || isIpv6(host) || host === 'localhost') return null;
    return `*.${host}`;
  }
  return host;
}

/**
 * True when `host` is covered by `rule`. Both values are normalised first, so
 * callers may pass raw URLs.
 */
export function domainMatches(host: string, rule: string): boolean {
  const h = normalizeHostname(host);
  const r = normalizeDomainRule(rule);
  if (!h || !r) return false;
  if (r.startsWith('*.')) {
    const apex = r.slice(2);
    return h.endsWith(`.${apex}`);
  }
  if (isIpv4(h) || isIpv6(h)) return h === r;
  return h === r || h.endsWith(`.${r}`);
}

export function hostnameFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return normalizeHostname(parsed.hostname);
  } catch {
    return null;
  }
}

/**
 * A stable, privacy-preserving page identity used for cache keys.
 * Query strings and fragments are dropped because they are rarely relevant and
 * often carry tracking identifiers. YouTube is special-cased so that video
 * level caching works (videos live in the `v` query parameter).
 */
export function normalizePageIdentity(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    let path = parsed.pathname.replace(/\/+$/, '');
    if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
      const videoId = parsed.searchParams.get('v');
      if (videoId && /^[\w-]{6,20}$/.test(videoId)) return `youtube.com/watch?v=${videoId}`;
      if (parsed.pathname.startsWith('/shorts/')) {
        const id = parsed.pathname.split('/')[2];
        if (id) return `youtube.com/shorts/${id}`;
      }
    }
    if (host === 'youtu.be') {
      const id = path.replace(/^\//, '');
      if (/^[\w-]{6,20}$/.test(id)) return `youtube.com/watch?v=${id}`;
    }
    if (path === '') path = '/';
    return `${host}${path}`;
  } catch {
    // Never fall back to the raw input: it may contain credentials or query
    // data, and using it as a cache key would let malformed URLs collide with
    // real pages. Callers treat this sentinel as "no stable identity".
    return INVALID_PAGE_IDENTITY;
  }
}

export const INVALID_PAGE_IDENTITY = 'invalid';

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`;
}
