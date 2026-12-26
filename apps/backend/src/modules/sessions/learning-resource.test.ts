import { describe, expect, it } from 'vitest';
import { normalizePageIdentity } from '@focusguard/contracts';
import { normalizeLearningResource } from './sessions.service';

describe('normalizeLearningResource', () => {
  it('turns a bare domain or root URL into a domain allow rule', () => {
    expect(normalizeLearningResource({ value: 'KhanAcademy.org' })).toEqual({
      kind: 'domain',
      value: 'khanacademy.org',
      label: 'khanacademy.org',
    });
    expect(normalizeLearningResource({ value: 'https://www.youtube.com/', label: 'YouTube' })).toEqual({
      kind: 'domain',
      value: 'youtube.com',
      label: 'YouTube',
    });
  });

  it('keeps a full page link as the exact normalised page identity', () => {
    const input = { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s', label: 'Lecture' };
    const normalized = normalizeLearningResource(input);
    expect(normalized).toEqual({
      kind: 'page',
      value: 'youtube.com/watch?v=dQw4w9WgXcQ',
      label: 'Lecture',
    });
    expect(normalized.value).toBe(
      normalizePageIdentity('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s'),
    );
  });

  it('does not allow an entire shared platform for a single page link', () => {
    expect(normalizeLearningResource({ value: 'https://platform.example/course/module-1?utm=1' })).toEqual({
      kind: 'page',
      value: 'platform.example/course/module-1',
      label: 'platform.example/course/module-1',
    });
  });

  it('rejects invalid or non-http resources', () => {
    for (const value of ['not a valid link', 'ftp://example.com/file', 'javascript:alert(1)', '']) {
      expect(() => normalizeLearningResource({ value })).toThrow(/valid|Enter|http/i);
    }
  });

  it('caps labels to the signed policy limit', () => {
    const normalized = normalizeLearningResource({ value: 'docs.example', label: 'x'.repeat(200) });
    expect(normalized.label).toHaveLength(120);
  });
});
