/// Things that went wrong once: each opens a small folder of notes (a stubbed
/// folder picker, as in folder.spec.ts) and does just what broke.

import { expect, test, type Page } from '@playwright/test';
import { more } from '../support/more';

test.skip(({ browserName }) => browserName !== 'chromium', 'File System Access is Chromium-only');

type Files = Record<string, string>;

/** Open the app on a folder holding `files`. */
async function folder(page: Page, files: Files) {
	await page.addInitScript((files: Files) => {
		const w = window as unknown as {
			showDirectoryPicker: () => Promise<FileSystemDirectoryHandle>;
			vaultId?: string;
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
		// The vault says which it is as it opens (see tabs.ts): `follow` needs that.
		const tabs = new BroadcastChannel('mycelium-tabs');
		tabs.onmessage = (e: MessageEvent<{ vault: string }>) => (w.vaultId = e.data.vault);
	}, files);
	await page.goto('app#/vaults');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	await page.getByRole('button', { name: 'Choose folder…' }).click();
	await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible();
}

/** What's on disk (nothing while the file is being written, or isn't there). */
const read = (page: Page, name: string) =>
	page.evaluate(async (name) => {
		try {
			const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
			return await (await (await root.getFileHandle(name)).getFile()).text();
		} catch {
			return '';
		}
	}, name);

/** The names of the files on disk. */
const names = (page: Page) =>
	page.evaluate(async () => {
		const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
		const out: string[] = [];
		for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys())
			out.push(name);
		return out.sort();
	});

/** As if another tab had just taken over editing this vault. */
async function follow(page: Page) {
	await page.evaluate(() => {
		const { vaultId } = window as unknown as { vaultId: string };
		new BroadcastChannel('mycelium-tabs').postMessage({
			type: 'claim',
			vault: vaultId,
			tab: 'another',
		});
	});
	await expect(page.getByText('This vault is being edited in another tab')).toBeVisible();
}

const note = (id: string, title: string, body = '') =>
	`:PROPERTIES:\n:ID: ${id}\n:END:\n#+title: ${title}\n\n${body}`;

/** A day from today, as org writes it. */
const day = (from = 0) => {
	const d = new Date();
	d.setDate(d.getDate() + from);
	return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
		.map((n) => String(n).padStart(2, '0'))
		.join('-');
};

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

test.describe('another tab is editing the vault', () => {
	const refused = (page: Page) =>
		page.locator('.tab-banner').filter({ hasText: 'Changes can’t be made here' });

	test('what was typed stays when it can’t be saved', async ({ page }) => {
		await folder(page, { 'garden.org': note('g1', 'Garden', 'Text\n') });
		await follow(page);

		const thought = page.getByLabel("Capture a thought to today's daily note");
		await thought.fill('Buy seeds');
		await thought.press('Enter');
		await expect(refused(page)).toBeVisible();
		await expect(thought).toHaveValue('Buy seeds');
		await expect(page.getByText(/^Saved to/)).toHaveCount(0);

		// A new note: the dialog stays, and says why.
		await page.keyboard.press('Control+Alt+n');
		const dialog = page.getByRole('dialog', { name: 'New note' });
		await dialog.getByLabel('Title').fill('Compost');
		await dialog.getByRole('button', { name: 'Create and edit' }).click();
		await expect(dialog.getByRole('alert')).toContainText('another tab is editing');
		await expect(dialog.getByLabel('Title')).toHaveValue('Compost');
		// "Edit here" makes it work.
		await dialog.getByRole('button', { name: 'Edit here' }).click();
		await expect(dialog.getByRole('alert')).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Create and edit' }).click();
		await expect.poll(() => names(page)).toHaveLength(2);
	});

	test('the editor and settings don’t pretend to save', async ({ page }) => {
		await folder(page, { 'garden.org': note('g1', 'Garden', 'Text\n') });
		await follow(page);
		await page.goto('app#/node/g1');
		await page.locator('article').getByRole('button', { name: 'Edit' }).first().click();
		await expect(refused(page)).toBeVisible();
		await expect(page.locator('.cm-content')).toHaveCount(0);

		await page.goto('app#/settings/tasks');
		const waiting = page.getByRole('checkbox', { name: 'TODO' });
		const was = await waiting.isChecked();
		await waiting.click();
		await expect(waiting).toBeChecked({ checked: was });
		await page.getByLabel('Projects are headings matching').fill('+project');
		await page.getByRole('button', { name: 'Save for this vault' }).click();
		await expect(page.getByText('Saved for this vault.')).toHaveCount(0);
		await expect(page.getByLabel('Projects are headings matching')).toHaveValue('+project');
	});
});

test('keys sort the inbox, but not while typing or on a button', async ({ page, isMobile }) => {
	test.skip(isMobile, 'keyboard');
	await folder(page, {
		'garden.org': note('g1', 'Garden', 'Text\n'),
		// No newline at the end: the last card has no text, not the file's first words.
		'inbox.org': '#+title: Inbox\nintro words\n* TODO first\n* TODO last one',
	});
	await page.goto('app#/triage');
	const main = page.locator('main');
	await expect(main).toContainText('first');
	// Space on a link follows the browser; it doesn't put the card off.
	await main.getByRole('button', { name: /^Schedule/ }).focus();
	await page.keyboard.press('Space');
	await expect(page.getByRole('dialog', { name: 'Schedule' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(main).toContainText('first');
	await page.locator('body').evaluate(() => (document.activeElement as HTMLElement).blur());
	await page.keyboard.press('Space');
	await expect(main).toContainText('last one');
	await expect(main).not.toContainText('#+title');
	await expect(main).not.toContainText('intro words');

	// Beside it, in the other pane's editor, letters are just letters.
	await page.getByRole('button', { name: 'Split view' }).first().click();
	await page.evaluate(() => localStorage.setItem('mycelium:editor-mode', 'source'));
	await page.getByRole('link', { name: 'Garden' }).first().click();
	await page.getByRole('button', { name: 'Edit', exact: true }).last().click();
	await page.locator('.cm-content').click();
	await page.keyboard.type('dx ');
	await expect.poll(() => read(page, 'garden.org')).toContain('dx ');
	expect(await read(page, 'inbox.org')).toContain('* TODO first\n* TODO last one');
});

test('refiling from a heading’s sheet closes it', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'the sheet is a phone’s');
	await folder(page, {
		'garden.org': note('g1', 'Garden', '* TODO Alpha\n* TODO Beta\nbeta text\n'),
		'other.org': note('o1', 'Other'),
	});
	await page.goto('app#/node/g1');
	await page
		.getByRole('button', { name: /^Edit heading/ })
		.first()
		// (Swiping the row to More, on a touch screen.)
		.dispatchEvent('click');
	await more(page);
	await page.getByRole('button', { name: 'Refile…' }).click();
	await page.getByLabel('Find a heading or file').fill('other');
	await page.getByRole('list', { name: 'Refile targets' }).getByRole('button').first().click();
	await expect.poll(() => read(page, 'other.org')).toContain('TODO Alpha');
	// It used to stay open, on the next heading.
	await expect(page.locator('dialog[open]')).toHaveCount(0);
	await expect.poll(() => read(page, 'garden.org')).toContain('* TODO Beta\nbeta text');
	// And the page scrolls again.
	await expect(page.locator('html')).toHaveCSS('overflow-y', /auto|visible|scroll/);
});

test('the page scrolls again after one sheet opens another', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'a phone’s sheets hold the page still');
	const habit = `* TODO Stretch\nSCHEDULED: <${day()} .+1d>\n:PROPERTIES:\n:STYLE: habit\n:END:\n`;
	await folder(page, { 'garden.org': note('g1', 'Garden', habit) });
	await page.goto('app#/agenda');
	await page.locator('button.habit').first().click();
	await page.getByRole('button', { name: 'Edit heading' }).click();
	const sheet = page.locator('dialog[open]');
	await expect(sheet).toHaveCount(1);
	await sheet.getByRole('button', { name: 'Close' }).click();
	await expect(sheet).toHaveCount(0);
	expect(
		await page.evaluate(() => [
			document.documentElement.style.overflow,
			document.body.style.overflow,
		]),
	).toEqual(['', '']);
});

test('keywords can swap names', async ({ page, isMobile }) => {
	test.skip(isMobile, 'one is enough');
	await folder(page, { 'garden.org': note('g1', 'Garden', '* TODO Alpha\n* DONE Beta\n') });
	await page.goto('app#/settings/tasks');
	const field = page.locator('.kw-editor .name input');
	const all = await field.evaluateAll((l) => l.map((i) => (i as HTMLInputElement).value));
	await field.nth(all.indexOf('DONE')).fill('TODO');
	await field.nth(all.indexOf('TODO')).fill('DONE');
	await page.getByRole('button', { name: 'Save keywords' }).click();
	await page.getByRole('button', { name: 'Confirm and save' }).click();
	await expect.poll(() => read(page, 'garden.org')).toContain('* DONE Alpha\n* TODO Beta');
});

test('dates: an end time moves along, and a half-typed date changes nothing', async ({
	page,
	isMobile,
}) => {
	test.skip(isMobile, 'keyboard');
	const dated = `* TODO Call\nSCHEDULED: <2026-03-10 Tue 10:00-11:30>\n* TODO Mow\nDEADLINE: <2026-03-10 Tue>\n`;
	await folder(page, { 'garden.org': note('g1', 'Garden', dated) });
	await page.goto('app#/node/g1');
	await page
		.getByRole('button', { name: /^Edit heading/ })
		.first()
		.click();
	const card = page.getByRole('group', { name: 'Heading properties' });
	// As the browser's calendar does it: the value, then one change. The times stay.
	await card.getByLabel('Scheduled', { exact: true }).evaluate((el: HTMLInputElement) => {
		el.value = '2026-03-12';
		el.dispatchEvent(new Event('change', { bubbles: true }));
	});
	await expect
		.poll(() => read(page, 'garden.org'))
		.toContain('SCHEDULED: <2026-03-12 Thu 10:00-11:30>');
	await card.getByLabel('Scheduled time').evaluate((el: HTMLInputElement) => {
		el.value = '14:00';
		el.dispatchEvent(new Event('change', { bubbles: true }));
	});
	await expect
		.poll(() => read(page, 'garden.org'))
		.toContain('SCHEDULED: <2026-03-12 Thu 14:00-15:30>');
	await card.getByRole('button', { name: 'Done' }).click();

	await page
		.getByRole('button', { name: /^Edit heading/ })
		.nth(1)
		.click();
	const due = card.getByLabel('Deadline', { exact: true });
	await due.focus();
	await page.keyboard.type('04');
	await page.waitForTimeout(400);
	expect(await read(page, 'garden.org')).toContain('DEADLINE: <2026-03-10 Tue>');
	// Enter applies it; clearing the field isn't removing the date.
	await page.keyboard.press('Enter');
	await expect.poll(() => read(page, 'garden.org')).toContain('DEADLINE: <2026-04-10 Fri>');
	await due.focus();
	await page.keyboard.press('Backspace');
	await due.blur();
	await expect(due).toHaveValue('2026-04-10');
	expect(await read(page, 'garden.org')).toContain('DEADLINE: <2026-04-10 Fri>');
});

test('dragging a selection out of a sheet keeps it, and so does the draft', async ({
	page,
	isMobile,
}) => {
	test.skip(isMobile, 'mouse');
	await folder(page, { 'garden.org': note('g1', 'Garden') });
	const thought = page.getByLabel("Capture a thought to today's daily note");
	await thought.fill('Buy seeds');
	await page.getByRole('button', { name: 'Capture with a template' }).click();
	const sheet = page.getByRole('dialog', { name: 'Capture' });
	const text = sheet.locator('textarea');
	await expect(text).toHaveValue('Buy seeds');
	const box = (await text.boundingBox())!;
	await page.mouse.move(box.x + 40, box.y + 12);
	await page.mouse.down();
	await page.mouse.move(5, 5, { steps: 4 });
	await page.mouse.up();
	await expect(sheet).toBeVisible();
	// A real click on the backdrop closes it, with the draft still on the page.
	await page.mouse.click(5, 5);
	await expect(sheet).toBeHidden();
	await expect(thought).toHaveValue('Buy seeds');
	// Captured from the sheet, it's gone from there.
	await page.getByRole('button', { name: 'Capture with a template' }).click();
	await sheet.getByRole('button', { name: 'Capture', exact: true }).click();
	await expect(thought).toHaveValue('');
});

test('today follows past midnight', async ({ page, isMobile }) => {
	test.skip(isMobile, 'one is enough');
	await page.clock.install({ time: new Date('2026-03-10T23:59:30') });
	await folder(page, {
		'garden.org': note('g1', 'Garden', '* TODO Mow\nSCHEDULED: <2026-03-11 Wed>\n'),
	});
	const today = page.getByRole('navigation').getByRole('link', { name: 'Today' }).first();
	await expect(today).toHaveAttribute('href', '#/daily/2026-03-10');
	await page.goto('app#/agenda');
	await page.getByRole('radio', { name: 'List' }).click();
	const due = page.getByRole('region', { name: /^Today/ });
	await expect(due).not.toContainText('Mow');
	await page.clock.runFor(60_000);
	await expect(today).toHaveAttribute('href', '#/daily/2026-03-11');
	await expect(due).toContainText('Mow');
});

test('footnotes lead to each other within the note', async ({ page, isMobile }) => {
	test.skip(isMobile, 'one is enough');
	await folder(page, {
		'garden.org': note(
			'g1',
			'Garden',
			'Garlic[fn:1] and leeks[fn:: a cousin of garlic].\n\n* Footnotes\n\n[fn:1] Plant in autumn.\n',
		),
	});
	await page.goto('app#/node/g1');
	const body = page.locator('.node-body');
	await expect(body).toContainText(/\[\s*a cousin of garlic\]/);
	await body.getByRole('link', { name: 'Footnote 1', exact: true }).click();
	const back = body.getByRole('link', { name: 'Back to footnote 1 in the text' });
	await expect(back).toBeFocused();
	await expect(heading(page, 'Garden')).toBeVisible();
	await back.click();
	await expect(body.getByRole('link', { name: 'Footnote 1', exact: true })).toBeFocused();
	expect(page.url()).toContain('#/node/g1');
});

test('a footnote on a heading’s own page opens where the file defines it', async ({
	page,
	isMobile,
}) => {
	test.skip(isMobile, 'one is enough');
	await folder(page, {
		'garden.org': note(
			'g1',
			'Garden',
			'* Beds\n:PROPERTIES:\n:ID: g2\n:END:\nGarlic[fn:1].\n\n* Footnotes\n\n[fn:1] Plant in autumn.\n',
		),
	});
	await page.goto('app#/node/g2');
	await expect(heading(page, 'Beds')).toBeVisible();
	await page.getByRole('link', { name: 'Footnote 1', exact: true }).click();
	await expect(heading(page, 'Garden')).toBeVisible();
	await expect(page.getByRole('link', { name: 'Back to footnote 1 in the text' })).toBeFocused();
});

test('search follows its address, and its lines lead to their place', async ({
	page,
	isMobile,
}) => {
	test.skip(isMobile, 'one is enough');
	const filler = Array.from({ length: 60 }, (_, i) => `Line ${i}.\n`).join('\n');
	await folder(page, {
		'garden.org': note('g1', 'Garden', `* First\n${filler}\n* Second\nA rare truffle.\n`),
		'plain.org': '#+title: Plain\n\n* Bit\nAnother truffle.\n',
	});
	await page.goto('app#/search/truffle');
	const lines = page.locator('.snips a');
	await expect(lines).toHaveCount(2);
	// A file that isn't a note opens too.
	await expect(page.getByRole('link', { name: 'Plain' })).toHaveAttribute(
		'href',
		'#/file/plain.org',
	);
	await page.goto('app#/search/leek');
	await expect(page.getByRole('searchbox', { name: 'Search notes' })).toHaveValue('leek');
	// Typed over, then the same search again.
	await page.getByRole('searchbox', { name: 'Search notes' }).fill('oak ');
	await expect(page).toHaveURL(/search\/oak$/);
	await expect(page.getByRole('searchbox', { name: 'Search notes' })).toHaveValue('oak ');
	await page.evaluate(() => (location.hash = '#/search/leek'));
	await expect(page.getByRole('searchbox', { name: 'Search notes' })).toHaveValue('leek');

	await page.goto('app#/search/truffle');
	await lines.filter({ hasText: 'rare' }).click();
	const second = page.getByRole('heading', { name: 'Second' });
	await expect(second).toBeInViewport();
	// It goes there once: an edit elsewhere on the page doesn't scroll back.
	await page.waitForTimeout(700);
	await page.evaluate(() => {
		for (const el of document.querySelectorAll('*')) if (el.scrollTop > 0) el.scrollTop = 0;
	});
	await page
		.getByRole('button', { name: /^Edit heading/ })
		.first()
		.click();
	await page
		.getByRole('radiogroup', { name: 'State' })
		.getByRole('radio', { name: 'TODO' })
		.click();
	await expect.poll(() => read(page, 'garden.org')).toContain('* TODO First');
	await page.waitForTimeout(700);
	await expect(second).not.toBeInViewport();
});

test('a file that becomes a note leaves Back working', async ({ page, isMobile }) => {
	test.skip(isMobile, 'one is enough');
	await folder(page, { 'plain.org': '#+title: Plain\n\nText.\n' });
	await page.goto('app#/tags');
	await expect(heading(page, 'Tags')).toBeVisible();
	await page.goto('app#/file/plain.org');
	await page.getByRole('button', { name: 'Make this a note' }).click();
	await expect(page).toHaveURL(/#\/node\//);
	await page.goBack();
	await expect(page).toHaveURL(/#\/tags$/);
});

test('a saved view applies again after its filter was changed', async ({ page, isMobile }) => {
	test.skip(isMobile, 'one is enough');
	await folder(page, {
		'garden.org': note(
			'g1',
			'Garden',
			`* TODO Mow :lawn:\nSCHEDULED: <${day()}>\n* TODO Prune :tree:\nSCHEDULED: <${day()}>\n`,
		),
	});
	await page.goto('app#/agenda?tag=lawn');
	const main = page.locator('main');
	const go = (hash: string) => page.evaluate((h) => (location.hash = h), hash);
	await page.getByRole('radio', { name: 'List' }).click();
	const url = page.url();
	await expect(main.getByText('Prune')).toHaveCount(0);
	await page
		.getByRole('button', { name: /^Clear/ })
		.first()
		.click();
	await expect(main.getByText('Prune').first()).toBeVisible();
	await expect(page).not.toHaveURL(url);
	await go('#/agenda?tag=lawn');
	await expect(main.getByText('Prune')).toHaveCount(0);
});

test('undo says when the file has changed since', async ({ page, isMobile }) => {
	test.skip(isMobile, 'one is enough');
	await folder(page, { 'inbox.org': '#+title: Inbox\n\n* TODO Alpha\n* TODO Beta\n' });
	const bar = page.locator('.clockbar');
	const goAgenda = () => page.evaluate(() => (location.hash = '#/agenda'));
	await page.goto('app#/triage');
	await page.getByRole('button', { name: /^Done/ }).first().click();
	await expect(bar).toContainText('Done: Alpha');
	await goAgenda();
	const add = page.getByRole('textbox', { name: 'Add a task' });
	await add.fill('Gamma');
	await add.press('Enter');
	await expect.poll(() => read(page, 'inbox.org')).toContain('Gamma');
	await bar.getByRole('button', { name: 'Undo' }).click();
	await expect(bar).toContainText('Can’t undo: Inbox has changed since');
	await expect(bar.getByRole('button', { name: 'Undo' })).toHaveCount(0);
	expect(await read(page, 'inbox.org')).toContain('* DONE Alpha');
});

test('two notes with one name in the same second each get a file', async ({ page, isMobile }) => {
	test.skip(isMobile, 'one is enough');
	await page.clock.setFixedTime(new Date('2026-03-10T10:00:00'));
	await folder(page, { 'garden.org': note('g1', 'Garden', '* Seeds\none\n* Seeds\ntwo\n') });
	for (const n of [2, 3]) {
		await page.evaluate(() => (location.hash = '#/node/g1'));
		await expect(heading(page, 'Garden')).toBeVisible();
		// The second one first: a heading with a link stays where it was.
		await page
			.getByRole('button', { name: /^Edit heading/ })
			.nth(3 - n)
			.click();
		await page.getByRole('button', { name: 'Extract to note' }).click();
		await expect.poll(() => names(page)).toHaveLength(n);
	}
	const made = (await names(page)).filter((f) => f !== 'garden.org');
	const texts = async () => (await Promise.all(made.map((f) => read(page, f)))).join();
	await expect.poll(texts).toContain('one');
	await expect.poll(texts).toContain('two');
});

test('two headings archived at once are both in the archive', async ({ page, isMobile }) => {
	test.skip(isMobile, 'one is enough');
	await folder(page, { 'garden.org': note('g1', 'Garden', '* Alpha\na\n* Beta\nb\n* Gamma\n') });
	await page.goto('app#/node/g1');
	const edit = page.getByRole('button', { name: /^Edit heading/ });
	await edit.nth(0).click();
	await edit.nth(1).click();
	await page.evaluate(() => {
		for (const b of document.querySelectorAll('button'))
			if (b.textContent?.trim() === 'Archive') b.click();
	});
	await expect
		.poll(async () => ((await names(page)).includes('garden.org_archive') ? 1 : 0))
		.toBe(1);
	await expect.poll(() => read(page, 'garden.org_archive')).toMatch(/\* Alpha[\s\S]*\* Beta/);
	await expect.poll(() => read(page, 'garden.org')).not.toMatch(/\* (Alpha|Beta)/);
	expect(await read(page, 'garden.org')).toContain('* Gamma');
});

test('a transcluded heading folds by itself, and a missing file says so', async ({
	page,
	isMobile,
}) => {
	test.skip(isMobile, 'one is enough');
	await folder(page, {
		'garden.org': note(
			'g1',
			'Garden',
			'#+transclude: [[id:o1][Other]]\n\n#+transclude: [[file:gone.txt]]\n',
		),
		'other.org': note('o1', 'Other', '* Part\nInside it.\n'),
	});
	await page.goto('app#/node/g1');
	const inside = page.locator('.transclusion').first();
	await expect(inside).toContainText('Inside it.');
	await inside.getByRole('button', { name: 'Collapse section' }).click();
	await expect(inside).not.toContainText('Inside it.');
	await inside.getByRole('button', { name: 'Expand section' }).click();
	await expect(inside).toContainText('Inside it.');
	await expect(page.locator('.transclusion').nth(1)).toContainText('Nothing to transclude');
});

test('typing in one setting isn’t undone by changing another', async ({ page, isMobile }) => {
	test.skip(isMobile, 'one is enough');
	await folder(page, { 'garden.org': note('g1', 'Garden') });
	await page.goto('app#/settings/tasks');
	const match = page.getByLabel('Projects are headings matching');
	await match.fill('+project');
	await page.getByRole('checkbox', { name: 'TODO' }).click();
	await expect(page.getByRole('checkbox', { name: 'TODO' })).toBeChecked();
	await page.waitForTimeout(200);
	await expect(match).toHaveValue('+project');
	await page.getByRole('button', { name: 'Save for this vault' }).click();
	await expect(page.getByText('Saved for this vault.')).toBeVisible();
	await page.goto('app#/settings');
	await page.goto('app#/settings/tasks');
	await expect(match).toHaveValue('+project');
});

test('Enter that confirms a composed word, and Escape in suggestions, stay there', async ({
	page,
	isMobile,
}) => {
	test.skip(isMobile, 'keyboard');
	await folder(page, { 'garden.org': note('g1', 'Garden', 'Text\n') });
	await page.keyboard.press('Control+k');
	const palette = page.getByRole('dialog', { name: 'Search notes and commands' });
	const field = palette.getByRole('combobox');
	await field.fill('Garden');
	await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
	await page.waitForTimeout(200);
	await expect(palette).toBeVisible();
	await field.press('Enter');
	await expect(heading(page, 'Garden')).toBeVisible();

	await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
	const editor = page.locator('.cm-content');
	await editor.click();
	await page.keyboard.press('Control+End');
	await page.keyboard.type('[[Gar');
	const suggestions = page.locator('.cm-tooltip-autocomplete');
	await expect(suggestions).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(suggestions).toHaveCount(0);
	await expect(editor).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(editor).toHaveCount(0);
});

test('a priority set from a swipe can be undone', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'swiping');
	await page.addInitScript(() => localStorage.setItem('mycelium:swipe-tray', 'priority,state'));
	await folder(page, { 'garden.org': note('g1', 'Garden', '* TODO Alpha\n') });
	await page.goto('app#/node/g1');
	// (The buttons are under the row until it's swiped.)
	await page
		.locator('.node-body button')
		.filter({ hasText: /^\s*Priority\s*$/ })
		.dispatchEvent('click');
	await page.getByRole('dialog', { name: 'Priority' }).getByRole('button', { name: '#A' }).click();
	await expect.poll(() => read(page, 'garden.org')).toContain('* TODO [#A] Alpha');
	await page.locator('.clockbar').getByRole('button', { name: 'Undo' }).click();
	await expect.poll(() => read(page, 'garden.org')).toContain('* TODO Alpha');
});

test('a second tap on a note in the graph opens it', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'tapping');
	await folder(page, { 'garden.org': note('g1', 'Garden') });
	await page.goto('app#/graph');
	const canvas = page.locator('.graph canvas');
	await expect(canvas).toBeVisible();
	// The only note is a dot halfway across: tap it where it's drawn (it moves
	// up, sooner or later, to make room for the note's card).
	const dot = () =>
		canvas.evaluate((el: HTMLCanvasElement) => {
			const box = el.getBoundingClientRect();
			const line = el.getContext('2d')!.getImageData(el.width >> 1, 0, 1, el.height).data;
			const solid = (y: number) => y < el.height && line[y * 4 + 3]! > 200;
			let from = 0;
			while (from < el.height && !solid(from)) from += 1;
			let to = from;
			while (solid(to)) to += 1;
			if (to === from) return null;
			return {
				x: box.x + box.width / 2,
				y: box.y + (((from + to) / 2) * box.height) / el.height,
			};
		});
	const tap = async () => {
		await page.waitForTimeout(1500);
		await expect.poll(dot).not.toBeNull();
		const at = (await dot())!;
		await page.touchscreen.tap(at.x, at.y);
	};
	await tap();
	await expect(page.locator('.graph .info')).toContainText('Garden');
	await tap();
	await expect(heading(page, 'Garden')).toBeVisible();
});

test('the branch list goes back when a branch can’t be opened', async ({ page, isMobile }) => {
	test.skip(isMobile, 'one is enough');
	await page.goto('app#/node/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c12');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	const branch = page.getByRole('combobox', { name: 'Branch' });
	const go = (hash: string) => page.evaluate((h) => (location.hash = h), hash);
	await go('#/changes');
	await expect(branch).toHaveValue('main', { timeout: 15_000 });
	await page.getByRole('button', { name: 'New branch' }).click();
	await page.getByRole('textbox', { name: 'New branch name' }).fill('spare');
	await page.getByRole('button', { name: 'Create', exact: true }).click();
	await expect(branch).toHaveValue('spare');
	await go('#/node/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c12');
	await page.getByRole('checkbox').nth(2).check();
	await go('#/changes');
	await expect(page.getByRole('region', { name: /^Diff of/ })).toBeVisible();
	await branch.selectOption('main');
	await expect(page.getByText('Commit or discard your changes before switching')).toBeVisible();
	await expect(branch).toHaveValue('spare');
});
