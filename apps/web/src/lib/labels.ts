// Plain-words labels for session states, so the dashboard never shows internal values like "unlocked" or "incomplete".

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
