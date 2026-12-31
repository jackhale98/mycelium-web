import type { Page } from '@playwright/test';

/** Pick a state, once its keyword is pressed: from the menu, or from the sheet on a touch screen. */
export async function pickState(page: Page, name: string) {
	await page
		.getByRole('menuitemradio', { name })
		.or(page.getByRole('dialog', { name: 'State' }).getByRole('button', { name }))
		.click();
}
