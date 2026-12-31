/// What typing in the editor does to a file, and the layout around it.

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PROJECT = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c12';
const NOTE = ':PROPERTIES:\n:ID: g1\n:END:\n#+title: Garden\n\n* TODO Plant garlic\nIn autumn.\n';

async function open(page: Page, path: string) {
	await page.goto(path);
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
}

/** Open a folder vault holding `garden.org` (a directory in the origin-private file system). */
async function openFolder(page: Page, text: string) {
	await page.addInitScript((text) => {
		Object.assign(window, {
			showDirectoryPicker: async () => {
				const opfs = await navigator.storage.getDirectory();
				const root = await opfs.getDirectoryHandle('my-notes', { create: true });
				const file = await root.getFileHandle('garden.org', { create: true });
				const w = await file.createWritable();
				await w.write(text);
				await w.close();
				return root;
			},
		});
	}, text);
	await open(page, 'app#/vaults');
	await page.getByRole('button', { name: 'Choose folder…' }).click();
	await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible();
	await page.goto('app#/node/g1');
	await expect(page.getByRole('heading', { level: 1, name: 'Garden' })).toBeVisible();
}

const onDisk = (page: Page) =>
	page.evaluate(async () => {
		const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('my-notes');
		return (await (await root.getFileHandle('garden.org')).getFile()).text();
	});

async function typeAtEnd(page: Page, text: string) {
	await page.getByRole('button', { name: 'Edit', exact: true }).click();
	await page.locator('.cm-content').click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(text);
}

test('typing in a file with Windows line endings keeps them', async ({ page }) => {
	const crlf = NOTE.replaceAll('\n', '\r\n');
	await openFolder(page, crlf);
	await typeAtEnd(page, 'More.');
	const lines = await page.locator('.cm-line').count();
	await page.keyboard.press('Enter');
	await expect(page.locator('.cm-line')).toHaveCount(lines + 1);
	await page.keyboard.type('End');
	await expect.poll(() => onDisk(page)).toBe(`${crlf}More.\r\nEnd`);
});

test('the last words typed are saved when the page is left at once', async ({ page }) => {
	await openFolder(page, NOTE);
	await typeAtEnd(page, 'Last words');
	await page.goto('app#/settings');
	await page.reload();
	await expect.poll(() => onDisk(page)).toBe(`${NOTE}Last words`);
});

test('an address with a stray % opens', async ({ page }) => {
	await open(page, 'app#/search/100%');
	await expect(page.getByRole('main').getByRole('searchbox').first()).toHaveValue('100%');
});

test('Alt with N makes a note, whatever character it types', async ({ page }) => {
	await open(page, 'app#/');
	await page.evaluate(() =>
		window.dispatchEvent(
			new KeyboardEvent('keydown', { key: '˜', code: 'KeyN', metaKey: true, altKey: true }),
		),
	);
	await expect(page.getByRole('dialog', { name: /new note/i })).toBeVisible();
});

test('the search palette keeps its icon, field and key on one row', async ({ page }) => {
	await open(page, 'app#/');
	await page.keyboard.press('ControlOrMeta+k');
	const row = page.locator('dialog[open] .field');
	const field = await row.locator('input').boundingBox();
	const icon = await row.locator('svg').first().boundingBox();
	expect(icon!.x + icon!.width).toBeLessThanOrEqual(field!.x);
	expect((await row.boundingBox())!.height).toBeLessThan(80);
});

test('the largest text fits a phone', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'phones only');
	await page.setViewportSize({ width: 360, height: 740 });
	await page.addInitScript(() => localStorage.setItem('mycelium:text-size', '150'));
	for (const path of ['app#/', 'app#/dailies', 'app#/changes', 'app#/vaults', 'app#/agenda']) {
		await page.goto('about:blank');
		await open(page, path);
		await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
			path,
		).toBeLessThanOrEqual(0);
		const last = page.getByRole('navigation', { name: 'Quick navigation' }).getByText('Agenda');
		const box = (await last.boundingBox())!;
		expect(box.x + box.width, path).toBeLessThanOrEqual(360);
	}
});

test('the formatting bar sits above the bottom bar on phones', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'phones only');
	await open(page, `app#/node/${PROJECT}`);
	await page.getByRole('button', { name: 'Edit', exact: true }).click();
	await page.locator('.cm-content').click();
	const format = page.getByRole('toolbar', { name: 'Formatting' });
	await expect(format).toBeVisible();
	const nav = page.getByRole('navigation', { name: 'Quick navigation' });
	await expect
		.poll(async () => {
			const [f, n] = [await format.boundingBox(), await nav.boundingBox()];
			return Math.abs(f!.y + f!.height - n!.y);
		})
		.toBeLessThanOrEqual(1);
});

test('the inbox’s key hints can be read', async ({ page, isMobile }) => {
	test.skip(isMobile, 'shown with a keyboard');
	for (const colorScheme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme });
		await open(page, 'app#/triage');
		await expect(page.getByRole('button', { name: /^Done/ })).toBeVisible();
		const { violations } = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
		expect(violations.flatMap((v) => v.nodes.map((n) => n.target.join(' ')))).toEqual([]);
	}
});
