import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  CATEGORY_LABELS,
  domainsForCategory,
  isRestrictionCategory,
  normalizeHostname,
  planBreaks,
  type BreakPlan,
} from '@focusguard/contracts';
import {
  POLICY_SCHEMA_VERSION,
  randomNonce,
  type ManualRule,
  type SessionPolicy,
} from '@focusguard/policy-schema';
import { CONFIG, type AppConfig } from '../../config/env';
import type { RestrictionRule } from '../../db/schema';

export type ExtraRestriction = { kind: 'domain' | 'category'; value: string; label?: string };

export type BuildPolicyInput = {
  sessionId: string;
  userId: string;
  deviceId: string;
  goal: { id: string; title: string; description: string };
  activity?: { type: string; title: string; description: string };
  startAt: Date;
  endAt: Date;
  strictness: 'normal' | 'strict';
  policyVersion: number;
  /** Break plan chosen before commit. Turned into fixed windows inside the signed policy (ADR-0015). */
  breakPlan?: BreakPlan | null;
  restrictions: RestrictionRule[];
  /**
   * Session-scoped restrictions (AI-recommended or chosen per session). They
   * are baked into this signed policy and therefore expire with the session —
   * they are never written to the account's standing restrictions.
   */
  extraRestrictions?: ExtraRestriction[];
};

/**
 * Builds the immutable policy snapshot that the extension enforces.
 *
 * Category restrictions are expanded into concrete domains here (not in the
 * browser) so that the engine is a pure domain matcher with no lookup tables,
 * and so a signed policy fully describes what it blocks.
 */
@Injectable()
export class PolicyBuilderService {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  build(input: BuildPolicyInput): SessionPolicy {
    const breaks = input.breakPlan ? planBreaks(input.startAt, input.endAt, input.breakPlan) : [];
    return {
      schemaVersion: POLICY_SCHEMA_VERSION,
      policyVersion: input.policyVersion,
      sessionId: input.sessionId,
      userId: input.userId,
      deviceId: input.deviceId,
      goal: {
        id: input.goal.id,
        title: input.goal.title.slice(0, 120),
        description: input.goal.description.slice(0, 2000),
      },
      ...(input.activity
        ? {
            activity: {
              type: input.activity.type,
              title: input.activity.title.slice(0, 120),
              description: input.activity.description.slice(0, 2000),
            },
          }
        : {}),
      startAt: input.startAt.toISOString(),
      endAt: input.endAt.toISOString(),
      strictness: input.strictness,
      // Omitted, not empty, when there are no breaks, so such a policy is unchanged from before breaks existed.
      ...(breaks.length > 0 ? { breaks } : {}),
      manualRules: [
        ...input.restrictions.map(toManualRule),
        ...(input.extraRestrictions ?? []).map(toExtraManualRule),
      ],
      essential: {
        domains: this.essentialDomains(),
        urlPrefixes: ['chrome-extension://'],
      },
      sessionRules: { allowDomains: [] },
      uncertainty: { mode: 'allow_with_prompt', promptSeconds: 8 },
      classification: {
        enabled: !this.config.CLASSIFIER_KILL_SWITCH,
        minConfidence: this.config.CLASSIFIER_MIN_CONFIDENCE,
      },
      issuedAt: new Date().toISOString(),
      keyId: this.config.signingKeyId,
      nonce: randomNonce(16),
    };
  }

  /**
   * Hosts that must keep working while a session is active: the dashboard the
   * user needs to end or review a session, the API, and local development.
   */
  private essentialDomains(): string[] {
    const hosts = new Set<string>(['localhost', '127.0.0.1']);
    for (const url of [this.config.WEB_PUBLIC_URL, this.config.API_PUBLIC_URL]) {
      try {
        const host = normalizeHostname(new URL(url).hostname);
        if (host) hosts.add(host);
      } catch {
        // Ignore malformed URLs; the defaults above still apply.
      }
    }
    return [...hosts];
  }
}

function toManualRule(rule: RestrictionRule): ManualRule {
  if (rule.kind === 'category' && isRestrictionCategory(rule.value)) {
    return {
      id: rule.id,
      kind: 'category',
      value: rule.value,
      domains: domainsForCategory(rule.value),
      label: CATEGORY_LABELS[rule.value],
    };
  }
  return {
    id: rule.id,
    kind: 'domain',
    value: rule.value,
    domains: [rule.value],
    label: rule.value,
  };
}

/**
 * Session-scoped restrictions have no persisted row id, so a fresh id is
 * generated per policy. These rules are identical in force to saved manual
 * rules: the policy engine treats manual blocks as highest priority, so the
 * AI can never override an explicit block.
 */
function toExtraManualRule(rule: ExtraRestriction): ManualRule {
  if (rule.kind === 'category' && isRestrictionCategory(rule.value)) {
    return {
      id: randomUUID(),
      kind: 'category',
      value: rule.value,
      domains: domainsForCategory(rule.value),
      label: rule.label?.trim() || CATEGORY_LABELS[rule.value],
    };
  }
  return {
    id: randomUUID(),
    kind: 'domain',
    value: rule.value,
    domains: [rule.value],
    label: rule.label?.trim() || rule.value,
  };
}
