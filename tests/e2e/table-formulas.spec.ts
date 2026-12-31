/// Table formulas: made by picking fields in the table sheet, worked out as
/// fields change, and with org's own keys in the editor.

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { folder, read } from '../support/folder';

test.skip(({ browserName }) => browserName !== 'chromium', 'File System Access is Chromium-only');

const HEAD = ':PROPERTIES:\n:ID: n1\n:END:\n#+title: Party\n\n';
const SHOP = `| Item   | Qty | Price | Total |
|--------+-----+-------+-------|
| Bread  |   4 |  2.50 |       |
| Cheese |   2 | 11.00 |       |
|--------+-----+-------+-------|
| Sum    |     |       |       |
`;
const DONE = `| Item   | Qty | Price | Total |
|--------+-----+-------+-------|
| Bread  |   4 |  2.50 | 10.00 |
| Cheese |   2 | 11.00 | 22.00 |
|--------+-----+-------+-------|
| Sum    |     |       | 32.00 |
#+TBLFM: @>$4=vsum(@I..@II);%.2f::$4=$2*$3;%.2f
`;

async function open(page: Page, table: string) {
	await folder(page, { 'party.org': `${HEAD}${table}\nAfter.\n` });
	await page.goto('app#/node/n1');
	await expect(page.getByRole('heading', { level: 1, name: 'Party' })).toBeVisible();
}
async function sheet(page: Page, table: string) {
	await open(page, table);
	await page.getByRole('button', { name: 'Edit table' }).click();
	const s = page.getByRole('dialog', { name: 'Edit table' });
	await expect(s).toBeVisible();
	return s;
}
const saved = (page: Page, table: string) =>
	expect.poll(() => read(page, 'party.org')).toBe(`${HEAD}${table}\nAfter.\n`);

test('a column of products and its total, by picking fields', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	const s = await sheet(page, SHOP);
	const field = (name: string) => s.getByRole('textbox', { name });
	const formula = s.getByRole('textbox', { name: 'Formula', exact: true });
	await field('Row 1, Total').click();
	await s.getByRole('button', { name: 'Formula for this field or column' }).click();
	await expect(formula).toBeFocused();
	await expect(s.getByRole('radio', { name: 'Whole column' })).toBeChecked();
	await s.getByRole('button', { name: 'Put in Row 1, Qty' }).click();
	await page.keyboard.type('*');
	await s.getByRole('button', { name: 'Put in Row 1, Price' }).click();
	await expect(formula).toHaveValue('$2*$3');
	await expect(formula).toBeFocused();
	await s.getByRole('button', { name: 'Two decimals' }).click();
	await expect(s.getByRole('status')).toHaveText('Gives 10.00 in this row');
	expect((await new AxeBuilder({ page }).include('dialog[open]').analyze()).violations).toEqual([]);
	await s.getByRole('button', { name: 'Use', exact: true }).click();
	await expect(field('Row 2, Total, from a formula')).toHaveValue('22.00');

	// The total: its own field, under a rule.
	await field('Row 3, Total, from a formula').click();
	await s.getByRole('button', { name: /^Change the formula/ }).click();
	await s.getByRole('radio', { name: 'This field' }).click();
	await s.getByRole('button', { name: 'Sum', exact: true }).click();
	await expect(s.getByRole('status')).toHaveText('Gives 32.00');
	await formula.press('Enter');
	await expect(field('Row 3, Total, from a formula')).toHaveValue('32.00');
	expect((await new AxeBuilder({ page }).include('dialog[open]').analyze()).violations).toEqual([]);

	await s.getByRole('button', { name: 'Save table' }).click();
	await saved(page, DONE);
	expect(errors).toEqual([]);
});

test('what’s worked out keeps up, and follows its columns and rows', async ({ page }) => {
	const s = await sheet(page, DONE);
	await expect(s.getByRole('textbox', { name: 'Row 1, Total, from a formula' })).toHaveJSProperty(
		'readOnly',
		true,
	);
	await s.getByRole('textbox', { name: 'Row 2, Qty' }).fill('3');
	await expect(s.getByRole('textbox', { name: 'Row 3, Total, from a formula' })).toHaveValue(
		'43.00',
	);
	await s.getByRole('button', { name: 'Move column right' }).click();
	await s.getByRole('button', { name: 'Save table' }).click();
	await saved(
		page,
		`| Item   | Price | Qty | Total |
|--------+-------+-----+-------|
| Bread  |  2.50 |   4 | 10.00 |
| Cheese | 11.00 |   3 | 33.00 |
|--------+-------+-----+-------|
| Sum    |       |     | 43.00 |
#+TBLFM: @>$4=vsum(@I..@II);%.2f::$4=$3*$2;%.2f
`,
	);
});

test('typing = starts a formula; Escape leaves it, and removing one keeps the numbers', async ({
	page,
}) => {
	const s = await sheet(page, DONE);
	await s.getByRole('textbox', { name: 'Row 3, Qty' }).click();
	await page.keyboard.type('=');
	const formula = s.getByRole('textbox', { name: 'Formula', exact: true });
	await expect(formula).toBeFocused();
	await page.keyboard.type('nonsense(');
	await formula.press('Escape');
	await expect(formula).toBeHidden();
	await expect(s).toBeVisible();
	await expect(s.getByRole('textbox', { name: 'Row 3, Qty' })).toHaveValue('');
	await s.getByRole('textbox', { name: 'Row 3, Total, from a formula' }).click();
	await s.getByRole('button', { name: /^Change the formula/ }).click();
	await expect(formula).toHaveValue('vsum(@I..@II);%.2f');
	await s.getByRole('button', { name: 'Remove' }).click();
	await s.getByRole('button', { name: 'Save table' }).click();
	await expect.poll(() => read(page, 'party.org')).toContain('#+TBLFM: $4=$2*$3;%.2f\n');
});

test('a table changed elsewhere is only worked out when asked, or edited', async ({ page }) => {
	const old = DONE.replace('|   4 |', '|   5 |');
	const s = await sheet(page, old);
	const total = s.getByRole('textbox', { name: 'Row 1, Total, from a formula' });
	await expect(total).toHaveValue('10.00');
	await s.getByRole('button', { name: 'Work them out' }).click();
	await expect(total).toHaveValue('12.50');
	await expect(s.getByRole('button', { name: 'Work them out' })).toHaveCount(0);
	await s.getByRole('button', { name: 'Cancel' }).click();
	expect(await read(page, 'party.org')).toBe(`${HEAD}${old}\nAfter.\n`);
});

test('an Emacs Lisp formula’s field is left as it is', async ({ page }) => {
	const s = await sheet(page, "| 1 | 9 |\n#+TBLFM: $2='(+ $1 1)\n");
	await s.getByRole('textbox', { name: 'Row 1, Column 1' }).fill('2');
	await expect(s.getByText(/only Emacs can work out/)).toBeVisible();
	await s.getByRole('button', { name: 'Save table' }).click();
	await saved(page, "| 2 | 9 |\n#+TBLFM: $2='(+ $1 1)\n");
});

test('in the editor, =… in a field and C-c C-c work as in org', async ({ page, isMobile }) => {
	test.skip(isMobile, 'Keys');
	await page.addInitScript(() => localStorage.setItem('mycelium:editor-mode', 'source'));
	await open(page, '| 1 | 2 |  |\n| 4 | 5 |  |\n');
	await page.getByRole('button', { name: 'Edit', exact: true }).click();
	const line = (text: string) => page.locator('.cm-line', { hasText: text });
	await line('| 1 | 2 |').click();
	await page.keyboard.press('End');
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.type('=$1+$2');
	await page.keyboard.press('Tab');
	await saved(page, '| 1 | 2 | 3 |\n| 4 | 5 | 9 |\n#+TBLFM: $3=$1+$2\n');
	await line('#+TBLFM').click();
	await page.keyboard.press('End');
	await page.keyboard.type('+$nobody');
	await page.keyboard.press('Control+c');
	await page.keyboard.press('Control+c');
	await expect(
		page.getByRole('status').filter({ hasText: 'Nothing here is called' }),
	).toBeVisible();
	await page.getByRole('button', { name: 'Dismiss' }).click();
	for (let i = 0; i < '+$nobody'.length; i += 1) await page.keyboard.press('Backspace');
	await page.keyboard.type('*2');
	await page.keyboard.press('Control+c');
	await page.keyboard.press('Control+c');
	await saved(page, '| 1 | 2 |  5 |\n| 4 | 5 | 14 |\n#+TBLFM: $3=$1+$2*2\n');
});
