import { z } from 'zod';

export const POLICY_SCHEMA_VERSION = 1;

export const REASON_CODES = [
  'essential',
  'manual_block',
  'session_rule_block',
  'session_rule_allow',
  'ai_relevant',
  'ai_irrelevant',
  'break',
  'uncertain',
  'classifier_unavailable',
  'session_not_started',
  'session_expired',
  'policy_invalid',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export const DECISIONS = ['allow', 'block', 'uncertain'] as const;
export type DecisionValue = (typeof DECISIONS)[number];

export type Decision = {
  decision: DecisionValue;
  reasonCode: ReasonCode;
  /** Present when a manual or session rule produced the decision. */
  ruleId?: string;
  /** Confidence of the classification that informed the decision. */
  confidence?: number;
  /** Where the classification came from, for auditing. */
  source?: 'rule' | 'cache' | 'llm' | 'heuristic' | 'fallback';
  /** Human-readable, safe to show in the block page. Never contains page text. */
  detail?: string;
};

const isoDateTime = z.string().datetime({ offset: true });

export const manualRuleSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(['domain', 'category']),
    /** The value the user chose, e.g. "instagram.com" or "games". */
    value: z.string().min(1).max(253),
    /** Fully expanded domain patterns so the engine needs no lookup table. */
    domains: z.array(z.string().min(1).max(253)).min(1).max(50),
    label: z.string().min(1).max(120),
  })
  .strict();
export type ManualRule = z.infer<typeof manualRuleSchema>;

export const essentialRulesSchema = z
  .object({
    /** Exact hosts that are always allowed (browser auth, the dashboard...). */
    domains: z.array(z.string().min(1).max(253)).max(50),
    /** URL prefixes that are always allowed (chrome://, extension pages...). */
    urlPrefixes: z.array(z.string().min(1).max(80)).max(50),
  })
  .strict();

export const sessionPageAllowRuleSchema = z
  .object({
    /** Normalized page identity (host + path, query only for YouTube video ids). */
    pageIdentity: z.string().min(1).max(512),
    label: z.string().min(1).max(120),
  })
  .strict();
export type SessionPageAllowRule = z.infer<typeof sessionPageAllowRuleSchema>;

export const sessionRulesSchema = z
  .object({
    /**
     * Goal-specific allowlist configured before the session starts. Manual
     * rules are evaluated first, so an allowlist can never reopen a manual block.
     */
    allowDomains: z.array(z.string().min(1).max(253)).max(100),
    /** Exact page allowlist so a shared platform is not allowed wholesale. */
    allowPages: z.array(sessionPageAllowRuleSchema).max(100).optional(),
  })
  .strict();

export const uncertaintySettingsSchema = z
  .object({
    mode: z.literal('allow_with_prompt'),
    promptSeconds: z.number().int().min(0).max(60),
  })
  .strict();

/** A planned break: the committed window in which blocking is off (ADR-0015). */
export const policyBreakSchema = z
  .object({
    startAt: isoDateTime,
    endAt: isoDateTime,
  })
  .strict();
export type PolicyBreak = z.infer<typeof policyBreakSchema>;

export const classificationSettingsSchema = z
  .object({
    enabled: z.boolean(),
    minConfidence: z.number().min(0).max(1),
  })
  .strict();

/**
 * The immutable, signed session policy.
 *
 * The engine treats this object as the only source of truth for enforcement.
 * It is versioned, never mutated in place, and every field is validated on
 * both sides of the wire.
 */
export const policyActivitySchema = z
  .object({
    type: z.string().min(1).max(40),
    title: z.string().min(1).max(120),
    description: z.string().max(2000).default(''),
  })
  .strict();

export const sessionPolicySchema = z
  .object({
    schemaVersion: z.literal(POLICY_SCHEMA_VERSION),
    policyVersion: z.number().int().min(1).max(1000),
    sessionId: z.string().uuid(),
    userId: z.string().uuid(),
    deviceId: z.string().uuid(),
    goal: z
      .object({
        id: z.string().uuid(),
        title: z.string().min(1).max(120),
        description: z.string().max(2000),
      })
      .strict(),
    activity: policyActivitySchema.optional(),
    startAt: isoDateTime,
    endAt: isoDateTime,
    strictness: z.enum(['normal', 'strict']),
    /**
     * Planned breaks. Omitted (not empty) when a session has none, so a policy
     * without breaks is byte-identical to one signed before this field existed.
     */
    breaks: z.array(policyBreakSchema).max(40).optional(),
    manualRules: z.array(manualRuleSchema).max(200),
    essential: essentialRulesSchema,
    sessionRules: sessionRulesSchema,
    uncertainty: uncertaintySettingsSchema,
    classification: classificationSettingsSchema,
    issuedAt: isoDateTime,
    keyId: z.string().min(1).max(64),
    nonce: z.string().min(16).max(128),
  })
  .strict();
export type SessionPolicy = z.infer<typeof sessionPolicySchema>;

export const signedPolicySchema = z
  .object({
    payload: sessionPolicySchema,
    /** base64 Ed25519 signature over canonicalJson(payload). */
    signature: z.string().min(1).max(200),
    keyId: z.string().min(1).max(64),
  })
  .strict();
export type SignedPolicy = z.infer<typeof signedPolicySchema>;

export const releasePayloadSchema = z
  .object({
    kind: z.literal('emergency_release'),
    releaseId: z.string().uuid(),
    sessionId: z.string().uuid(),
    userId: z.string().uuid(),
    deviceId: z.string().uuid(),
    issuedAt: isoDateTime,
    notBefore: isoDateTime,
    expiresAt: isoDateTime,
    keyId: z.string().min(1).max(64),
    nonce: z.string().min(16).max(128),
  })
  .strict();
export type ReleasePayload = z.infer<typeof releasePayloadSchema>;

export const signedReleaseSchema = z
  .object({
    payload: releasePayloadSchema,
    signature: z.string().min(1).max(200),
    keyId: z.string().min(1).max(64),
  })
  .strict();
export type SignedRelease = z.infer<typeof signedReleaseSchema>;

export type PolicyVerificationFailure =
  | 'invalid_shape'
  | 'unknown_key'
  | 'bad_signature'
  | 'unsupported_schema'
  | 'not_yet_active'
  | 'expired'
  | 'device_mismatch'
  | 'user_mismatch'
  | 'session_mismatch'
  | 'version_too_low'
  | 'release_not_yet_valid'
  | 'release_expired';

export type PolicyVerificationResult =
  | { ok: true; policy: SessionPolicy }
  | { ok: false; code: PolicyVerificationFailure; message: string };

export type ReleaseVerificationResult =
  | { ok: true; release: ReleasePayload }
  | { ok: false; code: PolicyVerificationFailure; message: string };

export const ESSENTIAL_URL_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'edge://',
  'extension://',
  'about:',
  'devtools://',
  'view-source:',
  'data:',
  'blob:',
] as const;

export function isEssentialUrl(url: string, essential?: z.infer<typeof essentialRulesSchema>): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  if (ESSENTIAL_URL_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
  if (essential) {
    if (essential.urlPrefixes.some((prefix) => lower.startsWith(prefix.toLowerCase()))) return true;
  }
  return false;
}

/** The planned break that `now` falls inside, or null. Malformed windows are ignored, never enforced. */
export function activeBreak(policy: Pick<SessionPolicy, 'breaks'>, now: Date): PolicyBreak | null {
  const t = now.getTime();
  for (const window of policy.breaks ?? []) {
    const start = Date.parse(window.startAt);
    const end = Date.parse(window.endAt);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && t >= start && t < end) return window;
  }
  return null;
}

/** The next moment enforcement flips (a break starting or ending), or null when none is left. */
export function nextBreakBoundary(
  policy: Pick<SessionPolicy, 'breaks'>,
  now: Date,
): { kind: 'break_start' | 'break_end'; at: string } | null {
  const t = now.getTime();
  const current = activeBreak(policy, now);
  if (current) return { kind: 'break_end', at: current.endAt };
  let next: PolicyBreak | null = null;
  for (const window of policy.breaks ?? []) {
    const start = Date.parse(window.startAt);
    const end = Date.parse(window.endAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || start <= t) continue;
    if (!next || start < Date.parse(next.startAt)) next = window;
  }
  return next ? { kind: 'break_start', at: next.startAt } : null;
}

/** True when `now` is inside the committed window. */
export function isPolicyActive(policy: Pick<SessionPolicy, 'startAt' | 'endAt'>, now: Date): boolean {
  const t = now.getTime();
  return t >= Date.parse(policy.startAt) && t < Date.parse(policy.endAt);
}
