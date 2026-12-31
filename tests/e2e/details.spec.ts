import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PROJECT = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c12';
async function open(page: Page, hash: string) {
	await page.goto(`app${hash}`);
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
}
const sheet = (page: Page) => page.getByRole('dialog');
const heading = (page: Page) => sheet(page).getByRole('textbox', { name: 'Heading', exact: true });
async function close(page: Page) {
	await sheet(page).getByRole('button', { name: 'Done' }).click();
	await expect(sheet(page)).toHaveCount(0);
}
/** Whether a right click there was left to the browser. */
const leftAlone = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<boolean>((done) =>
				addEventListener('contextmenu', (e) => done(!e.defaultPrevented), { once: true }),
			),
	);

test('a right click on a task opens its details', async ({ page, isMobile }) => {
	test.skip(isMobile, 'a mouse');
	await open(page, '#/agenda');
	const row = page.locator('.agenda .item', { hasText: 'Ship the design system' }).first();
	await row.click({ button: 'right', position: { x: 4, y: 4 } });
	await expect(heading(page)).toHaveValue('Ship the design system');
	await close(page);
	// On its title too, which is a link; with Shift it's the browser's menu.
	await row.locator('a.title').click({ button: 'right' });
	await expect(heading(page)).toHaveValue('Ship the design system');
	await close(page);
	const native = leftAlone(page);
	await row.locator('a.title').click({ button: 'right', modifiers: ['Shift'] });
	expect(await native).toBe(true);
	await expect(sheet(page)).toHaveCount(0);

	await page
		.getByRole('button', { name: 'Board' })
		.or(page.getByRole('radio', { name: 'Board' }))
		.first()
		.click();
	await page.locator('.card', { hasText: 'Ship the design system' }).click({ button: 'right' });
	await expect(heading(page)).toHaveValue('Ship the design system');
});

test('a right click on a heading opens its details, and on text it doesn’t', async ({
	page,
	isMobile,
}) => {
	test.skip(isMobile, 'a mouse');
	await open(page, `#/node/${PROJECT}`);
	const text = page.locator('.heading-row', { hasText: 'Milestones' }).locator('.heading-text');
	await text.click({ button: 'right' });
	await expect(heading(page)).toHaveValue(/^Milestones/);
	await close(page);

	// Selected text keeps the browser's menu (Copy), as does what's under the heading.
	await text.dblclick();
	let native = leftAlone(page);
	await text.click({ button: 'right' });
	expect(await native).toBe(true);
	await page.locator('.node-body p').first().click();
	native = leftAlone(page);
	await page.locator('.node-body p').first().click({ button: 'right' });
	expect(await native).toBe(true);
	await expect(sheet(page)).toHaveCount(0);

	// The note's own title: rename, aliases, refs.
	await page.getByRole('heading', { level: 1, name: 'Mycelium Web' }).click({ button: 'right' });
	await expect(sheet(page)).toContainText('Aliases');
});

test('the note icon in the agenda shows the notes under the task', async ({ page, isMobile }) => {
	await open(page, `#/node/${PROJECT}`);
	const row = page.locator('.heading-row', { hasText: 'Ship the design system' });
	if (isMobile) await row.getByRole('button', { name: /^Edit heading/ }).press('Enter');
	else await row.locator('.heading-text').click({ button: 'right' });
	const notes = sheet(page).getByRole('region', { name: 'Notes' });
	await notes.getByRole('button', { name: /note/i }).first().click();
	await notes.getByRole('textbox').fill('Ask *Sam* first.\n- [ ] Colours\n- [ ] Type');
	await close(page);

	await open(page, '#/agenda');
	const item = page.locator('.agenda .row', { hasText: 'Ship the design system' }).first();
	const icon = item.getByRole('button', { name: /^Notes of/ });
	await expect(icon).toHaveText('0/2');
	await expect(icon).toHaveAttribute('aria-expanded', 'false');
	await icon.click();
	await expect(icon).toHaveAttribute('aria-expanded', 'true');
	const shown = item.getByRole('group', { name: /^Notes of/ });
	await expect(shown).toContainText('Ask Sam first.');
	const { violations } = await new AxeBuilder({ page }).include('.agenda').analyze();
	expect(violations).toEqual([]);
	// Its checklist works there, and it stays open.
	await shown.getByRole('checkbox').first().click();
	await expect(icon).toHaveText('1/2');
	await expect(shown).toBeVisible();
	await shown.getByRole('button', { name: 'Edit notes' }).click();
	await expect(sheet(page).getByRole('textbox', { name: 'Notes' })).toHaveValue(/- \[X\] Colours/);
	await close(page);
	await icon.click();
	await expect(shown).toHaveCount(0);
});
