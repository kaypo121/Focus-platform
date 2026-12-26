import { loadBlockContext } from '../shared/block-context';
import { sessionProgress, timeLeftLabel } from '../shared/focus-view';
import type { BlockContext, EnforcementView, WorkerRequest, WorkerResponse } from '../shared/messages';
import { STORAGE_KEYS } from '../shared/storage-keys';

/**
 * Pause page controller.
 *
 * Shown in place of a page that is set aside for the session. There is no
 * self-unlock: a blocked page stays closed for the whole session, whether the
 * block came from a manual rule or the classifier. "Wrong call? Tell us" sends
 * feedback for future configurations without opening the page. It leads with
 * the user's own goal and how far through they are, says why in plain words,
 * and makes returning to work the main action. It follows the session by
 * itself: when a planned break begins, or the session ends, the page opens up
 * without a reload.
 */

const RING_LENGTH = 2 * Math.PI * 88;
const POLL_MS = 15_000;

type Mode = 'pause' | 'break' | 'finished';

const el = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
};

async function callWorker<T>(message: WorkerRequest): Promise<T> {
  const response = (await chrome.runtime.sendMessage(message)) as WorkerResponse;
  if (!response.ok) throw new Error(response.error.message);
  return response.data as T;
}

function params(): URLSearchParams {
  return new URLSearchParams(location.search);
}

async function loadContext(): Promise<BlockContext | null> {
  const id = params().get('id');
  if (id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    const context = await loadBlockContext(id);
    if (context) return context;
  }
  // Manual DNR redirect: ask the worker to reconstruct context from the tab URL.
  try {
    return await callWorker<BlockContext | null>({ type: 'getBlockContext', url: '' });
  } catch {
    return null;
  }
}

async function loadView(peek = false): Promise<EnforcementView | null> {
  try {
    return await callWorker<EnforcementView>({ type: peek ? 'peekEnforcementView' : 'getEnforcementView' });
  } catch {
    return null;
  }
}

function modeOf(view: EnforcementView | null): Mode {
  if (view && !view.activeSessionId) return 'finished';
  if (view?.breakEndsAt) return 'break';
  return 'pause';
}

function setRing(progress: number): void {
  el('ringArc').style.strokeDasharray = `${RING_LENGTH * progress} ${RING_LENGTH}`;
}

function setTime(label: string, sub: string): void {
  const node = el('timeLeft');
  node.textContent = label;
  node.classList.toggle('long', label.length > 8);
  el('timeSub').textContent = sub;
}

function clockTime(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

let ticker: number | undefined;

function stopRing(): void {
  if (ticker) window.clearInterval(ticker);
  ticker = undefined;
}

function startRing(view: EnforcementView): void {
  stopRing();
  const startedAt = performance.now();
  const remainingNow = (): number => Math.max(0, view.remainingSeconds - Math.floor((performance.now() - startedAt) / 1000));
  const tick = (): void => {
    const remaining = remainingNow();
    const label = timeLeftLabel(remaining);
    setTime(label, remaining > 0 ? 'left' : '');
    setRing(sessionProgress(view.startAt, view.scheduledEndAt, remaining));
    el('ring').setAttribute('aria-label', remaining > 0 ? `${label} left in this session` : 'Session finishing');
  };
  // The text is set now; only the arc waits two frames, so it animates from empty to its place on load.
  // A hidden tab runs no frames, and must not leave the label blank in the meantime.
  setTime(timeLeftLabel(remainingNow()), remainingNow() > 0 ? 'left' : '');
  requestAnimationFrame(() => requestAnimationFrame(tick));
  ticker = window.setInterval(tick, 20_000);
}

function renderPause(context: BlockContext | null, view: EnforcementView | null): void {
  el('pause').classList.remove('open');
  document.title = 'Set aside for now';
  el('lead').textContent = 'You set this time aside for';
  el('goalTitle').textContent = context?.goalTitle || view?.goalTitle || 'your goal';
  el('backBtn').textContent = 'Back to work';

  const site = context?.domain || 'This page';
  const endsAt = clockTime(view?.scheduledEndAt ?? null);
  const opens = endsAt ? `It opens again by itself at ${endsAt}.` : 'It opens again when your session ends.';
  const nextBreak = view?.nextBreakAt ? ` Your next break is at ${clockTime(view.nextBreakAt)}.` : '';

  if (context?.manual) {
    el('reason').textContent = `${site} is on your own block list for this session.`;
    el('note').textContent = `${opens} You put it on that list, so it stays closed until then.${nextBreak}`;
  } else if (context) {
    el('reason').textContent = `${site} doesn't look like part of that right now.`;
    el('note').textContent = `${opens} If it is a legitimate learning resource, add it before your next session.${nextBreak}`;
  } else {
    el('reason').textContent = 'This page is set aside until your session ends.';
    el('note').textContent = `${opens}${nextBreak}`;
  }

  const why = el('why');
  why.hidden = !(context?.aiBlock && context.detail);
  why.textContent = context?.detail ? `How it was read: ${context.detail}` : '';

  // "Wrong call? Tell us" is feedback for classifier blocks only; it never unlocks.
  el('fine').hidden = !context || Boolean(context.manual);

  if (view?.activeSessionId) {
    el('ring').hidden = false;
    startRing(view);
  } else {
    stopRing();
    el('ring').hidden = true;
  }
}

/** A planned break: the page is open for the user to continue, and says when blocking returns. */
function renderBreak(context: BlockContext | null, view: EnforcementView): void {
  stopRing();
  el('pause').classList.add('open');
  document.title = 'On a break';
  el('ring').hidden = false;
  const remaining = Math.max(0, Math.floor((Date.parse(view.breakEndsAt ?? '') - Date.parse(view.serverNow)) / 1000));
  setTime(timeLeftLabel(remaining), 'of break left');
  // The ring follows the break itself, so the number and the arc tell the same story.
  setRing(sessionProgress(view.breakStartAt, view.breakEndsAt, remaining));
  el('ring').setAttribute('aria-label', 'On a planned break');

  el('lead').textContent = 'You planned this break';
  el('goalTitle').textContent = context?.domain ? `${context.domain} is open` : 'Your sites are open';
  el('reason').textContent = `Blocking comes back by itself at ${clockTime(view.breakEndsAt)}.`;
  el('why').hidden = true;
  el('note').textContent = '';
  el('fine').hidden = true;
  el('backBtn').textContent = context?.targetUrl ? `Continue to ${context.domain || 'the page'}` : 'Go back';
}

/** The session is over (or none is running): nothing is held back any more. */
function renderFinished(context: BlockContext | null): void {
  stopRing();
  document.title = context ? 'Session finished' : 'Nothing is set aside';
  el('pause').classList.add('open');
  el('ring').hidden = false;
  setRing(1);
  setTime(context ? 'Done' : 'Open', '');
  el('ring').setAttribute('aria-label', context ? 'Session finished' : 'No session running');

  el('lead').textContent = context ? 'Your session is finished' : 'No session is running';
  el('goalTitle').textContent = context?.goalTitle || 'Everything is open';
  el('reason').textContent = context ? 'Everything is open again.' : '';
  el('why').hidden = true;
  el('note').textContent = '';
  el('fine').hidden = true;
  el('backBtn').textContent = context?.targetUrl ? `Continue to ${context.domain || 'the page'}` : 'Go back';
}

function render(context: BlockContext | null, view: EnforcementView | null): Mode {
  const mode = modeOf(view);
  if (mode === 'finished') renderFinished(context);
  else if (mode === 'break' && view) renderBreak(context, view);
  else renderPause(context, view);
  // The page stays hidden until the first render, so the HTML's placeholder text is never seen.
  document.body.classList.add('ready');
  return mode;
}

async function leave(): Promise<void> {
  if (history.length > 1) {
    history.back();
    return;
  }
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id !== undefined) await chrome.tabs.remove(tab.id);
}

void (async () => {
  // The block page is web-accessible for DNR redirects; never render it inside
  // a page's iframe where it could be used for UI redressing or clickjacking.
  if (window.top !== window.self) {
    document.body.replaceChildren();
    return;
  }
  const [context, view] = await Promise.all([loadContext(), loadView()]);
  let mode = render(context, view);

  // Follow the session: a break starting or ending, or the session finishing, re-renders without a reload.
  let syncing = false;
  const sync = async (): Promise<void> => {
    if (syncing) return; // storage events can arrive in bursts; one refresh covers them
    syncing = true;
    try {
      const next = await loadView(true);
      if (!next) return;
      const nextMode = modeOf(next);
      if (nextMode !== mode || nextMode === 'pause') mode = render(context, next);
    } finally {
      syncing = false;
    }
  };
  window.setInterval(() => void sync(), POLL_MS);
  // The worker writes these when a break begins or ends and when the session closes, so react at once.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (STORAGE_KEYS.activeSession in changes || STORAGE_KEYS.breakState in changes)) void sync();
  });

  el('backBtn').addEventListener('click', () => {
    if (mode !== 'pause' && context?.targetUrl) location.replace(context.targetUrl);
    else void leave();
  });

  if (!context) return;

  el('feedbackBtn').addEventListener('click', () => {
    // Acknowledge right away; sending feedback is best effort and never unlocks.
    el('feedbackMsg').hidden = false;
    el('feedbackBtn').hidden = true;
    void callWorker({
      type: 'recordFeedback',
      pageIdentity: context.pageIdentity,
      url: context.targetUrl,
      domain: context.domain,
      classifierDecision: 'block',
      userLabel: 'relevant',
    }).catch(() => {
      // best effort
    });
  });
})();
