import { describe, expect, it } from 'vitest';
import type { PageSignals } from './messages';
import { hasPageIdentitySignals, waitForPageSignals } from './page-signals';

const page = (signal: Partial<PageSignals> = {}): PageSignals => ({ url: 'https://example.com/', ...signal });

describe('hasPageIdentitySignals', () => {
  it('rejects placeholder titles and extracts', () => {
    expect(hasPageIdentitySignals(page({ title: 'Home' }))).toBe(false);
    expect(hasPageIdentitySignals(page({ title: 'Welcome', textExtract: 'A website.' }))).toBe(false);
    expect(hasPageIdentitySignals(page({ title: '', video: { videoId: 'unknown' } }))).toBe(false);
  });

  it('accepts meaningful titles and extracts', () => {
    expect(hasPageIdentitySignals(page({ title: 'Play Free Online Games' }))).toBe(true);
    expect(hasPageIdentitySignals(page({ title: 'Home', textExtract: 'Thousands of games to play instantly.' }))).toBe(true);
    expect(hasPageIdentitySignals(page({ video: { videoId: 'abc123', title: 'React Hooks Explained' } }))).toBe(true);
  });
});

describe('waitForPageSignals', () => {
  it('returns immediately once a page identifies itself', async () => {
    const signals = page({ title: 'The Python Tutorial' });
    let reads = 0;
    const result = await waitForPageSignals(() => {
      reads += 1;
      return signals;
    });
    expect(result).toBe(signals);
    expect(reads).toBe(1);
  });

  it('re-reads late metadata before the page is judged', async () => {
    const states = [
      page({ title: 'Home' }),
      page({ title: 'Home', textExtract: 'Free games' }),
      page({
        title: 'Play Free Online Games - Action, Puzzle & Arcade',
        textExtract: 'Play thousands of free online games instantly in your browser.',
      }),
    ];
    let reads = 0;
    const result = await waitForPageSignals(() => states[Math.min(reads, states.length - 1)]!, {
      sleep: async () => {
        reads += 1;
      },
    });
    expect(result.title).toContain('Play Free Online Games');
    expect(reads).toBe(2);
  });

  it('stops waiting at the bounded limit when metadata never settles', async () => {
    let reads = 0;
    await waitForPageSignals(() => {
      reads += 1;
      return page({ title: 'Home' });
    }, { maxAttempts: 4, sleep: async () => undefined });
    expect(reads).toBe(4);
  });
});
