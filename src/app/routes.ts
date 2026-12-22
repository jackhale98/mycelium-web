/// The app's addresses (`#/node/…`): reading and writing them.

export type Route =
	| { name: 'home' }
	/** `at`: an org search option to scroll to (`*Heading`, `#custom-id`, `target`). */
	| { name: 'node'; id: string; at: string | null }
	/** An org file with no `:ID:` (not an org-roam node), by vault path. */
	| { name: 'file'; path: string; at: string | null }
	| { name: 'daily'; date: string | null }
	| { name: 'agenda'; query: string }
	| { name: 'tags'; tag: string | null }
	| { name: 'vaults' }
	/** `tab`: the Settings section shown (null for the first). */
	| { name: 'settings'; tab: string | null }
	| { name: 'changes' }
	| { name: 'dailies' }
	| { name: 'triage' }
	| { name: 'review' }
	| { name: 'search'; q: string }
	| { name: 'graph'; id: string | null }
	| { name: 'notfound'; path: string };

/** Decode an address; one typed by hand may hold a bare `%`, which is kept as it is. */
const decode = (text: string) =>
	text.replace(/(?:%[0-9a-f]{2})+/gi, (part) => {
		try {
			return decodeURIComponent(part);
		} catch {
			return part;
		}
	});

export function parseHash(hash: string): Route {
	const raw = hash.replace(/^#\/?/, '');
	// A query (`#/agenda?tag=work`) is kept as-is for the page to decode.
	const at = raw.indexOf('?');
	const query = at === -1 ? '' : raw.slice(at + 1);
	const path = decode(at === -1 ? raw : raw.slice(0, at));
	const [head = '', ...rest] = path.split('/');
	const tail = rest.join('/');
	switch (head) {
		case '':
			return { name: 'home' };
		case 'node':
			return tail ? { name: 'node', id: tail, at: searchAt(query) } : { name: 'notfound', path };
		case 'file':
			return tail ? { name: 'file', path: tail, at: searchAt(query) } : { name: 'notfound', path };
		case 'daily':
			return { name: 'daily', date: /^\d{4}-\d{2}-\d{2}$/.test(tail) ? tail : null };
		case 'agenda':
			return { name: 'agenda', query };
		case 'tags':
			return { name: 'tags', tag: tail || null };
		case 'vaults':
			return { name: 'vaults' };
		case 'settings':
			return { name: 'settings', tab: tail || null };
		case 'changes':
			return { name: 'changes' };
		case 'dailies':
			return { name: 'dailies' };
		case 'triage':
			return { name: 'triage' };
		case 'review':
			return { name: 'review' };
		case 'search':
			return { name: 'search', q: tail };
		case 'graph':
			return { name: 'graph', id: tail || null };
		default:
			return { name: 'notfound', path };
	}
}

const searchAt = (query: string) => new URLSearchParams(query).get('at');
const withAt = (base: string, at?: string | null) =>
	at ? `${base}?${new URLSearchParams({ at }).toString()}` : base;

export const href = {
	home: () => '#/',
	node: (id: string, at?: string | null) => withAt(`#/node/${encodeURIComponent(id)}`, at),
	file: (path: string, at?: string | null) =>
		withAt(`#/file/${path.split('/').map(encodeURIComponent).join('/')}`, at),
	daily: (date?: string) => (date ? `#/daily/${date}` : '#/daily'),
	agenda: (query = '') => (query ? `#/agenda?${query}` : '#/agenda'),
	tags: (tag?: string) => (tag ? `#/tags/${encodeURIComponent(tag)}` : '#/tags'),
	vaults: () => '#/vaults',
	settings: (tab?: string) => (tab ? `#/settings/${tab}` : '#/settings'),
	changes: () => '#/changes',
	dailies: () => '#/dailies',
	triage: () => '#/triage',
	review: () => '#/review',
	search: (q = '') => (q ? `#/search/${encodeURIComponent(q)}` : '#/search'),
	graph: (id?: string) => (id ? `#/graph/${encodeURIComponent(id)}` : '#/graph'),
};
