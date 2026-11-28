import { Algorithm, hash, verify } from '@node-rs/argon2';

/**
 * Argon2id parameters follow the OWASP baseline (19 MiB, t=2, p=1).
 * The hash string embeds its parameters, so raising them later does not
 * invalidate existing hashes.
 */
const HASH_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, HASH_OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}
