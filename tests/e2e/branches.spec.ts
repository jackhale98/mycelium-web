/// Links, backlinks and the graph always say what the files say: after a pull,
/// on another branch, in a second tab, and after a change is thrown away. Each
/// check compares the app with an index built from scratch from git's own files.

import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { buildGraph } from '$lib/vault/graph';
import { Vault } from '$lib/vault/vault';
import AxeBuilder from '@axe-core/playwright';
import { more } from '../support/more';
import { startGitServer, type GitServer } from '../support/git-server';

const note = (id: string, title: string, body = '') =>
	`:PROPERTIES:\n:ID: ${id}\n:END:\n#+title: ${title}\n\n${body}\n`;

const MAIN = {
	'notes/a.org': note('a', 'Alpha', 'To [[id:b][Beta]] and [[id:c][Gamma]].\n\n* Log\nFirst day.'),
	'notes/b.org': note(
		'b',
		'Beta',
		'Nothing.\n\n* Section\n:PROPERTIES:\n:ID: b1\n:END:\nBack to [[id:a][Alpha]].',
	),
	'notes/c.org': note('c', 'Gamma', '[[file:pic.svg]]'),
	'notes/d.org': note('d', 'Delta', 'See [[id:c][Gamma]].'),
	'README.md': 'Notes\n',
};
/** What the other branch changes: a note rewritten, one gone, one new, one moved. */
const TRIP = {
	'notes/a.org': note('a', 'Alpha on the road', 'Only [[id:e][Epsilon]].\n\n* Log\nFirst day.'),
	'notes/d.org': null,
	'notes/e.org': note('e', 'Epsilon', 'A [[id:b1][section]].'),
	'notes/sub/c.org': MAIN['notes/c.org'],
	'notes/c.org': null,
};

let server: GitServer;
test.beforeEach(async () => {
	server = await startGitServer('vault', MAIN);
	server.git('.', 'clone', '-q', join(server.root, 'vault.git'), 'work');
});
test.afterEach(() => server?.close());

const git = (...args: string[]) => server.git('work', ...args);

/** Commit and push `files` from another computer. */
function push(branch: string, files: Record<string, string | null>) {
	if (branch !== git('branch', '--show-current'))
		git('checkout', '-q', ...(git('branch', '--list', branch) ? [branch] : ['-b', branch]));
	for (const [path, text] of Object.entries(files)) {
		const file = join(server.root, 'work', path);
		if (text === null) fs.rmSync(file);
		else {
			fs.mkdirSync(dirname(file), { recursive: true });
			fs.writeFileSync(file, text);
		}
	}
	git('add', '-A');
	git('commit', '-q', '-m', 'Elsewhere');
	git('push', '-q', 'origin', branch);
}

/** The graph a branch's notes make, from nothing. */
function expected(branch: string, folder = 'notes/') {
	const sources: Record<string, string> = {};
	for (const path of git('ls-tree', '-r', '--name-only', `origin/${branch}`).split('\n'))
		if (path.endsWith('.org') && path.startsWith(folder))
			sources[path] = `${git('show', `origin/${branch}:${path}`)}\n`;
	const { nodes, links } = buildGraph(Vault.fromSources(sources), { collapseHeadings: false });
	return {
		nodes: nodes.map((n) => n.id).sort(),
		links: links.map((l) => [l.source, l.target].sort().join('–')).sort(),
	};
}

/** The graph on screen. */
async function graph(page: Page) {
	await page.goto('app#/graph');
	await expect(page.locator('canvas').first()).toBeVisible();
	return page.evaluate(() => {
		const { pos, links } = (
			window as unknown as { __graph: () => { pos: object; links: [string, string][] } }
		).__graph();
		return {
			nodes: Object.keys(pos).sort(),
			links: links.map((l) => [...l].sort().join('–')).sort(),
		};
	});
}

async function clone(page: Page) {
	await page.addInitScript(() => {
		localStorage.setItem('mycelium:debug-graph', '1');
		localStorage.setItem('mycelium:graph', JSON.stringify({ headings: true }));
	});
	await page.goto('app#/vaults');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	await page.getByRole('radio', { name: 'Other' }).click();
	await page.getByRole('textbox', { name: 'Repository' }).fill(`${server.url}/vault.git`);
	await page.getByLabel('Username').fill('tester');
	await page.getByLabel(/Access token/).fill('secret');
	await page.getByText('Advanced').click();
	await page.getByLabel('Sync proxy').fill('');
	await page.getByLabel('Commit name').fill('Playwright');
	await page.getByLabel('Commit email').fill('pw@example.com');
	await page.getByRole('button', { name: 'Clone and open' }).click();
	await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible({
		timeout: 60_000,
	});
}

const branch = (page: Page) => page.getByRole('combobox', { name: 'Branch' });
async function switchTo(page: Page, name: string) {
	await page.goto('app#/changes');
	await branch(page).selectOption(name);
	await expect(page.getByText(`On ${name}`)).toBeVisible();
}
async function pull(page: Page) {
	await page.goto('app#/changes');
	await page.getByRole('button', { name: 'Pull', exact: true }).click();
	await expect(page.getByText(/Pulled \d+ file/)).toBeVisible();
}

test('links and the graph follow the branch, there and back, and what is pulled', async ({
	page,
}) => {
	test.setTimeout(60_000);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await clone(page);
	expect(await graph(page)).toEqual(expected('main'));

	// A branch made elsewhere is offered once fetched.
	push('trip', TRIP);
	await page.goto('app#/changes');
	await page.getByRole('button', { name: 'Fetch' }).click();
	await expect(branch(page).locator('option')).toHaveText(['main', 'origin/trip']);

	await switchTo(page, 'trip');
	expect(await graph(page)).toEqual(expected('trip'));
	const back = page.getByRole('region', { name: /^Backlinks/ });
	await page.goto('app#/node/b1');
	await expect(back.getByRole('link', { name: 'Epsilon' }).first()).toBeVisible();
	await page.goto('app#/node/b');
	await expect(back.getByRole('link', { name: /Alpha/ })).toHaveCount(0);

	await switchTo(page, 'main');
	expect(await graph(page)).toEqual(expected('main'));
	await page.goto('app#/node/b');
	await expect(back.getByRole('link', { name: 'Alpha', exact: true }).first()).toBeVisible();

	push('main', { ...TRIP, 'notes/f.org': note('f', 'Zeta', '[[id:a][Alpha]]') });
	await pull(page);
	expect(await graph(page)).toEqual(expected('main'));
	// Read afresh, it's the same.
	await page.reload();
	expect(await graph(page)).toEqual(expected('main'));
	expect(errors).toEqual([]);
});

test('a second tab follows the branch', async ({ page, context }) => {
	test.setTimeout(60_000);
	push('trip', TRIP);
	await clone(page);
	const two = await context.newPage();
	await two.addInitScript(() => {
		localStorage.setItem('mycelium:debug-graph', '1');
		localStorage.setItem('mycelium:graph', JSON.stringify({ headings: true }));
	});
	await two.goto('app#/graph');
	await expect(two.locator('canvas').first()).toBeVisible({ timeout: 15_000 });
	await expect(page.getByRole('button', { name: 'Edit here' })).toBeVisible();
	await switchTo(two, 'trip');
	await expect.poll(() => graph(page)).toEqual(expected('trip'));
	await expect(page.locator('.sidebar a[href="#/changes"]', { hasText: 'trip' })).toHaveCount(1);
});

test('typing while the branch changes ends up on the new branch’s text', async ({ page }) => {
	test.setTimeout(60_000);
	push('trip', TRIP);
	await clone(page);
	// The branch takes a while to arrive.
	let arrive = () => {};
	const arrived = new Promise<void>((r) => (arrive = r));
	await page.route('**/git-upload-pack', async (route) => {
		await arrived;
		await route.continue();
	});
	await page.goto('app#/changes');
	await branch(page).selectOption('trip');
	await page.goto('app#/node/a');
	await page.getByRole('button', { name: 'Edit', exact: true }).click();
	await page.locator('.cm-content').click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type('Typed meanwhile.');
	arrive();
	await expect(page.getByText('On trip')).toBeVisible();
	await page.goto('app#/changes');
	const diff = page.getByRole('region', { name: 'Diff of notes/a.org' });
	await expect(diff).toContainText('Typed meanwhile.');
	// Nothing of the old branch came along.
	await page.goto('app#/node/a');
	await page.getByRole('button', { name: 'Read', exact: true }).click();
	const main = page.locator('main');
	await expect(main).toContainText('Alpha on the road');
	await expect(main).toContainText('Typed meanwhile.');
	await expect(main).toContainText('Only Epsilon');
	await expect(main).not.toContainText('To Beta and');
	expect(await graph(page)).toEqual(expected('trip'));
});

test('a branch that keeps its notes elsewhere, and back', async ({ page }) => {
	test.setTimeout(60_000);
	git('checkout', '-q', '-b', 'moved');
	git('mv', 'notes', 'org');
	push('moved', { 'org/journal/2026-01-02.org': note('j', '2026-01-02', '[[id:a][Alpha]]') });
	await clone(page);
	await switchTo(page, 'moved');
	expect(await graph(page)).toEqual(expected('moved', 'org/'));
	await page.goto('app#/dailies');
	await expect(page.locator('main')).toContainText('1 daily note in journal/');
	await switchTo(page, 'main');
	expect(await graph(page)).toEqual(expected('main'));
	await page.goto('app#/settings/vault');
	await expect(page.getByLabel('org-roam directory')).toHaveValue('notes');
	await expect(page.getByLabel('Dailies directory')).toHaveValue('daily');
});

test('a picture that comes with a pull shows up', async ({ page, isMobile }) => {
	test.setTimeout(60_000);
	const svg = (width: number) =>
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="10"/>`;
	await clone(page);
	await page.goto('app#/node/c');
	await expect(page.getByText('pic.svg (not found)')).toBeVisible();
	const width = () =>
		page
			.locator('img.org-img')
			.evaluate((img: HTMLImageElement) => img.naturalWidth)
			.catch(() => 0);
	if (isMobile) await page.getByRole('button', { name: 'Menu', exact: true }).click();
	for (const w of [20, 40]) {
		push('main', { 'notes/pic.svg': svg(w) });
		// (From the sidebar, staying on the note.)
		await page.getByRole('button', { name: 'Sync with origin' }).click();
		await expect(page.getByText('Pulled 1 file')).toBeVisible();
		await expect.poll(width).toBe(w);
	}
});

test('discarding a change to an archive doesn’t make it a note', async ({ page }) => {
	test.setTimeout(60_000);
	push('main', {
		'notes/t.org': note('t', 'Tasks', '* DONE Old task'),
		// What's in an archive may still have links and an ID.
		'notes/t.org_archive': `* DONE Older task\n:PROPERTIES:\n:ID: z\n:END:\n[[id:a][Alpha]]\n`,
	});
	await clone(page);
	await page.goto('app#/node/t');
	const task = page.locator('.org-section', { hasText: 'Old task' }).first();
	await task.getByRole('button', { name: /Edit heading/ }).press('Enter');
	await more(page);
	await page.getByRole('button', { name: 'Archive', exact: true }).click();
	await page.goto('app#/changes');
	page.on('dialog', (d) => void d.accept());
	await page
		.getByRole('button', { name: 'Discard changes to notes/t.org_archive', exact: true })
		.click();
	await expect(page.getByRole('button', { name: /Discard changes to/ })).toHaveCount(1);
	expect(await graph(page)).toEqual(expected('main'));
});

test('resyncing the database puts it right', async ({ page }) => {
	test.setTimeout(60_000);
	push('main', { 'notes/e-copy.org': note('d', 'Delta copy', '[[id:gone][Gone]]') });
	await clone(page);
	// Spoil what's stored: links lost, and a pull that was cut short left an old file behind.
	await page.goto('app#/settings/vault');
	await page.evaluate(async () => {
		const open = indexedDB.open('mycelium');
		await new Promise((r) => (open.onsuccess = r));
		const tx = open.result.transaction('files', 'readwrite');
		const all = tx.objectStore('files').getAll();
		await new Promise((r) => (all.onsuccess = r));
		for (const f of all.result as { path: string; index: { links: unknown[] } }[])
			if (f.path.startsWith('notes/'))
				tx.objectStore('files').put({ ...f, index: { ...f.index, links: [] } });
		await new Promise((r) => (tx.oncomplete = r));
	});
	await page.reload();
	expect((await graph(page)).links).toEqual([]);

	await page.goto('app#/settings/vault');
	await page.getByRole('button', { name: 'Resync database' }).click();
	const panel = page.getByRole('region', { name: 'Notes database' });
	await expect(panel).toContainText('Read 5 notes and 5 links between them.');
	await panel.getByText('1 ID is used more than once').click();
	await expect(panel.getByRole('link', { name: 'Delta copy' })).toBeVisible();
	// Its own page says so too, and can put it right.
	await panel.getByRole('link', { name: 'Delta copy' }).click();
	await expect(page.locator('main')).toContainText('This note has the same ID as Delta');
	await page.getByRole('button', { name: 'Give it a new ID' }).click();
	await expect(page).toHaveURL(/#\/node\/[0-9a-f-]{36}$/);
	await expect(page.locator('#node-title')).toHaveText('Delta copy');
	await page.goto('app#/changes');
	page.on('dialog', (d) => void d.accept());
	await page.getByRole('button', { name: 'Discard changes to notes/e-copy.org' }).click();
	await expect(page.getByText('Nothing to commit')).toBeVisible();
	await page.goto('app#/settings/vault');
	await page.getByRole('button', { name: 'Resync database' }).click();
	await panel.getByText('1 link leads to notes that aren’t here').click();
	await expect(panel.getByText(/→ Gone/)).toBeVisible();
	expect(await graph(page)).toEqual(expected('main'));
});

/** Type at the end of a note. */
async function append(page: Page, id: string, text: string) {
	await page.goto(`app#/node/${id}`);
	await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
	const editor = page.locator('.cm-content');
	await editor.click();
	await page.keyboard.press('Control+End');
	await page.keyboard.type(text);
	await expect(editor).toContainText(text.trim());
	await page.getByRole('button', { name: 'Read', exact: true }).first().click();
	await expect(page.locator('main')).toContainText(text.trim());
}

test('conflicts are settled one by one, can wait, and a sync then goes on to push', async ({
	page,
}) => {
	test.setTimeout(60_000);
	await clone(page);
	const theirs = (path: keyof typeof MAIN) => `${MAIN[path].trimEnd()}\nFrom the laptop.\n`;
	push('main', {
		'notes/a.org': theirs('notes/a.org'),
		'notes/b.org': theirs('notes/b.org'),
		'notes/c.org': theirs('notes/c.org'),
		'notes/d.org': null,
	});
	for (const id of ['a', 'b', 'c', 'd']) await append(page, id, `Phone ${id}.`);

	await page.goto('app#/changes');
	await expect(page.getByText('All 4 files')).toBeVisible();
	await page.getByLabel('Commit message').fill('From the phone');
	await page.getByRole('button', { name: 'Commit and sync' }).click();
	const dialog = page.getByRole('dialog', { name: 'Choose what to keep' });
	await expect(dialog).toContainText('0 of 4 decided', { timeout: 15_000 });
	const merge = dialog.getByRole('button', { name: 'Merge' });
	await expect(merge).toBeDisabled();
	const file = (name: string) => dialog.getByRole('region', { name, exact: true });
	await file('Alpha').getByRole('radio', { name: 'Keep both' }).click();
	await expect(file('Alpha')).toContainText('Under “Log”');

	// It can wait: nothing is merged, and what was chosen is still chosen.
	await dialog.getByRole('button', { name: 'Decide later' }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText('4 files were changed here and on origin')).toBeVisible();
	await page.getByRole('button', { name: 'Resolve…' }).click();
	await expect(dialog).toContainText('1 of 4 decided');
	const { violations } = await new AxeBuilder({ page }).include('dialog[open]').analyze();
	expect(violations).toEqual([]);

	await file('Beta').getByRole('radio', { name: 'Use theirs' }).click();
	await file('Gamma').getByRole('radio', { name: 'Edit' }).click();
	const text = file('Gamma').getByRole('textbox', { name: 'Text to keep' });
	await expect(text).toHaveValue(/Phone c\.[^]*From the laptop\./);
	await text.fill('[[file:pic.svg]]\nBy hand.');
	await expect(file('Delta')).toContainText('Deleted on origin, and changed here');
	await file('Delta').getByRole('radio', { name: 'Keep the file' }).click();
	await expect(dialog).toContainText('4 of 4 decided');
	await merge.click();
	await expect(page.getByText(/Merged \d files? · Pushed 2 commits/)).toBeVisible({
		timeout: 15_000,
	});
	await expect(page.getByRole('button', { name: 'Resolve…' })).toHaveCount(0);

	git('fetch', '-q');
	const now = (path: string) => git('show', `origin/main:notes/${path}`);
	expect(now('a.org')).toMatch(/First day\.\s*Phone a\.\n[^]*From the laptop\.$/);
	expect(now('b.org')).toContain('From the laptop.');
	expect(now('b.org')).not.toContain('Phone b.');
	expect(now('c.org')).toMatch(/\[\[file:pic\.svg\]\]\nBy hand\.$/);
	expect(now('d.org')).toContain('Phone d.');
	expect(await graph(page)).toEqual(expected('main'));
});

test('an edit not committed holds up a pull of the same note, and says what to do', async ({
	page,
}) => {
	test.setTimeout(60_000);
	await clone(page);
	push('main', { 'notes/d.org': `${MAIN['notes/d.org'].trimEnd()}\nLaptop.\n` });
	await append(page, 'd', 'Phone.');
	const menu = page.getByRole('button', { name: /Menu$/ }).last();
	if (await menu.isVisible()) await menu.click();
	await page.getByRole('button', { name: 'Sync with origin' }).click();
	const said = page.getByRole('alert').filter({ hasText: 'Delta also changed on origin' });
	await expect(said).toBeVisible();
	await said.getByRole('link', { name: 'Review changes' }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Changes' })).toBeVisible();
	await expect(page.getByLabel('Commit message')).toBeVisible();
});

test('a favorite another branch doesn’t have comes back with the branch that does', async ({
	page,
}) => {
	test.setTimeout(60_000);
	push('trip', TRIP);
	await clone(page);
	const star = page.getByRole('button', { name: 'Favorite', exact: true }).first();
	for (const id of ['c', 'd']) {
		await page.goto(`app#/node/${id}`);
		await expect(star).toHaveAttribute('aria-pressed', 'false');
		await star.click();
		await expect(star).toHaveAttribute('aria-pressed', 'true');
	}
	const home = page.getByRole('navigation', { name: 'Favorites' }).getByRole('link');
	// Gamma moved to another folder there, and Delta is gone.
	await switchTo(page, 'trip');
	await page.goto('app#/');
	await expect(home).toHaveText(['Gamma']);
	await home.click();
	await expect(page.getByRole('heading', { level: 1, name: 'Gamma' })).toBeVisible();
	await switchTo(page, 'main');
	await page.goto('app#/');
	await expect(home).toHaveText(['Gamma', 'Delta']);
});
