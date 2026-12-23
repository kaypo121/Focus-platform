import { describe, expect, it } from 'vitest';
import { hasSufficientPageEvidence } from './signal-sufficiency';

const page = (signal: {
  title?: string;
  textExtract?: string;
  video?: { videoId?: string; title?: string; channel?: string; description?: string };
}) => ({ url: 'https://example.com/', ...signal });

describe('hasSufficientPageEvidence', () => {
  it('rejects completely empty signals', () => {
    expect(hasSufficientPageEvidence(page({}))).toBe(false);
    expect(hasSufficientPageEvidence(page({ title: '   ', textExtract: '\n' }))).toBe(false);
  });

  it('does not treat the domain or path as evidence', () => {
    expect(hasSufficientPageEvidence(page({}))).toBe(false);
  });

  it('rejects generic metadata with no supporting content', () => {
    expect(hasSufficientPageEvidence(page({ title: 'Welcome', textExtract: 'A website.' }))).toBe(false);
    expect(hasSufficientPageEvidence(page({ title: 'Explore' }))).toBe(false);
    expect(hasSufficientPageEvidence(page({ title: 'Homepage' }))).toBe(false);
  });

  it('rejects a bare video id or channel-only metadata', () => {
    expect(hasSufficientPageEvidence(page({ video: { videoId: 'unknown' } }))).toBe(false);
    expect(hasSufficientPageEvidence(page({ video: { videoId: 'abc', channel: 'Code Academy' } }))).toBe(false);
  });

  it('accepts a meaningful title without a description', () => {
    expect(hasSufficientPageEvidence(page({ title: 'React' }))).toBe(true);
    expect(hasSufficientPageEvidence(page({ title: 'Explore reels' }))).toBe(true);
  });

  it('accepts meaningful extracted text even with a generic title', () => {
    expect(
      hasSufficientPageEvidence(page({ title: 'Welcome', textExtract: 'Learn algebra with worked examples.' })),
    ).toBe(true);
  });

  it('accepts meaningful video metadata', () => {
    expect(
      hasSufficientPageEvidence(page({ video: { videoId: 'italian1', title: 'Authentic Italian Cooking Tutorial' } })),
    ).toBe(true);
    expect(
      hasSufficientPageEvidence(page({ video: { videoId: 'math01', description: 'A lesson on limits with worked examples.' } })),
    ).toBe(true);
  });

  it('does not reject contradictory or mixed signals; the prompt must handle them', () => {
    expect(
      hasSufficientPageEvidence(
        page({ title: 'Learn React in 10 Minutes', textExtract: 'Celebrity gossip and relationship rumors.' }),
      ),
    ).toBe(true);
    expect(
      hasSufficientPageEvidence(page({ title: 'Python Tutorial + Funny Cat Compilation' })),
    ).toBe(true);
  });
});
