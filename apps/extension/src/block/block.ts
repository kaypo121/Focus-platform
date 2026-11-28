import type { BlockContext, WorkerRequest, WorkerResponse } from '../shared/messages';

/**
 * Block page controller.
 *
 * Explains why a page was blocked, distinguishes manual from AI blocks, and
 * offers the correct action:
 *   - AI block  -> "This page is relevant" (one-click override, recorded).
 *   - Manual block -> no bypass; feedback only, with an honest explanation.
 */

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

function renderFallback(reason: string): void {
  el('heading').textContent = 'This page is blocked';
  el('reason').textContent =
    reason === 'manual_block'
      ? 'This site is on your manual block list for this session.'
      : 'FocusGuard could not verify why this page was blocked.';
  el('goalTitle').textContent = 'Your active focus goal';
  el('goalDesc').textContent = '';
  el('source').textContent = '';
  el('manualNote').hidden = reason !== 'manual_block';
  el('overrideBtn').hidden = true;
}

async function loadContext(): Promise<BlockContext | null> {
  const id = params().get('id');
  const reason = params().get('reason') ?? '';
  if (id) {
    const { loadBlockContext } = await import('../background/block-context');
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

function render(context: BlockContext): void {
  el('heading').textContent = context.decision === 'uncertain' ? 'Not sure about this page' : 'This page is blocked';
  el('reason').textContent =
    context.detail ??
    (context.aiBlock
      ? 'This page does not appear relevant to your current goal.'
      : 'This page is not relevant to your current goal.');
  el('goalTitle').textContent = context.goalTitle;
  el('goalDesc').textContent = context.goalDescription;
  el('source').textContent = context.manual
    ? 'Decision: your manual block list'
    : `Decision: goal-aware classifier (${context.reasonCode})`;

  const overrideBtn = el<HTMLButtonElement>('overrideBtn');
  const manualNote = el('manualNote');
  if (context.manual) {
    // Manual blocks are never bypassable during an active session.
    overrideBtn.hidden = true;
    manualNote.hidden = false;
  } else {
    overrideBtn.hidden = false;
    manualNote.hidden = true;
  }
}

void (async () => {
  const context = await loadContext();
  if (!context) {
    renderFallback(params().get('reason') ?? '');
    return;
  }
  render(context);

  el('overrideBtn').addEventListener('click', async () => {
    try {
      await callWorker({ type: 'recordOverride', pageIdentity: context.pageIdentity, url: context.targetUrl, domain: context.domain });
    } catch {
      // best effort
    }
    // Open the original page in this tab after recording the override.
    location.replace(context.targetUrl);
  });

  el('feedbackBtn').addEventListener('click', async () => {
    try {
      await callWorker({
        type: 'recordFeedback',
        pageIdentity: context.pageIdentity,
        url: context.targetUrl,
        domain: context.domain,
        classifierDecision: context.decision === 'uncertain' ? 'uncertain' : 'block',
        userLabel: 'relevant',
      });
    } catch {
      // best effort
    }
    el('feedbackMsg').hidden = false;
    el('feedbackBtn').hidden = true;
  });
})();