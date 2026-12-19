import { getItem, removeItem, setItem } from '../shared/storage';
import { CONFIG } from '../shared/config';
import { STORAGE_KEYS } from '../shared/storage-keys';
import { finishLine, shouldAsk, type AskedSites } from '../shared/focus-view';
import type { FinishedSession } from '../shared/messages';
import type { ActiveSession } from '../shared/types';
import { refreshBadge } from './badge';

/**
 * The end of a session, and the small counters that feed it.
 *
 * A session used to end in silence: rules cleared and nothing told the user
 * they had finished. This records a short summary for the popup and raises one
 * notification, so the commitment closes with an acknowledgement.
 */

type SessionStats = { sessionId: string; setAside: number };

/** Counts one page set aside (blocked) in the given session. */
export async function countSetAside(sessionId: string): Promise<void> {
  const stats = await getItem<SessionStats>(STORAGE_KEYS.sessionStats, { sessionId, setAside: 0 });
  const setAside = stats.sessionId === sessionId ? stats.setAside + 1 : 1;
  await setItem(STORAGE_KEYS.sessionStats, { sessionId, setAside } satisfies SessionStats);
}

/** Returns true the first time a site is asked about in a session, and remembers it. */
export async function claimAsk(sessionId: string, domain: string): Promise<boolean> {
  const asked = await getItem<AskedSites>(STORAGE_KEYS.uncertainAsked, { sessionId, domains: [] });
  if (!shouldAsk(asked, sessionId, domain)) return false;
  const domains = asked.sessionId === sessionId ? [...asked.domains, domain] : [domain];
  await setItem(STORAGE_KEYS.uncertainAsked, { sessionId, domains } satisfies AskedSites);
  return true;
}

/**
 * Stores the finish summary and, for a session that ran to its end, notifies
 * the user. An early release is the user's own action in the popup, so it gets
 * no notification.
 */
export async function recordFinish(session: ActiveSession, endedAtMs: number, early: boolean): Promise<void> {
  const startMs = Date.parse(session.startAt);
  const plannedMs = Date.parse(session.scheduledEndAt) - startMs;
  const servedMs = Math.min(plannedMs, Math.max(0, endedAtMs - startMs));
  const stats = await getItem<SessionStats>(STORAGE_KEYS.sessionStats, { sessionId: session.sessionId, setAside: 0 });
  const finished: FinishedSession = {
    sessionId: session.sessionId,
    goalTitle: session.goalTitle,
    minutes: Number.isFinite(servedMs) ? Math.round(servedMs / 60_000) : 0,
    plannedMinutes: Number.isFinite(plannedMs) ? Math.round(plannedMs / 60_000) : 0,
    setAside: stats.sessionId === session.sessionId ? stats.setAside : 0,
    early,
    endedAt: new Date(endedAtMs).toISOString(),
  };
  await setItem(STORAGE_KEYS.lastFinished, finished);
  await removeItem(STORAGE_KEYS.sessionStats);
  await removeItem(STORAGE_KEYS.uncertainAsked);
  await removeItem(STORAGE_KEYS.breakState);
  await chrome.alarms.clear(CONFIG.breakAlarm);
  await refreshBadge();

  if (early) return;
  try {
    await chrome.notifications.create(`focusguard-finished-${session.sessionId}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title: 'Session complete',
      message: `${finishLine(finished)} Your sites are open again.`,
    });
  } catch {
    // Notifications are a courtesy; the popup still shows the summary.
  }
}

/** The finish summary, while it is still recent enough to be worth showing. */
export async function loadLastFinished(): Promise<FinishedSession | null> {
  const finished = await getItem<FinishedSession | null>(STORAGE_KEYS.lastFinished, null);
  if (!finished) return null;
  if (Date.now() - Date.parse(finished.endedAt) > 60 * 60_000) return null;
  return finished;
}

export async function dismissFinished(): Promise<void> {
  await removeItem(STORAGE_KEYS.lastFinished);
}
