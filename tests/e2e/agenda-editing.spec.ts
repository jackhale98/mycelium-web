/// Tasks edited from the agenda, and notes edited on a phone: what's shown,
/// and exactly what's written to the file.

import { expect, test, type Page } from '@playwright/test';
import { day, folder, read } from '../support/folder';

test.skip(({ browserName }) => browserName !== 'chromium', 'File System Access is Chromium-only');

const agenda = async (page: Page, view?: string) => {
	await page.goto('app#/agenda');
	await expect(page.getByRole('heading', { level: 1, name: 'Agenda' })).toBeVisible();
	if (view)
		await page
			.getByRole('radiogroup', { name: 'Agenda view' })
			.getByRole('radio', { name: view })
			.click();
};
const row = (page: Page, title: string) => page.locator('.item', { hasText: title });

test.describe('a task’s notes', () => {
	const TASK = `* TODO Pack\nSCHEDULED: <${day()}>\n:PROPERTIES:\n:Effort: 1:00\n:END:\n`;

	test('are read, ticked and written from the agenda, and nothing else changes', async ({
		page,
	}) => {
		const rest = '** Later\nKeep  this   spacing.\n';
		await folder(page, { 'trip.org': `${TASK}Bring the *red* bag.\n- [ ] Socks\n${rest}` });
		await agenda(page);
		await expect(row(page, 'Pack')).toContainText('0/1');
		await row(page, 'Pack').getByRole('button', { name: 'Edit “Pack”' }).click();
		const sheet = page.getByRole('dialog');
		await expect(sheet.locator('strong', { hasText: 'red' })).toBeVisible();

		await sheet.getByRole('checkbox').click();
		await expect
			.poll(() => read(page, 'trip.org'))
			.toBe(`${TASK}Bring the *red* bag.\n- [X] Socks\n${rest}`);

		// Enter carries the list on.
		await sheet.getByRole('button', { name: 'Edit notes' }).click();
		await expect(sheet.getByRole('textbox', { name: 'Notes' })).toBeFocused();
		await page.keyboard.press('Enter');
		await page.keyboard.type('Charger');
		await sheet.getByRole('button', { name: 'Done', exact: true }).click();
		await expect
			.poll(() => read(page, 'trip.org'))
			.toBe(`${TASK}Bring the *red* bag.\n- [X] Socks\n- [ ] Charger\n${rest}`);
		await expect(row(page, 'Pack')).toContainText('1/2');
	});

	test('can be added to a task without any, which then says it has some', async ({ page }) => {
		await folder(page, { 'trip.org': TASK });
		await agenda(page);
		await row(page, 'Pack').getByRole('button', { name: 'Edit “Pack”' }).click();
		await page.getByRole('button', { name: 'Add a note…' }).click();
		await page.keyboard.type('Two bags');
		await page.keyboard.press('Escape');
		await expect.poll(() => read(page, 'trip.org')).toBe(`${TASK}Two bags\n`);
		await expect(row(page, 'Pack').getByRole('button', { name: /^Notes of/ })).toBeVisible();
	});
});

test('a row reads as org’s agenda line: when, category, TODO [#A] the heading, :tags:', async ({
	page,
}) => {
	await folder(page, {
		'work.org': `* TODO [#A] Send it :legal:urgent:\nDEADLINE: <${day(-3)}>\n* TODO Review\nSCHEDULED: <${day(-2)}>\n* WAITING Contract\nDEADLINE: <${day(2)}>\n* NEXT Stand-up\nSCHEDULED: <${day()} 09:30-09:45 +1d>\n#+TODO: TODO NEXT WAITING | DONE\n`,
	});
	await agenda(page);
	await expect(row(page, 'Send it').locator('.main')).toHaveText(/^\s*TODO\s*\[#A\]\s*Send it/, {
		useInnerText: true,
	});
	await expect(row(page, 'Send it')).toContainText('3 d. ago');
	await expect(row(page, 'Send it')).toContainText(':legal:urgent:');
	await expect(row(page, 'Send it')).toContainText('work');
	await expect(row(page, 'Review')).toContainText('Sched. 2x');
	await expect(row(page, 'Contract')).toContainText('In 2 d.');
	await expect(row(page, 'Stand-up')).toContainText('09:30–09:45');
	await expect(row(page, 'Stand-up')).toContainText('+1d');
	// In words for a screen reader.
	await expect(
		row(page, 'Send it').getByRole('button', { name: /Deadline 3 days ago/ }),
	).toBeVisible();
});

/** Swipe a row sideways, as a finger does. */
async function swipe(page: Page, title: string, dx: number) {
	const box = (await row(page, title).boundingBox())!;
	const y = box.y + box.height / 2;
	const from = dx > 0 ? box.x + 40 : box.x + box.width - 40;
	const cdp = await page.context().newCDPSession(page);
	const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
		cdp.send('Input.dispatchTouchEvent', {
			type,
			touchPoints: x === undefined ? [] : [{ x, y }],
		});
	await touch('touchStart', from);
	for (let i = 1; i <= 8; i += 1) await touch('touchMove', from + (dx * i) / 8);
	await touch('touchEnd');
}

test('a swipe right marks a task done, and another opens it again', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'touch');
	await folder(page, { 'work.org': `* TODO Review\nSCHEDULED: <${day()}>\n` });
	await agenda(page);
	await expect(page.getByRole('checkbox')).toHaveCount(0);
	await swipe(page, 'Review', 260);
	await expect.poll(() => read(page, 'work.org')).toContain('* DONE Review');
	// It's out of the way at once, with an Undo; among the done ones, a swipe reopens it.
	await expect(row(page, 'Review')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
	await page.getByRole('button', { name: 'Show 1 recently done' }).click();
	await swipe(page, 'Review', 260);
	await expect.poll(() => read(page, 'work.org')).toContain('* TODO Review');
});

test('a later repeat can’t be ticked off in place of the next one', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'touch');
	const text = `* TODO Stretch\nSCHEDULED: <${day()} +1d>\n`;
	await folder(page, { 'work.org': text });
	await agenda(page, 'Week');
	await page.getByRole('button', { name: 'Next week' }).click();
	await expect(row(page, 'Stretch')).toHaveCount(7);
	const box = (await row(page, 'Stretch').first().boundingBox())!;
	const cdp = await page.context().newCDPSession(page);
	const at = (x: number) => [{ x, y: box.y + box.height / 2 }];
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(box.x + 40) });
	for (const x of [80, 160, 240, 300])
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(box.x + x) });
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	await page.waitForTimeout(500);
	expect(await read(page, 'work.org')).toBe(text);
});

/** Enough tasks to scroll through. */
const many = () =>
	Array.from({ length: 40 }, (_, i) => `* TODO Task ${i + 1}\nSCHEDULED: <${day()}>\n`).join('');

test('adding a note to a task leaves the agenda where it was', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'the page itself scrolls on a phone');
	await folder(page, { 'work.org': many() });
	await agenda(page);
	await row(page, 'Task 25').scrollIntoViewIfNeeded();
	await page.evaluate(() => window.scrollBy({ top: 200, behavior: 'instant' }));
	const before = await page.evaluate(() => window.scrollY);
	expect(before).toBeGreaterThan(300);
	await page.getByRole('button', { name: 'Edit “Task 25”' }).click();
	await page.getByRole('button', { name: 'Add a note…' }).click();
	const notes = page.getByRole('textbox', { name: 'Notes' });
	await expect(notes).toBeFocused();
	// iOS scrolls the page behind to bring the field into view, whatever the page says.
	await page.evaluate(() => window.scrollBy({ top: 260, behavior: 'instant' }));
	await notes.fill('Ask about the date');
	await page.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
	await expect(row(page, 'Task 25')).toBeInViewport();
	await expect.poll(() => read(page, 'work.org')).toContain('Ask about the date');
	// And the page is the reader's to scroll again.
	await page.touchscreen.tap(200, 300);
	await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
	await page.waitForTimeout(300);
	expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('on a phone, the keyword opens the State sheet, and it can be left unchanged', async ({
	page,
	isMobile,
}) => {
	test.skip(!isMobile, 'touch');
	await folder(page, { 'work.org': many() });
	await agenda(page);
	const chip = row(page, 'Task 7').getByRole('button', { name: /^TODO\. Change task state/ });
	const sheet = page.getByRole('dialog', { name: 'State' });
	await chip.tap();
	await expect(sheet).toBeVisible();
	await sheet.getByRole('button', { name: 'Close' }).tap();
	await expect(sheet).toBeHidden();
	// A tap outside does too.
	await chip.tap();
	await expect(sheet).toBeVisible();
	await page.touchscreen.tap(200, 40);
	await expect(sheet).toBeHidden();
	expect(await read(page, 'work.org')).toBe(many());
	await chip.tap();
	await sheet.getByRole('button', { name: /^DONE/ }).tap();
	await expect(sheet).toBeHidden();
	await expect.poll(() => read(page, 'work.org')).toContain('* DONE Task 7');
});

test('with a mouse, the keyword’s menu closes on a click outside, on its button and on scrolling', async ({
	page,
	isMobile,
}) => {
	test.skip(isMobile, 'a mouse');
	await folder(page, { 'work.org': many() });
	await agenda(page);
	const chip = row(page, 'Task 7').getByRole('button', { name: /^TODO\. Change task state/ });
	const menu = page.getByRole('menu', { name: 'Task state' });
	await chip.click();
	await expect(menu).toBeVisible();
	await chip.click();
	await expect(menu).toBeHidden();
	await chip.click();
	await expect(menu).toBeVisible();
	await page.getByRole('heading', { level: 1 }).click();
	await expect(menu).toBeHidden();
	await chip.click();
	await expect(menu).toBeVisible();
	await page.mouse.wheel(0, 200);
	await expect(menu).toBeHidden();
	expect(await read(page, 'work.org')).toBe(many());
});

test('a task is added to a day from the week, and its text can still name another', async ({
	page,
}) => {
	await folder(page, { 'work.org': '#+title: Work\n' });
	await agenda(page, 'Week');
	await page.getByRole('button', { name: 'Next week' }).click();
	const add = page.getByRole('button', { name: /^Add a task on Wednesday/ });
	await add.click();
	const text = page.getByRole('dialog').getByRole('textbox', { name: 'Text' });
	await text.fill('Call Sam');
	await page.getByRole('button', { name: 'Capture', exact: true }).last().click();
	await expect.poll(() => read(page, 'inbox.org')).toMatch(/Call Sam\nSCHEDULED: <[\d-]+ Wed>/);
	await add.click();
	await text.fill('Call Alex tomorrow');
	await page.getByRole('button', { name: 'Capture', exact: true }).last().click();
	await expect
		.poll(() => read(page, 'inbox.org'))
		.toMatch(new RegExp(`Call Alex\\nSCHEDULED: <${day(1)} `));
});

test('a heading’s time is set beside its date, and taken off again', async ({ page }) => {
	await folder(page, { 'work.org': `* TODO Review\nSCHEDULED: <${day()} +1w>\n` });
	await agenda(page);
	await row(page, 'Review').getByRole('button', { name: 'Edit “Review”' }).click();
	const time = page.getByLabel('Scheduled time');
	await time.fill('14:30');
	await time.blur();
	await expect.poll(() => read(page, 'work.org')).toMatch(/SCHEDULED: <[\d-]+ \w+ 14:30 \+1w>/);
	await time.fill('');
	await time.blur();
	await expect.poll(() => read(page, 'work.org')).toMatch(/SCHEDULED: <[\d-]+ \w+ \+1w>/);
});

test.describe('on a phone', () => {
	test.skip(({ isMobile }) => !isMobile, 'for touch screens');

	const NOTE =
		':PROPERTIES:\n:ID: n1\n:END:\n#+title: Party\n\n* TODO Shop\nSee [[id:n2][the list]].\n\n| Item  | Qty |\n|-------+-----|\n| Bread |   4 |\n\nAfter the table.\n';
	const OTHER = ':PROPERTIES:\n:ID: n2\n:END:\n#+title: List\n';
	const edit = async (page: Page) => {
		await folder(page, { 'party.org': NOTE, 'list.org': OTHER });
		await page.goto('app#/node/n1');
		await page.getByRole('button', { name: 'Edit', exact: true }).click();
		await expect(page.locator('.cm-content')).toBeVisible();
	};
	const bar = (page: Page) => page.getByRole('toolbar', { name: 'Formatting' });

	test('the date in a row opens the quick choices, for a deadline too', async ({ page }) => {
		await folder(page, { 'work.org': `* TODO Send it\nDEADLINE: <${day()}>\n` });
		await agenda(page);
		await page.getByRole('button', { name: /change deadline date/ }).tap();
		const sheet = page.getByRole('dialog', { name: 'Deadline' });
		await sheet.getByRole('button', { name: /^Tomorrow/ }).tap();
		await expect.poll(() => read(page, 'work.org')).toContain(`DEADLINE: <${day(1)} `);
	});

	test('a table shows as one, and a tap edits it in its sheet', async ({ page }) => {
		await edit(page);
		const table = page.locator('.cm-org-shown-table');
		await expect(table.getByRole('cell', { name: 'Bread' })).toBeVisible();
		await table.tap();
		await expect(page.getByRole('dialog', { name: 'Edit table' })).toBeVisible();
		await page.getByRole('button', { name: 'Cancel' }).tap();
		await expect(table).toBeVisible();
		expect(await read(page, 'party.org')).toBe(NOTE);
	});

	test('drawers open closed, and typing beside one leaves it whole', async ({ page }) => {
		await edit(page);
		await expect(page.locator('.cm-line', { hasText: ':PROPERTIES:' })).toBeVisible();
		await expect(page.locator('.cm-content')).not.toContainText('n1');
		await page.locator('.cm-line', { hasText: 'After the table.' }).tap();
		await page.keyboard.press('End');
		await page.keyboard.type(' Yes.');
		await expect
			.poll(() => read(page, 'party.org'))
			.toBe(NOTE.replace('After the table.', 'After the table. Yes.'));
	});

	test('the bar opens the link at the cursor, schedules the heading, and finds text', async ({
		page,
	}) => {
		await edit(page);
		await page.locator('.cm-org-link').tap();
		await bar(page).getByRole('button', { name: 'Schedule this heading' }).tap();
		await page
			.getByRole('dialog', { name: 'Schedule' })
			.getByRole('button', { name: /^Tomorrow/ })
			.tap();
		await expect
			.poll(() => read(page, 'party.org'))
			.toContain(`* TODO Shop\nSCHEDULED: <${day(1)} `);

		await page.locator('.cm-org-link').tap();
		await bar(page).getByRole('button', { name: 'Find in this note' }).tap();
		await page.keyboard.type('table');
		await expect(page.locator('.cm-searchMatch')).toHaveCount(1);
		await page.locator('.cm-search').getByRole('button', { name: 'close' }).tap();

		await page.locator('.cm-org-link').tap();
		await bar(page).getByRole('button', { name: 'Open “the list”' }).tap();
		await expect(page.getByRole('heading', { level: 1, name: 'List' })).toBeVisible();
	});

	test('capture rises once, to above the keyboard, and stays put as chips come', async ({
		page,
	}) => {
		await folder(page, { 'work.org': '#+title: Work\n' });
		await agenda(page);
		// A keyboard: it takes 300px a moment after a field has focus, reported in one step.
		await page.evaluate(() => {
			const vv = window.visualViewport!;
			const full = window.innerHeight;
			let kb = 0;
			Object.defineProperty(vv, 'height', { get: () => full - kb, configurable: true });
			const set = (h: number) => {
				kb = h;
				vv.dispatchEvent(new Event('resize'));
			};
			document.addEventListener('focusin', (e) => {
				if ((e.target as Element).matches('textarea')) setTimeout(() => set(300), 150);
			});
			document.addEventListener('focusout', () => setTimeout(() => set(0), 50));
		});
		const open = async () => {
			const tops = page.evaluate(
				() =>
					new Promise<number[]>((done) => {
						const tops: number[] = [];
						const until = performance.now() + 1200;
						const step = () => {
							const d = document.querySelector('dialog[open]');
							if (d) tops.push(d.getBoundingClientRect().top);
							if (performance.now() < until) requestAnimationFrame(step);
							else done(tops);
						};
						step();
					}),
			);
			await page.getByRole('button', { name: 'Add task' }).tap();
			return tops;
		};
		const dialog = page.getByRole('dialog');
		const bottom = () =>
			dialog.evaluate((d) => Math.round(window.innerHeight - d.getBoundingClientRect().bottom));
		for (let i = 0; i < 2; i += 1) {
			const tops = await open();
			// Up all the way: never back down, and from the bottom edge.
			expect(tops.every((t, k) => k === 0 || t <= tops[k - 1]! + 0.5)).toBe(true);
			expect(tops[0]!).toBeGreaterThan(tops.at(-1)! + 150);
			expect(await bottom()).toBe(300);
			const top = tops.at(-1)!;
			await page.keyboard.type('Call Sam tomorrow 3pm');
			await expect(dialog.getByRole('list', { name: 'Understood' })).toBeVisible();
			expect(await dialog.evaluate((d) => d.getBoundingClientRect().top)).toBeCloseTo(top, 0);
			await page.keyboard.press('Escape');
			await expect(dialog).toHaveCount(0);
			await page.waitForTimeout(100);
		}
	});

	test('Menu opens its panel above it, on the same side, and closes it again', async ({ page }) => {
		await folder(page, { 'work.org': '#+title: Work\n' });
		const menu = page.getByRole('button', { name: 'Menu', exact: true });
		const panel = page.getByRole('complementary', { name: 'Sidebar' });
		await expect(panel).toBeHidden();
		await menu.tap();
		await expect(panel).toBeVisible();
		await expect
			.poll(async () => {
				// Both at the left edge, the panel right above the button.
				const [p, m] = [(await panel.boundingBox())!, (await menu.boundingBox())!];
				return p.x === 0 && p.x + p.width >= m.x + m.width && p.y + p.height <= m.y;
			})
			.toBe(true);
		// What the bar has isn't repeated; the rest fits.
		await expect(panel.getByRole('link', { name: 'Agenda' })).toBeHidden();
		await expect(panel.getByRole('link', { name: 'Inbox' })).toBeInViewport({ ratio: 1 });
		await expect(panel.getByRole('radio', { name: 'Dark' })).toBeInViewport({ ratio: 1 });
		await menu.tap();
		await expect(panel).toBeHidden();
		// The page you're on already: it just closes.
		await menu.tap();
		await page.getByRole('navigation', { name: 'Quick navigation' }).getByText('Home').tap();
		await expect(panel).toBeHidden();
	});
});

test('done tasks are out of the agenda’s way until asked for', async ({ page }) => {
	await folder(page, {
		'tasks.org': `* TODO Water the beds\nSCHEDULED: <${day()}>\n* DONE Sow peas\nCLOSED: [${day(-1)}]\n`,
	});
	await page.goto('app#/agenda');
	await expect(page.getByRole('link', { name: /Water the beds/ })).toBeVisible();
	const peas = page.getByRole('link', { name: /Sow peas/ });
	await expect(peas).toHaveCount(0);
	await page.getByRole('button', { name: 'Show 1 recently done' }).click();
	await expect(peas).toBeVisible();
	// Remembered, until hidden again.
	await page.reload();
	await expect(peas).toBeVisible();
	await page.getByRole('button', { name: 'Hide done' }).click();
	await expect(peas).toHaveCount(0);
});

test('daily notes on the home page say which month they’re from', async ({ page }) => {
	await folder(page, {
		'n.org': ':PROPERTIES:\n:ID: n\n:END:\n#+title: N\n',
		'2024-03-05.org': 'x',
	});
	await page.evaluate(async () => {
		const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
		const dir = await root.getDirectoryHandle('daily', { create: true });
		const out = await (
			await dir.getFileHandle('2024-03-05.org', { create: true })
		).createWritable();
		await out.write(':PROPERTIES:\n:ID: d\n:END:\n#+title: 2024-03-05\n\nRain.\n');
		await out.close();
		dispatchEvent(new Event('focus'));
	});
	await expect(page.getByRole('link', { name: /Mar 5 Tuesday · 2024/i })).toBeVisible();
});

test('a task can be deleted from the agenda, and brought back', async ({ page, isMobile }) => {
	const [pack, book] = [
		`* TODO Pack\nSCHEDULED: <${day()}>\n** Socks\n`,
		`* TODO Book\nSCHEDULED: <${day()}>\n`,
	];
	await folder(page, { 'trip.org': pack + book });
	await agenda(page);
	const undo = page.getByRole('button', { name: 'Undo' });
	// From its details, everywhere.
	await row(page, 'Pack').getByRole('button', { name: 'Edit “Pack”' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Delete task' }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect(row(page, 'Pack')).toHaveCount(0);
	await expect(page.getByText('Deleted: Pack (and a heading under it)')).toBeVisible();
	await expect.poll(() => read(page, 'trip.org')).toBe(book);
	await undo.click();
	await expect(row(page, 'Pack')).toBeVisible();
	await expect.poll(() => read(page, 'trip.org')).toBe(pack + book);
	if (isMobile) return;
	// With a mouse, from its row.
	await row(page, 'Book').hover();
	await row(page, 'Book').getByRole('button', { name: 'Delete “Book”' }).click();
	await expect(row(page, 'Book')).toHaveCount(0);
	await expect.poll(() => read(page, 'trip.org')).toBe(pack);
});

test('an undated task gets a date or a deadline in two clicks', async ({ page, isMobile }) => {
	test.skip(isMobile, 'the row’s buttons are for a mouse; phones swipe');
	await folder(page, { 'trip.org': '* TODO Pack\n* TODO Book\n' });
	await agenda(page);
	const dialog = page.getByRole('dialog');
	await row(page, 'Pack')
		.getByRole('button', { name: /^Schedule “Pack”/ })
		.click();
	await dialog.getByRole('button', { name: /^Tomorrow/ }).click();
	await expect
		.poll(async () => (await read(page, 'trip.org')).replace(/ \w{3}>/, '>'))
		.toBe(`* TODO Pack\nSCHEDULED: <${day(1)}>\n* TODO Book\n`);
	await row(page, 'Pack')
		.getByRole('button', { name: /^Schedule “Pack”/ })
		.click();
	await dialog.getByRole('radio', { name: 'Deadline' }).click();
	await dialog.getByRole('button', { name: /^Today/ }).click();
	await expect
		.poll(() => read(page, 'trip.org'))
		.toMatch(
			new RegExp(
				`DEADLINE: <${day()} \\w{3}> SCHEDULED: <${day(1)} |SCHEDULED: <${day(1)} \\w{3}> DEADLINE: <${day()} `,
			),
		);

	// In a task's details, the usual days are a click too.
	await row(page, 'Book').click({ button: 'right', position: { x: 4, y: 4 } });
	await dialog.getByRole('button', { name: 'Deadline: tomorrow' }).click();
	await expect.poll(() => read(page, 'trip.org')).toMatch(/Book\nDEADLINE: <\S+ \w+>\n$/);
	await expect(dialog.getByRole('button', { name: 'Deadline: tomorrow' })).toHaveCount(0);
});

test('the inbox can be one heading of a file: only that is to decide, and captures go there', async ({
	page,
}) => {
	const todo = `* Work\n** TODO Report\n* Inbox\n** TODO Call Sam\n** Idea\n* Home\n** TODO Paint\n`;
	await folder(page, { 'todo.org': todo });
	await page.goto('app#/settings/tasks');
	const file = page.getByLabel('Inbox file');
	await file.fill('todo.org');
	await file.press('Enter');
	await expect(page.getByText('4 undecided in todo.org')).toBeVisible();
	const heading = page.getByLabel('Under heading');
	await heading.fill('inbox');
	await heading.press('Enter');
	await expect(heading).toHaveValue('Inbox');
	await expect(page.getByText('2 undecided under “Inbox” in todo.org')).toBeVisible();
	await expect(page.getByText('Captured here: Task')).toBeVisible();

	await page.goto('app#/review');
	await expect(page.getByText('2 things in the inbox.')).toBeVisible();

	await page.goto('app#/');
	await page.keyboard.press('ControlOrMeta+Alt+c');
	const sheet = page.getByRole('dialog');
	await sheet.getByRole('radio', { name: /Task/ }).click();
	await expect(sheet.getByText('To todo.org → Inbox')).toBeVisible();
	await sheet.getByRole('textbox').first().fill('Buy paint');
	await page.keyboard.press('ControlOrMeta+Enter');
	await expect
		.poll(() => read(page, 'todo.org'))
		.toBe(todo.replace('** Idea\n', '** Idea\n** TODO Buy paint\n'));
	await page.goto('app#/triage');
	await expect(page.locator('main')).toContainText('Call Sam');
	await expect(page.locator('main')).not.toContainText('Report');
});
