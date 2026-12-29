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
 *   4. If the worker could not decide, leave the page open and ask one question.
 */

import type { ClassifyPageResult, PageSignals, UncertainAsk } from '../shared/messages';
import { waitForPageSignals } from '../shared/page-signals';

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
  const rawVideoId = new URL(location.href).searchParams.get('v') ?? undefined;
  const videoId = rawVideoId?.slice(0, 32);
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

// The worker replies with a { ok, data | error } envelope; unwrap it so callers see the payload.
async function askWorker<T>(message: unknown): Promise<T> {
  // A worker that was asleep can miss the first message while it starts. Retry that, and only that, so a page is
  // not left unjudged for the whole visit.
  for (let attempt = 0; ; attempt++) {
    try {
      const response = (await chrome.runtime.sendMessage(message)) as { ok: boolean; data?: T; error?: { message: string } } | undefined;
      if (!response) throw new Error('Could not establish connection. Receiving end does not exist.');
      if (!response.ok) throw new Error(response.error?.message ?? 'worker error');
      return response.data as T;
    } catch (error) {
      const notReachable = /Receiving end does not exist|Could not establish connection|message port closed/i.test((error as Error).message);
      if (!notReachable || attempt >= 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
}

async function evaluatePage(): Promise<boolean> {
  // Only act on top-level http(s) documents.
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return false;

  let view: { activeSessionId: string | null } | undefined;
  try {
    view = await askWorker<{ activeSessionId: string | null }>({ type: 'getEnforcementView' });
  } catch {
    return false;
  }
  if (!view?.activeSessionId) return false;

  // A search destination can expose a placeholder title at document_idle and
  // fill in real metadata a moment later. Re-read briefly so the classifier is
  // not asked to judge "Home" instead of the page the user actually opened.
  const signals = await waitForPageSignals(extractSignals);
  let result: ClassifyPageResult;
  try {
    result = await askWorker<ClassifyPageResult>({ type: 'classifyPage', signals });
  } catch {
    return false; // uncertainty -> allow
  }
  if (result?.block) {
    // AI block: redirect to the block page with its stored context id. Manual
    // blocks never reach here (DNR handles them in the network stack).
    const id = result.contextId ?? '';
    location.replace(chrome.runtime.getURL(`block/block.html?id=${encodeURIComponent(id)}`));
    return true;
  }
  if (result?.ask) {
    showAsk(result.ask);
  }
  return false;
}

let evaluating = false;
let pendingRun = false;

async function main(): Promise<void> {
  if (evaluating) {
    // Coalesce duplicate triggers (tab-loaded reconcile, recheck message, SPA
    // hooks) into one re-run instead of classifying the same page concurrently.
    pendingRun = true;
    return;
  }
  evaluating = true;
  let leaving = false;
  try {
    leaving = await evaluatePage();
  } finally {
    evaluating = false;
    if (pendingRun) {
      pendingRun = false;
      if (!leaving) void main();
    }
  }
}

const ASK_CSS = `
  :host { all: initial; }
  section {
    position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; width: 320px; max-width: calc(100vw - 40px);
    box-sizing: border-box; padding: 16px 16px 14px; border-radius: 14px;
    background: #0f1420; color: #eef1f7; border: 1px solid #2d3850; box-shadow: 0 12px 40px rgba(0, 0, 0, 0.4);
    font: 14px/1.45 'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, Roboto, sans-serif;
  }
  p { margin: 0 28px 12px 0; }
  strong { font-weight: 650; }
  .row { display: flex; gap: 8px; }
  button { font: inherit; cursor: pointer; border-radius: 9px; padding: 8px 12px; border: 1px solid #2d3850; background: transparent; color: #eef1f7; }
  button.yes { background: #ffb454; border-color: #ffb454; color: #2a1700; font-weight: 650; }
  button.close { position: absolute; top: 8px; right: 8px; padding: 2px 8px; border-color: transparent; color: #a2aec2; }
  button:focus-visible { outline: 2px solid #8ea2ff; outline-offset: 2px; }
  .bar { height: 2px; margin-top: 12px; background: #1f2838; border-radius: 2px; overflow: hidden; }
  .bar i { display: block; height: 100%; background: #8ea2ff; transform-origin: left; animation: fg-drain var(--fg-seconds) linear forwards; }
  section.held .bar i { animation-play-state: paused; }
  @keyframes fg-drain { to { transform: scaleX(0); } }
  @media (prefers-reduced-motion: reduce) { .bar { display: none; } }
`;

/**
 * The question shown when the classifier could not decide (PRD FR-C3). The page
 * is already open and stays open; this only asks, then leaves by itself.
 */
function showAsk(ask: UncertainAsk): void {
  document.getElementById('focusguard-ask')?.remove();
  const host = document.createElement('div');
  host.id = 'focusguard-ask';
  const root = host.attachShadow({ mode: 'closed' });
  // An adopted sheet is not subject to the page's style-src CSP; an inline <style> would be.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(ASK_CSS);
  root.adoptedStyleSheets = [sheet];

  const seconds = ask.seconds > 0 ? ask.seconds : 8;
  const section = document.createElement('section');
  section.setAttribute('role', 'region');
  section.setAttribute('aria-label', 'FocusGuard');
  section.style.setProperty('--fg-seconds', `${seconds}s`);

  const question = document.createElement('p');
  const goal = document.createElement('strong');
  goal.textContent = ask.goalTitle;
  question.append('Is this part of ', goal, '?');

  const button = (label: string, className: string): HTMLButtonElement => {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = className;
    node.textContent = label;
    return node;
  };
  const yes = button('Yes, keep it open', 'yes');
  const no = button('No, take me back', 'no');
  const close = button('\u00d7', 'close');
  close.setAttribute('aria-label', 'Dismiss');
  const row = document.createElement('div');
  row.className = 'row';
  row.append(yes, no);
  const bar = document.createElement('div');
  bar.className = 'bar';
  bar.append(document.createElement('i'));
  section.append(close, question, row, bar);
  root.append(section);

  const timer = window.setTimeout(() => host.remove(), seconds * 1000);
  // Reading or reaching for a button must not race a countdown.
  const hold = (): void => {
    window.clearTimeout(timer);
    section.classList.add('held');
  };
  section.addEventListener('pointerenter', hold);
  section.addEventListener('focusin', hold);

  const answer = (userLabel: 'relevant' | 'irrelevant'): void => {
    window.clearTimeout(timer);
    host.remove();
    void askWorker({
      type: 'recordFeedback',
      pageIdentity: ask.pageIdentity,
      url: ask.url,
      domain: ask.domain,
      classifierDecision: 'uncertain',
      userLabel,
    }).catch(() => undefined);
  };
  yes.addEventListener('click', () => answer('relevant'));
  close.addEventListener('click', () => {
    window.clearTimeout(timer);
    host.remove();
  });
  no.addEventListener('click', () => {
    answer('irrelevant');
    if (history.length > 1) history.back();
    else void askWorker({ type: 'closeTab' }).catch(() => undefined);
  });

  document.documentElement.append(host);
}

void main();

// The worker asks open tabs to re-check when a session starts or a break ends.
chrome.runtime.onMessage.addListener((message: unknown, sender) => {
  if (sender.id !== chrome.runtime.id) return;
  if (typeof message === 'object' && message !== null && (message as { type?: unknown }).type === 'recheck') {
    void main();
  }
});

// SPA navigations (YouTube, etc.) do not reload the content script.
let lastHref = location.href;
const onNavigate = (): void => {
  if (location.href === lastHref) return;
  lastHref = location.href;
  void main();
};
window.addEventListener('popstate', onNavigate);
// Back/forward navigation can restore a page from the bfcache without re-running
// this script. Re-evaluate the restored document against the current session.
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  lastHref = location.href;
  void main();
});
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
