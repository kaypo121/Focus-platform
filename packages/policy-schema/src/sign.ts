import nacl from 'tweetnacl';
import { canonicalJson } from './canonical';
import { bytesToBase64, base64ToBytes, bytesToHex, hexToBytes, randomNonce, utf8ToBytes } from './encoding';

export type VerificationKeyring = Record<string, string>;

export type SigningKey = {
  keyId: string;
  /** 32-byte Ed25519 seed as hex. Backend only. */
  privateKeyHex: string;
  /** 32-byte Ed25519 public key as hex. Safe to publish. */
  publicKeyHex: string;
};

export function derivePublicKey(privateKeyHex: string): string {
  const seed = hexToBytes(privateKeyHex);
  if (seed.length !== 32) throw new Error('Ed25519 private key must be a 32-byte seed');
  return bytesToHex(nacl.sign.keyPair.fromSeed(seed).publicKey);
}

export function generateSigningKey(): SigningKey {
  const pair = nacl.sign.keyPair();
  const privateKeyHex = bytesToHex(pair.secretKey.slice(0, 32));
  return { keyId: `k${Date.now().toString(36)}`, privateKeyHex, publicKeyHex: bytesToHex(pair.publicKey) };
}

export type SignatureEnvelope = { signature: string; keyId: string };

/** Signs the canonical JSON of `payload`. */
export function signPayload(payload: unknown, key: SigningKey): SignatureEnvelope {
  const seed = hexToBytes(key.privateKeyHex);
  if (seed.length !== 32) throw new Error('Ed25519 private key must be a 32-byte seed');
  const pair = nacl.sign.keyPair.fromSeed(seed);
  const message = utf8ToBytes(canonicalJson(payload));
  const signature = nacl.sign.detached(message, pair.secretKey);
  return { signature: bytesToBase64(signature), keyId: key.keyId };
}

/** Verifies a detached signature against a hex public key. Never throws. */
export function verifyPayloadSignature(
  payload: unknown,
  signatureBase64: string,
  publicKeyHex: string,
): boolean {
  try {
    const publicKey = hexToBytes(publicKeyHex);
    if (publicKey.length !== 32) return false;
    const signature = base64ToBytes(signatureBase64);
    if (signature.length !== 64) return false;
    const message = utf8ToBytes(canonicalJson(payload));
    return nacl.sign.detached.verify(message, signature, publicKey);
  } catch {
    return false;
  }
}

export { randomNonce };
