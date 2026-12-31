/// Moving headings about their outline: dragged by the grip, or with the bar
/// it brings up. Moving them and list items in the editor, and sorting.

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { folder, read } from '../support/folder';
import { more } from '../support/more';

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

const grip = (page: Page, title: string) =>
	section(page, title)
		.getByRole('button', { name: `Move “${title}”` })
		.first();

/** Drag `title`'s grip by its row and on to a point beside `to`'s (a finger on phones, else a mouse). */
async function drag(
	page: Page,
	touch: boolean,
	title: string,
	to: { title: string; below: boolean; right?: number },
	drop: 'drop' | 'Escape' = 'drop',
) {
	await grip(page, title).scrollIntoViewIfNeeded();
	const box = (await grip(page, title).boundingBox())!;
	const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	const cdp = await page.context().newCDPSession(page);
	const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: { x: number; y: number }) =>
		cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
	const move = (p: { x: number; y: number }) =>
		touch ? finger('touchMove', p) : page.mouse.move(p.x, p.y);
	if (touch) await finger('touchStart', from);
	else {
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
	}
	await move({ x: from.x, y: from.y + 5 });
	await move({ x: from.x, y: from.y + 10 });
	// The headings alone, with the one held still under the finger.
	await expect(section(page, title)).toHaveClass(/dragged/);
	const row = (await section(page, title).locator('.heading-row').first().boundingBox())!;
	expect(from.y).toBeGreaterThan(row.y - 2);
	expect(from.y).toBeLessThan(row.y + row.height + 2);
	const target = (await section(page, to.title).locator('.heading-row').first().boundingBox())!;
	const y = to.below ? target.y + target.height + 1 : target.y - 1;
	for (let i = 1; i <= 8; i += 1)
		await move({ x: from.x + ((to.right ?? 0) * i) / 8, y: from.y + ((y - from.y) * i) / 8 });
	if (drop === 'Escape') await page.keyboard.press('Escape');
	if (touch) await finger('touchEnd');
	else await page.mouse.up();
	await expect(page.locator('.arranging')).toHaveCount(0);
}

test('a heading is dragged by its grip, with everything under it, and Undo puts it back', async ({
	page,
	isMobile,
}) => {
	await open(page);
	const words = page.locator('.node-body').getByText('Soft ones.');
	await drag(page, isMobile, 'Figs', { title: 'Pears', below: false });
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + C + A + B);
	expect(await headings(page)).toEqual(['Figs', 'Pears', 'Where', 'Apples', 'Red', 'Green']);
	await expect(words).toBeVisible();
	// A top heading goes between top headings: never among another's.
	await drag(page, isMobile, 'Pears', { title: 'Red', below: true });
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + C + B + A);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + C + A + B);
});

test('a heading is dragged under another, and sideways to another level', async ({
	page,
	isMobile,
}) => {
	await open(page);
	await drag(page, isMobile, 'Where', { title: 'Red', below: true });
	await expect
		.poll(() => read(page, 'plan.org'))
		.toBe(`${HEAD}* TODO Pears\nSoft ones.\n* Apples\n** Red\n** Where\n** Green\n${C}`);
	// Left: out a level.
	await drag(page, isMobile, 'Where', { title: 'Figs', below: true, right: -60 });
	await expect
		.poll(() => read(page, 'plan.org'))
		.toBe(`${HEAD}* TODO Pears\nSoft ones.\n${B}${C}* Where\n`);
	if (isMobile) return;
	await drag(page, false, 'Pears', { title: 'Red', below: true, right: 60 });
	await expect
		.poll(() => read(page, 'plan.org'))
		.toBe(`${HEAD}* Apples\n** Red\n** TODO Pears\nSoft ones.\n** Green\n${C}* Where\n`);
	// Escape leaves it where it was.
	await drag(page, false, 'Pears', { title: 'Figs', below: true }, 'Escape');
	await expect(page.getByText('Soft ones.')).toBeVisible();
	expect(await headings(page)).toEqual(['Apples', 'Red', 'Pears', 'Green', 'Figs', 'Where']);
});

test('tapping a grip brings up arrows that move the heading and change its level', async ({
	page,
	isMobile,
}) => {
	await open(page);
	const words = page.locator('.node-body').getByText('Soft ones.');
	await grip(page, 'Pears').click();
	const bar = page.getByRole('toolbar', { name: 'Move “Pears”' });
	await expect(bar.getByRole('status')).toHaveText('1 of 3 in Plan');
	await expect(words).toBeHidden();
	const way = (name: string) => bar.getByRole('button', { name, exact: true });
	await expect(way('Move up')).toHaveAttribute('aria-disabled', 'true');
	await expect(way('Move out a level')).toHaveAttribute('aria-disabled', 'true');
	await way('Move down').click();
	await expect(bar.getByRole('status')).toHaveText('2 of 3 in Plan');
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + B + A + C);
	await way('Move in a level').click();
	await expect(bar.getByRole('status')).toHaveText('3 of 3 in Apples');
	const nested = '** TODO Pears\nSoft ones.\n*** Where\n';
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + B + nested + C);
	await way('Move up').click();
	await expect(bar.getByRole('status')).toHaveText('2 of 3 in Apples');
	await way('Move out a level').click();
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + B + A + C);
	if (!isMobile) {
		await page.keyboard.press('ArrowDown');
		await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + B + C + A);
		await page.keyboard.press('Escape');
		await expect(grip(page, 'Pears')).toBeFocused();
	} else await bar.getByRole('button', { name: 'Done' }).click();
	await expect(bar).toHaveCount(0);
	await expect(words).toBeVisible();
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect
		.poll(() => read(page, 'plan.org'))
		.toBe(isMobile ? `${HEAD}* Apples\n** Red\n${nested}** Green\n${C}` : HEAD + B + A + C);
});

test('phones: going sideways from a grip swipes the row instead', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'touch');
	await open(page);
	const box = (await grip(page, 'Pears').boundingBox())!;
	const y = box.y + box.height / 2;
	const cdp = await page.context().newCDPSession(page);
	const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
		cdp.send('Input.dispatchTouchEvent', {
			type,
			touchPoints: x === undefined ? [] : [{ x, y }],
		});
	const x = box.x + box.width / 2;
	await touch('touchStart', x);
	for (let dx = 4; dx <= 200; dx += 14) await touch('touchMove', x - dx);
	await expect(page.locator('.arranging')).toHaveCount(0);
	await touch('touchEnd');
	const tray = section(page, 'Pears').locator('.tray').first();
	await expect(tray.getByRole('button', { name: 'More' })).toBeInViewport();
	await expect(page.getByRole('toolbar', { name: /^Move “/ })).toHaveCount(0);
});

test('the grips, the arrows and the full sheets are accessible', async ({ page }) => {
	await open(page);
	const clean = async () => {
		await page.waitForTimeout(350); // what slides in has arrived
		const { violations } = await new AxeBuilder({ page })
			.withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
			.analyze();
		expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' '))}`)).toEqual([]);
	};
	await clean();
	await grip(page, 'Pears').click();
	await clean();
	await page.getByRole('button', { name: 'Done', exact: true }).click();
	await page.getByRole('button', { name: 'Details' }).click();
	await more(page);
	for (const name of ['Add alias', 'Add ref', 'Add property'])
		await page.getByRole('button', { name }).click();
	await clean();
	await page.getByRole('button', { name: 'Close', exact: true }).click();
	await edit(page, 'Pears');
	await more(page);
	await clean();
});

test('what’s folded goes with its heading', async ({ page }) => {
	await open(page);
	const words = page.locator('.node-body').getByText('Soft ones.');
	await section(page, 'Pears').getByRole('button', { name: 'Collapse section' }).first().click();
	await expect(words).toBeHidden();
	await grip(page, 'Pears').click();
	await page.getByRole('button', { name: 'Move down' }).click();
	await page.getByRole('button', { name: 'Done', exact: true }).click();
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + B + A + C);
	await expect(words).toBeHidden();
	expect(await headings(page)).toEqual(['Apples', 'Red', 'Green', 'Pears', 'Figs']);
});

test('headings sort under a heading, and in the whole note', async ({ page, isMobile }) => {
	await open(page);
	await edit(page, 'Apples');
	await more(page);
	await page.getByRole('combobox', { name: 'Sort headings' }).selectOption('Title, A to Z');
	const sorted = '* Apples\n** Green\n** Red\n';
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + A + sorted + C);
	await page.getByRole('button', { name: 'Done', exact: true }).last().click();
	if (isMobile) await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.getByRole('button', { name: 'Details' }).click();
	const sheet = page.getByRole('dialog', { name: 'Note details' });
	await more(page);
	await sheet.getByRole('combobox', { name: 'Sort headings' }).selectOption('Title, Z to A');
	await expect(sheet.getByRole('status')).toHaveText('Sorted.');
	await expect.poll(() => read(page, 'plan.org')).toBe(HEAD + A + C + sorted);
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
