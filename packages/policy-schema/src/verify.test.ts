import { describe, expect, it } from 'vitest';
import { buildTestPolicy, TEST_DEVICE_ID, TEST_SESSION_ID, TEST_USER_ID } from '@focusguard/test-fixtures';
import { canonicalJson } from './canonical';
import { derivePublicKey, generateSigningKey, signPayload, verifyPayloadSignature } from './sign';
import { verifySignedPolicy, verifySignedRelease } from './verify';
import { POLICY_SCHEMA_VERSION, activeBreak, nextBreakBoundary } from './policy';

const key = generateSigningKey();
const keyring = { [key.keyId]: key.publicKeyHex };

function signed(policyOverrides = {}, version = 1) {
  const policy = buildTestPolicy({ ...policyOverrides, policyVersion: version, keyId: key.keyId });
  const envelope = signPayload(policy, key);
  return { payload: policy, signature: envelope.signature, keyId: key.keyId };
}

describe('canonicalJson', () => {
  it('is independent of key order', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }));
    expect(canonicalJson({ a: [1, { z: true, y: null }] })).toBe('{"a":[1,{"y":null,"z":true}]}');
  });

  it('rejects values that cannot be canonicalised', () => {
    expect(() => canonicalJson({ a: undefined as unknown as string })).not.toThrow();
    expect(() => canonicalJson({ a: Number.NaN })).toThrow();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => canonicalJson(circular)).toThrow();
  });
});

describe('ed25519 signing', () => {
  it('derives a stable public key from the seed', () => {
    expect(derivePublicKey(key.privateKeyHex)).toBe(key.publicKeyHex);
  });

  it('signs and verifies a payload', () => {
    const payload = { hello: 'world' };
    const { signature } = signPayload(payload, key);
    expect(verifyPayloadSignature(payload, signature, key.publicKeyHex)).toBe(true);
    expect(verifyPayloadSignature({ hello: 'tampered' }, signature, key.publicKeyHex)).toBe(false);
  });
});

describe('verifySignedPolicy', () => {
  const now = new Date('2026-03-01T09:30:00.000Z');

  it('accepts a valid policy', () => {
    const result = verifySignedPolicy(signed(), {
      now,
      keyring,
      userId: TEST_USER_ID,
      deviceId: TEST_DEVICE_ID,
      sessionId: TEST_SESSION_ID,
    });
    expect(result.ok).toBe(true);
  });

  it('rejects a modified policy', () => {
    const envelope = signed();
    const tampered = structuredClone(envelope);
    tampered.payload.manualRules = [];
    const result = verifySignedPolicy(tampered, { now, keyring });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('bad_signature');
  });

  it('rejects a policy signed by an unknown key', () => {
    const other = generateSigningKey();
    const policy = buildTestPolicy({ keyId: other.keyId });
    const envelope = { payload: policy, signature: signPayload(policy, other).signature, keyId: other.keyId };
    const result = verifySignedPolicy(envelope, { now, keyring });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('unknown_key');
  });

  it('rejects a policy for another device', () => {
    const result = verifySignedPolicy(signed(), {
      now,
      keyring,
      deviceId: '99999999-9999-4999-8999-999999999999',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('device_mismatch');
  });

  it('rejects an expired policy', () => {
    const result = verifySignedPolicy(signed(), { now: new Date('2026-03-01T10:30:00.000Z'), keyring });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('expired');
  });

  it('rejects a lower policy version', () => {
    const result = verifySignedPolicy(signed({}, 2), { now, keyring, minimumPolicyVersion: 3 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('version_too_low');
  });

  it('rejects an unsupported schema version', () => {
    const result = verifySignedPolicy(signed({ schemaVersion: 99 }), { now, keyring });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('unsupported_schema');
  });

  it('rejects an envelope whose key id does not match the payload', () => {
    const envelope = signed();
    const result = verifySignedPolicy({ ...envelope, keyId: 'other-key' }, { now, keyring });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('bad_signature');
  });

  it('rejects an envelope with a valid signature but unexpected extra fields', () => {
    const policy = { ...buildTestPolicy({ keyId: key.keyId }), backdoor: true };
    const envelope = { payload: policy, signature: signPayload(policy, key).signature, keyId: key.keyId };
    const result = verifySignedPolicy(envelope, { now, keyring });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('invalid_shape');
  });

  it('uses the current schema version constant', () => {
    expect(POLICY_SCHEMA_VERSION).toBe(1);
  });

  it('accepts signed learning-resource page allow rules', () => {
    const result = verifySignedPolicy(
      signed({
        sessionRules: {
          allowDomains: ['docs.example'],
          allowPages: [{ pageIdentity: 'youtube.com/watch?v=dQw4w9WgXcQ', label: 'Lecture' }],
        },
      }),
      { now, keyring, userId: TEST_USER_ID, deviceId: TEST_DEVICE_ID, sessionId: TEST_SESSION_ID },
    );
    expect(result.ok).toBe(true);
  });

  it('rejects malformed page allow rules', () => {
    const result = verifySignedPolicy(
      signed({
        sessionRules: {
          allowDomains: [],
          allowPages: [{ pageIdentity: '', label: 'Lecture' }],
        },
      }),
      { now, keyring },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('invalid_shape');
  });
});

describe('verifySignedRelease', () => {
  const now = new Date('2026-03-01T09:30:00.000Z');
  const baseRelease = {
    kind: 'emergency_release' as const,
    releaseId: '77777777-7777-4777-8777-777777777777',
    sessionId: TEST_SESSION_ID,
    userId: TEST_USER_ID,
    deviceId: TEST_DEVICE_ID,
    issuedAt: '2026-03-01T09:25:00.000Z',
    notBefore: '2026-03-01T09:27:00.000Z',
    expiresAt: '2026-03-01T09:40:00.000Z',
    keyId: key.keyId,
    nonce: 'nonce-0123456789abcdef',
  };

  it('accepts a valid release', () => {
    const envelope = { payload: baseRelease, ...signPayload(baseRelease, key) };
    const result = verifySignedRelease(envelope, {
      now,
      keyring,
      sessionId: TEST_SESSION_ID,
      deviceId: TEST_DEVICE_ID,
    });
    expect(result.ok).toBe(true);
  });

  it('rejects a forged release', () => {
    const forged = { ...baseRelease, notBefore: '2026-03-01T09:00:00.000Z' };
    const envelope = { payload: forged, ...signPayload(baseRelease, key) };
    const result = verifySignedRelease(envelope, {
      now,
      keyring,
      sessionId: TEST_SESSION_ID,
      deviceId: TEST_DEVICE_ID,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('bad_signature');
  });

  it('rejects a release before its cooldown has elapsed', () => {
    const envelope = { payload: baseRelease, ...signPayload(baseRelease, key) };
    const result = verifySignedRelease(envelope, {
      now: new Date('2026-03-01T09:24:00.000Z'),
      keyring,
      sessionId: TEST_SESSION_ID,
      deviceId: TEST_DEVICE_ID,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('release_not_yet_valid');
  });

  it('rejects a release replayed on another session', () => {
    const envelope = { payload: baseRelease, ...signPayload(baseRelease, key) };
    const result = verifySignedRelease(envelope, {
      now,
      keyring,
      sessionId: '88888888-8888-4888-8888-888888888888',
      deviceId: TEST_DEVICE_ID,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('session_mismatch');
  });
});

describe('planned breaks in a signed policy (ADR-0015)', () => {
  const now = new Date('2026-03-01T09:30:00.000Z');
  const expectations = { now, keyring, userId: TEST_USER_ID, deviceId: TEST_DEVICE_ID, sessionId: TEST_SESSION_ID };
  const window = { startAt: '2026-03-01T09:25:00.000Z', endAt: '2026-03-01T09:35:00.000Z' };

  it('verifies a policy that carries breaks', () => {
    expect(verifySignedPolicy(signed({ breaks: [window] }), expectations).ok).toBe(true);
  });

  it('rejects a policy whose break window was edited after signing', () => {
    const envelope = signed({ breaks: [window] });
    const edited = { ...envelope, payload: { ...envelope.payload, breaks: [{ ...window, endAt: '2026-03-01T09:59:00.000Z' }] } };
    const result = verifySignedPolicy(edited, expectations);
    expect(result.ok).toBe(false);
  });

  it('rejects a break added to a policy that had none', () => {
    const envelope = signed();
    const edited = { ...envelope, payload: { ...envelope.payload, breaks: [window] } };
    expect(verifySignedPolicy(edited, expectations).ok).toBe(false);
  });

  it('keeps a policy without breaks identical to one signed before breaks existed', () => {
    expect('breaks' in signed().payload).toBe(false);
  });
});

describe('activeBreak and nextBreakBoundary', () => {
  const policy = {
    breaks: [
      { startAt: '2026-03-01T09:25:00.000Z', endAt: '2026-03-01T09:35:00.000Z' },
      { startAt: '2026-03-01T09:55:00.000Z', endAt: '2026-03-01T10:05:00.000Z' },
    ],
  };
  const at = (hhmm: string) => new Date(`2026-03-01T${hhmm}:00.000Z`);

  it('is half-open: inside at the start, outside at the end', () => {
    expect(activeBreak(policy, at('09:25'))).not.toBeNull();
    expect(activeBreak(policy, at('09:34'))).not.toBeNull();
    expect(activeBreak(policy, at('09:35'))).toBeNull();
    expect(activeBreak(policy, at('09:24'))).toBeNull();
    expect(activeBreak({}, at('09:30'))).toBeNull();
  });

  it('reports the next flip', () => {
    expect(nextBreakBoundary(policy, at('09:00'))).toEqual({ kind: 'break_start', at: policy.breaks[0]!.startAt });
    expect(nextBreakBoundary(policy, at('09:30'))).toEqual({ kind: 'break_end', at: policy.breaks[0]!.endAt });
    expect(nextBreakBoundary(policy, at('09:40'))).toEqual({ kind: 'break_start', at: policy.breaks[1]!.startAt });
    expect(nextBreakBoundary(policy, at('10:06'))).toBeNull();
  });

  it('ignores malformed windows instead of enforcing them', () => {
    const broken = { breaks: [{ startAt: 'nope', endAt: '2026-03-01T09:35:00.000Z' }, { startAt: '2026-03-01T09:40:00.000Z', endAt: '2026-03-01T09:30:00.000Z' }] };
    expect(activeBreak(broken, at('09:30'))).toBeNull();
    expect(nextBreakBoundary(broken, at('09:00'))).toBeNull();
  });
});
