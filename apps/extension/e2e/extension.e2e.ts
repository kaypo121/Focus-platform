import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { arrangeAccount, AskProbe, PASSWORD, startStack, waitFor, type Stack } from './harness';

/**
 * The extension in a real browser, against the real backend (PRD: "end-to-end
 * tests cover the extension"). The steps share one signed-in browser profile
 * and run in order, like a person would use it:
 *
 *   sign in -> start a session -> a blocked site shows the pause page ->
 *   an unsure page gets a question -> an AI block can be overridden ->
 *   stopping early shows the finish and opens everything again.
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
  it('signs in from the popup and starts a session', async () => {
    popup = await stack.context.newPage();
    await popup.goto(popupUrl());
    await popup.getByLabel('Email').fill(account.email);
    await popup.getByLabel('Password').fill(PASSWORD);
    await popup.getByRole('button', { name: 'Sign in' }).click();

    await popup.locator('#createView').waitFor({ state: 'visible' });
    await popup.locator('#goalSelect').selectOption({ label: 'Learn Python' });
    await popup.getByRole('button', { name: BLOCKED }).click();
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
    await expect(pausePage.locator('#overrideBtn').isHidden()).resolves.toBe(true);
    // The old stop-sign language is gone.
    await expect(pausePage.locator('body').textContent()).resolves.not.toMatch(/blocked by focusguard|this page is blocked/i);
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

  it('lets the user open a page the classifier set aside, in one click', async () => {
    const page = await stack.context.newPage();
    const target = stack.siteUrl('news.example', `/block/${run}`);
    await page.goto(target);
    await page.waitForURL(/block\/block\.html\?id=/, { timeout: SLOW_BROWSER_MS });
    await page.locator('body.ready').waitFor();

    await expect(page.locator('#reason').textContent()).resolves.toContain("doesn't look like part of that");
    await expect(page.locator('#why').textContent()).resolves.toContain('Mock: title requested block.');
    await page.getByRole('button', { name: 'This is part of my goal' }).click();

    await page.waitForURL(target);
    // The override sticks: reloading does not send the user back to the pause page.
    await page.waitForTimeout(2_500);
    expect(page.url()).toBe(target);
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
  });
});
