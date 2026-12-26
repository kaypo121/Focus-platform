import { domainMatches, normalizeHostname, normalizePageIdentity } from '@focusguard/contracts';
import {
  activeBreak,
  isEssentialUrl,
  type Decision,
  type SessionPolicy,
} from '@focusguard/policy-schema';

export type ClassificationInput = {
  decision: 'allow' | 'block';
  confidence: number;
  category: string;
  source: 'cache' | 'llm' | 'heuristic' | 'fallback';
  modelVersion: string;
};

export type ActivityContext = {
  url: string;
  /** Optional; derived from the URL when omitted. */
  host?: string;
  classification?: ClassificationInput | null;
};

/**
 * The deterministic local policy engine.
 *
 * This is a pure function: no database, network, browser API, storage or AI
 * provider access. Given the same policy, time and activity it always returns
 * the same decision, which is what makes enforcement auditable and testable.
 *
 * Decision priority (fixed):
 *   1. essential browser functions
 *   1b. a planned break (signed into the policy; blocking is off inside it)
 *   2. explicit manual rules          <- AI can never override these
 *   3. session rules locked in policy
 *   4. AI classification
 *   5. uncertainty handling
 */
export function evaluateActivity(policy: SessionPolicy, now: Date, activity: ActivityContext): Decision {
  const host = activity.host ?? normalizeHostname(activity.url);
  const url = activity.url ?? '';

  // Priority 1: essential functions always work. Blocking chrome:// or the
  // extension's own pages would break the browser and the escape hatch.
  if (isEssentialUrl(url, policy.essential)) {
    return { decision: 'allow', reasonCode: 'essential' };
  }
  if (host && policy.essential.domains.some((domain) => domainMatches(host, domain))) {
    return { decision: 'allow', reasonCode: 'essential' };
  }

  if (!host) {
    // Unparseable activity cannot be attributed to a rule. Do not block on a
    // parsing failure; surface it as uncertainty instead.
    return { decision: 'uncertain', reasonCode: 'uncertain', detail: 'unparseable_url' };
  }

  const nowMs = now.getTime();
  const startMs = Date.parse(policy.startAt);
  const endMs = Date.parse(policy.endAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    return { decision: 'allow', reasonCode: 'policy_invalid', detail: 'invalid_policy_window' };
  }
  if (nowMs < startMs) {
    return { decision: 'allow', reasonCode: 'session_not_started' };
  }
  if (nowMs >= endMs) {
    return { decision: 'allow', reasonCode: 'session_expired' };
  }

  // A planned break was committed before the session started and is part of
  // the signed policy. Inside it nothing is blocked, so the user is not held
  // to a rule they agreed to relax.
  if (activeBreak(policy, now)) {
    return { decision: 'allow', reasonCode: 'break' };
  }

  // Priority 2: explicit manual restrictions. Checked before AI, and the AI
  // result is never consulted when a manual rule matches.
  for (const rule of policy.manualRules) {
    if (rule.domains.some((domain) => domainMatches(host, domain))) {
      return { decision: 'block', reasonCode: 'manual_block', ruleId: rule.id, detail: rule.label };
    }
  }

  // Priority 3: session rules (allowlist) configured before the session
  // started. Manual restrictions above win, so an allowlist can never reopen a
  // blocked site. Page rules are exact so shared platforms are not opened wholesale.
  const pageIdentity = normalizePageIdentity(url);
  const allowedPage = (policy.sessionRules.allowPages ?? []).find(
    (rule) => rule.pageIdentity === pageIdentity,
  );
  if (allowedPage) {
    return { decision: 'allow', reasonCode: 'session_rule_allow', detail: allowedPage.label };
  }
  if (policy.sessionRules.allowDomains.some((domain) => domainMatches(host, domain))) {
    return { decision: 'allow', reasonCode: 'session_rule_allow' };
  }

  // Priority 4: AI classification, bounded by the policy's confidence floor.
  const classification = activity.classification;
  if (!policy.classification.enabled) {
    return { decision: 'uncertain', reasonCode: 'classifier_unavailable', detail: 'classifier_disabled' };
  }
  if (!classification) {
    return { decision: 'uncertain', reasonCode: 'classifier_unavailable', detail: 'no_classification' };
  }
  const confidence = Number(classification.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return { decision: 'uncertain', reasonCode: 'uncertain', detail: 'invalid_confidence' };
  }

  // Priority 5: uncertainty handling. Low confidence is not a block.
  if (confidence < policy.classification.minConfidence) {
    return {
      decision: 'uncertain',
      reasonCode: 'uncertain',
      confidence,
      source: classification.source,
      detail: 'low_confidence',
    };
  }

  if (classification.decision === 'allow') {
    return {
      decision: 'allow',
      reasonCode: 'ai_relevant',
      confidence,
      source: classification.source,
    };
  }
  if (classification.decision === 'block') {
    return {
      decision: 'block',
      reasonCode: 'ai_irrelevant',
      confidence,
      source: classification.source,
    };
  }

  return { decision: 'uncertain', reasonCode: 'uncertain', confidence, source: classification.source };
}

/** Convenience wrapper used by the extension to decide whether to enforce. */
export function isSessionEnforceable(policy: SessionPolicy, now: Date): boolean {
  const nowMs = now.getTime();
  return nowMs >= Date.parse(policy.startAt) && nowMs < Date.parse(policy.endAt);
}
