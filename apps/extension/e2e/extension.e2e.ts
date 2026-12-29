import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { arrangeAccount, AskProbe, PASSWORD, startStack, waitFor, type Stack } from './harness';

/**
 * The extension in a real browser, against the real backend (PRD: "end-to-end
 * tests cover the extension"). The steps share one signed-in browser profile
 * and run in order, like a person would use it:
 *
 *   sign in -> pre-open manually restricted tabs -> start a Strict session ->
 *   already-open restricted tabs are redirected -> blocked sites show the pause
 *   page -> an unsure page gets a question -> configured learning resources
 *   open, an unconfigured AI block stays closed -> fresh tabs, reload and
 *   history navigation cannot bypass -> a service-worker restart keeps the
 *   restrictions -> essential pages stay reachable -> classifier outage keeps
 *   manual rules and never auto-blocks -> dashboard/API health is honest ->
 *   stopping early clears rules and opens everything again.
 *
 * A second Strict session without manual restrictions then checks goal-aware
 * classification on shared platforms: relevant YouTube/Instagram pages stay
 * open, unrelated pages on the same domains are set aside, SPA navigation is
 * re-evaluated, and ending the session restores normal browsing.
 */

const BLOCKED = 'blocked.example';
const INSTAGRAM = 'instagram.example';
const YOUTUBE = 'youtube.example';
/**
 * Steps that depend on the browser talking to the local backend get a long limit. On a busy Windows machine
 * Chromium's requests to localhost and its extension API calls occasionally stall for 20 s or more
 * (seen with the backend answering in ~100 ms); the extension is correct, it just has to be waited for.
 */
const SLOW_BROWSER_MS = 75_000;
const run = crypto.randomUUID().slice(0, 8);

let stack: Stack;
let account: Awaited<ReturnType<typeof arrangeAccount>>;
let popup: Page;
let pausePage: Page;
let activeSessionId: string;

const popupUrl = () => `chrome-extension://${stack.extensionId}/popup/popup.html`;

async function expectManualBlock(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.waitForURL(/block\/block\.html\?reason=manual_block/, { timeout: SLOW_BROWSER_MS });
  await page.locator('body.ready').waitFor({ timeout: SLOW_BROWSER_MS });
  await expect(page.locator('#reason').textContent()).resolves.toContain('is on your own block list');
  expect(page.url()).not.toContain(`//${new URL(url).hostname}`);
}

async function readStoredState(worker = stack.worker): Promise<{
  activeSession: { sessionId: string; strictness: string; policy: { manualRules: unknown[] } } | undefined;
  diagnostics: {
    activeSessionId: string | null;
    policyVersion: number | null;
    installedRuleIds: number[];
    restrictions: Array<{ value: string }>;
    signatureVerification: { ok: boolean } | null;
    lastSync: { result: string } | null;
    heartbeat: { ok: boolean } | null;
    lastReconciledAt: string | null;
  } | undefined;
  status: { status: string; rulesInstalled: number; policyVerified: boolean; activeSessionId: string | null } | undefined;
  rules: Array<{ id: number; condition: { urlFilter?: string }; action: { redirect?: { url?: string } } }>;
}> {
  return worker.evaluate(async () => {
    const stored = await chrome.storage.local.get(['activeSession', 'diagnostics', 'enforcementStatus']);
    const rules = await chrome.declarativeNetRequest.getDynamicRules();
    return {
      activeSession: stored.activeSession,
      diagnostics: stored.diagnostics,
      status: stored.enforcementStatus,
      rules,
    };
  }) as Promise<any>;
}

async function endSessionEarly(page: Page, reason: string): Promise<void> {
  await page.bringToFront();
  await page.reload();
  await page.locator('#activeView').waitFor({ state: 'visible', timeout: SLOW_BROWSER_MS });
  await page.getByRole('button', { name: 'I need to stop early' }).click();
  await page.locator('#reasonText').fill(reason);
  await page.getByRole('button', { name: 'Request release' }).click();
  await page.locator('#createView').waitFor({ state: 'visible', timeout: SLOW_BROWSER_MS });
}

beforeAll(async () => {
  stack = await startStack();
  account = await arrangeAccount(stack.apiUrl, [BLOCKED, INSTAGRAM, YOUTUBE]);
}, 180_000);

afterAll(async () => {
  try {
    stack?.setKillSwitch(false);
  } catch {
    // Best effort cleanup; the switch is reset by the test that flips it.
  }
  await account?.remove().catch(() => undefined);
  await stack?.stop();
}, 60_000);

describe('FocusGuard extension', () => {
  it('signs in and starts a Strict session that closes already-open restricted tabs', async () => {
    popup = await stack.context.newPage();
    await popup.goto(popupUrl());
    await popup.getByLabel('Email').fill(account.email);
    await popup.getByLabel('Password').fill(PASSWORD);
    await popup.getByRole('button', { name: 'Sign in' }).click();

    await popup.locator('#createView').waitFor({ state: 'visible', timeout: SLOW_BROWSER_MS });

    // These tabs are open and loading normally before the session is committed.
    const instagramTab = await stack.context.newPage();
    const instagramUrl = stack.siteUrl(INSTAGRAM, `/allow/already-open-${run}`);
    await instagramTab.goto(instagramUrl);
    await instagramTab.waitForTimeout(500);
    expect(instagramTab.url()).toBe(instagramUrl);

    const youtubeTab = await stack.context.newPage();
    const youtubeUrl = stack.siteUrl(YOUTUBE, `/allow/already-open-${run}`);
    await youtubeTab.goto(youtubeUrl);
    await youtubeTab.waitForTimeout(500);
    expect(youtubeTab.url()).toBe(youtubeUrl);

    await popup.bringToFront();
    await popup.locator('#goalSelect').selectOption({ label: 'Learn Python' });
    await popup.locator('#strictness').selectOption('strict');
    await popup.getByRole('button', { name: BLOCKED }).click();
    await popup.getByRole('button', { name: INSTAGRAM }).click();
    await popup.getByRole('button', { name: YOUTUBE }).click();
    // One exact page on a shared platform, plus one learning domain.
    await popup.locator('#learningResources').fill(
      `${stack.siteUrl('news.example', `/block/${run}`)}\nlectures.example`,
    );
    await popup.getByRole('button', { name: 'Start focus session' }).click();

    await popup.locator('#activeView').waitFor({ state: 'visible', timeout: SLOW_BROWSER_MS });
    await expect(popup.locator('#activeGoal').textContent()).resolves.toBe('Learn Python');
    await expect(popup.locator('#activeMeta').textContent()).resolves.toContain('Strict');
    await expect(popup.locator('#statusPill').textContent()).resolves.toBe('Protected');
    await expect(popup.locator('#countdown').textContent()).resolves.toMatch(/^\d+:\d{2}$/);

    const stored = await readStoredState();
    activeSessionId = stored.activeSession!.sessionId;
    expect(stored.activeSession!.strictness).toBe('strict');
    expect(stored.activeSession!.policy.manualRules).toHaveLength(3);

    // Already-open manually restricted tabs are redirected without a reload.
    await instagramTab.waitForURL(/block\/block\.html\?reason=manual_block/, { timeout: SLOW_BROWSER_MS });
    await instagramTab.locator('body.ready').waitFor();
    await expect(instagramTab.locator('#reason').textContent()).resolves.toContain('is on your own block list');
    expect(instagramTab.url()).not.toContain(INSTAGRAM);

    await youtubeTab.waitForURL(/block\/block\.html\?reason=manual_block/, { timeout: SLOW_BROWSER_MS });
    await youtubeTab.locator('body.ready').waitFor();
    await expect(youtubeTab.locator('#reason').textContent()).resolves.toContain('is on your own block list');
    expect(youtubeTab.url()).not.toContain(YOUTUBE);
    await instagramTab.close();
    await youtubeTab.close();
  });

  it('shows minutes left on the toolbar badge', async () => {
    const text = await waitFor('the badge', async () => {
      const value = await stack.worker.evaluate(() => chrome.action.getBadgeText({}));
      return /^\d+m$/.test(value) ? value : null;
    });
    expect(Number.parseInt(text, 10)).toBeGreaterThan(20);
  });

  it('sets a blocked site aside with a pause page that leads with the goal', async () => {
    pausePage = await stack.context.newPage();
    await pausePage.goto(stack.siteUrl(BLOCKED, '/'));
    await pausePage.waitForURL(/block\/block\.html/);
    await pausePage.locator('body.ready').waitFor();

    await expect(pausePage.locator('#goalTitle').textContent()).resolves.toBe('Learn Python');
    await expect(pausePage.locator('#reason').textContent()).resolves.toContain('is on your own block list');
    await expect(pausePage.locator('#timeLeft').textContent()).resolves.toMatch(/min|h/);
    await expect(pausePage.getByRole('button', { name: 'Back to work' }).isVisible()).resolves.toBe(true);
    // A manual block has no way around it while the session runs.
    await expect(pausePage.locator('#overrideBtn').count()).resolves.toBe(0);
    await expect(pausePage.getByRole('button', { name: 'This is part of my goal' }).count()).resolves.toBe(0);
    await expect(pausePage.locator('#fine').isHidden()).resolves.toBe(true);
    // The old stop-sign language is gone.
    await expect(pausePage.locator('body').textContent()).resolves.not.toMatch(/blocked by focusguard|this page is blocked/i);

    // "Back to work" returns to the previous page or closes the tab, never opens the blocked URL.
    const backPage = await stack.context.newPage();
    await backPage.goto(stack.siteUrl(BLOCKED, `/back/${run}`));
    await backPage.waitForURL(/block\/block\.html/, { timeout: SLOW_BROWSER_MS });
    await backPage.locator('body.ready').waitFor();
    const backBlockUrl = backPage.url();
    await backPage.getByRole('button', { name: 'Back to work' }).click();
    await waitFor('Back to work to leave the pause page', async () => {
      if (backPage.isClosed()) return true;
      return backPage.url() !== backBlockUrl ? true : null;
    });
    if (!backPage.isClosed()) {
      expect(backPage.url()).not.toContain(`/back/${run}`);
      expect(backPage.url()).not.toMatch(/^https?:\/\/blocked\.example/);
      await backPage.close();
    }
  });

  it('keeps an unsure page open and asks one question, once per site', async () => {
    const page = await stack.context.newPage();
    await page.goto(stack.siteUrl('notes.example', `/unsure/${run}-1`));
    const probe = await AskProbe.attach(page);

    const text = await waitFor('the question', () => probe.text(), SLOW_BROWSER_MS);
    expect(text).toContain('Is this part of');
    expect(text).toContain('Learn Python');
    // The page itself was not touched.
    expect(page.url()).toContain(`/unsure/${run}-1`);

    await probe.click('Yes, keep it open');
    await waitFor('the question to go away', async () => ((await probe.text()) === null ? true : null));

    // Another page on the same site: no second question.
    await page.goto(stack.siteUrl('notes.example', `/unsure/${run}-2`));
    await page.waitForTimeout(3_000);
    expect(await probe.text()).toBeNull();
    expect(page.url()).toContain(`/unsure/${run}-2`);
    await probe.detach();
    await page.close();
  });

  it('honours pre-session learning resources and never self-unlocks an AI block', async () => {
    const page = await stack.context.newPage();

    // The configured exact page opens without being classified.
    const configuredTarget = stack.siteUrl('news.example', `/block/${run}`);
    await page.goto(configuredTarget);
    await page.waitForTimeout(2_000);
    expect(page.url()).toBe(configuredTarget);

    // The configured domain covers its pages and subdomains.
    const domainTarget = stack.siteUrl('lectures.example', `/block/${run}`);
    const domainPage = await stack.context.newPage();
    await domainPage.goto(domainTarget);
    await domainPage.waitForTimeout(2_000);
    expect(domainPage.url()).toBe(domainTarget);
    await domainPage.close();

    // The same shared platform is not opened wholesale: another page is still set aside.
    const blockedTarget = stack.siteUrl('news.example', `/block/other-${run}`);
    await page.goto(blockedTarget);
    await page.waitForURL(/block\/block\.html\?id=/, { timeout: SLOW_BROWSER_MS });
    await page.locator('body.ready').waitFor();

    await expect(page.locator('#reason').textContent()).resolves.toContain("doesn't look like part of that");
    await expect(page.locator('#why').textContent()).resolves.toContain('Mock: title requested block.');
    await expect(page.locator('#overrideBtn').count()).resolves.toBe(0);
    await expect(page.getByRole('button', { name: 'This is part of my goal' }).count()).resolves.toBe(0);
    await expect(page.getByRole('button', { name: 'Wrong call? Tell us' }).isVisible()).resolves.toBe(true);

    // Feedback is recorded for future configuration but does not open the page.
    const blockUrl = page.url();
    await page.getByRole('button', { name: 'Wrong call? Tell us' }).click();
    await page.locator('#feedbackMsg').waitFor({ state: 'visible', timeout: SLOW_BROWSER_MS });
    await page.waitForTimeout(1_000);
    expect(page.url()).toBe(blockUrl);

    // A direct old self-override runtime message is not recognised and grants nothing.
    const overrideReply = await popup.evaluate(
      async ({ pageIdentity, url, domain }) => {
        try {
          return await chrome.runtime.sendMessage({
            type: 'recordOverride',
            pageIdentity,
            url,
            domain,
          });
        } catch (error) {
          return { ok: false, error: String(error) };
        }
      },
      { pageIdentity: `news.example/block/other-${run}`, url: blockedTarget, domain: 'news.example' },
    );
    expect((overrideReply as { ok?: boolean } | undefined)?.ok).not.toBe(true);

    // A stale legacy override grant left in storage cannot open the page either.
    await stack.worker.evaluate(
      async ({ pageIdentity }) => {
        await chrome.storage.local.set({
          overrides: { [pageIdentity]: { grantedAt: new Date().toISOString() } },
        });
      },
      { pageIdentity: `news.example/block/other-${run}` },
    );
    await page.goto(blockedTarget);
    await page.waitForURL(/block\/block\.html\?id=/, { timeout: SLOW_BROWSER_MS });
    await page.locator('body.ready').waitFor();
    await expect(page.locator('#reason').textContent()).resolves.toContain("doesn't look like part of that");
    await page.close();
  });

  it('blocks fresh tabs and cannot be bypassed by another tab, refresh or history navigation', async () => {
    const firstTab = await stack.context.newPage();
    await expectManualBlock(firstTab, stack.siteUrl(INSTAGRAM, `/allow/fresh-${run}`));

    const secondTab = await stack.context.newPage();
    await expectManualBlock(secondTab, stack.siteUrl(YOUTUBE, `/allow/fresh-${run}`));
    // A second tab on the same restricted domain gets the same treatment.
    const thirdTab = await stack.context.newPage();
    await expectManualBlock(thirdTab, stack.siteUrl(INSTAGRAM, `/allow/second-tab-${run}`));

    // Switching tabs and refreshing a blocked tab never reveals the restricted page.
    await firstTab.bringToFront();
    await firstTab.reload({ waitUntil: 'domcontentloaded' });
    await firstTab.locator('body.ready').waitFor({ timeout: SLOW_BROWSER_MS });
    expect(firstTab.url()).toMatch(/block\/block\.html/);
    expect(firstTab.url()).not.toContain(INSTAGRAM);

    // Visiting an allowed page, then a restricted one, then going back and forward.
    const historyTab = await stack.context.newPage();
    const safeUrl = stack.siteUrl('notes.example', `/allow/history-${run}`);
    await historyTab.goto(safeUrl);
    await historyTab.waitForTimeout(1_500);
    expect(historyTab.url()).toBe(safeUrl);
    const restrictedUrl = stack.siteUrl(INSTAGRAM, `/allow/history-${run}`);
    await historyTab.evaluate((url) => {
      location.href = url;
    }, restrictedUrl);
    await historyTab.waitForURL(/block\/block\.html/, { timeout: SLOW_BROWSER_MS });
    await historyTab.locator('body.ready').waitFor();
    await historyTab.goBack({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await historyTab.waitForTimeout(500);
    expect(historyTab.url()).not.toContain(INSTAGRAM);
    if (historyTab.url() === safeUrl) {
      await historyTab.goForward({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await historyTab.waitForURL(/block\/block\.html/, { timeout: SLOW_BROWSER_MS }).catch(() => undefined);
      await historyTab.locator('body.ready').waitFor({ timeout: SLOW_BROWSER_MS });
    }
    expect(historyTab.url()).toMatch(/block\/block\.html/);
    expect(historyTab.url()).not.toContain(INSTAGRAM);

    // Reloading the original restricted URL directly is still a manual block.
    await historyTab.goto(stack.siteUrl(INSTAGRAM, `/allow/reload-${run}`));
    await historyTab.waitForURL(/block\/block\.html/, { timeout: SLOW_BROWSER_MS });
    await historyTab.locator('body.ready').waitFor();
    await historyTab.reload({ waitUntil: 'domcontentloaded' });
    await historyTab.locator('body.ready').waitFor({ timeout: SLOW_BROWSER_MS });
    expect(historyTab.url()).toMatch(/block\/block\.html/);

    await firstTab.close();
    await secondTab.close();
    await thirdTab.close();
    await historyTab.close();
  });

  it('keeps restrictions, rules and diagnostics across a service-worker restart', async () => {
    const before = await readStoredState();
    expect(before.rules).toHaveLength(3);
    const filters = before.rules.map((rule) => rule.condition.urlFilter);
    expect(filters).toEqual(expect.arrayContaining([`||${BLOCKED}^`, `||${INSTAGRAM}^`, `||${YOUTUBE}^`]));
    for (const rule of before.rules) {
      expect(rule.action.redirect?.url).toContain('block/block.html?reason=manual_block');
    }
    expect(before.diagnostics?.activeSessionId).toBe(activeSessionId);
    expect(before.diagnostics?.policyVersion).toBe(1);
    expect(before.diagnostics?.signatureVerification?.ok).toBe(true);
    expect(before.diagnostics?.installedRuleIds).toEqual([1, 2, 3]);
    expect(before.diagnostics?.restrictions.map((r) => r.value)).toEqual(
      expect.arrayContaining([BLOCKED, INSTAGRAM, YOUTUBE]),
    );
    expect(before.status).toMatchObject({ status: 'ok', rulesInstalled: 3, policyVerified: true });

    const oldWorker = stack.worker;
    await oldWorker.evaluate(() => {
      (globalThis as unknown as { __fgEpoch?: string }).__fgEpoch = 'before-restart';
    });
    const newWorker = await stack.restartServiceWorker(popup);
    // A restarted worker has a fresh JavaScript context: the marker is gone.
    await waitFor(
      'the restarted service worker to boot with a fresh context',
      async () => {
        try {
          const epoch = await newWorker.evaluate(
            () => (globalThis as unknown as { __fgEpoch?: string }).__fgEpoch ?? null,
          );
          return epoch === null ? true : null;
        } catch {
          return null;
        }
      },
      SLOW_BROWSER_MS,
    );
    const epoch = await newWorker.evaluate(
      () => (globalThis as unknown as { __fgEpoch?: string }).__fgEpoch ?? null,
    );
    expect(epoch).toBeNull();

    // The worker restores its verified policy and rules when it wakes.
    const after = await waitFor(
      'restored enforcement after the worker restart',
      async () => {
        const state = await readStoredState();
        return state.status?.status === 'ok' &&
          state.status.rulesInstalled === 3 &&
          state.diagnostics?.activeSessionId === activeSessionId &&
          state.diagnostics?.installedRuleIds.length === 3 &&
          state.rules.length === 3
          ? state
          : null;
      },
      SLOW_BROWSER_MS,
    );
    expect(after.activeSession?.sessionId).toBe(activeSessionId);
    expect(after.activeSession?.strictness).toBe('strict');

    // New and existing tabs remain restricted after the restart.
    const afterRestart = await stack.context.newPage();
    await expectManualBlock(afterRestart, stack.siteUrl(INSTAGRAM, `/allow/after-restart-${run}`));
    await afterRestart.close();

    // The extension page still reports the verified diagnostics.
    await popup.locator('#activeView').waitFor({ state: 'visible', timeout: SLOW_BROWSER_MS });
    await popup.locator('details.details summary').click();
    const details = (await popup.locator('#protection').textContent()) ?? '';
    expect(details).toContain('Your session policy is verified.');
    expect(details).toContain(`Session ${activeSessionId.slice(0, 8)}, policy v1.`);
    expect(details).toContain('Installed rule ids: 1, 2, 3.');
    expect(details).toContain('Signature checked.');
    expect(details).toContain('Last sync:');
  });

  it('keeps essential resources accessible while manual restrictions are active', async () => {
    const page = await stack.context.newPage();
    const essential = stack.siteUrl('127.0.0.1', `/block/essential-${run}`);
    await page.goto(essential);
    await page.waitForTimeout(2_500);
    expect(page.url()).toBe(essential);
    await expect(page.locator('title').textContent()).resolves.toBe('BLOCK celebrity gossip');
    const probe = await AskProbe.attach(page);
    expect(await probe.text()).toBeNull();
    await probe.detach();
    await page.close();
  });

  it('keeps manual rules and never auto-blocks when the classifier is unavailable', async () => {
    stack.setKillSwitch(true);
    try {
      await waitFor(
        'the classifier kill switch to take effect',
        async () => {
          const flags = await account.api('GET', '/flags');
          return flags?.classifierKillSwitch === true ? true : null;
        },
        20_000,
      );

      const aiPage = await stack.context.newPage();
      const unavailableUrl = stack.siteUrl(`unavailable-${run}.example`, `/block/when-ai-is-off-${run}`);
      await aiPage.goto(unavailableUrl);
      const probe = await AskProbe.attach(aiPage);
      const question = await waitFor('the uncertainty question while AI is unavailable', () => probe.text(), SLOW_BROWSER_MS);
      expect(question).toContain('Is this part of');
      expect(question).toContain('Learn Python');
      // A title that the mock classifier would block stays open as uncertainty.
      expect(aiPage.url()).toBe(unavailableUrl);
      await probe.detach();
      await aiPage.close();

      // Manual DNR restrictions keep enforcing without the classifier.
      const manual = await stack.context.newPage();
      await expectManualBlock(manual, stack.siteUrl(YOUTUBE, `/allow/ai-off-${run}`));
      await manual.close();

      const state = await readStoredState();
      expect(state.rules).toHaveLength(3);
      expect(state.status).toMatchObject({ status: 'ok', rulesInstalled: 3, policyVerified: true });
    } finally {
      stack.setKillSwitch(false);
      await waitFor(
        'the classifier kill switch to clear',
        async () => {
          const flags = await account.api('GET', '/flags');
          return flags?.classifierKillSwitch === false ? true : null;
        },
        20_000,
      );
    }
  });

  it('reports honest protection status to the dashboard API and acknowledges the session device', async () => {
    const auth = (await stack.worker.evaluate(async () => (await chrome.storage.local.get('auth')).auth)) as {
      deviceId: string;
    };
    expect(auth.deviceId).toMatch(/^[0-9a-f-]{36}$/);

    const devices = await waitFor(
      'the extension device to report ok and a fresh last-seen time',
      async () => {
        const response = await account.api('GET', '/devices');
        const device = (response?.devices as Array<Record<string, any>> | undefined)?.find(
          (entry) => entry.id === auth.deviceId,
        );
        return device &&
          device.enforcementStatus === 'ok' &&
          typeof device.lastSeenAt === 'string' &&
          Date.parse(device.lastSeenAt) > Date.now() - 60_000
          ? device
          : null;
      },
      SLOW_BROWSER_MS,
    );
    expect(['chrome_extension', 'edge_extension']).toContain(devices.type);

    const sessionDevices = await waitFor(
      'the active session device to acknowledge enforcing',
      async () => {
        const response = await account.api('GET', `/sessions/${activeSessionId}/devices`);
        const row = (response?.devices as Array<Record<string, any>> | undefined)?.find(
          (entry) => entry.deviceId === auth.deviceId,
        );
        return row &&
          row.state === 'enforcing' &&
          row.enforcementStatus === 'ok' &&
          row.policyVersion === 1 &&
          typeof row.acknowledgedAt === 'string'
          ? row
          : null;
      },
      SLOW_BROWSER_MS,
    );
    expect(sessionDevices.lastSeenAt).toBeTruthy();

    const active = await account.api('GET', `/sessions/active?deviceId=${encodeURIComponent(auth.deviceId)}`);
    expect(active?.session).toMatchObject({
      id: activeSessionId,
      status: 'active',
      strictness: 'strict',
    });
    expect(active?.policy?.manualRules).toHaveLength(3);
  });

  it('shows Protected and a recent Last seen on the real dashboard', async () => {
    const dashboard = await stack.context.newPage();
    const webOrigin = new URL(stack.webUrl).origin;
    // The dashboard build talks to the default local API origin; proxy its API
    // calls to this run's random backend port and satisfy CORS for the test origin.
    await dashboard.route('**/api/v1/**', async (route) => {
      const request = route.request();
      const cors = {
        'access-control-allow-origin': webOrigin,
        'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
        'access-control-allow-headers': 'content-type,authorization,idempotency-key',
        'access-control-max-age': '600',
      };
      if (request.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: cors });
        return;
      }
      const targetUrl = request.url().replace(/^https?:\/\/[^/]+/, stack.apiUrl);
      const headers = { ...request.headers() };
      delete headers.origin;
      delete headers.referer;
      const response = await route.fetch({ url: targetUrl, headers });
      await route.fulfill({
        status: response.status(),
        headers: {
          ...cors,
          'content-type': response.headers()['content-type'] ?? 'application/json',
        },
        body: await response.body(),
      });
    });

    await dashboard.goto(`${stack.webUrl}/login`);
    await dashboard.locator('#email').fill(account.email);
    await dashboard.locator('#password').fill(PASSWORD);
    await dashboard.getByRole('button', { name: 'Sign in' }).click();
    await waitFor(
      'the dashboard to render the signed-in home page',
      async () => (new URL(dashboard.url()).pathname === '/' ? true : null),
      SLOW_BROWSER_MS,
    );

    const card = dashboard.locator('.card.stat').filter({ hasText: 'Protection' });
    await waitFor(
      'the dashboard Protection card to report Protected',
      async () => {
        const pill = (await card.locator('.pill').textContent().catch(() => null))?.trim();
        const hint = (await card.locator('.hint').textContent().catch(() => null)) ?? '';
        return pill === 'Protected' && hint.includes('The extension is enforcing your session locally.') && !hint.includes('never')
          ? true
          : null;
      },
      SLOW_BROWSER_MS,
    );
    const hint = (await card.locator('.hint').textContent()) ?? '';
    expect(hint).toMatch(/Last seen (?!never).+/);
    await expect(card.locator('.pill').textContent()).resolves.toBe('Protected');
    const bodyText = (await dashboard.locator('body').textContent()) ?? '';
    expect(bodyText).not.toContain('Not verified');
    expect(bodyText).not.toContain('ProtectionUnknown');
    await dashboard.close();
  });

  it('ends early with a neutral finish, removes session restrictions, and clears the badge', async () => {
    await endSessionEarly(popup, 'Something came up that I need to deal with.');
    await expect(popup.locator('#finishedTitle').textContent()).resolves.toBe('Session ended early');
    const detail = (await popup.locator('#finishedDetail').textContent()) ?? '';
    expect(detail).toMatch(/of a planned 25 on Learn Python\./);
    expect(detail).toMatch(/pages? set aside/);
    // Nothing in the finish reads as a failure.
    expect(`${await popup.locator('#finished').textContent()}`).not.toMatch(/fail|gave up|quit|violat/i);

    // The pause page that was still open follows the session and opens up by itself.
    await waitFor('the pause page to open up', async () => {
      const lead = await pausePage.locator('#lead').textContent();
      return lead === 'Your session is finished' ? true : null;
    });

    // Session-specific restrictions are removed from the browser.
    const cleared = await waitFor(
      'rules and session diagnostics to clear',
      async () => {
        const state = await readStoredState();
        return state.rules.length === 0 &&
          state.activeSession === undefined &&
          state.diagnostics?.activeSessionId === null &&
          state.diagnostics?.installedRuleIds.length === 0 &&
          state.diagnostics?.restrictions.length === 0
          ? state
          : null;
      },
      SLOW_BROWSER_MS,
    );
    expect(cleared.status?.activeSessionId).toBeNull();

    const previouslyBlocked = [
      stack.siteUrl(BLOCKED, `/after/${run}`),
      stack.siteUrl(INSTAGRAM, `/allow/after-session-${run}`),
      stack.siteUrl(YOUTUBE, `/block/after-session-${run}`),
    ];
    for (const url of previouslyBlocked) {
      const free = await stack.context.newPage();
      await free.goto(url);
      await free.waitForTimeout(1_500);
      expect(free.url()).toBe(url);
      await free.close();
    }

    const badge = await stack.worker.evaluate(() => chrome.action.getBadgeText({}));
    expect(badge).toBe('');

    // Legacy self-override storage is cleaned up when the session closes.
    const leftoverOverrides = await stack.worker.evaluate(async () => {
      const stored = await chrome.storage.local.get('overrides');
      return stored.overrides ?? null;
    });
    expect(leftoverOverrides).toBeNull();
  });

  it('starts a Strict goal-aware session without manual restrictions', async () => {
    await popup.bringToFront();
    await popup.locator('#createView').waitFor({ state: 'visible', timeout: SLOW_BROWSER_MS });
    await popup.locator('#goalSelect').selectOption({ label: 'Learn Python' });
    await popup.locator('#strictness').selectOption('strict');
    expect(await popup.locator('#restrictionList .chip.selected').count()).toBe(0);
    await popup.getByRole('button', { name: 'Start focus session' }).click();
    await popup.locator('#activeView').waitFor({ state: 'visible', timeout: SLOW_BROWSER_MS });
    await expect(popup.locator('#activeMeta').textContent()).resolves.toContain('Strict');
    await expect(popup.locator('#statusPill').textContent()).resolves.toBe('Protected');

    const state = await readStoredState();
    expect(state.activeSession!.sessionId).not.toBe(activeSessionId);
    expect(state.activeSession!.strictness).toBe('strict');
    expect(state.activeSession!.policy.manualRules).toHaveLength(0);
    expect(state.rules).toHaveLength(0);
    activeSessionId = state.activeSession!.sessionId;
  });

  it('classifies relevant and unrelated pages on the same shared platforms by goal', async () => {
    // Relevant YouTube lesson: allowed without a question.
    const youtubeAllowed = await stack.context.newPage();
    const youtubeAllowedUrl = stack.siteUrl(YOUTUBE, `/allow/python-lesson-${run}`);
    await youtubeAllowed.goto(youtubeAllowedUrl);
    await youtubeAllowed.waitForTimeout(2_500);
    expect(youtubeAllowed.url()).toBe(youtubeAllowedUrl);

    // Unrelated YouTube entertainment: not automatically allowed.
    const youtubeBlocked = await stack.context.newPage();
    const youtubeBlockedUrl = stack.siteUrl(YOUTUBE, `/block/celebrity-gossip-${run}`);
    await youtubeBlocked.goto(youtubeBlockedUrl);
    await youtubeBlocked.waitForURL(/block\/block\.html\?id=/, { timeout: SLOW_BROWSER_MS });
    await youtubeBlocked.locator('body.ready').waitFor();
    await expect(youtubeBlocked.locator('#reason').textContent()).resolves.toContain("doesn't look like part of that");
    await expect(youtubeBlocked.locator('#why').textContent()).resolves.toContain('Mock: title requested block.');
    expect(youtubeBlocked.url()).not.toContain(YOUTUBE);
    expect(new URL(youtubeAllowedUrl).hostname).toBe(new URL(youtubeBlockedUrl).hostname);

    // Relevant Instagram study page: allowed.
    const instagramAllowed = await stack.context.newPage();
    const instagramAllowedUrl = stack.siteUrl(INSTAGRAM, `/allow/study-group-${run}`);
    await instagramAllowed.goto(instagramAllowedUrl);
    await instagramAllowed.waitForTimeout(2_500);
    expect(instagramAllowed.url()).toBe(instagramAllowedUrl);

    // Unrelated Instagram page on the same domain: set aside.
    const instagramBlocked = await stack.context.newPage();
    const instagramBlockedUrl = stack.siteUrl(INSTAGRAM, `/block/fashion-${run}`);
    await instagramBlocked.goto(instagramBlockedUrl);
    await instagramBlocked.waitForURL(/block\/block\.html\?id=/, { timeout: SLOW_BROWSER_MS });
    await instagramBlocked.locator('body.ready').waitFor();
    await expect(instagramBlocked.locator('#reason').textContent()).resolves.toContain("doesn't look like part of that");
    expect(instagramBlocked.url()).not.toContain(INSTAGRAM);
    expect(new URL(instagramAllowedUrl).hostname).toBe(new URL(instagramBlockedUrl).hostname);

    await youtubeAllowed.close();
    await youtubeBlocked.close();
    await instagramAllowed.close();
    await instagramBlocked.close();
  });

  it('re-evaluates an allowed shared-platform page after SPA navigation', async () => {
    const page = await stack.context.newPage();
    const allowedUrl = stack.siteUrl(YOUTUBE, `/allow/watch-${run}`);
    await page.goto(allowedUrl);
    await page.waitForTimeout(2_000);
    expect(page.url()).toBe(allowedUrl);

    // Simulate a client-side route change to an unrelated video after load.
    await page.evaluate((path) => {
      document.title = 'BLOCK celebrity gossip';
      history.pushState({}, '', path);
    }, `/block/watch-${run}`);
    await page.waitForURL(/block\/block\.html\?id=/, { timeout: SLOW_BROWSER_MS });
    await page.locator('body.ready').waitFor();
    await expect(page.locator('#reason').textContent()).resolves.toContain("doesn't look like part of that");
    expect(page.url()).not.toContain(YOUTUBE);
    await page.close();
  });

  it('ends the goal-aware Strict session and restores normal browsing', async () => {
    await endSessionEarly(popup, 'The session objective is finished.');
    await expect(popup.locator('#finishedTitle').textContent()).resolves.toBe('Session ended early');

    await waitFor(
      'rules and session diagnostics to clear again',
      async () => {
        const state = await readStoredState();
        return state.rules.length === 0 && state.diagnostics?.activeSessionId === null ? state : null;
      },
      SLOW_BROWSER_MS,
    );

    const page = await stack.context.newPage();
    const url = stack.siteUrl(YOUTUBE, `/block/after-goal-session-${run}`);
    await page.goto(url);
    await page.waitForTimeout(1_500);
    expect(page.url()).toBe(url);
    await page.close();
  });
});
