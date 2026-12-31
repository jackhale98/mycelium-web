/// Moving headings and list items past one another, and sorting: from the
/// edit sheet (phones) or tray, the editor's bar and its keys.

import { expect, test, type Page } from '@playwright/test';
import { folder, read } from '../support/folder';

test.skip(({ browserName }) => browserName !== 'chromium', 'File System Access is Chromium-only');

const HEAD = ':PROPERTIES:\n:ID: n1\n:END:\n#+title: Plan\n\n';
const A = '* TODO Pears\nSoft ones.\n** Where\n';
const B = '* Apples\n** Red\n** Green\n';
const C = '* DONE Figs\n';

async function open(page: Page, text = HEAD + A + B + C) {
	await folder(page, { 'plan.org': text });
	await page.goto('app#/node/n1');
	await expect(page.getByRole('heading', { level: 1, name: 'Plan' })).toBeVisible();
}
const section = (page: Page, title: string) =>
	page.locator('.org-section', { has: page.locator(`.heading-text:text-is("${title}")`) }).last();
/** Open a heading's sheet or tray. (On a phone a task's button is for screen readers: swiping has it.) */
async function edit(page: Page, title: string) {
	const button = section(page, title)
		.getByRole('button', { name: /^Edit heading/ })
		.first();
	await button.focus();
	await button.press('Enter');
}
const headings = (page: Page) => page.locator('.heading-text').allInnerTexts();

test('a heading moves down and up with everything under it, and Undo puts it back', async ({
	page,
	isMobile,
}) => {
	await open(page);
	await edit(page, 'Pears');
	const place = page.getByRole('group', { name: 'Position' });
	await expect(place).toContainText('1 of 3');
	await expect(place.getByRole('button', { name: 'Move up' })).toBeDisabled();
	await place.getByRole('button', { name: 'Move down' }).click();
	await expect(place).toContainText('2 of 3');
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + B + A + C);
	// Ready to go on: the same heading, not the one now in its place.
	await place.getByRole('button', { name: 'Move down' }).click();
	await expect(place).toContainText('3 of 3');
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + B + C + A);
	expect(await headings(page)).toEqual(['Apples', 'Red', 'Green', 'Figs', 'Pears', 'Where']);
	if (isMobile) await page.getByRole('button', { name: 'Done', exact: true }).click();
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + B + A + C);
});

test('what’s folded goes with its heading', async ({ page }) => {
	await open(page);
	const pears = section(page, 'Pears');
	await pears.getByRole('button', { name: 'Collapse section' }).first().click();
	await expect(page.locator('.node-body').getByText('Soft ones.')).toBeHidden();
	await edit(page, 'Pears');
	await page.getByRole('button', { name: 'Move down' }).click();
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + B + A + C);
	await expect(page.locator('.node-body').getByText('Soft ones.')).toBeHidden();
	expect(await headings(page)).toEqual(['Apples', 'Red', 'Green', 'Pears', 'Figs']);
});

test('headings sort under a heading, and in the whole note', async ({ page, isMobile }) => {
	await open(page);
	await edit(page, 'Apples');
	await page.getByRole('combobox', { name: 'Sort what’s under it' }).selectOption('Title, A to Z');
	const sorted = '* Apples\n** Green\n** Red\n';
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + A + sorted + C);
	await page.getByRole('button', { name: 'Done', exact: true }).last().click();
	if (isMobile) await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.getByRole('button', { name: 'Details' }).click();
	const sheet = page.getByRole('dialog', { name: 'Note details' });
	await sheet.getByRole('combobox', { name: 'Sort headings' }).selectOption('Title, Z to A');
	await expect(sheet.getByRole('status')).toHaveText('Sorted.');
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + A + C + sorted);
});

test('a note being typed as its heading moves stays with it', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'the sheet');
	await open(page);
	await edit(page, 'Pears');
	await page.getByRole('button', { name: 'Edit notes' }).click();
	await page.getByRole('textbox', { name: 'Notes' }).fill('Hard ones.');
	// (As a tap that leaves the field focused.)
	await page.getByRole('button', { name: 'Move down' }).dispatchEvent('click');
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + B + A.replace('Soft', 'Hard') + C);
});

test('in the editor, the bar and Alt with the arrows move a heading or an item', async ({
	page,
	isMobile,
}) => {
	const list = '1. one\n   more\n2. two\n';
	await open(page, `${HEAD}${A}${B}* List\n${list}`);
	await page.getByRole('button', { name: 'Edit', exact: true }).click();
	const move = async (way: 'up' | 'down') => {
		if (isMobile)
			await page
				.getByRole('toolbar', { name: 'Formatting' })
				.getByRole('button', { name: `Move ${way}` })
				.click();
		else await page.keyboard.press(way === 'up' ? 'Alt+ArrowUp' : 'Alt+ArrowDown');
	};
	await page.locator('.cm-line', { hasText: 'Pears' }).click();
	await move('down');
	await expect.poll(() => read(page, 'plan.org')).toBe(`${HEAD}${B}${A}* List\n${list}`);
	// It has nothing to move past inside its parent.
	await page.locator('.cm-line', { hasText: 'Where' }).click();
	await move('down');
	await page.locator('.cm-line', { hasText: 'two' }).click();
	await move('up');
	await expect
		.poll(() => read(page, 'plan.org'))
		.toBe(`${HEAD}${B}${A}* List\n1. two\n2. one\n   more\n`);
	// The cursor went with it.
	await page.keyboard.press('End');
	await page.keyboard.type('!');
	await expect.poll(() => read(page, 'plan.org')).toContain('1. two!\n2. one');
});
