import { describe, expect, it } from 'vitest';
import { domainMatches, normalizeDomainRule, normalizeHostname, normalizePageIdentity } from './domain';

describe('normalizeHostname', () => {
  it('normalises URLs, ports and casing', () => {
    expect(normalizeHostname('https://WWW.Instagram.com:443/path?x=1')).toBe('instagram.com');
    expect(normalizeHostname('instagram.com')).toBe('instagram.com');
    expect(normalizeHostname('  instagram.com/path  ')).toBe('instagram.com');
    expect(normalizeHostname('user:pass@instagram.com:8080')).toBe('instagram.com');
  });

  it('rejects junk and bare public suffixes', () => {
    expect(normalizeHostname('')).toBeNull();
    expect(normalizeHostname('not a domain')).toBeNull();
    expect(normalizeHostname('com')).toBeNull();
    expect(normalizeHostname('javascript:alert(1)')).toBeNull();
  });

  it('keeps localhost and IP literals', () => {
    expect(normalizeHostname('localhost:3000')).toBe('localhost');
    expect(normalizeHostname('127.0.0.1:8080')).toBe('127.0.0.1');
    expect(normalizeHostname('999.1.1.1')).toBeNull();
  });
});

describe('domainMatches', () => {
  it('matches apex and subdomains only', () => {
    expect(domainMatches('instagram.com', 'instagram.com')).toBe(true);
    expect(domainMatches('www.instagram.com', 'instagram.com')).toBe(true);
    expect(domainMatches('m.instagram.com', 'https://instagram.com/')).toBe(true);
    expect(domainMatches('notinstagram.com', 'instagram.com')).toBe(false);
    expect(domainMatches('instagram.com.evil.test', 'instagram.com')).toBe(false);
    expect(domainMatches('evil.test/?redirect=instagram.com', 'instagram.com')).toBe(false);
  });

  it('supports explicit wildcards', () => {
    expect(domainMatches('a.b.instagram.com', '*.instagram.com')).toBe(true);
    expect(domainMatches('instagram.com', '*.instagram.com')).toBe(false);
  });

  it('handles IPs exactly', () => {
    expect(domainMatches('127.0.0.1', '127.0.0.1')).toBe(true);
    expect(domainMatches('127.0.0.2', '127.0.0.1')).toBe(false);
  });
});

describe('normalizeDomainRule', () => {
  it('normalises user input', () => {
    expect(normalizeDomainRule(' https://www.Netflix.com/browse ')).toBe('netflix.com');
    expect(normalizeDomainRule('*.YouTube.com')).toBe('*.youtube.com');
    expect(normalizeDomainRule('com')).toBeNull();
  });
});

describe('normalizePageIdentity', () => {
  it('drops query strings and tracking params', () => {
    expect(normalizePageIdentity('https://docs.python.org/3/tutorial/?utm_source=x')).toBe(
      'docs.python.org/3/tutorial',
    );
  });

  it('keeps YouTube video identity', () => {
    expect(normalizePageIdentity('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s')).toBe(
      'youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(normalizePageIdentity('https://youtu.be/dQw4w9WgXcQ')).toBe('youtube.com/watch?v=dQw4w9WgXcQ');
    expect(normalizePageIdentity('https://youtube.com/shorts/abc123XYZ')).toBe('youtube.com/shorts/abc123XYZ');
  });

  it('separates different YouTube videos', () => {
    expect(normalizePageIdentity('https://youtube.com/watch?v=aaaaaaaaaaa')).not.toBe(
      normalizePageIdentity('https://youtube.com/watch?v=bbbbbbbbbbb'),
    );
  });

  it('never echoes malformed input containing credentials or query data', () => {
    expect(normalizePageIdentity('not a url https://user:secret@example.com/?token=abc')).toBe('invalid');
    expect(normalizePageIdentity('')).toBe('invalid');
  });
});
