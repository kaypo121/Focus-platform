import type { SessionPolicy } from '@focusguard/policy-schema';
import { getItem, setItem } from '../shared/storage';
import { STORAGE_KEYS } from '../shared/storage-keys';
import type { EnforcementDiagnostics } from '../shared/types';

/**
 * Local enforcement diagnostics for troubleshooting and automated checks.
 *
 * Only enforcement metadata is stored: session/policy identifiers, rule ids,
 * configured restriction labels and timestamps. Page text and browsing content
 * must never be written here or logged.
 */

const EMPTY: EnforcementDiagnostics = {
  activeSessionId: null,
  policyVersion: null,
  lastSync: null,
  signatureVerification: null,
  installedRuleIds: [],
  restrictions: [],
  heartbeat: null,
  lastReconciledAt: null,
  lastReconcile: null,
  enforcementError: null,
};

export async function readDiagnostics(): Promise<EnforcementDiagnostics> {
  const stored = await getItem<Partial<EnforcementDiagnostics> | null>(
    STORAGE_KEYS.diagnostics,
    null as unknown as Partial<EnforcementDiagnostics>,
  );
  if (!stored) return { ...EMPTY, installedRuleIds: [], restrictions: [] };
  return {
    ...EMPTY,
    ...stored,
    installedRuleIds: Array.isArray(stored.installedRuleIds) ? stored.installedRuleIds : [],
    restrictions: Array.isArray(stored.restrictions) ? stored.restrictions : [],
  };
}

let writeQueue: Promise<unknown> = Promise.resolve();

/**
 * Serialises read-modify-write updates so concurrent reconcile/heartbeat writes
 * do not overwrite each other's fields.
 */
export function updateDiagnostics(
  patch: Partial<EnforcementDiagnostics> | ((current: EnforcementDiagnostics) => EnforcementDiagnostics),
): Promise<EnforcementDiagnostics> {
  const run = writeQueue.catch(() => undefined).then(async () => {
    const current = await readDiagnostics();
    const next = typeof patch === 'function' ? patch(current) : { ...current, ...patch };
    await setItem(STORAGE_KEYS.diagnostics, next);
    return next;
  });
  writeQueue = run;
  return run;
}

export function describeRestrictions(
  policy: SessionPolicy,
): EnforcementDiagnostics['restrictions'] {
  return policy.manualRules.map((rule) => ({
    id: rule.id,
    kind: rule.kind,
    value: rule.value,
    label: rule.label,
    domainCount: rule.domains.length,
  }));
}

export async function recordEnforcementError(context: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  console.warn('[focusguard] enforcement error', context, message);
  await updateDiagnostics({
    enforcementError: { at: new Date().toISOString(), context, message },
  }).catch(() => undefined);
}

export function logEnforcement(event: string, data: Record<string, unknown>): void {
  // Data passed here must stay limited to ids, counts, flags and timestamps.
  console.info(`[focusguard] ${event}`, JSON.stringify(data));
}
