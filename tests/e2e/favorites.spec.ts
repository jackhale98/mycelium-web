import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function openMenu(page: Page, isMobile: boolean) {
	if (isMobile) await page.locator('nav.bar button').first().click();
}
const star = (page: Page) => page.getByRole('button', { name: 'Favorite', exact: true }).first();

test('starred notes are in the menu, on the home page and first in the jump list', async ({
	page,
	isMobile,
}) => {
	await page.goto('app');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	await openMenu(page, isMobile);
	const notes = page.locator('.sidebar .list a');
	const [first, second] = [
		(await notes.nth(0).innerText()).trim(),
		(await notes.nth(1).innerText()).trim(),
	];
	const favorites = page.getByRole('region', { name: 'Favorites' });
	await expect(favorites).toHaveCount(0);
	for (const [i, title] of [first, second].entries()) {
		if (i) await openMenu(page, isMobile);
		await notes.nth(i).click();
		await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
		await expect(star(page)).toHaveAttribute('aria-pressed', 'false');
		await star(page).click();
		await expect(star(page)).toHaveAttribute('aria-pressed', 'true');
	}

	// They're still there after a reload.
	await page.goto('app#/');
	await page.reload();
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	const home = page.getByRole('navigation', { name: 'Favorites' }).getByRole('link');
	await expect(home).toHaveText([first, second]);

	// The menu can put them in another order, and take one out.
	await openMenu(page, isMobile);
	await favorites.getByRole('button', { name: 'Edit favorites' }).click();
	await favorites.getByRole('button', { name: `Move ${second} up` }).click();
	await expect(home).toHaveText([second, first]);
	const { violations } = await new AxeBuilder({ page }).include('.favorites').analyze();
	expect(violations).toEqual([]);
	await favorites.getByRole('button', { name: `Remove ${first} from favorites` }).click();
	await expect(home).toHaveText([second]);
	await favorites.getByRole('button', { name: 'Done' }).click();
	await favorites.getByRole('link', { name: second }).click();
	await expect(page.getByRole('heading', { level: 1, name: second })).toBeVisible();

	await page.keyboard.press('ControlOrMeta+k');
	await expect(page.getByRole('dialog').getByRole('option').first()).toContainText(second);
	await page.keyboard.press('Escape');
	await star(page).click();
	await expect(star(page)).toHaveAttribute('aria-pressed', 'false');
	await page.goto('app#/');
	await expect(home).toHaveCount(0);
});
