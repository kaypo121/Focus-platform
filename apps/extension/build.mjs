/**
 * FocusGuard extension build.
 *
 * esbuild bundles each MV3 entry point (service worker, content script, popup,
 * block page) into apps/extension/dist. The workspace packages are consumed as
 * their built CommonJS output, so `pnpm build:packages` must run first (the
 * root `build` script guarantees this).
 *
 * Public verification keys are injected at build time from VITE_POLICY_PUBLIC_KEYS
 * so the private signing key never reaches the bundle. A missing or malformed
 * keyring fails the build instead of shipping an extension that can never
 * verify a policy.
 */
import { build, context } from 'esbuild';
import { readFileSync, writeFileSync, existsSync, mkdirSync, cpSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
// EXTENSION_OUT_DIR lets the e2e harness build a throwaway copy beside the normal dist.
const distDir = process.env.EXTENSION_OUT_DIR ? resolve(process.env.EXTENSION_OUT_DIR) : join(here, 'dist');
const watch = process.argv.includes('--watch');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const HEX_PUBLIC_KEY = /^[0-9a-f]{64}$/i;

function assertSafeOutputDir(dir) {
  const forbidden = [here, root, join(here, 'src'), join(here, 'e2e'), join(here, 'fonts'), join(here, 'icons')];
  for (const target of forbidden) {
    if (dir === target) throw new Error(`Refusing to clean unsafe extension output directory: ${dir}`);
  }
  // Refuse any ancestor of the extension directory or the repository root.
  for (const target of [here, root]) {
    const rel = relative(dir, target);
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
      throw new Error(`Refusing to clean unsafe extension output directory: ${dir}`);
    }
  }
  const rel = relative(here, dir);
  if (!rel.startsWith('..') && !isAbsolute(rel)) {
    for (const protectedDir of ['src', 'e2e', 'fonts', 'icons']) {
      if (rel === protectedDir || rel.startsWith(`${protectedDir}${sep}`)) {
        throw new Error(`Refusing to clean unsafe extension output directory: ${dir}`);
      }
    }
  }
}

function validateBaseUrl(name, value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid URL (received ${JSON.stringify(value)}).`);
  }
  const local = LOCAL_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    throw new Error(`${name} must use HTTPS (HTTP is allowed only for localhost).`);
  }
  return value.replace(/\/$/, '');
}

/** Values from apps/extension/.env; variables already set in the environment win, as they do for the backend. */
function readExtensionEnv() {
  const envPath = join(here, '.env');
  const text = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  const fromFile = (name) => new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1]?.trim();
  const keysRaw = process.env.VITE_POLICY_PUBLIC_KEYS ?? fromFile('VITE_POLICY_PUBLIC_KEYS');
  if (!keysRaw) {
    throw new Error('VITE_POLICY_PUBLIC_KEYS is missing. Run `pnpm keys:generate --write` first.');
  }
  let publicKeys;
  try {
    publicKeys = JSON.parse(keysRaw);
  } catch {
    throw new Error('VITE_POLICY_PUBLIC_KEYS is not valid JSON.');
  }
  if (!publicKeys || typeof publicKeys !== 'object' || Array.isArray(publicKeys)) {
    throw new Error('VITE_POLICY_PUBLIC_KEYS must be a JSON object mapping keyId to a hex public key.');
  }
  const entries = Object.entries(publicKeys);
  if (entries.length === 0) {
    throw new Error('VITE_POLICY_PUBLIC_KEYS is empty; at least one verification key is required.');
  }
  for (const [keyId, value] of entries) {
    if (keyId.length === 0 || keyId.length > 64) {
      throw new Error(`VITE_POLICY_PUBLIC_KEYS has an invalid key id: ${JSON.stringify(keyId)}`);
    }
    if (typeof value !== 'string' || !HEX_PUBLIC_KEY.test(value)) {
      throw new Error(`VITE_POLICY_PUBLIC_KEYS entry ${JSON.stringify(keyId)} must be a 32-byte hex public key.`);
    }
  }
  const apiBaseUrl = validateBaseUrl(
    'VITE_API_BASE_URL',
    process.env.VITE_API_BASE_URL ?? fromFile('VITE_API_BASE_URL') ?? 'http://localhost:4000',
  );
  const webBaseUrl = validateBaseUrl(
    'VITE_WEB_BASE_URL',
    process.env.VITE_WEB_BASE_URL ?? fromFile('VITE_WEB_BASE_URL') ?? 'http://localhost:3000',
  );
  return { apiBaseUrl, webBaseUrl, publicKeys };
}

const extensionEnv = readExtensionEnv();

if (!watch) {
  assertSafeOutputDir(distDir);
  rmSync(distDir, { recursive: true, force: true });
}
mkdirSync(distDir, { recursive: true });

const common = {
  bundle: true,
  format: 'esm',
  target: 'chrome120',
  sourcemap: false,
  minify: !watch,
  legalComments: 'none',
  logLevel: 'info',
  define: {
    __POLICY_PUBLIC_KEYS__: JSON.stringify(extensionEnv.publicKeys),
    __API_BASE_URL__: JSON.stringify(extensionEnv.apiBaseUrl),
    __WEB_BASE_URL__: JSON.stringify(extensionEnv.webBaseUrl),
    'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production'),
  },
  plugins: [
    {
      name: 'fix-node-builtins',
      setup(b) {
        // tweetnacl is browser-safe; nothing else should pull node builtins.
        b.onResolve({ filter: /^node:/ }, (args) => ({ path: args.path, external: false }));
      },
    },
  ],
};

const entries = [
  { in: 'src/background/index.ts', out: 'background' },
  { in: 'src/content/index.ts', out: 'content' },
  // Emit next to the HTML files copied into dist/popup and dist/block.
  { in: 'src/popup/popup.ts', out: 'popup/popup' },
  { in: 'src/block/block.ts', out: 'block/block' },
];

async function run() {
  if (watch) {
    const ctx = await context({
      ...common,
      entryPoints: entries.map((e) => ({ in: join(here, e.in), out: e.out })),
      outdir: distDir,
    });
    await ctx.watch();
    copyStatic();
    console.log('[extension] watching for changes...');
    return;
  }

  await build({
    ...common,
    entryPoints: entries.map((e) => ({ in: join(here, e.in), out: e.out })),
    outdir: distDir,
  });
  copyStatic();
  console.log('[extension] build complete ->', distDir);
}

function copyStatic() {
  // Copy manifest and static HTML/CSS, rewriting the manifest version.
  const manifest = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8'));
  writeFileSync(join(distDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const file of ['popup/popup.html', 'block/block.html', 'popup/popup.css', 'block/block.css']) {
    const src = join(here, 'src', file);
    if (existsSync(src)) {
      const out = join(distDir, file);
      mkdirSync(dirname(out), { recursive: true });
      cpSync(src, out);
    }
  }
  // Icons are optional; copy if present.
  const iconsDir = join(here, 'icons');
  if (existsSync(iconsDir)) cpSync(iconsDir, join(distDir, 'icons'), { recursive: true });
  // Bundled dashboard fonts (fonts.css + woff2), loaded by the popup and the pause page.
  const fontsDir = join(here, 'fonts');
  if (existsSync(fontsDir)) cpSync(fontsDir, join(distDir, 'fonts'), { recursive: true });
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
