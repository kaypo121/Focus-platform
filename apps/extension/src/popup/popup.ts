import { BREAK_PRESETS, breakPlanLabel, type Goal, type Restriction } from '@focusguard/contracts';
import { apiRequest } from '../shared/api';
import { CONFIG } from '../shared/config';
import { breakLine, finishLine, protectionLabel, sessionProgress, timeLeftLabel } from '../shared/focus-view';
import type { PopupState, WorkerRequest, WorkerResponse } from '../shared/messages';

/**
 * Popup controller.
 *
 * Shows the session the user committed to (goal, time left, progress) in plain
 * words, lets them create one, and acknowledges the last session when it has
 * just ended. Diagnostics sit behind "Protection details". During an active
 * Strict session no pause/shorten/edit controls are shown; stopping early stays
 * available and still needs a reason and a cooldown.
 */

type SelectedRestriction = { id: string; label: string };
type View = 'signedOut' | 'activeView' | 'createView';

const RING_LENGTH = 2 * Math.PI * 70;

const el = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
};

/** One status line for progress and errors. Empty hides it. */
function setGlobal(message: string, tone: 'muted' | 'error' = 'muted'): void {
  const node = el<HTMLParagraphElement>('globalMsg');
  node.textContent = message;
  node.hidden = message === '';
  node.className = `status-line ${tone === 'error' ? 'error-text' : 'muted'}`;
}

function describeWorkerError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unexpected error';
  if (/Receiving end does not exist|Could not establish connection/i.test(message)) {
    return 'FocusGuard is not responding. Reload the extension in chrome://extensions, then reopen this popup.';
  }
  return message;
}

async function callWorker<T>(message: WorkerRequest): Promise<T> {
  let response: WorkerResponse | undefined;
  try {
    response = (await chrome.runtime.sendMessage(message)) as WorkerResponse | undefined;
  } catch (error) {
    throw new Error(describeWorkerError(error));
  }
  if (!response) {
    throw new Error('FocusGuard is not responding. Reload the extension in chrome://extensions, then reopen this popup.');
  }
  if (!response.ok) throw new Error(response.error.message || 'The request failed. Try again.');
  return response.data as T;
}

let selectedRestrictions: SelectedRestriction[] = [];
let countdownTimer: number | undefined;

function setStatusPill(status: string, hasSession: boolean, onBreak = false): void {
  const pill = el<HTMLSpanElement>('statusPill');
  const label = protectionLabel(status, hasSession, onBreak);
  pill.textContent = label.text;
  pill.className = `pill pill-${label.tone}`;
}

function show(view: View): void {
  el('signedOut').hidden = view !== 'signedOut';
  el('activeView').hidden = view !== 'activeView';
  el('createView').hidden = view !== 'createView';
}

function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function startCountdown(state: PopupState): void {
  if (countdownTimer) window.clearInterval(countdownTimer);
  // Count down from the server-derived remaining time using a monotonic clock.
  // Using the raw wall clock here would show a wrong (possibly negative)
  // countdown whenever the local clock is skewed.
  const startedAt = performance.now();
  let lastSpoken = '';
  const tick = (): void => {
    const elapsed = Math.floor((performance.now() - startedAt) / 1000);
    const remaining = Math.max(0, state.remainingSeconds - elapsed);
    el('countdown').textContent = formatCountdown(remaining);
    const progress = sessionProgress(state.startAt, state.scheduledEndAt, remaining);
    el('ringArc').style.strokeDasharray = `${RING_LENGTH * progress} ${RING_LENGTH}`;
    // Screen readers get the time once a minute, not every second.
    const spoken = timeLeftLabel(remaining);
    if (spoken !== lastSpoken) {
      lastSpoken = spoken;
      el('ring').setAttribute('aria-label', remaining > 0 ? `${spoken} left in this session` : 'Session finishing');
    }
    if (remaining === 0) {
      window.clearInterval(countdownTimer);
      // Give the worker a moment to close the session, then show the finish.
      window.setTimeout(() => void refresh(), 1500);
    }
  };
  countdownTimer = window.setInterval(tick, 1000);
  requestAnimationFrame(tick);
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function renderProtection(state: PopupState): void {
  const parts = [
    state.policyVerified ? 'Your session policy is verified.' : 'Your session policy could not be verified.',
    `${plural(state.rulesInstalled, 'block rule')} active.`,
  ];
  if (state.pendingEvents > 0) parts.push(`${plural(state.pendingEvents, 'event')} waiting to sync.`);
  if (state.reason) parts.push(state.reason);
  const d = state.diagnostics;
  if (d.activeSessionId) parts.push(`Session ${d.activeSessionId.slice(0, 8)}${d.policyVersion !== null ? `, policy v${d.policyVersion}` : ''}.`);
  if (d.installedRuleIds.length > 0) parts.push(`Installed rule ids: ${d.installedRuleIds.join(', ')}.`);
  if (d.signatureVerification) {
    parts.push(d.signatureVerification.ok ? 'Signature checked.' : `Signature check failed (${d.signatureVerification.reason ?? 'unknown'}).`);
  }
  if (d.lastSync) parts.push(`Last sync: ${d.lastSync.result} at ${new Date(d.lastSync.at).toLocaleTimeString()}.`);
  if (d.heartbeat) parts.push(`Heartbeat: ${d.heartbeat.ok ? 'sent' : 'failed'} at ${new Date(d.heartbeat.at).toLocaleTimeString()}.`);
  if (d.lastReconciledAt) parts.push(`Open tabs reconciled at ${new Date(d.lastReconciledAt).toLocaleTimeString()}.`);
  if (d.enforcementError) parts.push(`Last error: ${d.enforcementError.context}.`);
  el('protection').textContent = parts.join(' ');
}

function renderFinished(state: PopupState): void {
  const finished = state.lastFinished;
  el('finished').hidden = !finished;
  if (!finished) return;
  el('finishedTitle').textContent = finished.early ? 'Session ended early' : 'Session complete';
  const setAside = finished.setAside > 0 ? ` ${plural(finished.setAside, 'page')} set aside along the way.` : '';
  el('finishedDetail').textContent = `${finishLine(finished)}${setAside}`;
}

async function loadCreateData(): Promise<void> {
  const [goals, restrictions] = await Promise.all([
    apiRequest<{ goals: Goal[] }>('/goals'),
    apiRequest<{ restrictions: Restriction[] }>('/restrictions'),
  ]);

  const goalSelect = el<HTMLSelectElement>('goalSelect');
  goalSelect.innerHTML = '';
  if (goals.goals.length === 0) {
    const option = document.createElement('option');
    option.textContent = 'No goals yet. Create one in the dashboard.';
    option.value = '';
    goalSelect.appendChild(option);
    el<HTMLButtonElement>('startBtn').disabled = true;
  } else {
    el<HTMLButtonElement>('startBtn').disabled = false;
    for (const goal of goals.goals) {
      const option = document.createElement('option');
      option.value = goal.id;
      option.textContent = goal.title;
      goalSelect.appendChild(option);
    }
  }

  const list = el<HTMLDivElement>('restrictionList');
  list.innerHTML = '';
  selectedRestrictions = [];
  if (restrictions.restrictions.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'muted';
    empty.textContent = 'No saved restrictions. Add some in the dashboard.';
    list.appendChild(empty);
    return;
  }
  for (const restriction of restrictions.restrictions) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = restriction.label;
    chip.setAttribute('aria-pressed', 'false');
    chip.addEventListener('click', () => {
      const index = selectedRestrictions.findIndex((r) => r.id === restriction.id);
      if (index >= 0) {
        selectedRestrictions.splice(index, 1);
        chip.classList.remove('selected');
        chip.setAttribute('aria-pressed', 'false');
      } else {
        selectedRestrictions.push({ id: restriction.id, label: restriction.label });
        chip.classList.add('selected');
        chip.setAttribute('aria-pressed', 'true');
      }
    });
    list.appendChild(chip);
  }
}

async function refresh(): Promise<void> {
  let state: PopupState;
  try {
    state = await callWorker<PopupState>({ type: 'getPopupState' });
  } catch (error) {
    setStatusPill('unknown', false);
    show('signedOut');
    setGlobal(describeWorkerError(error), 'error');
    return;
  }

  setStatusPill(state.status, Boolean(state.activeSessionId), Boolean(state.breakEndsAt));
  el('account').textContent = state.authenticated && state.email ? state.email : '';
  el('pendingEvents').textContent = state.pendingEvents > 0 ? `${plural(state.pendingEvents, 'event')} to sync` : '';
  setGlobal('');

  if (!state.authenticated) {
    show('signedOut');
    return;
  }

  if (state.activeSessionId) {
    show('activeView');
    el('activeGoal').textContent = state.goalTitle ?? 'Focus session';
    const endsAt = state.scheduledEndAt
      ? new Date(state.scheduledEndAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
      : '';
    const clock = (iso: string): string => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    el('activeMeta').textContent = [
      breakLine(state.breakEndsAt, state.nextBreakAt, clock),
      endsAt ? `Until ${endsAt}.` : '',
      state.strictness === 'strict' ? 'Strict: no pausing or shortening.' : '',
    ]
      .filter(Boolean)
      .join(' ');
    el('ring').classList.toggle('on-break', Boolean(state.breakEndsAt));
    renderProtection(state);
    startCountdown(state);
    return;
  }

  show('createView');
  renderFinished(state);
  try {
    await loadCreateData();
  } catch (error) {
    setGlobal(`Your goals could not be loaded: ${describeWorkerError(error)}`, 'error');
  }
}

function parseLearningResources(value: string): Array<{ value: string; label?: string }> {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 50)
    .map((entry) => ({ value: entry }));
}

async function onStart(): Promise<void> {
  const goalId = el<HTMLSelectElement>('goalSelect').value;
  const durationMinutes = Number(el<HTMLSelectElement>('duration').value);
  const strictness = el<HTMLSelectElement>('strictness').value as 'normal' | 'strict';
  const msg = el<HTMLParagraphElement>('createMsg');
  const btn = el<HTMLButtonElement>('startBtn');
  if (!goalId) {
    msg.textContent = 'Create a goal first.';
    return;
  }
  btn.disabled = true;
  msg.textContent = 'Starting…';
  try {
    await callWorker({
      type: 'startSession',
      goalId,
      durationMinutes,
      strictness,
      restrictionIds: selectedRestrictions.map((r) => r.id),
      learningResources: parseLearningResources(el<HTMLTextAreaElement>('learningResources').value),
      breakPlan: BREAK_PRESETS[Number(el<HTMLSelectElement>('breaks').value)] ?? null,
    });
    el<HTMLTextAreaElement>('learningResources').value = '';
    msg.textContent = '';
    await refresh();
  } catch (error) {
    msg.textContent = '';
    setGlobal(describeWorkerError(error), 'error');
    btn.disabled = false;
  }
}

async function onSignIn(): Promise<void> {
  const email = el<HTMLInputElement>('signInEmail').value.trim();
  const password = el<HTMLInputElement>('signInPassword').value;
  const msg = el<HTMLParagraphElement>('signInMsg');
  const btn = el<HTMLButtonElement>('signInBtn');
  msg.textContent = 'Signing in…';
  btn.disabled = true;
  try {
    await callWorker<{ email: string }>({ type: 'signIn', email, password });
    msg.textContent = '';
    el<HTMLFormElement>('signInForm').reset();
    await refresh();
  } catch (error) {
    msg.textContent = '';
    setGlobal(describeWorkerError(error), 'error');
  } finally {
    btn.disabled = false;
  }
}

async function onEmergency(): Promise<void> {
  const reasonCategory = el<HTMLSelectElement>('reasonCategory').value;
  const reason = el<HTMLTextAreaElement>('reasonText').value.trim();
  const msg = el<HTMLParagraphElement>('emergencyMsg');
  const btn = el<HTMLButtonElement>('confirmEmergency');
  if (reason.length < 10) {
    msg.textContent = 'Say what happened in at least 10 characters.';
    return;
  }
  btn.disabled = true;
  msg.textContent = 'Requesting release…';
  try {
    const result = await callWorker<{ status: string; availableAt?: string; cooldownSeconds?: number }>({
      type: 'emergencyExit',
      reasonCategory,
      reason,
    });
    if (result.status === 'cooldown') {
      const at = result.availableAt ? new Date(result.availableAt).toLocaleTimeString() : 'shortly';
      msg.textContent = `The wait has started. Request release again at ${at}.`;
      btn.disabled = false;
    } else {
      msg.textContent = '';
      setEmergencyPanel(false);
      await refresh();
    }
  } catch (error) {
    msg.textContent = describeWorkerError(error);
    btn.disabled = false;
  }
}

function setEmergencyPanel(open: boolean): void {
  el('emergencyPanel').hidden = !open;
  el('emergencyBtn').setAttribute('aria-expanded', String(open));
}

function wire(): void {
  el<HTMLAnchorElement>('openDashboard').href = `${CONFIG.webBaseUrl.replace(/\/$/, '')}/login`;
  const breaks = el<HTMLSelectElement>('breaks');
  breaks.append(new Option(breakPlanLabel(null), ''));
  BREAK_PRESETS.forEach((plan, index) => breaks.append(new Option(breakPlanLabel(plan), String(index))));
  el<HTMLFormElement>('signInForm').addEventListener('submit', (event) => {
    event.preventDefault();
    void onSignIn();
  });
  el<HTMLButtonElement>('startBtn').addEventListener('click', () => void onStart());
  el<HTMLButtonElement>('emergencyBtn').addEventListener('click', () => setEmergencyPanel(el('emergencyPanel').hidden));
  el<HTMLButtonElement>('cancelEmergency').addEventListener('click', () => setEmergencyPanel(false));
  el<HTMLButtonElement>('confirmEmergency').addEventListener('click', () => void onEmergency());
  el<HTMLButtonElement>('dismissFinished').addEventListener('click', () => {
    el('finished').hidden = true;
    void callWorker({ type: 'dismissFinished' }).catch(() => undefined);
  });
  el<HTMLSelectElement>('strictness').addEventListener('change', () => {
    el('strictWarning').hidden = el<HTMLSelectElement>('strictness').value !== 'strict';
  });
}

void (async () => {
  wire();
  try {
    await refresh();
  } catch (error) {
    show('signedOut');
    setGlobal(describeWorkerError(error), 'error');
  }
})();
