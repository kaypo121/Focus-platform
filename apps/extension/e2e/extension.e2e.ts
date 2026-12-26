import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { arrangeAccount, AskProbe, PASSWORD, startStack, waitFor, type Stack } from './harness';

/**
 * The extension in a real browser, against the real backend (PRD: "end-to-end
 * tests cover the extension"). The steps share one signed-in browser profile
 * and run in order, like a person would use it:
 *
 *   sign in -> start a session with learning resources -> a blocked site shows
 *   the pause page with no way around it -> an unsure page gets a question ->
 *   configured learning resources open, an unconfigured AI block stays closed,
 *   feedback is recorded without unlocking -> stopping early shows the finish
 *   and opens everything again.
 */

const BLOCKED = 'blocked.example';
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

const popupUrl = () => `chrome-extension://${stack.extensionId}/popup/popup.html`;

beforeAll(async () => {
  stack = await startStack();
  account = await arrangeAccount(stack.apiUrl, BLOCKED);
}, 180_000);

afterAll(async () => {
  await account?.remove().catch(() => undefined);
  await stack?.stop();
}, 60_000);

describe('FocusGuard extension', () => {
  it('signs in from the popup and starts a session with learning resources', async () => {
    popup = await stack.context.newPage();
    await popup.goto(popupUrl());
    await popup.getByLabel('Email').fill(account.email);
    await popup.getByLabel('Password').fill(PASSWORD);
    await popup.getByRole('button', { name: 'Sign in' }).click();

    await popup.locator('#createView').waitFor({ state: 'visible' });
    await popup.locator('#goalSelect').selectOption({ label: 'Learn Python' });
    await popup.getByRole('button', { name: BLOCKED }).click();
    // One exact page on a shared platform, plus one learning domain.
    await popup.locator('#learningResources').fill(
      `${stack.siteUrl('news.example', `/block/${run}`)}\nlectures.example`,
    );
    await popup.getByRole('button', { name: 'Start focus session' }).click();

    await popup.locator('#activeView').waitFor({ state: 'visible' });
    await expect(popup.locator('#activeGoal').textContent()).resolves.toBe('Learn Python');
    await expect(popup.locator('#statusPill').textContent()).resolves.toBe('Protected');
    await expect(popup.locator('#countdown').textContent()).resolves.toMatch(/^\d+:\d{2}$/);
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

  it('ends early with a neutral finish, opens everything, and clears the badge', async () => {
    await popup.bringToFront();
    await popup.reload();
    await popup.locator('#activeView').waitFor({ state: 'visible' });
    await popup.getByRole('button', { name: 'I need to stop early' }).click();
    await popup.locator('#reasonText').fill('Something came up that I need to deal with.');
    await popup.getByRole('button', { name: 'Request release' }).click();

    await popup.locator('#createView').waitFor({ state: 'visible' });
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

    // The blocked site loads normally now.
    const free = await stack.context.newPage();
    await free.goto(stack.siteUrl(BLOCKED, `/after/${run}`));
    await free.waitForTimeout(1_500);
    expect(free.url()).toContain(`/after/${run}`);
    await free.close();

    const badge = await stack.worker.evaluate(() => chrome.action.getBadgeText({}));
    expect(badge).toBe('');

    // Legacy self-override storage is cleaned up when the session closes.
    const leftoverOverrides = await stack.worker.evaluate(async () => {
      const stored = await chrome.storage.local.get('overrides');
      return stored.overrides ?? null;
    });
    expect(leftoverOverrides).toBeNull();
  });
});
