import { expect, test, type Page } from '@playwright/test';

/// Reminders while the app is open: turned on in Settings, shown when an
/// item's time comes, once only, and opening its note when tapped.

const PROJECT = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c12';

/** A stand-in for the browser's notifications that records what's shown. */
async function recordNotifications(page: Page) {
	await page.addInitScript(() => {
		const shown: { title: string; body: string | undefined; tag: string | undefined }[] = [];
		class FakeNotification {
			static permission: NotificationPermission = 'default';
			static async requestPermission() {
				FakeNotification.permission = 'granted';
				return 'granted' as const;
			}
			onclick: (() => void) | null = null;
			constructor(title: string, options: NotificationOptions = {}) {
				shown.push({ title, body: options.body, tag: options.tag });
				(window as unknown as { lastNotification: FakeNotification }).lastNotification = this;
			}
		}
		Object.assign(window, { Notification: FakeNotification, shownNotifications: shown });
	});
}

const shown = (page: Page) =>
	page.evaluate(
		() =>
			(window as unknown as { shownNotifications: { title: string; body?: string }[] })
				.shownNotifications,
	);

test('reminders show when an item is due, once, and open its note', async ({ page }) => {
	await recordNotifications(page);
	await page.addInitScript(() => localStorage.setItem('mycelium:editor-mode', 'source'));
	await page.goto('app#/settings/reminders');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });

	await page.getByLabel('Remind me about scheduled items and deadlines').check();
	await page.getByLabel('How early', { exact: true }).selectOption({ label: 'At the time' });
	// Without the published app's service worker, closed-app reminders are off.
	await expect(page.getByLabel('Also when Mycelium is closed')).toBeDisabled();
	await page.getByRole('button', { name: 'Send a test notification' }).click();
	await expect
		.poll(() => shown(page))
		.toEqual([expect.objectContaining({ title: 'Mycelium reminders' })]);

	// Something scheduled for this very minute.
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, '0');
	const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${now.toLocaleDateString('en-US', { weekday: 'short' })} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
	await page.goto(page.url().replace(/#.*/, `#/node/${PROJECT}`));
	await page.getByRole('button', { name: 'Edit', exact: true }).click();
	await page.locator('.cm-content').click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.insertText(`\n* TODO Call the bank\nSCHEDULED: <${stamp}>\n`);

	await expect
		.poll(() => shown(page), { timeout: 30_000 })
		.toContainEqual(
			expect.objectContaining({
				title: 'TODO Call the bank',
				body: `Scheduled at ${stamp.slice(-5)}`,
			}),
		);
	// Once only, however often it checks.
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
	await page.waitForTimeout(1000);
	expect((await shown(page)).filter((n) => n.title === 'TODO Call the bank')).toHaveLength(1);

	// Tapping it opens the note at the heading.
	await page.goto(page.url().replace(/#.*/, '#/agenda'));
	await page.evaluate(() =>
		(window as unknown as { lastNotification: { onclick: () => void } }).lastNotification.onclick(),
	);
	await expect(page).toHaveURL(new RegExp(`#/node/${PROJECT}\\?at=\\d+`));
});

test('reminders while closed: only the person’s own vault replaces the list, on a live address', async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== 'chromium', 'uses a folder vault');
	test.setTimeout(90_000);
	const cors = {
		'access-control-allow-origin': '*',
		'access-control-allow-headers': '*',
		'access-control-allow-methods': '*',
	};
	const lists: number[] = [];
	await page.route('https://sync.example.test/push/**', async (route) => {
		const method = route.request().method();
		if (method === 'PUT')
			lists.push((route.request().postDataJSON() as { reminders: unknown[] }).reminders.length);
		await route.fulfill({
			status: method === 'OPTIONS' ? 204 : 200,
			headers: cors,
			body: method === 'GET' ? JSON.stringify({ key: 'AQID' }) : '',
		});
	});
	// A browser with a push address (dropped and asked for again through `flags`), and a folder.
	await page.addInitScript(async () => {
		localStorage.setItem(
			'mycelium:reminders',
			JSON.stringify({ enabled: true, push: true, lead: 0 }),
		);
		const keys = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
			'deriveBits',
		])) as CryptoKeyPair;
		const p256dh = await crypto.subtle.exportKey('raw', keys.publicKey);
		const sub = {
			endpoint: 'https://fcm.googleapis.com/x',
			getKey: (n: string) => (n === 'auth' ? new Uint8Array(16).buffer : p256dh),
		};
		const pushManager = {
			getSubscription: async () => (sessionStorage.getItem('dropped') ? null : sub),
			subscribe: async () => (sessionStorage.removeItem('dropped'), sub),
		};
		Object.defineProperty(navigator, 'serviceWorker', {
			configurable: true,
			value: {
				getRegistration: async () => ({ pushManager, showNotification: async () => {} }),
				register: async () => ({}),
				addEventListener() {},
				removeEventListener() {},
			},
		});
		Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
		const day = new Date(Date.now() + 86_400_000);
		const pad = (n: number) => String(n).padStart(2, '0');
		const date = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
		(
			window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }
		).showDirectoryPicker = async () => {
			const opfs = await navigator.storage.getDirectory();
			const root = await opfs.getDirectoryHandle('my-notes', { create: true });
			const w = await (await root.getFileHandle('garden.org', { create: true })).createWritable();
			await w.write(
				[10, 11, 12].map((h) => `* TODO At ${h}\nSCHEDULED: <${date} ${h}:00>\n`).join(''),
			);
			await w.close();
			return root;
		};
		if (sessionStorage.getItem('ask'))
			(
				window as unknown as { FileSystemHandle: { prototype: { queryPermission: unknown } } }
			).FileSystemHandle.prototype.queryPermission = async () => 'prompt';
	});
	const flag = (name: string, on: boolean) =>
		page.evaluate(([n, v]) => (v ? sessionStorage.setItem(n, '1') : sessionStorage.removeItem(n)), [
			name,
			on,
		] as [string, boolean]);
	await page.goto('app#/vaults');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	await page.getByRole('button', { name: 'Choose folder…' }).click();
	await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible();
	await expect.poll(() => lists.at(-1), { timeout: 15_000 }).toBe(3);

	// Reopened, but the folder waits for access: the list isn't emptied.
	await flag('ask', true);
	lists.length = 0;
	await page.reload();
	await page.waitForTimeout(8000);
	expect(lists).toEqual([]);

	// The browser dropped the push address: it asks for a new one, by itself.
	await flag('ask', false);
	await flag('dropped', true);
	await page.reload();
	await expect.poll(() => lists.at(-1), { timeout: 15_000 }).toBe(3);

	// A look at the demo doesn't replace the list either.
	await page.waitForTimeout(6000);
	lists.length = 0;
	await page.goto('app#/vaults');
	await page
		.locator('li')
		.filter({ hasText: /demo/i })
		.getByRole('button', { name: 'Open', exact: true })
		.click();
	await expect(page.getByText(/exploring the demo vault/)).toBeVisible({ timeout: 15_000 });
	await page.waitForTimeout(7000);
	expect(lists).toEqual([]);
});
