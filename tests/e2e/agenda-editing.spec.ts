/// Tasks edited from the agenda, and notes edited on a phone: what's shown,
/// and exactly what's written to the file.

import { expect, test, type Page } from '@playwright/test';

test.skip(({ browserName }) => browserName !== 'chromium', 'File System Access is Chromium-only');

type Files = Record<string, string>;

/** Open the app on a folder holding `files`. */
async function folder(page: Page, files: Files) {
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
const read = (page: Page, name: string) =>
	page.evaluate(async (name) => {
		try {
			const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
			return await (await (await root.getFileHandle(name)).getFile()).text();
		} catch {
			return '';
		}
	}, name);

/** A day from today, as org writes it. */
const day = (from = 0) => {
	const d = new Date();
	d.setDate(d.getDate() + from);
	return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
		.map((n) => String(n).padStart(2, '0'))
		.join('-');
};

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
		await expect(row(page, 'Pack').getByLabel('Has notes')).toBeVisible();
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

test('one tap marks a task done, and another opens it again', async ({ page }) => {
	await folder(page, { 'work.org': `* TODO Review\nSCHEDULED: <${day()}>\n` });
	await agenda(page);
	await page.getByRole('checkbox', { name: 'Complete “Review”' }).click();
	await expect.poll(() => read(page, 'work.org')).toContain('* DONE Review');
	const done = page.getByRole('checkbox', { name: 'Complete “Review”' });
	await expect(done).toBeChecked();
	await done.click();
	await expect.poll(() => read(page, 'work.org')).toContain('* TODO Review');
});

test('a later repeat can’t be ticked off in place of the next one', async ({ page }) => {
	await folder(page, { 'work.org': `* TODO Stretch\nSCHEDULED: <${day()} +1d>\n` });
	await agenda(page, 'Week');
	await page.getByRole('button', { name: 'Next week' }).click();
	await expect(row(page, 'Stretch')).toHaveCount(7);
	await expect(page.getByRole('checkbox', { name: 'Complete “Stretch”' })).toHaveCount(0);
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
