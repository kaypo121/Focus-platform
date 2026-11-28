import {
  releasePayloadSchema,
  sessionPolicySchema,
  type PolicyVerificationFailure,
  type PolicyVerificationResult,
  type ReleasePayload,
  type ReleaseVerificationResult,
  type SessionPolicy,
  type SignedPolicy,
  type SignedRelease,
  POLICY_SCHEMA_VERSION,
} from './policy';
import { verifyPayloadSignature, type VerificationKeyring } from './sign';

export type PolicyExpectations = {
  now: Date;
  keyring: VerificationKeyring;
  userId?: string;
  deviceId?: string;
  sessionId?: string;
  /** Reject policies older than the version already installed locally. */
  minimumPolicyVersion?: number;
  /** Allow a small clock tolerance when checking start/end windows. */
  clockToleranceMs?: number;
};

/**
 * Full policy verification, in the order the architecture requires:
 * signature -> schema -> expiry -> identity -> version.
 *
 * Any failure returns a typed code so the extension can report *why* it is not
 * enforcing, instead of silently trusting or silently dropping a policy.
 */
export function verifySignedPolicy(input: unknown, expectations: PolicyExpectations): PolicyVerificationResult {
  const envelope = input as Partial<SignedPolicy> | null;
  if (!envelope || typeof envelope !== 'object' || !envelope.payload || !envelope.signature) {
    return fail('invalid_shape', 'Policy envelope is malformed.');
  }
  const payload = envelope.payload as SessionPolicy;
  if (payload.schemaVersion !== POLICY_SCHEMA_VERSION) {
    return fail('unsupported_schema', `Unsupported policy schema version: ${String(payload.schemaVersion)}`);
  }

  const parsed = sessionPolicySchema.safeParse(payload);
  if (!parsed.success) return fail('invalid_shape', 'Policy failed schema validation.');
  const policy = parsed.data;

  if (envelope.keyId !== policy.keyId) {
    return fail('bad_signature', 'Envelope key id does not match the signed policy.');
  }
  const publicKey = expectations.keyring[policy.keyId];
  if (!publicKey) return fail('unknown_key', `No verification key for key id ${policy.keyId}.`);
  if (!verifyPayloadSignature(policy, envelope.signature, publicKey)) {
    return fail('bad_signature', 'Policy signature is invalid.');
  }

  if (expectations.userId && policy.userId !== expectations.userId) {
    return fail('user_mismatch', 'Policy belongs to a different user.');
  }
  if (expectations.deviceId && policy.deviceId !== expectations.deviceId) {
    return fail('device_mismatch', 'Policy belongs to a different device.');
  }
  if (expectations.sessionId && policy.sessionId !== expectations.sessionId) {
    return fail('session_mismatch', 'Policy belongs to a different session.');
  }
  if (expectations.minimumPolicyVersion && policy.policyVersion < expectations.minimumPolicyVersion) {
    return fail('version_too_low', 'A newer policy version is already installed.');
  }

  const tolerance = expectations.clockToleranceMs ?? 60_000;
  const now = expectations.now.getTime();
  if (now < Date.parse(policy.startAt) - tolerance) {
    return fail('not_yet_active', 'Policy start time is in the future.');
  }
  if (now >= Date.parse(policy.endAt) + tolerance) {
    return fail('expired', 'Policy has expired.');
  }
  return { ok: true, policy };
}

/**
 * Emergency releases are signed separately from the policy so that a release
 * cannot be replayed across sessions and cannot be fabricated locally.
 */
export function verifySignedRelease(
  input: unknown,
  expectations: {
    now: Date;
    keyring: VerificationKeyring;
    sessionId: string;
    deviceId: string;
    userId?: string;
    clockToleranceMs?: number;
  },
): ReleaseVerificationResult {
  const envelope = input as Partial<SignedRelease> | null;
  if (!envelope || typeof envelope !== 'object' || !envelope.payload || !envelope.signature) {
    return failRelease('invalid_shape', 'Release envelope is malformed.');
  }
  const parsed = releasePayloadSchema.safeParse(envelope.payload);
  if (!parsed.success) return failRelease('invalid_shape', 'Release failed schema validation.');
  const release = parsed.data;

  if (envelope.keyId !== release.keyId) return failRelease('bad_signature', 'Release key id mismatch.');
  const publicKey = expectations.keyring[release.keyId];
  if (!publicKey) return failRelease('unknown_key', `No verification key for key id ${release.keyId}.`);
  if (!verifyPayloadSignature(release, envelope.signature, publicKey)) {
    return failRelease('bad_signature', 'Release signature is invalid.');
  }

  if (release.sessionId !== expectations.sessionId) {
    return failRelease('session_mismatch', 'Release is for a different session.');
  }
  if (release.deviceId !== expectations.deviceId) {
    return failRelease('device_mismatch', 'Release is for a different device.');
  }
  if (expectations.userId && release.userId !== expectations.userId) {
    return failRelease('user_mismatch', 'Release belongs to a different user.');
  }

  const tolerance = expectations.clockToleranceMs ?? 60_000;
  const now = expectations.now.getTime();
  if (now < Date.parse(release.notBefore) - tolerance) {
    return failRelease('release_not_yet_valid', 'Release cooldown has not elapsed.');
  }
  if (now >= Date.parse(release.expiresAt) + tolerance) {
    return failRelease('release_expired', 'Release has expired.');
  }
  return { ok: true, release };
}

export function parsePolicy(input: unknown): SessionPolicy | null {
  const parsed = sessionPolicySchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export function parseRelease(input: unknown): ReleasePayload | null {
  const parsed = releasePayloadSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

function fail(code: PolicyVerificationFailure, message: string): PolicyVerificationResult {
  return { ok: false, code, message };
}

function failRelease(code: PolicyVerificationFailure, message: string): ReleaseVerificationResult {
  return { ok: false, code, message };
}
