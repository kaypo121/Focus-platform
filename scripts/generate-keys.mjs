#!/usr/bin/env node
/**
 * Generates an Ed25519 keypair for signing session policies.
 *
 * Usage:
 *   node scripts/generate-keys.mjs            # print values for .env files
 *   node scripts/generate-keys.mjs --write    # write/update local .env files
 *
 * The private key (32-byte seed, hex) must only ever live in backend secrets.
 * The public key (32-byte raw, hex) is safe to bundle into the extension.
 */
import { generateKeyPairSync } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function rawFromDer(der, prefixLength) {
  return der.subarray(der.length - prefixLength).toString('hex');
}

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const privateDer = privateKey.export({ type: 'pkcs8', format: 'der' });
const publicDer = publicKey.export({ type: 'spki', format: 'der' });
const seedHex = rawFromDer(privateDer, 32);
const publicHex = rawFromDer(publicDer, 32);
const keyId = `k${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(2).toString('hex')}`;

const values = {
  POLICY_SIGNING_KEY_ID: keyId,
  POLICY_SIGNING_PRIVATE_KEY: seedHex,
  POLICY_SIGNING_PUBLIC_KEY: publicHex,
  // Previous key kept for rotation windows. Empty when there is none.
  POLICY_PREVIOUS_SIGNING_KEY_ID: '',
  POLICY_PREVIOUS_SIGNING_PUBLIC_KEY: '',
};

if (!process.argv.includes('--write')) {
  console.log(JSON.stringify(values, null, 2));
  process.exit(0);
}

function upsert(file, entries) {
  mkdirSync(dirname(file), { recursive: true });
  let text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  for (const [key, value] of Object.entries(entries)) {
    const line = `${key}=${value}`;
    const re = new RegExp(`^${key}=.*$`, 'm');
    if (re.test(text)) text = text.replace(re, line);
    else text = `${text}${text.endsWith('\n') || text === '' ? '' : '\n'}${line}\n`;
  }
  writeFileSync(file, text, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best effort on filesystems that do not support POSIX modes (e.g. Windows).
  }
  console.log(`updated ${file}`);
}

upsert(join(root, 'apps', 'backend', '.env'), {
  POLICY_SIGNING_KEY_ID: values.POLICY_SIGNING_KEY_ID,
  POLICY_SIGNING_PRIVATE_KEY: values.POLICY_SIGNING_PRIVATE_KEY,
  POLICY_SIGNING_PUBLIC_KEY: values.POLICY_SIGNING_PUBLIC_KEY,
});

// The extension only needs public verification keys.
const extEnv = join(root, 'apps', 'extension', '.env');
mkdirSync(dirname(extEnv), { recursive: true });
let extText = existsSync(extEnv) ? readFileSync(extEnv, 'utf8') : '';
const publicKeysJson = JSON.stringify({ [keyId]: publicHex });
const line = `VITE_POLICY_PUBLIC_KEYS=${publicKeysJson}`;
extText = /^VITE_POLICY_PUBLIC_KEYS=.*$/m.test(extText)
  ? extText.replace(/^VITE_POLICY_PUBLIC_KEYS=.*$/m, line)
  : `${extText}${extText === '' || extText.endsWith('\n') ? '' : '\n'}${line}\n`;
writeFileSync(extEnv, extText, 'utf8');
console.log(`updated ${extEnv}`);

// Auth secrets: only replace the template placeholder, never overwrite a real secret
// (rotating them would invalidate every issued token).
const rootEnv = join(root, '.env');
const rootText = existsSync(rootEnv) ? readFileSync(rootEnv, 'utf8') : '';
const authSecrets = {};
for (const key of ['JWT_ACCESS_SECRET', 'REFRESH_TOKEN_PEPPER']) {
  const current = rootText.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1] ?? '';
  if (current.length < 32 || current.startsWith('replace-with')) authSecrets[key] = randomBytes(48).toString('hex');
}

// The private signing key belongs only in the backend env file. The root env
// keeps the public verification key and shared auth secrets.
upsert(rootEnv, {
  POLICY_SIGNING_KEY_ID: values.POLICY_SIGNING_KEY_ID,
  POLICY_SIGNING_PUBLIC_KEY: values.POLICY_SIGNING_PUBLIC_KEY,
  ...authSecrets,
});

console.log('\nPublic key (bundle into extension):', publicHex);
console.log('Key id:', keyId);
