import type { PageSignal } from '@focusguard/contracts';

/**
 * Deterministic pre-classification guard for genuinely empty or generic page
 * signals. This exists to stop the provider from inventing evidence when the
 * extension could only supply a host, a path, a bare video id or a placeholder
 * title. It is deliberately conservative: a meaningful title, extract or video
 * title/description is enough to proceed, and contradictory content is left to
 * the classifier prompt rather than rejected here.
 */
type EvidenceSignals = Pick<PageSignal, 'title' | 'textExtract' | 'video'>;

const GENERIC_VALUES = new Set([
  '',
  'a website',
  'about',
  'browse',
  'content',
  'dashboard',
  'explore',
  'feed',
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

export function hasSufficientPageEvidence(signal: EvidenceSignals): boolean {
  if (isMeaningfulTitle(clean(signal.title))) return true;
  if (isMeaningfulText(clean(signal.textExtract))) return true;

  const video = signal.video;
  if (!video) return false;
  return (
    isMeaningfulTitle(clean(video.title)) || isMeaningfulText(clean(video.description))
  );
}
