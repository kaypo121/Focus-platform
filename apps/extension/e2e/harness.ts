import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { derivePublicKey } from '@focusguard/policy-schema';
import { chromium, type BrowserContext, type CDPSession, type Page, type Worker } from 'playwright-core';

/**
 * End-to-end harness: the real backend, the real built extension in a real
 * Chromium, and a tiny site server for the pages the extension judges.
 *
 * Needs Postgres running with migrations applied (like the integration tests)
 * and the backend built (`pnpm --filter @focusguard/backend build`). Hostnames
 * ending in `.example` are mapped to this machine, so no real site is touched.
 * The classifier runs as `mock`: a page whose title contains BLOCK is blocked,
 * ALLOW is allowed, and anything else is unsure.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const backendDir = join(repoRoot, 'apps/backend');
const extensionDir = join(repoRoot, 'apps/extension');

export const PASSWORD = 'E2e-Password-2026';

export type Stack = {
  apiUrl: string;
  siteUrl: (host: string, path: string) => string;
  context: BrowserContext;
  extensionId: string;
  worker: Worker;
  stop(): Promise<void>;
};

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolvePort(port));
    });
  });
}

/** Backend env files in the order the backend reads them: apps/backend/.env first, then the repo root. First value wins. */
function backendEnv(): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const file of [join(backendDir, '.env'), join(repoRoot, '.env')]) {
    if (!existsSync(file)) continue;
    for (const [key, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
      if (value !== undefined && merged[key] === undefined) merged[key] = value;
    }
  }
  return merged;
}

async function waitFor<T>(what: string, probe: () => Promise<T | null | undefined | false>, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}

export { waitFor };

function titleFor(path: string): string {
  if (path.startsWith('/block')) return 'BLOCK celebrity gossip';
  if (path.startsWith('/allow')) return 'ALLOW python tutorial';
  return 'Meeting notes';
}

function startSiteServer(port: number): Promise<Server> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html><head><title>${titleFor(path)}</title></head><body><h1>${titleFor(path)}</h1><p>${path}</p></body></html>`);
  });
  return new Promise((resolveServer) => server.listen(port, '127.0.0.1', () => resolveServer(server)));
}

export async function startStack(): Promise<Stack> {
  if (!existsSync(join(backendDir, 'dist/main.js'))) {
    throw new Error('The backend is not built. Run `pnpm --filter @focusguard/backend build` first.');
  }
  const env = backendEnv();
  for (const key of ['POLICY_SIGNING_KEY_ID', 'POLICY_SIGNING_PRIVATE_KEY']) {
    if (!env[key]) throw new Error(`${key} is missing. Run \`pnpm keys:generate --write\` first.`);
  }

  const apiPort = await freePort();
  const sitePort = await freePort();
  const apiUrl = `http://127.0.0.1:${apiPort}`;

  const backend: ChildProcess = spawn(process.execPath, ['dist/main.js'], {
    cwd: backendDir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      API_PORT: String(apiPort),
      API_PUBLIC_URL: apiUrl,
      CORS_ORIGINS: 'chrome-extension://*',
      CLASSIFIER_PROVIDER: 'mock',
      EMERGENCY_COOLDOWN_SECONDS: '0',
      SENTRY_DSN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let backendLog = '';
  backend.stdout?.on('data', (chunk) => (backendLog += String(chunk)));
  backend.stderr?.on('data', (chunk) => (backendLog += String(chunk)));
  let backendExited = false;
  backend.once('exit', () => (backendExited = true));

  const site = await startSiteServer(sitePort);
  const userDataDir = mkdtempSync(join(tmpdir(), 'focusguard-e2e-profile-'));
  const buildDir = mkdtempSync(join(tmpdir(), 'focusguard-e2e-extension-'));
  let context: BrowserContext | undefined;

  const stop = async (): Promise<void> => {
    // Set E2E_VERBOSE=1 to see what the backend logged, which is usually where a failing run explains itself.
    if (process.env.E2E_VERBOSE) console.log(`--- backend log ---\n${backendLog.slice(-6000)}`);
    await context?.close().catch(() => undefined);
    await new Promise<void>((done) => site.close(() => done()));
    if (!backendExited) backend.kill();
    // Windows keeps the profile locked for a moment after Chromium exits, so retry instead of leaving it behind.
    const retry = { recursive: true, force: true, maxRetries: 10, retryDelay: 300 } as const;
    rmSync(userDataDir, retry);
    rmSync(buildDir, retry);
  };

  try {
    await waitFor('the backend to answer', async () => {
      if (backendExited) throw new Error(`the backend exited early:\n${backendLog.slice(-1500)}`);
      const res = await fetch(`${apiUrl}/api/v1/health`).catch(() => null);
      return res?.ok;
    });

    // Build a throwaway copy of the extension that talks to this backend and trusts its signing key.
    execFileSync(process.execPath, ['build.mjs'], {
      cwd: extensionDir,
      env: {
        ...process.env,
        EXTENSION_OUT_DIR: buildDir,
        VITE_API_BASE_URL: apiUrl,
        VITE_POLICY_PUBLIC_KEYS: JSON.stringify({ [env.POLICY_SIGNING_KEY_ID!]: derivePublicKey(env.POLICY_SIGNING_PRIVATE_KEY!) }),
      },
      stdio: 'ignore',
    });

    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium', // the full browser: the headless shell cannot load extensions
      headless: true,
      args: [
        `--disable-extensions-except=${buildDir}`,
        `--load-extension=${buildDir}`,
        '--host-resolver-rules=MAP *.example 127.0.0.1',
      ],
    });
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 20_000 }));
    if (process.env.E2E_VERBOSE) worker.on('console', (message) => (backendLog += `\n[worker ${message.type()}] ${message.text()}`));
    return {
      apiUrl,
      siteUrl: (host, path) => `http://${host}:${sitePort}${path}`,
      context,
      extensionId: new URL(worker.url()).host,
      worker,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Minimal API client for arranging the account the extension signs into. */
export async function arrangeAccount(apiUrl: string, blockedDomain: string) {
  const call = async (method: string, path: string, token: string | null, body?: unknown) => {
    const res = await fetch(`${apiUrl}/api/v1${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : ((await res.json()) as Record<string, any>);
  };
  const email = `e2e-${crypto.randomUUID()}@example.com`;
  const auth = (await call('POST', '/auth/register', null, { email, password: PASSWORD }))!;
  const token = auth.tokens.accessToken as string;
  await call('POST', '/goals', token, {
    title: 'Learn Python',
    description: 'Learn Python programming and build an inventory application with object oriented design.',
  });
  await call('POST', '/restrictions', token, { kind: 'domain', value: blockedDomain });
  return {
    email,
    async remove() {
      await call('DELETE', '/account', token, { password: PASSWORD, confirmation: 'DELETE' });
    },
  };
}

/**
 * The page-side question lives in a closed shadow root, so a page script (and
 * Playwright locators) cannot see it. The DevTools protocol can: this reads and
 * clicks it the way a person would, without weakening the production page.
 */
export class AskProbe {
  private constructor(private readonly cdp: CDPSession, private readonly page: Page) {}

  static async attach(page: Page): Promise<AskProbe> {
    return new AskProbe(await page.context().newCDPSession(page), page);
  }

  private async shadowNodes(): Promise<any[] | null> {
    const { root } = await this.cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const find = (node: any): any | null => {
      const attrs: string[] = node.attributes ?? [];
      if (attrs[attrs.indexOf('id') + 1] === 'focusguard-ask' && attrs.includes('id')) return node;
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
        const hit = find(child);
        if (hit) return hit;
      }
      return null;
    };
    const host = find(root);
    return host?.shadowRoots?.[0] ? [host.shadowRoots[0]] : null;
  }

  /** Visible text of the question, or null when it is not on the page. */
  async text(): Promise<string | null> {
    const nodes = await this.shadowNodes();
    if (!nodes) return null;
    const out: string[] = [];
    const walk = (node: any): void => {
      if (node.nodeType === 3 && node.nodeValue?.trim()) out.push(node.nodeValue.trim());
      for (const child of node.children ?? []) walk(child);
    };
    walk(nodes[0]);
    return out.join(' ');
  }

  async click(label: string): Promise<void> {
    const nodes = await this.shadowNodes();
    if (!nodes) throw new Error('The question is not on the page.');
    const find = (node: any): any | null => {
      if (node.nodeName === 'BUTTON' && (node.children ?? []).some((c: any) => c.nodeValue === label)) return node;
      for (const child of node.children ?? []) {
        const hit = find(child);
        if (hit) return hit;
      }
      return null;
    };
    const button = find(nodes[0]);
    if (!button) throw new Error(`No "${label}" button in the question.`);
    const { model } = await this.cdp.send('DOM.getBoxModel', { backendNodeId: button.backendNodeId });
    const [x1, y1, , , x3, y3] = model.content;
    await this.page.mouse.click((x1! + x3!) / 2, (y1! + y3!) / 2);
  }

  async detach(): Promise<void> {
    await this.cdp.detach().catch(() => undefined);
  }
}
