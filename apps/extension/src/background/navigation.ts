import { getItem, setItem } from '../shared/storage';

/**
 * Remembers the original URL of a tab before the extension redirects it to the
 * block page (DNR or worker-side tab update). Mirrored to storage so the block
 * page can still recover the target after the service worker restarts.
 */

export const BLOCK_PAGE = chrome.runtime.getURL('block/block.html');
export const MANUAL_BLOCK_PAGE = `${BLOCK_PAGE}?reason=manual_block`;

export type PendingNav = Record<string, { url: string; at: number }>;
const NAV_KEY = 'pendingNavigations';

export async function rememberNavigation(tabId: number, url: string): Promise<void> {
  const nav = await getItem<PendingNav>(NAV_KEY, {});
  nav[String(tabId)] = { url, at: Date.now() };
  for (const [key, value] of Object.entries(nav)) {
    if (Date.now() - value.at > 5 * 60_000) delete nav[key];
  }
  await setItem(NAV_KEY, nav);
}

export async function takeNavigation(tabId: number): Promise<string | null> {
  const nav = await getItem<PendingNav>(NAV_KEY, {});
  const entry = nav[String(tabId)];
  if (!entry) return null;
  delete nav[String(tabId)];
  await setItem(NAV_KEY, nav);
  return entry.url;
}

export async function forgetNavigation(tabId: number): Promise<void> {
  const nav = await getItem<PendingNav>(NAV_KEY, {});
  if (!nav[String(tabId)]) return;
  delete nav[String(tabId)];
  await setItem(NAV_KEY, nav);
}

export function isHttpUrl(url: string | undefined): url is string {
  return typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'));
}

export function isExtensionUrl(url: string | undefined): boolean {
  return typeof url === 'string' && url.startsWith('chrome-extension://');
}

export function isBlockPageUrl(url: string | undefined): boolean {
  return typeof url === 'string' && url.startsWith(BLOCK_PAGE);
}
