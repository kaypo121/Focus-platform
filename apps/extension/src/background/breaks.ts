import { activeBreak, nextBreakBoundary } from '@focusguard/policy-schema';
import { CONFIG } from '../shared/config';
import { getItem, setItem } from '../shared/storage';
import { STORAGE_KEYS } from '../shared/storage-keys';
import { loadTimeState, trustedNow } from '../shared/time';
import { refreshBadge } from './badge';
import { currentEnforcementSnapshot, setEnforcementSnapshot } from './heartbeat';
import { clearAllRules, installRules } from './rules';
import { loadActiveSession, recheckOpenTabs } from './session-store';

/**
 * Planned breaks (ADR-0015).
 *
 * The break windows are inside the signed policy and the pure engine already
 * allows everything during one. This module does the rest of the work in the
 * browser: switch the declarativeNetRequest rules off when a break begins and
 * back on when it ends, tell the user at each boundary, and schedule the next
 * boundary. It decides from trusted time and the verified policy only, so a
 * changed system clock cannot start, extend or skip a break.
 */

type BreakFlag = { sessionId: string; onBreak: boolean };

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

async function notify(id: string, title: string, message: string): Promise<void> {
  try {
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title,
      message,
    });
  } catch {
    // Notifications are a courtesy; the popup and badge show the same state.
  }
}

/** Arms one alarm for the next moment enforcement flips. Same trusted-time maths as the session-end alarm. */
async function scheduleNextBoundary(policy: Parameters<typeof nextBreakBoundary>[0], now: Date): Promise<void> {
  const next = nextBreakBoundary(policy, now);
  if (!next) {
    await chrome.alarms.clear(CONFIG.breakAlarm);
    return;
  }
  const { offsetMs, trustedHighWaterMarkMs } = await loadTimeState();
  const trustedNowMs = Math.max(trustedHighWaterMarkMs, Date.now() + offsetMs, now.getTime());
  const delay = Math.max(1_000, Date.parse(next.at) - trustedNowMs);
  await chrome.alarms.create(CONFIG.breakAlarm, { when: Date.now() + delay });
}

/**
 * Brings rules, status, badge and the next alarm in line with the session's
 * break plan. Safe to call at any time and as often as needed: each boundary is
 * acted on once, and rules always end up matching the plan.
 */
export async function applyBreakState(): Promise<void> {
  const session = await loadActiveSession();
  if (!session) {
    await chrome.alarms.clear(CONFIG.breakAlarm);
    await setItem(STORAGE_KEYS.breakState, null);
    await refreshBadge();
    return;
  }

  const { now } = await trustedNow();
  const current = activeBreak(session.policy, now);
  const flag = await getItem<BreakFlag | null>(STORAGE_KEYS.breakState, null);
  const wasOnBreak = flag?.sessionId === session.sessionId && flag.onBreak;

  if (current && !wasOnBreak) {
    await clearAllRules();
    const snapshot = await currentEnforcementSnapshot();
    await setEnforcementSnapshot({ ...snapshot, rulesInstalled: 0, updatedAt: new Date().toISOString() });
    await notify(
      `focusguard-break-${current.startAt}`,
      'Break time',
      `Your sites are open until ${clock(current.endAt)}. Blocking turns back on by itself.`,
    );
  } else if (!current && wasOnBreak) {
    const rulesInstalled = await installRules(session.policy);
    const snapshot = await currentEnforcementSnapshot();
    await setEnforcementSnapshot({ ...snapshot, rulesInstalled, updatedAt: new Date().toISOString() });
    await notify('focusguard-break-over', 'Break over', `Back to ${session.goalTitle}. Blocking is on again.`);
    // Pages opened during the break are already loaded; ask content scripts to re-check.
    void recheckOpenTabs();
  }

  await setItem(STORAGE_KEYS.breakState, { sessionId: session.sessionId, onBreak: current !== null } satisfies BreakFlag);
  await scheduleNextBoundary(session.policy, now);
  await refreshBadge();
}
