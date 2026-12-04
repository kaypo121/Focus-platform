/**
 * Content script.
 *
 * Runs only to extract the minimum page signals needed for goal-aware
 * classification and to relay a block decision back to the page. It never reads
 * private messages, keystrokes or full page bodies, and it never makes the
 * enforcement decision itself.
 *
 * Flow:
 *   1. On load, ask the service worker whether a session is active.
 *   2. If active, extract signals and ask the worker to classify.
 *   3. If the worker says "block", navigate to the block page (AI blocks only;
 *      manual blocks are handled earlier by DNR in the network stack).
 */

import type { PageSignals } from '../shared/messages';

const MAX_TEXT = 1200;
const MAX_DESC = 600;

function extractSignals(): PageSignals {
  const url = location.href;
  const signals: PageSignals = { url, title: document.title?.slice(0, 300) || undefined };

  const video = extractVideoSignals();
  if (video) signals.video = video;

  if (!video) {
    const text = extractShortText();
    if (text) signals.textExtract = text;
  }
  return signals;
}

function extractVideoSignals(): PageSignals['video'] | undefined {
  if (!/(^|\.)youtube\.com$/.test(location.hostname) && location.hostname !== 'youtu.be') {
    return undefined;
  }
  const videoId = new URL(location.href).searchParams.get('v') ?? undefined;
  const title = document.querySelector('h1.ytd-watch-metadata, h1.title')?.textContent?.trim()?.slice(0, 300);
  const channel = document.querySelector('ytd-channel-name a, #owner #channel-name a')?.textContent?.trim()?.slice(0, 160);
  const description = document
    .querySelector('#description-inline-expander, ytd-text-inline-expander')
    ?.textContent?.trim()
    ?.slice(0, MAX_DESC);
  if (!videoId && !title) return undefined;
  return { videoId, title, channel, description };
}

function extractShortText(): string | undefined {
  const meta = document.querySelector('meta[name="description"]')?.getAttribute('content');
  if (meta && meta.trim()) return meta.trim().slice(0, MAX_TEXT);
  const heading = document.querySelector('h1, h2')?.textContent?.trim();
  if (heading) return heading.slice(0, MAX_TEXT);
  return undefined;
}

async function askWorker<T>(message: unknown): Promise<T> {
  return chrome.runtime.sendMessage(message) as Promise<T>;
}

async function main(): Promise<void> {
  // Only act on top-level http(s) documents.
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;

  let view: { activeSessionId: string | null } | undefined;
  try {
    view = await askWorker<{ activeSessionId: string | null }>({ type: 'getEnforcementView' });
  } catch {
    return;
  }
  if (!view?.activeSessionId) return;

  const signals = extractSignals();
  let result: { block: boolean; contextId?: string };
  try {
    result = await askWorker<{ block: boolean; contextId?: string }>({ type: 'classifyPage', signals });
  } catch {
    return; // uncertainty -> allow
  }
  if (result?.block) {
    // AI block: redirect to the block page with its stored context id. Manual
    // blocks never reach here (DNR handles them in the network stack).
    const id = result.contextId ?? '';
    location.replace(chrome.runtime.getURL(`block/block.html?id=${encodeURIComponent(id)}`));
  }
}

void main();

// SPA navigations (YouTube, etc.) do not reload the content script.
let lastHref = location.href;
const onNavigate = (): void => {
  if (location.href === lastHref) return;
  lastHref = location.href;
  void main();
};
window.addEventListener('popstate', onNavigate);
const originalPushState = history.pushState;
history.pushState = function (...args: Parameters<History['pushState']>) {
  originalPushState.apply(this, args);
  onNavigate();
};
const originalReplaceState = history.replaceState;
history.replaceState = function (...args: Parameters<History['replaceState']>) {
  originalReplaceState.apply(this, args);
  onNavigate();
};
