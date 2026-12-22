import type { Page } from '@playwright/test';
import { expect, openApp, openSettings, test } from './helpers';

// #174 chats of a vault run side by side; #173 scrolling up during a reply; Ctrl+Enter / Send now interrupts a reply;
// the banner when the server doesn't answer (Tailscale off).

// Chromium registers a service worker behind the dev certificate only with this flag (see offline.spec.ts).
test.use({ launchOptions: async ({ browserName }, use) => use(browserName === 'chromium' ? { args: ['--ignore-certificate-errors'] } : {}) });

const ESSAY = 'Write a very long, detailed essay (at least 2000 words) about the history of note-taking. Do not use any tools.';
const MSGS = '#chat [role="region"][aria-label="Messages"]';

async function newChat(page: Page, text: string) {
  await page.getByTestId('new-chat').click();
  await expect(page.getByTestId('chat-messages')).toContainText('New chat');
  await page.getByTestId('chat-composer').fill(text);
  await page.getByTestId('chat-send').click();
}

test('@llm two chats at once, scrolling up during a reply, and Ctrl+Enter', async ({ page, vault }) => {
  test.setTimeout(5 * 60_000);
  await openApp(page, vault.id);
  await newChat(page, ESSAY);
  await expect(page.getByTestId('chat-stop')).toBeVisible();
  const list = page.locator(MSGS);
  const pos = () => list.evaluate((el) => ({ top: el.scrollTop, gap: el.scrollHeight - el.clientHeight - el.scrollTop, height: el.scrollHeight }));

  await test.step('the list follows the reply, until the user scrolls up', async () => {
    // The model has started: the sent message shows once.
    await expect(page.getByTestId('assistant-message')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('chat-pending')).toHaveCount(0);
    await expect.poll(async () => (await pos()).top, { timeout: 150_000 }).toBeGreaterThan(400);
    await list.hover();
    await page.mouse.wheel(0, -300);
    await expect.poll(async () => (await pos()).gap).toBeGreaterThan(100);
    await page.waitForTimeout(300); // the wheel's own smooth scrolling
    const before = await pos();
    await expect.poll(async () => (await pos()).height, { timeout: 60_000 }).toBeGreaterThan(before.height + 200);
    expect((await pos()).top).toBe(before.top);
    await page.screenshot({ path: test.info().outputPath('173-scrolled-up.png') });
    await page.mouse.wheel(0, 100_000);
    await expect.poll(async () => (await pos()).gap).toBeLessThanOrEqual(4);
    const end = await pos();
    await expect.poll(async () => (await pos()).height, { timeout: 60_000 }).toBeGreaterThan(end.height + 50);
    await expect.poll(async () => (await pos()).gap).toBeLessThanOrEqual(4);
  });

  const essay = () => page.getByTestId('assistant-message').first().innerText();
  let written = '';
  await test.step('a second chat answers while the first still writes', async () => {
    written = await essay();
    await page.getByTestId('chat-back').click();
    await newChat(page, 'Reply with the single word BETA and nothing else. Do not use any tools.');
    await expect(page.getByTestId('assistant-message')).toContainText('BETA', { timeout: 60_000 });
    await expect(page.getByTestId('chat-stop')).toBeHidden({ timeout: 60_000 });
    await page.getByTestId('chat-back').click();
    await expect(page.getByTestId('chat-item').filter({ hasText: 'very long' }).getByTestId('chat-turn')).toHaveText('Running');
    await page.screenshot({ path: test.info().outputPath('174-list.png') });
  });

  await test.step('Ctrl+Enter interrupts the first', async () => {
    await page.getByTestId('chat-item').filter({ hasText: 'very long' }).click();
    await expect(page.getByTestId('chat-stop')).toBeVisible();
    // What it wrote before the chat was left is still there (the reply isn't stored yet).
    await expect.poll(async () => (await essay()).length).toBeGreaterThan(written.length);
    const box = page.getByTestId('chat-composer');
    await box.fill('Just a queued one: reply with GAMMA only.');
    await box.press('Enter');
    await expect(page.getByTestId('queued-now')).toBeEnabled();
    await page.screenshot({ path: test.info().outputPath('send-now-bubble.png') });
    await box.fill('Stop the essay. Reply with the single word DELTA and nothing else.');
    await box.press('Control+Enter');
    const users = page.getByTestId('chat-messages').locator('.u:not(.pending)');
    await expect(users).toHaveCount(3, { timeout: 90_000 });
    // It overtook the one that was only queued.
    await expect(users.nth(1)).toContainText('DELTA');
    await expect(users.nth(2)).toContainText('GAMMA');
    await expect(page.getByTestId('chat-stop')).toBeHidden({ timeout: 90_000 });
    await expect(page.getByTestId('assistant-message').nth(1)).toContainText('DELTA');
    await page.screenshot({ path: test.info().outputPath('send-now-done.png') });
  });
});

test('@llm @iphone Send now on a queued bubble, by touch', async ({ page, vault }) => {
  test.setTimeout(4 * 60_000);
  await openApp(page, vault.id);
  await page.getByRole('button', { name: 'Chat', exact: true }).filter({ visible: true }).tap();
  await newChat(page, ESSAY);
  await expect(page.getByTestId('assistant-message')).toBeVisible({ timeout: 90_000 });
  await page.getByTestId('chat-composer').fill('Stop the essay. Reply with the single word DELTA and nothing else.');
  await page.getByTestId('chat-send').tap();
  await expect(page.getByTestId('queued-now')).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath('send-now-phone.png') });
  await page.getByTestId('queued-now').tap();
  await expect(page.getByTestId('assistant-message').last()).toContainText('DELTA', { timeout: 60_000 });
  await expect(page.getByTestId('chat-stop')).toBeHidden({ timeout: 60_000 });
});

test.describe('server not reachable, with the service worker', () => {
  test('a device that believes it is online still says so, also in admin mode and after a reload', async ({ page, context, vault, browserName }) => {
    test.skip(browserName === 'webkit', 'setOffline() in Playwright WebKit bypasses the service-worker cache fallback');
    // Tailscale off: the browser sees a network, only the server doesn't answer.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'onLine', { get: () => true });
      addEventListener('offline', (e) => e.stopImmediatePropagation(), true);
    });
    await openApp(page, vault.id);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 20_000 }).toBe(true);
    await page.reload(); // the first load under the worker caches the app shell (dev has no precache)
    await expect(page.getByTestId('vault-switcher').first()).toContainText(vault.id);
    await openSettings(page);
    await context.setOffline(true);
    const banner = page.getByTestId('offline-banner');
    await expect(banner).toContainText('Is Tailscale on?', { timeout: 35_000 });
    await page.screenshot({ path: test.info().outputPath('unreachable-admin.png') });
    await page.reload();
    await expect(banner).toContainText('Is Tailscale on?', { timeout: 15_000 });
    await context.setOffline(false);
    await expect(banner).toBeHidden({ timeout: 15_000 });
  });
});

test.describe('server not reachable', () => {
  // The service worker would answer for the page.
  test.use({ serviceWorkers: 'block' });
  for (const [name, size] of [['phone', { width: 390, height: 844 }], ['tablet', { width: 820, height: 1100 }], ['wide', { width: 1300, height: 850 }]] as const) {
    test(`says so with a network but no server, at start and later (${name})`, async ({ page, vault }) => {
      await page.setViewportSize(size);
      await openApp(page, vault.id);
      const banner = page.getByTestId('offline-banner');
      await expect(banner).toBeHidden();
      await page.route('**/api/**', (r) => r.abort());
      await expect(banner).toBeVisible({ timeout: 35_000 });
      await expect(banner).toContainText('Is Tailscale on?');
      await page.reload();
      await expect(banner).toBeVisible({ timeout: 5_000 });
      await expect(page.getByText('Add a vault to get started.')).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath(`unreachable-${name}.png`) });
      await page.unroute('**/api/**');
      await expect(banner).toBeHidden({ timeout: 10_000 });
      await expect(page.getByTestId('vault-switcher').first()).toContainText(vault.id);
    });
  }
});
