/// OneDrive/SharePoint and WebDAV vaults end to end, with the services
/// simulated (Microsoft Graph, and a WebDAV server behind the sync relay).
/// Needs a build with PUBLIC_ONEDRIVE_CLIENT_ID and
/// PUBLIC_GIT_PROXY=https://sync.example.test (each test skips otherwise).

import { expect, test, type Page, type Route } from '@playwright/test';
import { pickState } from '../support/task-state';
import { FakeDav } from '../support/fake-dav';
import { FakeGraph } from '../support/fake-graph';
import { garden, markDone, openDavVault, ready, relayDav, switchTo } from '../support/webdav-vault';
import { more } from '../support/more';

const RELAY = 'https://sync.example.test/dav/';
const pad = (n: number) => String(n).padStart(2, '0');
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const daily = (body: string) => `:PROPERTIES:\n:ID: day-1\n:END:\n#+title: ${today}\n${body}`;
const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*' };

async function vaults(page: Page) {
	await page.goto('app#/vaults');
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
}

async function captureAndOpenToday(page: Page, text: string) {
	await page.goto('app#/');
	await page.getByLabel(/Capture a thought/).fill(text);
	await page.getByRole('button', { name: 'Capture', exact: true }).click();
}

test('a Nextcloud folder over WebDAV, through the relay', async ({ page }) => {
	const server = new FakeDav('/remote.php/dav/files/ada', {
		nextcloud: true,
		user: 'ada',
		pass: 'app-pass',
	});
	server.put('/Notes/garden.org', garden('* TODO Plant tulips\n'));
	server.put(`/Notes/daily/${today}.org`, daily(''));
	server.put('/Photos/cat.org', '#+title: Not notes\n');

	await vaults(page);
	await page.route(`${RELAY}**`, async (route: Route) => {
		const req = route.request();
		const url = new URL(req.url());
		const [, , host, ...rest] = url.pathname.split('/');
		expect(host).toBe('cloud.test');
		const r = server.handle(
			req.method(),
			`/${rest.join('/')}`,
			req.headers(),
			req.postData() ?? '',
		);
		await route.fulfill({ status: r.status, headers: { ...cors, ...r.headers }, body: r.body });
	});

	await page.getByRole('button', { name: 'Connect WebDAV / Nextcloud' }).click();
	await page.getByLabel('Server address').fill('https://cloud.test');
	await page.getByLabel('User name').fill('ada');
	await page.getByLabel('App password').fill('wrong');
	await page.getByRole('button', { name: 'Connect', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText('refused the user name or password');
	await page.getByLabel('App password').fill('app-pass');
	await page.getByRole('button', { name: 'Connect', exact: true }).click();

	await page.getByRole('button', { name: 'Notes' }).click();
	await expect(page.getByText('1 org file here')).toBeVisible();
	await page.getByRole('button', { name: 'Use Notes' }).click();
	await expect(page).toHaveURL(/#\/$/, { timeout: 15_000 });

	await page.goto('app#/node/garden-1');
	await expect(page.getByRole('heading', { name: 'Plant tulips' })).toBeVisible();

	await captureAndOpenToday(page, 'Captured over WebDAV');
	await expect
		.poll(() => server.text(`/Notes/daily/${today}.org`), { timeout: 15_000 })
		.toContain('Captured over WebDAV');
	// Written against the file's ETag.
	expect(server.requests.find((r) => r.method === 'PUT')?.headers['if-match']).toMatch(/^"e\d+"$/);

	server.put('/Notes/garden.org', garden('* DONE Plant tulips\n* TODO Water roses\n'));
	await page.goto('app#/changes');
	await expect(page.getByRole('heading', { name: 'WebDAV' })).toBeVisible();
	await page.getByRole('button', { name: 'Sync now' }).click();
	await expect(page.getByText('Everything is in WebDAV.')).toBeVisible();
	await page.goto('app#/node/garden-1');
	await expect(page.getByRole('heading', { name: 'Water roses' })).toBeVisible();
	await page.goto('app#/settings/vault');
	await expect(page.getByRole('heading', { name: 'cloud.test' })).toBeVisible();
	await expect(page.getByText('through the sync relay')).toBeVisible();
});

test('a SharePoint document library, signed in with Microsoft', async ({ page }) => {
	await vaults(page);
	const button = page.getByRole('button', { name: 'Connect SharePoint' });
	test.skip((await button.count()) === 0, 'build has no OneDrive client id');

	const graph = new FakeGraph();
	graph.put('/Notes/garden.org', garden('* TODO Plant tulips\n'));
	graph.put(`/Notes/daily/${today}.org`, daily(''));
	let scopes = '';
	await page.route(
		'https://login.microsoftonline.com/common/oauth2/v2.0/authorize**',
		async (route) => {
			const url = new URL(route.request().url());
			scopes = url.searchParams.get('scope') ?? '';
			const back = new URL(url.searchParams.get('redirect_uri')!);
			back.searchParams.set('code', 'ms-code');
			back.searchParams.set('state', url.searchParams.get('state')!);
			await route.fulfill({ status: 302, headers: { location: back.toString() } });
		},
	);
	await page.route('https://login.microsoftonline.com/common/oauth2/v2.0/token', (route) =>
		route.fulfill({
			status: 200,
			headers: { ...cors, 'content-type': 'application/json' },
			body: JSON.stringify({ access_token: 'ey.test', refresh_token: 'r', expires_in: 3600 }),
		}),
	);
	const viaGraph = async (route: Route) => {
		const req = route.request();
		const res = await graph.fetch(req.url(), {
			method: req.method(),
			headers: req.headers(),
			...(req.postDataBuffer() ? { body: new Uint8Array(req.postDataBuffer()!) } : {}),
		});
		await route.fulfill({
			status: res.status,
			headers: { ...cors, 'content-type': 'application/json' },
			body: res.status === 204 ? '' : await res.text(),
		});
	};
	await page.route('https://graph.microsoft.com/**', viaGraph);
	await page.route('https://download.test/**', viaGraph);

	await button.click();
	await expect(page.getByRole('heading', { name: /Where are your notes/ })).toBeVisible({
		timeout: 15_000,
	});
	expect(scopes).toContain('Sites.Read.All');
	await expect(page.getByText('ada@contoso.test')).toBeVisible();
	await page.getByRole('button', { name: 'Team notes' }).click();
	await page.getByRole('button', { name: 'Documents' }).click();
	await page.getByRole('button', { name: 'Notes' }).click();
	await page.getByRole('button', { name: 'Use Notes' }).click();
	await expect(page).toHaveURL(/#\/$/, { timeout: 15_000 });

	await page.goto('app#/node/garden-1');
	await expect(page.getByRole('heading', { name: 'Plant tulips' })).toBeVisible();

	await captureAndOpenToday(page, 'Captured to SharePoint');
	await expect
		.poll(() => graph.find(`/Notes/daily/${today}.org`)?.text, { timeout: 15_000 })
		.toContain('Captured to SharePoint');

	graph.put('/Notes/garden.org', garden('* DONE Plant tulips\n* TODO Water roses\n'));
	await page.goto('app#/changes');
	await page.getByRole('button', { name: 'Sync now' }).click();
	await expect(page.getByText('Everything is in OneDrive.')).toBeVisible();
	await page.goto('app#/node/garden-1');
	await expect(page.getByRole('heading', { name: 'Water roses' })).toBeVisible();
	await page.goto('app#/settings/vault');
	await expect(
		page.getByRole('heading', { name: 'SharePoint · Team notes › Documents' }),
	).toBeVisible();
});

test('a running clock survives closing and reopening the app (WebDAV)', async ({ page }) => {
	const server = new FakeDav('/dav', { user: 'ada', pass: 'pw' });
	server.put('/Notes/garden.org', garden('* TODO Plant tulips\n'));
	await vaults(page);
	await page.route(`${RELAY}**`, async (route: Route) => {
		const req = route.request();
		const [, , , ...rest] = new URL(req.url()).pathname.split('/');
		const r = server.handle(
			req.method(),
			`/${rest.join('/')}`,
			req.headers(),
			req.postData() ?? '',
		);
		await route.fulfill({ status: r.status, headers: { ...cors, ...r.headers }, body: r.body });
	});
	const button = page.getByRole('button', { name: 'Connect WebDAV / Nextcloud' });
	test.skip((await button.count()) === 0, 'build has no relay');
	await button.click();
	await page.getByLabel('Server address').fill('https://cloud.test/dav');
	await page.getByLabel('User name').fill('ada');
	await page.getByLabel('App password').fill('pw');
	await page.getByRole('button', { name: 'Connect', exact: true }).click();
	await page.getByRole('button', { name: 'Notes' }).click();
	await page.getByRole('button', { name: 'Use Notes' }).click();
	await expect(page).toHaveURL(/#\/$/, { timeout: 15_000 });

	await page.goto('app#/node/garden-1');
	const section = page.locator('.org-section', { hasText: 'Plant tulips' }).first();
	await section.getByRole('button', { name: /Edit heading/ }).press('Enter');
	await more(page);
	await page.getByRole('button', { name: 'Clock in' }).click();
	await expect(page.locator('.clockbar')).toContainText('Plant tulips');

	// Closed straight away (before the upload), then reopened.
	await page.reload();
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	await expect(page.locator('.clockbar')).toContainText('Plant tulips');
	await expect
		.poll(() => server.text('/Notes/garden.org'), { timeout: 15_000 })
		.toMatch(/CLOCK: \[\d{4}-\d\d-\d\d \w{3} \d\d:\d\d\]\n/);
	// And again once uploaded.
	await page.reload();
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
	await expect(page.locator('.clockbar')).toContainText('Plant tulips');
});

const start = '* TODO Plant tulips\n\nSome text.\nMore text.\n\n* Notes\nbody\n';

test('an edit not uploaded yet survives opening another vault', async ({ page }) => {
	const { server } = await relayDav(page, { '/Notes/garden.org': garden(start) });
	await openDavVault(page);
	await page.reload();
	await ready(page);
	await markDone(page);
	await switchTo(page, /demo/i);
	await switchTo(page, 'cloud.test');
	await expect
		.poll(() => server.text('/Notes/garden.org'), { timeout: 15_000 })
		.toBe(garden(start.replace('TODO', 'DONE')));
	await page.goto('app#/node/garden-1');
	await expect(page.getByRole('button', { name: /^DONE\. Change task state/ })).toBeVisible();
});

test('a conflict can wait, and choosing a side keeps the other changes of both', async ({
	page,
}) => {
	test.setTimeout(60_000);
	const { server } = await relayDav(page, { '/Notes/garden.org': garden(start) });
	await openDavVault(page);
	await page.goto('app#/node/garden-1');
	server.put(
		'/Notes/garden.org',
		garden(`${start.replace('TODO', 'WAIT')}a page written on the laptop\n`),
	);
	await markDone(page);
	await page.getByRole('button', { name: 'Decide later' }).click({ timeout: 15_000 });
	await page.waitForTimeout(500);
	server.requests = [];
	// Nothing to settle it with: it isn't tried again every few seconds.
	await page.waitForTimeout(8000);
	expect(server.requests).toEqual([]);

	await page.goto('app#/changes');
	await page.getByRole('button', { name: 'Sync now' }).click();
	await page.getByRole('radio', { name: 'Keep yours' }).click();
	await page.getByRole('button', { name: 'Merge', exact: true }).click();
	await expect
		.poll(() => server.text('/Notes/garden.org'), { timeout: 15_000 })
		.toBe(garden(`${start.replace('TODO', 'DONE')}a page written on the laptop\n`));
	await page.goto('app#/node/garden-1');
	await expect(page.getByText('a page written on the laptop')).toBeVisible();
});

test('a vault removed while it syncs stays removed', async ({ page }) => {
	const relay = await relayDav(page, { '/Notes/garden.org': garden(start) });
	await openDavVault(page);
	page.on('dialog', (d) => void d.accept());
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	await page.goto('app#/changes');
	relay.server.put('/Notes/garden.org', garden(`${start}more\n`));
	relay.hold = () => held;
	const asked = page.waitForRequest(/\/dav\//);
	await page.getByRole('button', { name: 'Sync now' }).click();
	await asked;
	await page.goto('app#/vaults');
	const remove = page.getByRole('button', { name: /^Remove / });
	await remove.click();
	const confirm = page.getByRole('dialog').getByRole('button', { name: /remove/i });
	await expect(remove.or(confirm)).not.toHaveCount(2);
	if (await confirm.count()) await confirm.first().click();
	await expect(remove).toHaveCount(0);
	release();
	await page.waitForTimeout(1500);
	await page.reload();
	await ready(page);
	await expect(page.getByRole('button', { name: 'Connect WebDAV / Nextcloud' })).toBeVisible();
	await expect(remove).toHaveCount(0);
});

test('an archive changed elsewhere stays out of the agenda', async ({ page }) => {
	const { server } = await relayDav(page, {
		'/Notes/garden.org': garden('* TODO Plant tulips\n'),
		'/Notes/garden.org_archive': '* TODO Old task\n',
	});
	await openDavVault(page);
	const old = '<2026-01-05 Mon>';
	server.put('/Notes/garden.org_archive', `* TODO Old task\nSCHEDULED: ${old}\n`);
	server.put('/Notes/garden.org', garden(`* TODO Water roses\nSCHEDULED: ${old}\n`));
	await page.goto('app#/changes');
	await page.getByRole('button', { name: 'Sync now' }).click();
	await page.goto('app#/agenda');
	await expect(page.getByText('Water roses').first()).toBeVisible();
	await expect(page.getByText('Old task')).toHaveCount(0);
});

test('one file the server refuses doesn’t hold up the others, and is named', async ({ page }) => {
	const relay = await relayDav(page, {
		'/Notes/a.org': '#+title: A\n',
		'/Notes/garden.org': garden('* TODO Plant tulips\n'),
	});
	await openDavVault(page);
	relay.server.put('/Notes/a.org', '#+title: A, newer\n');
	relay.server.put('/Notes/garden.org', garden('* TODO Water roses\n'));
	relay.answer = (method, path) =>
		method === 'GET' && path.endsWith('/a.org')
			? { status: 403, headers: {}, body: 'no' }
			: undefined;
	await page.goto('app#/changes');
	await page.getByRole('button', { name: 'Sync now' }).click();
	await expect(page.locator('main').getByText(/Couldn’t sync a\.org/)).toBeVisible();
	await page.goto('app#/node/garden-1');
	await expect(page.getByRole('heading', { name: 'Water roses' })).toBeVisible();
	// Once it's let through, it comes in as well.
	delete relay.answer;
	await page.goto('app#/changes');
	await page.getByRole('button', { name: 'Sync now' }).click();
	await expect(page.getByText('Everything is in WebDAV.')).toBeVisible();
	await expect(page.locator('main').getByText(/Couldn’t sync/)).toHaveCount(0);
});

test('a vault syncs when it’s opened, whatever the one before it is still doing', async ({
	page,
}) => {
	const relay = await relayDav(page, {
		'/Notes/garden.org': garden('* TODO Plant tulips\n'),
		'/Work/work.org': '#+title: Work\n',
	});
	await openDavVault(page, 'Notes');
	await openDavVault(page, 'Work');
	relay.hold = (_method, path) => (path.includes('/Work') ? new Promise(() => {}) : undefined);
	await page.goto('app#/changes');
	const asked = page.waitForRequest(/\/dav\/.*Work/);
	await page.getByRole('button', { name: 'Sync now' }).click();
	await asked;
	relay.server.put('/Notes/garden.org', garden('* TODO Water roses\n'));
	await switchTo(page, 'Notes');
	await page.goto('app#/node/garden-1');
	await expect(page.getByRole('heading', { name: 'Water roses' })).toBeVisible({ timeout: 15_000 });
});

test('waits as long as a busy server asks, and keeps the edits', async ({ page }) => {
	const relay = await relayDav(page, { '/Notes/garden.org': garden(start) });
	await openDavVault(page);
	await page.goto('app#/node/garden-1');
	let asked = 0;
	relay.answer = () => {
		asked += 1;
		return { status: 429, headers: { 'retry-after': '3600' }, body: '' };
	};
	await markDone(page);
	await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThan(0);
	await page.waitForTimeout(500);
	asked = 0;
	await page.getByRole('button', { name: /^DONE\. Change task state/ }).click();
	await pickState(page, 'No state');
	await page.waitForTimeout(8000);
	expect(asked).toBe(0);
	// Asked for by hand, it goes ahead.
	delete relay.answer;
	await page.goto('app#/changes');
	await page.getByRole('button', { name: 'Sync now' }).click();
	await expect
		.poll(() => relay.server.text('/Notes/garden.org'), { timeout: 15_000 })
		.toBe(garden(start.replace('TODO ', '')));
});
