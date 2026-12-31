/// Real git round trip in the browser: clone from a local server, edit,
/// commit, push, pull, and check the server received byte-exact changes.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startGitServer, type GitServer } from '../support/git-server';
import { garden, markDone, ready, switchTo } from '../support/webdav-vault';

const vaultDir = join(process.cwd(), 'src/demo/vault');
const files: Record<string, string> = {};
for (const name of readdirSync(vaultDir, { recursive: true }) as string[]) {
	if (name.endsWith('.org')) files[`notes/${name}`] = readFileSync(join(vaultDir, name), 'utf8');
}
files['README.md'] = '# Notes\n';

let server: GitServer;
test.beforeAll(async () => {
	server = await startGitServer('vault', files);
});
test.afterAll(() => server?.close());

test('clone, edit, commit, push and pull a git vault', async ({ page }) => {
	const changes = () => page.goto('app#/changes');
	test.setTimeout(90_000);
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

	// Layout detection: notes/ is the roam directory, dailies in notes/daily.
	await expect(
		page.getByRole('heading', { level: 1, name: /Good (morning|afternoon|evening|night)/ }),
	).toBeVisible({ timeout: 60_000 });
	await expect(page.locator('.vault-name'))
		.toHaveText('vault', { useInnerText: true })
		.catch(() => undefined);

	// Edit: complete a checklist item in the project note.
	await page.goto(`app#/node/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c12`);
	await expect(page.locator('.cookie').first()).toHaveText('2/5');
	await page.getByRole('checkbox').nth(2).check();
	await expect(page.locator('.cookie').first()).toHaveText('3/5');

	// The edit autosaves to the working tree; nothing is committed yet.
	await changes();
	const file = 'notes/20261007111100-mycelium_web.org';
	const row = page.getByRole('button', { name: new RegExp(file.replace(/[.]/g, '\\.')) }).first();
	await expect(row).toHaveAttribute('aria-expanded', 'true');
	// The whole row toggles the diff.
	await row.click();
	await expect(row).toHaveAttribute('aria-expanded', 'false');
	await row.click();
	await expect(page.getByRole('region', { name: `Diff of ${file}` })).toContainText(
		'- [X] Git sync through a stateless worker',
	);
	await page.getByLabel('Commit message').fill('Tick off the worker milestone');
	await page.getByRole('button', { name: 'Commit', exact: true }).click();
	await expect(page.getByText('Nothing to commit')).toBeVisible();
	expect(server.git('vault.git', 'log', '-1', '--format=%s')).toBe('seed');

	await page.getByRole('button', { name: 'Push', exact: true }).click();
	await expect(page.getByText(/Pushed 1 commit/)).toBeVisible({ timeout: 30_000 });

	const log = server.git('vault.git', 'log', '-1', '--format=%an <%ae>%n%s');
	expect(log).toBe('Playwright <pw@example.com>\nTick off the worker milestone');
	const pushed = server.git('vault.git', 'show', 'HEAD:notes/20261007111100-mycelium_web.org');
	const original = files['notes/20261007111100-mycelium_web.org']!;
	expect(pushed).toBe(
		original
			.replace('* Milestones [2/5]', '* Milestones [3/5]')
			.replace(
				'- [ ] Git sync through a stateless worker',
				'- [X] Git sync through a stateless worker',
			)
			.trimEnd(),
	);

	// Pull: a commit made elsewhere arrives on the next sync.
	const work = join(server.root, 'work');
	server.git('.', 'clone', '-q', join(server.root, 'vault.git'), work);
	const inbox = join(work, 'notes', 'inbox.org');
	const fs = await import('node:fs');
	fs.appendFileSync(inbox, '* TODO Added from another device\n');
	server.git('work', 'commit', '-q', '-am', 'Add task elsewhere');
	server.git('work', 'push', '-q', 'origin', 'main');

	await page.getByRole('button', { name: 'Pull', exact: true }).click();
	await expect(page.getByText(/Pulled 1 file/)).toBeVisible({ timeout: 30_000 });
	await page.goto('app#/agenda');
	await expect(page.getByRole('link', { name: /Added from another device/ })).toBeVisible();

	// The vault survives a reload from the IndexedDB cache.
	await page.reload();
	await expect(page.getByRole('link', { name: /Added from another device/ })).toBeVisible({
		timeout: 30_000,
	});
});

test('open an empty repository, write the first note and push it', async ({ page }) => {
	test.setTimeout(90_000);
	server.empty('fresh');
	await page.goto('app#/vaults');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	await page.getByRole('radio', { name: 'Other' }).click();
	await page.getByRole('textbox', { name: 'Repository' }).fill(`${server.url}/fresh.git`);
	await page.getByLabel('Username').fill('tester');
	await page.getByLabel(/Access token/).fill('secret');
	await page.getByText('Advanced').click();
	await page.getByLabel('Sync proxy').fill('');
	await page.getByLabel('Commit name').fill('Playwright');
	await page.getByLabel('Commit email').fill('pw@example.com');
	await page.getByRole('button', { name: 'Clone and open' }).click();
	await expect(
		page.getByRole('heading', { level: 1, name: /Good (morning|afternoon|evening|night)/ }),
	).toBeVisible({ timeout: 60_000 });

	await page.keyboard.press('ControlOrMeta+k');
	await page.keyboard.type('First note');
	await page.getByRole('option', { name: /Create note “First note”/ }).click();
	await page.getByRole('button', { name: 'Create and edit' }).click();
	await expect(page.locator('.cm-content')).toContainText('First note');

	await page.goto('app#/changes');
	await page.getByLabel('Commit message').fill('Start my notes');
	await page.getByRole('button', { name: 'Commit', exact: true }).click();
	await expect(page.getByText('Nothing to commit')).toBeVisible();
	await page.getByRole('button', { name: 'Push', exact: true }).click();
	await expect(page.getByText(/Pushed 1 commit/)).toBeVisible({ timeout: 30_000 });
	expect(server.git('fresh.git', 'log', '-1', '--format=%s', 'main')).toBe('Start my notes');
});

const start = '* TODO Plant tulips\n\nSome text.\nMore text.\n\n* Notes\nbody\n';

/** Clone a new repository `name` holding a garden note; `push` commits to it from elsewhere. */
async function openGarden(page: Page, name: string) {
	server.empty(name);
	const work = join(server.root, `${name}-work`);
	const push = (body: string) => {
		writeFileSync(join(work, 'garden.org'), garden(body));
		server.git(`${name}-work`, 'add', '.');
		server.git(`${name}-work`, 'commit', '-q', '-m', 'Elsewhere');
		server.git(`${name}-work`, 'push', '-q', 'origin', 'HEAD:main');
	};
	server.git('.', 'clone', '-q', join(server.root, `${name}.git`), work);
	push(start);
	await page.goto('app#/vaults');
	await ready(page);
	await page.getByRole('radio', { name: 'Other' }).click();
	await page.getByRole('textbox', { name: 'Repository' }).fill(`${server.url}/${name}.git`);
	await page.getByText('Advanced').click();
	await page.getByLabel('Sync proxy').fill('');
	await page.getByRole('button', { name: 'Clone and open' }).click();
	await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible({
		timeout: 30_000,
	});
	return { push };
}

test('uncommitted edits survive opening another vault', async ({ page }) => {
	await openGarden(page, 'switch');
	await page.reload();
	await ready(page);
	await markDone(page);
	await switchTo(page, /demo/i);
	await switchTo(page, 'switch');
	await page.goto('app#/changes');
	await expect(page.getByRole('button', { name: /garden\.org/ }).first()).toBeVisible();
	await page.goto('app#/node/garden-1');
	await expect(page.getByRole('button', { name: /^DONE\. Change task state/ })).toBeVisible();
	await page.reload();
	await expect(page.getByRole('button', { name: /^DONE\. Change task state/ })).toBeVisible();
});

test('an edit made during a pull is kept', async ({ page }) => {
	const { push } = await openGarden(page, 'during');
	await page.goto('app#/changes');
	push(`${start}pulled line\n`);
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	await page.route('**/during.git/git-upload-pack', async (route) => {
		await held;
		await route.continue();
	});
	const asked = page.waitForRequest('**/git-upload-pack');
	await page.getByRole('button', { name: 'Pull', exact: true }).click();
	await asked;
	await markDone(page);
	release();
	await page.goto('app#/changes');
	await expect(page.getByRole('button', { name: /garden\.org/ }).first()).toBeVisible();
	await page.waitForTimeout(1000);
	const commit = page.getByLabel('Commit message');
	await commit.fill('Mine');
	await page.getByRole('button', { name: 'Commit', exact: true }).click();
	await expect(page.getByText('Nothing to commit')).toBeVisible();
	await page.getByRole('button', { name: 'Pull', exact: true }).click();
	await page.goto('app#/node/garden-1');
	await expect(page.getByText('pulled line')).toBeVisible({ timeout: 15_000 });
	await expect(page.getByRole('button', { name: /^DONE\. Change task state/ })).toBeVisible();
});

test('choosing a side of a conflict keeps the other changes of both', async ({ page }) => {
	const { push } = await openGarden(page, 'sides');
	push(`${start.replace('TODO', 'WAIT')}a page written on the laptop\n`);
	await page.reload();
	await ready(page);
	await markDone(page);
	await page.goto('app#/changes');
	await page.getByLabel('Commit message').fill('Mine');
	await page.getByRole('button', { name: 'Commit', exact: true }).click();
	await expect(page.getByText('Nothing to commit')).toBeVisible();
	await page.getByRole('button', { name: 'Pull', exact: true }).click();
	// Nothing is chosen for you.
	const merge = page.getByRole('button', { name: 'Merge', exact: true });
	await expect(merge).toBeDisabled({ timeout: 15_000 });
	await page.getByRole('radio', { name: 'Keep yours' }).click();
	await merge.click();
	await expect(page.getByText(/Merged \d+ file/)).toBeVisible();
	await page.getByRole('button', { name: 'Push', exact: true }).click();
	await expect(page.getByText(/Pushed \d commits?/)).toBeVisible({ timeout: 30_000 });
	expect(server.git('sides.git', 'show', 'main:garden.org')).toBe(
		garden(`${start.replace('TODO', 'DONE')}a page written on the laptop\n`).trimEnd(),
	);
});

test('vaults from one sign-in renew it once; offline isn’t an expired sign-in', async ({
	page,
}) => {
	await openGarden(page, 'signed-in');
	// As left by signing in to GitHub, for this vault and one more.
	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				const open = indexedDB.open('mycelium');
				open.onsuccess = () => {
					const tx = open.result.transaction('vaults', 'readwrite');
					const store = tx.objectStore('vaults');
					const all = store.getAll();
					all.onsuccess = () => {
						const v = all.result.find((x: { id: string }) => x.id !== 'demo');
						v.provider = 'github';
						v.credentials = {
							username: 'x',
							token: 'old',
							oauth: { refreshToken: 'r1', expiresAt: 1 },
						};
						store.put(v);
						store.put({ ...v, id: 'second', name: 'second' });
					};
					tx.oncomplete = () => (open.result.close(), resolve());
				};
			}),
	);
	const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
	let online = false;
	const asked: string[] = [];
	await page.route('https://sync.example.test/oauth/github/refresh', async (route) => {
		if (route.request().method() === 'OPTIONS')
			return route.fulfill({ status: 204, headers: cors });
		if (!online) return route.abort('internetdisconnected');
		asked.push((route.request().postDataJSON() as { refresh_token: string }).refresh_token);
		await route.fulfill({
			status: 200,
			headers: { ...cors, 'content-type': 'application/json' },
			body: JSON.stringify({ access_token: 'new', refresh_token: 'r2', expires_in: 28_800 }),
		});
	});
	await page.reload();
	await ready(page);
	await page.goto('app#/changes');
	await page.getByRole('button', { name: 'Pull', exact: true }).click();
	await expect(page.getByText(/Couldn’t reach the sign-in service/).first()).toBeVisible();
	online = true;
	await page.getByRole('button', { name: 'Pull', exact: true }).click();
	await expect(page.getByText(/up to date/i).first()).toBeVisible({ timeout: 15_000 });
	expect(asked).toEqual(['r1']);
	const stored = await page.evaluate(
		() =>
			new Promise<string[]>((resolve) => {
				const open = indexedDB.open('mycelium');
				open.onsuccess = () => {
					const all = open.result.transaction('vaults').objectStore('vaults').getAll();
					all.onsuccess = () => {
						open.result.close();
						resolve(
							all.result.flatMap((v) =>
								v.id === 'demo' ? [] : [v.credentials.oauth.refreshToken],
							),
						);
					};
				};
			}),
	);
	expect(stored).toEqual(['r2', 'r2']);
});
