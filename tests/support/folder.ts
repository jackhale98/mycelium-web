/// A folder of files opened in the app (in the browser's private file system),
/// and what's in them after.

import { expect, type Page } from '@playwright/test';

type Files = Record<string, string>;

/** Open the app on a folder holding `files`. */
export async function folder(page: Page, files: Files) {
	await page.addInitScript((files: Files) => {
		const w = window as unknown as {
			showDirectoryPicker: () => Promise<FileSystemDirectoryHandle>;
		};
		w.showDirectoryPicker = async () => {
			const opfs = await navigator.storage.getDirectory();
			const root = await opfs.getDirectoryHandle('notes', { create: true });
			for (const [name, text] of Object.entries(files)) {
				const out = await (await root.getFileHandle(name, { create: true })).createWritable();
				await out.write(text);
				await out.close();
			}
			return root;
		};
	}, files);
	await page.goto('app#/vaults');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	await page.getByRole('button', { name: 'Choose folder…' }).click();
	await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible();
}

/** What's on disk (nothing while the file is being written, or isn't there). */
export const read = (page: Page, name: string) =>
	page.evaluate(async (name) => {
		try {
			const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
			return await (await (await root.getFileHandle(name)).getFile()).text();
		} catch {
			return '';
		}
	}, name);

/** A day from today, as org writes it. */
export const day = (from = 0) => {
	const d = new Date();
	d.setDate(d.getDate() + from);
	return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
		.map((n) => String(n).padStart(2, '0'))
		.join('-');
};
