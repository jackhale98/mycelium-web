/// A WebDAV vault in the app, with a simulated server behind the sync relay
/// (needs a build with PUBLIC_GIT_PROXY=https://sync.example.test).

import { pickState } from './task-state';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { FakeDav, type DavReply } from './fake-dav';

const RELAY = 'https://sync.example.test/dav/';
const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*' };

export const garden = (body: string) =>
	`:PROPERTIES:\n:ID: garden-1\n:END:\n#+title: Garden\n\n${body}`;

export interface Relay {
	server: FakeDav;
	/** Called once the server has answered, before the app gets it: hold it back here. */
	hold?: (method: string, path: string) => Promise<void> | void;
	/** Answer a request in the server's place. */
	answer?: (method: string, path: string) => DavReply | undefined;
}

/** Relay the app's WebDAV requests to a new simulated server. */
export async function relayDav(
	target: Page | BrowserContext,
	files: Record<string, string>,
): Promise<Relay> {
	const relay: Relay = { server: new FakeDav('/dav', { user: 'ada', pass: 'pw' }) };
	for (const [path, text] of Object.entries(files)) relay.server.put(path, text);
	await target.route(`${RELAY}**`, async (route) => {
		const req = route.request();
		const path = `/${new URL(req.url()).pathname.split('/').slice(3).join('/')}`;
		const r =
			relay.answer?.(req.method(), path) ??
			relay.server.handle(req.method(), path, req.headers(), req.postData() ?? '');
		await relay.hold?.(req.method(), path);
		// The page may be gone by now.
		await route
			.fulfill({ status: r.status, headers: { ...cors, ...r.headers }, body: r.body })
			.catch(() => {});
	});
	return relay;
}

export async function ready(page: Page) {
	await expect(page.locator('#myc-loader')).toHaveCount(0, { timeout: 15_000 });
}

/** Connect the server and open `folder` as a vault. */
export async function openDavVault(page: Page, folder = 'Notes') {
	await page.goto('app#/vaults');
	await ready(page);
	await page.getByRole('button', { name: 'Connect WebDAV / Nextcloud' }).click();
	await page.getByLabel('Server address').fill('https://cloud.test/dav');
	await page.getByLabel('User name').fill('ada');
	await page.getByLabel('App password').fill('pw');
	await page.getByRole('button', { name: 'Connect', exact: true }).click();
	await page.getByRole('button', { name: folder, exact: true }).click();
	await page.getByRole('button', { name: `Use ${folder}` }).click();
	await expect(page).toHaveURL(/#\/$/, { timeout: 15_000 });
	await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible();
	// A vault opens on its own tabs (Home, at first), a moment after it appears.
	await page.waitForTimeout(300);
}

/** Open the garden note and set its only TODO to DONE. */
export async function markDone(page: Page) {
	await page.goto('app#/node/garden-1');
	await page
		.getByRole('button', { name: /^TODO\. Change task state/ })
		.first()
		.click();
	await pickState(page, 'DONE');
	await expect(
		page.getByRole('button', { name: /^DONE\. Change task state/ }).first(),
	).toBeVisible();
}

/** Open another vault from the Vaults page. */
export async function switchTo(page: Page, name: string | RegExp) {
	await page.goto('app#/vaults');
	const demo = page.getByText(/exploring the demo vault/);
	await page
		.locator('li')
		.filter({ hasText: name })
		.getByRole('button', { name: 'Open', exact: true })
		.click();
	if (String(name).match(/demo/i)) await expect(demo).toBeVisible({ timeout: 15_000 });
	else await expect(demo).toHaveCount(0, { timeout: 15_000 });
	await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible();
	await page.waitForTimeout(300);
}
