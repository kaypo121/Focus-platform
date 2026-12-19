/**
 * Pure wording and maths shared by the popup, the pause page and the worker.
 * Kept free of chrome.* so it can be unit tested.
 */

/** Share of the committed time already served, 0..1. */
export function sessionProgress(startAt: string | null, scheduledEndAt: string | null, remainingSeconds: number): number {
  const total = (Date.parse(scheduledEndAt ?? '') - Date.parse(startAt ?? '')) / 1000;
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.min(1, Math.max(0, 1 - remainingSeconds / total));
}

/** Whole minutes only: a ticking seconds display invites clock-watching. */
export function timeLeftLabel(remainingSeconds: number): string {
  if (remainingSeconds <= 0) return 'Finishing';
  if (remainingSeconds < 60) return 'Under a minute';
  const minutes = Math.ceil(remainingSeconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export type ProtectionTone = 'ok' | 'warn' | 'off' | 'idle';

/**
 * Honest protection wording (PRD FR-C6): full, partial or off, never "full" when it is not.
 * During a planned break nothing is enforced on purpose, and the label says so instead of "Protected".
 */
export function protectionLabel(status: string, hasSession: boolean, onBreak = false): { text: string; tone: ProtectionTone } {
  if (status === 'permissions_revoked') return { text: 'Not protected', tone: 'off' };
  if (hasSession && onBreak) return { text: 'On a break', tone: 'ok' };
  if (status === 'degraded') return { text: 'Partly protected', tone: 'warn' };
  if (!hasSession) return { text: 'Ready', tone: 'idle' };
  if (status === 'ok') return { text: 'Protected', tone: 'ok' };
  if (status === 'offline') return { text: 'Offline', tone: 'warn' };
  return { text: 'Checking', tone: 'idle' };
}

export type AskedSites = { sessionId: string; domains: string[] };

/** The "is this part of your goal?" question is asked once per site per session, so it cannot nag. */
export function shouldAsk(asked: AskedSites, sessionId: string, domain: string): boolean {
  if (!domain) return false;
  return asked.sessionId !== sessionId || !asked.domains.includes(domain);
}

/** One-line result of a finished session. An early stop is stated as a fact, not a failure. */
export function finishLine(finished: { goalTitle: string; minutes: number; plannedMinutes: number; early: boolean }): string {
  const unit = finished.minutes === 1 ? 'minute' : 'minutes';
  if (finished.early) return `${finished.minutes} ${unit} of a planned ${finished.plannedMinutes} on ${finished.goalTitle}.`;
  return `${finished.minutes} ${unit} on ${finished.goalTitle}.`;
}

/** Toolbar badge text: minutes left (or hours past 99 minutes), "rest" on a break, empty when idle. */
export function badgeText(remainingSeconds: number, onBreak: boolean): string {
  if (onBreak) return 'rest';
  if (remainingSeconds <= 0) return '';
  const minutes = Math.ceil(remainingSeconds / 60);
  return minutes < 100 ? `${minutes}m` : `${Math.round(minutes / 60)}h`;
}

/** Popup line about breaks: where the user is in the plan. Empty when the session has none. */
export function breakLine(breakEndsAt: string | null, nextBreakAt: string | null, clock: (iso: string) => string): string {
  if (breakEndsAt) return `On a break until ${clock(breakEndsAt)}. Your sites are open.`;
  if (nextBreakAt) return `Next break at ${clock(nextBreakAt)}.`;
  return '';
}
