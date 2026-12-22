/// The service worker's store (scripts/sw.js), run against a small stand-in
/// for the browser: each build's files are kept whole, never mixed.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { expect, it, vi } from 'vitest';

const BASE = 'https://s.test/';
const source = readFileSync(join(process.cwd(), 'scripts/sw.js'), 'utf8');
type Handler = (event: object) => void;
type Site = Record<string, string>;
const address = (r: unknown) => {
	const url = new URL(typeof r === 'string' ? r : (r as Request).url, BASE);
	url.search = '';
	return url.href;
};

/** A browser with one origin: its stores outlive a worker, and `net` may fail. */
function browser(net: (request: string | Request) => Response) {
	const stores = new Map<string, Map<string, Response>>();
	const open = (name: string) => {
		if (!stores.has(name)) stores.set(name, new Map());
		const store = stores.get(name)!;
		return {
			addAll: async (list: (string | Request)[]) => {
				const all = list.map((r) => [address(r), net(r)] as const);
				if (all.some(([, r]) => !r.ok)) throw new TypeError('addAll');
				for (const [k, r] of all) store.set(k, r);
			},
			put: async (k: unknown, r: Response) => void store.set(address(k), r),
			match: async (k: unknown) => store.get(address(k))?.clone(),
		};
	};
	const caches = {
		open: async (name: string) => open(name),
		keys: async () => [...stores.keys()],
		delete: async (name: string) => stores.delete(name),
		match: async (k: unknown) => {
			for (const name of stores.keys()) {
				const found = await open(name).match(k);
				if (found) return found;
			}
			return undefined;
		},
	};
	return (version: string, site: Site, extra: object = {}) => {
		const on: Record<string, Handler> = {};
		const self = {
			registration: { scope: BASE, ...extra },
			addEventListener: (type: string, handler: Handler) => (on[type] = handler),
			skipWaiting: async () => {},
			clients: { claim: async () => {}, matchAll: async () => [] },
		};
		const files = Object.keys(site).map((f) => f || './');
		const script = source
			.replace("const VERSION = '__VERSION__';", `const VERSION = '${version}';`)
			.replace('const FILES = __FILES__;', `const FILES = ${JSON.stringify(files)};`);
		const fetch = async (r: string | Request) => net(r);
		vm.runInNewContext(script, {
			self,
			caches,
			URL,
			Response,
			Request,
			Promise,
			setTimeout,
			fetch,
		});
		return {
			fire: (type: string, event: object = {}) =>
				new Promise<void>((done, fail) =>
					on[type]!({ ...event, waitUntil: (p: Promise<unknown>) => p.then(() => done(), fail) }),
				),
			get: (path: string, mode = 'cors') =>
				new Promise<Response>((done, fail) =>
					on['fetch']!({
						request: { url: BASE + path, method: 'GET', mode },
						respondWith: (p: Promise<Response>) => p.then(done, fail),
					}),
				),
		};
	};
}

it('stores a new page only together with its own files', async () => {
	const one: Site = { '': 'home 1', 'app/': 'app 1', '_astro/main.1.js': 'main 1' };
	const two: Site = { '': 'home 2', 'app/': 'app 2', '_astro/main.2.js': 'main 2' };
	let site: Site | null = one;
	const modes = new Map<string, string>();
	const start = browser((r) => {
		if (!site) throw new TypeError('Failed to fetch');
		if (typeof r !== 'string' && 'cache' in r) modes.set(address(r), r.cache);
		const body = site[address(r).slice(BASE.length)];
		return new Response(body ?? 'not found', { status: body === undefined ? 404 : 200 });
	});
	const first = start('1', one);
	await first.fire('install');
	await first.fire('activate');
	// Pages skip the browser's own cache, which may still hold the last build's.
	expect(modes.get(`${BASE}app/`)).toBe('reload');

	// A new build is out: its page shows, but offline it's still the whole old build.
	site = two;
	expect(await (await first.get('app/', 'navigate')).text()).toBe('app 2');
	site = null;
	expect(await (await first.get('app/', 'navigate')).text()).toBe('app 1');
	expect(await (await first.get('_astro/main.1.js')).text()).toBe('main 1');

	site = two;
	const second = start('2', two);
	await second.fire('install');
	await second.fire('activate');
	site = null;
	expect(await (await second.get('app/', 'navigate')).text()).toBe('app 2');
	expect(await (await second.get('_astro/main.2.js')).text()).toBe('main 2');
});

it('asks for a new push address when the browser drops the old one', async () => {
	const subscribe = vi.fn(async () => ({}));
	const worker = browser(() => new Response(''))('1', {}, { pushManager: { subscribe } });
	const options = { applicationServerKey: new ArrayBuffer(65) };
	await worker.fire('pushsubscriptionchange', { oldSubscription: { options } });
	expect(subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, ...options });
	await worker.fire('pushsubscriptionchange', {
		newSubscription: {},
		oldSubscription: { options },
	});
	expect(subscribe).toHaveBeenCalledTimes(1);
});
