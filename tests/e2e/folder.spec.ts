/// Local folder vaults. The folder picker is stubbed with a directory in the
/// origin-private file system, which has the same handle API as a real folder.

import { expect, test, type Page } from '@playwright/test';

test.skip(({ browserName }) => browserName !== 'chromium', 'File System Access is Chromium-only');

test('open a folder, edit a note and see it written to disk', async ({ page }) => {
	await page.addInitScript(() => {
		(
			window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }
		).showDirectoryPicker = async () => {
			const opfs = await navigator.storage.getDirectory();
			const root = await opfs.getDirectoryHandle('my-notes', { create: true });
			const write = async (dir: FileSystemDirectoryHandle, name: string, text: string) => {
				const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
				await w.write(text);
				await w.close();
			};
			await write(
				root,
				'garden.org',
				':PROPERTIES:\n:ID: g1\n:END:\n#+title: Garden\n\n* TODO Plant garlic\nIn autumn.\n',
			);
			const daily = await root.getDirectoryHandle('daily', { create: true });
			await write(daily, '2026-10-20.org', '#+title: 2026-10-20\n\nSee [[id:g1][Garden]].\n');
			const hidden = await root.getDirectoryHandle('.git', { create: true });
			await write(hidden, 'config.org', '* not a note\n');
			return root;
		};
	});
	await page.goto('app#/vaults');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	await page.getByRole('button', { name: 'Choose folder…' }).click();
	await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible();
	await expect(
		page.getByText('Folder on this computer').or(page.getByText('saved to disk')).first(),
	).toBeAttached();

	await page.goto('app#/node/g1');
	await expect(page.getByRole('heading', { level: 1, name: 'Garden' })).toBeVisible();
	await page.getByRole('button', { name: /^TODO\. Change task state/ }).click();
	await page.getByRole('menuitemradio', { name: 'DONE' }).click();

	const read = () =>
		page
			.evaluate(async () => {
				const opfs = await navigator.storage.getDirectory();
				const root = await opfs.getDirectoryHandle('my-notes');
				return (await (await root.getFileHandle('garden.org')).getFile()).text();
			})
			// Caught while the app is writing it: look again.
			.catch(() => '');
	await expect.poll(read).toContain('* DONE Plant garlic');

	await page.goto('app#/changes');
	await expect(page.getByText(/saved straight to its files/)).toBeVisible();
	await page.goto('app#/vaults');
	await expect(page.getByText('Folder on this computer', { exact: true })).toBeVisible();
});

type Pick = () => Promise<FileSystemDirectoryHandle>;

/** Open a folder holding `garden.org`, and read and change its files as another program would. */
async function openFolder(page: Page, bytes: number[]) {
	await page.addInitScript((content) => {
		(window as unknown as { showDirectoryPicker: Pick }).showDirectoryPicker = async () => {
			const opfs = await navigator.storage.getDirectory();
			const root = await opfs.getDirectoryHandle('my-notes', { create: true });
			const w = await (await root.getFileHandle('garden.org', { create: true })).createWritable();
			await w.write(new Uint8Array(content));
			await w.close();
			return root;
		};
	}, bytes);
	await page.goto('app#/vaults');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	await page.getByRole('button', { name: 'Choose folder…' }).click();
	await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible();
	const read = () =>
		page.evaluate(async () => {
			const opfs = await navigator.storage.getDirectory();
			const root = await opfs.getDirectoryHandle('my-notes');
			const out: Record<string, number[]> = {};
			for await (const [name, handle] of (
				root as unknown as { entries(): AsyncIterable<[string, FileSystemFileHandle]> }
			).entries())
				if (handle.kind === 'file')
					out[name] = [...new Uint8Array(await (await handle.getFile()).arrayBuffer())];
			return out;
		});
	return {
		// Again if it's caught while the app is writing a file.
		read: () => read().catch(() => page.waitForTimeout(100).then(read)),
		write: (text: string) =>
			page.evaluate(async (t) => {
				const opfs = await navigator.storage.getDirectory();
				const root = await opfs.getDirectoryHandle('my-notes');
				const w = await (await root.getFileHandle('garden.org')).createWritable();
				await w.write(t);
				await w.close();
			}, text),
	};
}
const utf8 = (text: string) => [...new TextEncoder().encode(text)];
const text = (bytes: number[] | undefined) => new TextDecoder().decode(new Uint8Array(bytes ?? []));
const note = (body: string) => `:PROPERTIES:\n:ID: g1\n:END:\n#+title: Garden\n\n${body}`;
const body = '* TODO Plant garlic\nIn autumn.\n\nText.\n\n* Later\nEnd.\n';

async function done(page: Page) {
	await page.getByRole('button', { name: /^TODO\. Change task state/ }).click();
	await page.getByRole('menuitemradio', { name: 'DONE' }).click();
}

test('edits made outside the app show on coming back, and are merged, not overwritten', async ({
	page,
}) => {
	const disk = await openFolder(page, utf8(note(body)));
	await page.goto('app#/node/g1');
	await disk.write(note(`${body}From Emacs.\n`));
	// Another window beside the app's: the page was never hidden, only out of focus.
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect(page.getByText('From Emacs.')).toBeVisible();

	// Changed again, and the app doesn't know when it saves.
	await disk.write(note(`${body}From Emacs, twice.\n`));
	await done(page);
	const merged = note(`${body.replace('TODO', 'DONE')}From Emacs, twice.\n`);
	await expect.poll(async () => text((await disk.read())['garden.org'])).toBe(merged);
	await expect(page.getByText('From Emacs, twice.')).toBeVisible();

	// The same line on both sides: both versions are kept, and it says so.
	await page.getByRole('button', { name: /^DONE\. Change task state/ }).waitFor();
	await disk.write(merged.replace('* DONE Plant garlic', '* TODO Plant garlic and onions'));
	await page.getByRole('button', { name: /^DONE\. Change task state/ }).click();
	await page.getByRole('menuitemradio', { name: 'No state' }).click();
	await expect(page.getByText(/was changed outside Mycelium/)).toBeVisible();
	const files = await disk.read();
	expect(text(files['garden.org'])).toContain('* Plant garlic\n');
	const copy = Object.keys(files).find((f) => f.startsWith('garden.org.changed-'));
	expect(text(files[copy!])).toContain('* TODO Plant garlic and onions\n');
});

test('a note in another encoding is shown but never rewritten; a byte order mark is kept', async ({
	page,
}) => {
	const latin1 = [...utf8(note('* TODO Plant caf')), 0xe9, 0x0a];
	const disk = await openFolder(page, latin1);
	await page.goto('app#/node/g1');
	await done(page);
	await expect(page.getByText(/isn’t UTF-8 text/)).toBeVisible();
	await page.waitForTimeout(800);
	expect((await disk.read())['garden.org']).toEqual(latin1);

	const bom = [0xef, 0xbb, 0xbf];
	await disk.write(`\uFEFF${note(body)}`);
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect(page.getByText('Plant garlic')).toBeVisible();
	await done(page);
	await expect
		.poll(async () => (await disk.read())['garden.org'])
		.toEqual([...bom, ...utf8(note(body.replace('TODO', 'DONE')))]);
});
