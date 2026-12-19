/**
 * FocusGuard extension build.
 *
 * esbuild bundles each MV3 entry point (service worker, content script, popup,
 * block page) into apps/extension/dist. The workspace packages are consumed as
 * their built CommonJS output, so `pnpm build:packages` must run first (the
 * root `build` script guarantees this).
 *
 * Public verification keys are injected at build time from VITE_POLICY_PUBLIC_KEYS
 * so the private signing key never reaches the bundle.
 */
import { build, context } from 'esbuild';
import { readFileSync, writeFileSync, existsSync, mkdirSync, cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
// EXTENSION_OUT_DIR lets the e2e harness build a throwaway copy beside the normal dist.
const distDir = process.env.EXTENSION_OUT_DIR ? resolve(process.env.EXTENSION_OUT_DIR) : join(here, 'dist');
const watch = process.argv.includes('--watch');

mkdirSync(distDir, { recursive: true });

/** Values from apps/extension/.env; variables already set in the environment win, as they do for the backend. */
function readExtensionEnv() {
  const envPath = join(here, '.env');
  const text = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  const fromFile = (name) => new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1]?.trim();
  const keysRaw = process.env.VITE_POLICY_PUBLIC_KEYS ?? fromFile('VITE_POLICY_PUBLIC_KEYS');
  const values = {
    apiBaseUrl: process.env.VITE_API_BASE_URL ?? fromFile('VITE_API_BASE_URL') ?? 'http://localhost:4000',
    publicKeys: {},
  };
  if (keysRaw) {
    try {
      values.publicKeys = JSON.parse(keysRaw);
    } catch {
      // Keep the empty keyring; policies will fail verification loudly rather
      // than being silently enforced with the wrong key.
    }
  }
  return values;
}

const extensionEnv = readExtensionEnv();
const publicKeys = extensionEnv.publicKeys;

const common = {
  bundle: true,
  format: 'esm',
  target: 'chrome120',
  sourcemap: false,
  minify: !watch,
  legalComments: 'none',
  logLevel: 'info',
  define: {
    __POLICY_PUBLIC_KEYS__: JSON.stringify(publicKeys),
    __API_BASE_URL__: JSON.stringify(extensionEnv.apiBaseUrl),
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