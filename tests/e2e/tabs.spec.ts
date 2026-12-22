import { expect, test, type Page } from '@playwright/test';
import { garden, markDone, openDavVault, ready, relayDav } from '../support/webdav-vault';

/** Wait until the demo vault's repository is saved in this browser (built after first paint). */
async function demoSaved(page: Page) {
	await expect
		.poll(
			() =>
				page.evaluate(
					() =>
						new Promise<number>((resolve) => {
							const req = indexedDB.open('mycelium');
							req.onsuccess = () => {
								const db = req.result;
								if (!db.objectStoreNames.contains('vaults')) return resolve(0);
								const count = db.transaction('vaults').objectStore('vaults').count();
								count.onsuccess = () => resolve(count.result);
								count.onerror = () => resolve(0);
							};
							req.onerror = () => resolve(0);
						}),
				),
			{ timeout: 20_000 },
		)
		.toBeGreaterThan(0);
}

async function openAgenda(page: Page) {
	await page.goto('app#/agenda');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	await page.getByRole('radio', { name: 'List' }).click();
}

const add = async (page: Page, text: string) => {
	const field = page.getByRole('textbox', { name: 'Add a task' });
	await field.fill(text);
	await field.press('Enter');
};

test('two tabs on one vault: one edits, the other follows and can take over', async ({
	context,
	isMobile,
}) => {
	test.skip(isMobile, 'tabs side by side are a desktop matter');
	const a = await context.newPage();
	await openAgenda(a);
	await demoSaved(a);

	// A second tab opens the vault: it edits now, and the first follows.
	const b = await context.newPage();
	await openAgenda(b);
	const banner = (p: Page) => p.getByRole('status').filter({ hasText: /another tab/ });
	await expect(banner(a)).toContainText('being edited in another tab');
	await expect(banner(b)).toHaveCount(0);

	// What the editing tab saves shows in the other.
	await add(b, 'Water the ferns');
	await expect(b.locator('main')).toContainText('Water the ferns');
	await expect(a.locator('main')).toContainText('Water the ferns');

	// The following tab doesn't write: it says why, and nothing is added.
	await add(a, 'Feed the cat');
	await expect(banner(a)).toContainText('can’t be made here');
	await a.waitForTimeout(500);
	await expect(a.locator('main')).not.toContainText('Feed the cat');
	await expect(b.locator('main')).not.toContainText('Feed the cat');

	// "Edit here" takes it over, with the other tab's work kept.
	await banner(a).getByRole('button', { name: 'Edit here' }).click();
	await expect(banner(a)).toHaveCount(0);
	await expect(banner(b)).toContainText('being edited in another tab');
	await add(a, 'Repot the basil');
	await expect(a.locator('main')).toContainText('Repot the basil');
	await expect(a.locator('main')).toContainText('Water the ferns');
	await expect(b.locator('main')).toContainText('Repot the basil');

	// Both edits are in the file, neither overwrote the other.
	await a.goto(a.url().replace(/#.*/, '#/changes'));
	await expect(a.locator('main')).toContainText('* TODO Water the ferns');
	await expect(a.locator('main')).toContainText('* TODO Repot the basil');
});

test('typing that isn’t saved yet moves to the tab that takes over', async ({
	context,
	isMobile,
}) => {
	test.skip(isMobile, 'tabs side by side are a desktop matter');
	await context.addInitScript(() => localStorage.setItem('mycelium:editor-mode', 'source'));
	const a = await context.newPage();
	await relayDav(context, { '/Notes/garden.org': garden('* TODO Plant tulips\n') });
	await openDavVault(a);
	await a.goto('app#/node/garden-1');
	await a.getByRole('button', { name: 'Edit', exact: true }).click();
	await a.locator('.cm-content').click();
	const b = await context.newPage();
	await b.goto('app#/vaults');
	await ready(b);
	// The first tab takes it back, types, and loses it at once to the other.
	const banner = (p: Page) => p.getByRole('status').filter({ hasText: /another tab/ });
	await banner(a).getByRole('button', { name: 'Edit here' }).click();
	await expect(banner(b)).toBeVisible();
	await a.goto('app#/node/garden-1');
	if (!(await a.locator('.cm-content').count()))
		await a.getByRole('button', { name: 'Edit', exact: true }).click();
	await a.locator('.cm-content').click();
	await a.keyboard.press('ControlOrMeta+End');
	const take = await banner(b).getByRole('button', { name: 'Edit here' }).elementHandle();
	await a.keyboard.insertText('typed at the last moment\n');
	// Sooner than the editor saves by itself.
	await take!.evaluate((button) => (button as HTMLElement).click());
	await expect(banner(a)).toBeVisible();
	await b.goto('app#/node/garden-1');
	await expect(b.getByText('typed at the last moment')).toBeVisible();
	await b.reload();
	await expect(b.getByText('typed at the last moment')).toBeVisible();
});

test('a tab that takes over during a sync keeps its edit, and the sync’s', async ({
	context,
	isMobile,
}) => {
	test.skip(isMobile, 'tabs side by side are a desktop matter');
	test.setTimeout(60_000);
	const start = '* TODO Plant tulips\n\nSome text.\n';
	const relay = await relayDav(context, { '/Notes/garden.org': garden(start) });
	const a = await context.newPage();
	await openDavVault(a);
	await a.goto('app#/changes');
	relay.server.put('/Notes/garden.org', garden(`${start}added on laptop\n`));
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	relay.hold = (method) => (method === 'GET' ? held : undefined);
	const asked = a.waitForRequest((r) => r.method() === 'GET' && r.url().includes('garden.org'));
	await a.getByRole('button', { name: 'Sync now' }).click();
	await asked;
	relay.hold = () => held;

	const b = await context.newPage();
	await b.goto('app#/node/garden-1');
	await ready(b);
	await markDone(b);
	await b.waitForTimeout(800);
	delete relay.hold;
	release();
	const both = garden(`${start.replace('TODO', 'DONE')}added on laptop\n`);
	await expect.poll(() => relay.server.text('/Notes/garden.org'), { timeout: 30_000 }).toBe(both);
	await expect(b.getByText('added on laptop')).toBeVisible();
	await expect(b.getByRole('button', { name: /^DONE\. Change task state/ })).toBeVisible();
	await b.reload();
	await expect(b.getByText('added on laptop')).toBeVisible();
	await expect(b.getByRole('button', { name: /^DONE\. Change task state/ })).toBeVisible();
});
