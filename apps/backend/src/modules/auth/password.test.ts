import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashPassword, verifyPassword } from './password';

describe('password hashing (argon2id)', () => {
  it('hashes a password and verifies it back', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(hash, 'correct horse battery staple')).toBe(true);
  });

  it('rejects an incorrect password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(await verifyPassword(hash, 'wrong password here')).toBe(false);
  });

  it('never stores the plaintext password in the hash', async () => {
    const hash = await hashPassword('supersecretvalue1');
    expect(hash).not.toContain('supersecretvalue1');
  });

  it('returns false for a malformed hash instead of throwing', async () => {
    expect(await verifyPassword('not-a-hash', 'whatever')).toBe(false);
  });

  it('produces distinct hashes for the same password (random salt)', async () => {
    const a = await hashPassword('samepassword123');
    const b = await hashPassword('samepassword123');
    expect(a).not.toEqual(b);
    expect(await verifyPassword(a, 'samepassword123')).toBe(true);
    expect(await verifyPassword(b, 'samepassword123')).toBe(true);
  });
});