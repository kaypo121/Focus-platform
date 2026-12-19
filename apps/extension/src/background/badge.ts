import { activeBreak } from '@focusguard/policy-schema';
import { badgeText } from '../shared/focus-view';
import { getItem } from '../shared/storage';
import { STORAGE_KEYS } from '../shared/storage-keys';
import { trustedNow } from '../shared/time';
import type { ActiveSession } from '../shared/types';

/**
 * Toolbar badge: minutes left in the session, "rest" on a planned break, empty
 * when no session runs. It reads storage directly (not session-store) so the
 * modules that clear a session can call it without an import cycle.
 */
export async function refreshBadge(): Promise<void> {
  try {
    const session = await getItem<ActiveSession | null>(STORAGE_KEYS.activeSession, null);
    if (!session?.policy) {
      await chrome.action.setBadgeText({ text: '' });
      return;
    }
    const { now } = await trustedNow();
    const remaining = Math.floor((Date.parse(session.scheduledEndAt) - now.getTime()) / 1000);
    await chrome.action.setBadgeText({ text: badgeText(remaining, activeBreak(session.policy, now) !== null) });
    await chrome.action.setBadgeBackgroundColor({ color: '#ffb454' });
    await chrome.action.setBadgeTextColor({ color: '#2a1700' });
  } catch {
    // The badge is a courtesy; enforcement never depends on it.
  }
}
