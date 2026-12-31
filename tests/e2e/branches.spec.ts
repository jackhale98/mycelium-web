/// Links, backlinks and the graph always say what the files say: after a pull,
/// on another branch, in a second tab, and after a change is thrown away. Each
/// check compares the app with an index built from scratch from git's own files.

import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { buildGraph } from '$lib/vault/graph';
import { Vault } from '$lib/vault/vault';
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
	await expect(page.getByTitle('Review changes and commit')).toHaveText('trip');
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
		await page.getByRole('button', { name: 'Pull from origin' }).click();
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
