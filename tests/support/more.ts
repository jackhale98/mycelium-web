import type { Page } from '@playwright/test';

/** On a phone, a sheet's less used options wait behind one row: open it. */
export async function more(page: Page) {
	if (page.viewportSize()!.width > 720) return;
	await page.getByRole('button', { name: /^More options/, expanded: false }).click();
}
