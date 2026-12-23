import type { PageSignals } from './messages';

/**
 * Conservative "did the page identify itself yet?" check for the content script.
 *
 * This is not a decision authority: the backend guard and the signed policy
 * engine still decide whether a page is classifiable or blocked. It only stops
 * the content script from sending a once-only snapshot taken while a search
 * destination is still showing a placeholder title.
 */
const GENERIC_VALUES = new Set([
  '',
  'a website',
  'about',
  'browse',
  'content',
  'dashboard',
  'explore',
  'feed',
  'free games',
  'home',
  'homepage',
  'hot posts',
  'index',
  'new tab',
  'page',
  'post',
  'search results',
  'untitled',
  'video',
  'welcome',
]);

function clean(value: string | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function normalise(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function isMeaningfulTitle(value: string): boolean {
  return value.length >= 3 && !GENERIC_VALUES.has(normalise(value));
}

function isMeaningfulText(value: string): boolean {
  return value.length >= 12 && !GENERIC_VALUES.has(normalise(value));
}

export function hasPageIdentitySignals(signals: PageSignals): boolean {
  if (isMeaningfulTitle(clean(signals.title))) return true;
  if (isMeaningfulText(clean(signals.textExtract))) return true;
  const video = signals.video;
  if (!video) return false;
  return isMeaningfulTitle(clean(video.title)) || isMeaningfulText(clean(video.description));
}

/**
 * Reads page signals again for a short, bounded window until the destination
 * supplies something a classifier can use. It never blocks on AI and never
 * sends page text anywhere: the extractor reads the same small fields as before.
 */
export async function waitForPageSignals(
  read: () => PageSignals,
  options: {
    maxAttempts?: number;
    intervalMs?: number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<PageSignals> {
  const maxAttempts = options.maxAttempts ?? 9;
  const intervalMs = options.intervalMs ?? 250;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let signals = read();
  for (let attempt = 1; attempt < maxAttempts && !hasPageIdentitySignals(signals); attempt += 1) {
    await sleep(intervalMs);
    signals = read();
  }
  return signals;
}
