// Plain-words labels for session states, so the dashboard never shows internal values like "unlocked" or "incomplete".

import { CATEGORY_LABELS, isRestrictionCategory } from '@focusguard/contracts';

const STATUS_LABELS: Record<string, string> = {
  configuring: 'Not started',
  ready: 'Not started',
  active: 'In progress',
  completed: 'Completed',
  unlocked: 'Ended early',
  incomplete: 'Not finished',
};

/** A session status or completion status in everyday words. Unknown values pass through unchanged. */
export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

/** Pill tone for a status: completed is positive, ended early is neutral-warm, everything else is plain. */
export function statusTone(status: string): 'ok' | 'warn' | '' {
  return status === 'completed' ? 'ok' : status === 'unlocked' ? 'warn' : '';
}

export function strictnessLabel(strictness: string): string {
  return strictness === 'strict' ? 'Strict' : 'Normal';
}

/** Display label for a restriction row, mapping stored category ids to their shared labels. */
export function restrictionLabel(kind: 'domain' | 'category', value: string, label?: string): string {
  if (kind === 'category' && isRestrictionCategory(value)) return CATEGORY_LABELS[value];
  return label?.trim() || value;
}

export type ProtectionLabel = {
  text: string;
  tone: 'ok' | 'warn' | 'danger';
  hint: string;
};

/**
 * Plain-words protection state from the extension's self-reported enforcement
 * health. Only a verified `ok` may read as "Protected"; `unknown` never does.
 */
export function protectionStatusLabel(status: string | undefined, hasDevice: boolean): ProtectionLabel {
  if (!hasDevice) {
    return { text: 'No device', tone: 'danger', hint: 'Install the extension to enable protection.' };
  }
  switch (status) {
    case 'ok':
      return { text: 'Protected', tone: 'ok', hint: 'The extension is enforcing your session locally.' };
    case 'degraded':
      return { text: 'Partly protected', tone: 'warn', hint: 'Some rules need attention. Check Protection details in the extension.' };
    case 'permissions_revoked':
      return { text: 'Not protected', tone: 'danger', hint: 'Extension permissions were revoked. Re-enable them in the browser.' };
    case 'offline':
      return { text: 'Offline', tone: 'warn', hint: 'The extension cannot reach FocusGuard right now. Manual rules still run locally.' };
    default:
      return { text: 'Not verified', tone: 'warn', hint: 'The extension has not confirmed its enforcement health yet.' };
  }
}
