import type { Goal, Restriction } from '@focusguard/contracts';
import { apiRequest } from '../shared/api';
import type { PopupState, WorkerRequest, WorkerResponse } from '../shared/messages';

/**
 * Popup controller.
 *
 * Renders the current enforcement state, lets the user create a session (goal,
 * duration, strictness, restrictions), shows a live countdown derived from the
 * committed end time, and exposes the emergency exit. During an active Strict
 * session no pause/shorten/edit controls are shown.
 */

type SelectedRestriction = { id: string; label: string };
type View = 'signedOut' | 'activeView' | 'createView';

const el = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
};

function setGlobal(message: string, tone: 'muted' | 'error' | 'ok' = 'muted'): void {
  const node = el<HTMLParagraphElement>('globalMsg');
  node.textContent = message;
  node.className = `status-line ${tone === 'error' ? 'error-text' : tone === 'ok' ? '' : 'muted'}`;
}

function describeWorkerError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unexpected error';
  if (/Receiving end does not exist|Could not establish connection/i.test(message)) {
    return 'Service worker communication failed. Reload the extension in chrome://extensions and reopen this popup.';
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
    throw new Error('Service worker communication failed. Reload the extension in chrome://extensions and reopen this popup.');
  }
  if (!response.ok) throw new Error(response.error.message || 'Service worker request failed.');
  return response.data as T;
}

let selectedRestrictions: SelectedRestriction[] = [];
let countdownTimer: number | undefined;

function setStatusPill(status: string): void {
  const pill = el<HTMLSpanElement>('statusPill');
  pill.textContent = status.replace('_', ' ');
  pill.className = `pill pill-${status}`;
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

function startCountdown(initialRemaining: number): void {
  if (countdownTimer) window.clearInterval(countdownTimer);
  // Count down from the server-derived remaining time using a monotonic clock.
  // Using the raw wall clock here would show a wrong (possibly negative)
  // countdown whenever the local clock is skewed.
  const startedAt = performance.now();
  const tick = (): void => {
    const elapsed = Math.floor((performance.now() - startedAt) / 1000);
    const remaining = Math.max(0, initialRemaining - elapsed);
    const node = el<HTMLDivElement>('countdown');
    node.textContent = formatCountdown(remaining);
    node.classList.toggle('ending', remaining <= 60);
  };
  tick();
  countdownTimer = window.setInterval(tick, 1000);
}

function renderProtection(state: PopupState): void {
  const node = el<HTMLDivElement>('protection');
  const verified = state.policyVerified ? 'verified' : 'not verified';
  node.innerHTML = `Protection: <strong>${state.status}</strong> · policy ${verified} · ${state.rulesInstalled} rules · ${state.pendingEvents} queued`;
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
    option.textContent = 'No goals yet — create one in the dashboard';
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
    chip.addEventListener('click', () => {
      const index = selectedRestrictions.findIndex((r) => r.id === restriction.id);
      if (index >= 0) {
        selectedRestrictions.splice(index, 1);
        chip.classList.remove('selected');
      } else {
        selectedRestrictions.push({ id: restriction.id, label: restriction.label });
        chip.classList.add('selected');
      }
    });
    list.appendChild(chip);
  }
}

function renderSessionState(state: PopupState): void {
  if (state.activeSessionId) {
    setGlobal(`Session synchronized. ${state.goalTitle ?? 'Focus session'} is active.`);
    return;
  }
  setGlobal(`Authenticated as ${state.email ?? 'user'}. No active session for this device.`);
}

async function refresh(): Promise<void> {
  setGlobal('Connecting to backend…');
  let state: PopupState;
  try {
    state = await callWorker<PopupState>({ type: 'getPopupState' });
  } catch (error) {
    setStatusPill('unknown');
    show('signedOut');
    setGlobal(describeWorkerError(error), 'error');
    return;
  }

  setStatusPill(state.status);
  el('pendingEvents').textContent = state.pendingEvents > 0 ? `${state.pendingEvents} events queued` : '';

  if (!state.authenticated) {
    show('signedOut');
    setGlobal('Not authenticated. Sign in to connect this extension to FocusGuard.');
    return;
  }

  if (state.activeSessionId) {
    show('activeView');
    el('activeGoal').textContent = state.goalTitle ?? 'Focus session';
    el('activeMeta').textContent = `${state.strictness === 'strict' ? 'Strict' : 'Normal'} mode · ends ${state.scheduledEndAt ? new Date(state.scheduledEndAt).toLocaleTimeString() : '—'}`;
    renderProtection(state);
    startCountdown(state.remainingSeconds);
    renderSessionState(state);
    return;
  }

  show('createView');
  try {
    await loadCreateData();
    renderSessionState(state);
  } catch (error) {
    setGlobal(`Authenticated, but could not load session data: ${describeWorkerError(error)}`, 'error');
  }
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
  setGlobal('Starting focus session…');
  try {
    await callWorker({
      type: 'startSession',
      goalId,
      durationMinutes,
      strictness,
      restrictionIds: selectedRestrictions.map((r) => r.id),
    });
    msg.textContent = 'Session started.';
    await refresh();
  } catch (error) {
    msg.textContent = describeWorkerError(error);
    setGlobal(msg.textContent, 'error');
    btn.disabled = false;
  }
}

async function onSignIn(): Promise<void> {
  const email = el<HTMLInputElement>('signInEmail').value.trim();
  const password = el<HTMLInputElement>('signInPassword').value;
  const msg = el<HTMLParagraphElement>('signInMsg');
  const btn = el<HTMLButtonElement>('signInBtn');
  msg.textContent = 'Signing in…';
  setGlobal('Connecting to backend and signing in…');
  btn.disabled = true;
  try {
    await callWorker<{ email: string }>({ type: 'signIn', email, password });
    msg.textContent = 'Signed in. Registering this device and syncing session state…';
    setGlobal('Authentication successful. Device registration complete. Syncing session state…');
    el<HTMLFormElement>('signInForm').reset();
    await refresh();
  } catch (error) {
    msg.textContent = describeWorkerError(error);
    setGlobal(msg.textContent, 'error');
    btn.disabled = false;
  }
}

async function onEmergency(): Promise<void> {
  const reasonCategory = el<HTMLSelectElement>('reasonCategory').value;
  const reason = el<HTMLTextAreaElement>('reasonText').value.trim();
  const msg = el<HTMLParagraphElement>('emergencyMsg');
  const btn = el<HTMLButtonElement>('confirmEmergency');
  if (reason.length < 10) {
    msg.textContent = 'Please describe the emergency (at least 10 characters).';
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
      msg.textContent = `Cooldown active. Available at ${result.availableAt ? new Date(result.availableAt).toLocaleTimeString() : '—'}.`;
      btn.disabled = false;
    } else {
      msg.textContent = 'Session released.';
      el('emergencyPanel').hidden = true;
      await refresh();
    }
  } catch (error) {
    msg.textContent = describeWorkerError(error);
    btn.disabled = false;
  }
}

function wire(): void {
  el<HTMLFormElement>('signInForm').addEventListener('submit', (event) => {
    event.preventDefault();
    void onSignIn();
  });
  el<HTMLButtonElement>('startBtn').addEventListener('click', () => void onStart());
  el<HTMLButtonElement>('emergencyBtn').addEventListener('click', () => {
    el('emergencyPanel').hidden = !el('emergencyPanel').hidden;
  });
  el<HTMLButtonElement>('cancelEmergency').addEventListener('click', () => {
    el('emergencyPanel').hidden = true;
  });
  el<HTMLButtonElement>('confirmEmergency').addEventListener('click', () => void onEmergency());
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
