import { describe, expect, it } from 'vitest';
import { FakeDav } from '../../../tests/support/fake-dav';
import { FakeGraph } from '../../../tests/support/fake-graph';
import { takeChoices, type Resolution } from '$lib/git/merge';
import { GraphDrive } from '$lib/onedrive/api';
import { decodeText, encodeText } from '$lib/vault/files';
import { WebDav } from '$lib/webdav/api';
import {
	CursorExpired,
	RemoteConflict,
	RemoteError,
	RemoteNotFound,
	type RemoteEntry,
	type RemoteText,
} from './remote';
import { syncFolder, type Base, type SyncResult } from './engine';
import type { RemoteFiles } from './remote';

/** An in-memory file service with revisions and a change log. */
class FakeRemote implements RemoteFiles {
	files = new Map<string, { path: string; rev: string; text: string }>();
	log: RemoteEntry[] = [];
	#rev = 0;
	uploads = 0;
	downloads = 0;
	/** Called before each upload (to simulate another device racing it) or download. */
	beforeUpload: ((path: string) => void) | null = null;
	beforeDownload: ((path: string) => void) | null = null;

	put(path: string, text: string) {
		const rev = `r${++this.#rev}`;
		this.files.set(path.toLowerCase(), { path, rev, text });
		this.log.push({ tag: 'file', path, pathLower: path.toLowerCase(), rev });
		return rev;
	}
	remove(path: string) {
		this.files.delete(path.toLowerCase());
		this.log.push({ tag: 'deleted', path, pathLower: path.toLowerCase() });
	}

	async listAll(start: { path: string } | { cursor: string }) {
		if ('cursor' in start) {
			if (start.cursor === 'stale') throw new CursorExpired();
			return { entries: this.log.slice(Number(start.cursor)), cursor: String(this.log.length) };
		}
		const prefix = start.path.toLowerCase();
		const entries = [...this.files.values()]
			.filter((f) => f.path.toLowerCase().startsWith(`${prefix}/`))
			.map((f) => ({
				tag: 'file' as const,
				path: f.path,
				pathLower: f.path.toLowerCase(),
				rev: f.rev,
			}));
		return { entries, cursor: String(this.log.length) };
	}
	async download(path: string): Promise<RemoteText> {
		this.beforeDownload?.(path);
		this.downloads += 1;
		const f = this.files.get(path.toLowerCase());
		if (!f) throw new RemoteNotFound(path);
		return { text: f.text, rev: f.rev };
	}
	async upload(path: string, text: string, rev: string | null) {
		this.beforeUpload?.(path);
		const f = this.files.get(path.toLowerCase());
		if (rev ? f?.rev !== rev : f) throw new RemoteConflict(path);
		this.uploads += 1;
		return { rev: this.put(path, text) };
	}
	async delete(path: string, rev: string | null) {
		const f = this.files.get(path.toLowerCase());
		if (!f) return;
		if (rev && f.rev !== rev) throw new RemoteConflict(path);
		this.remove(path);
	}
}

/** A device: its local files, bases, cursor and pending edits. */
class Device {
	files = new Map<string, string>();
	bases = new Map<string, Base>();
	cursor: string | null = null;
	pending = new Set<string>();
	sent = new Map<string, string>();

	constructor(
		readonly dropbox: RemoteFiles,
		readonly root = '/Notes',
		readonly caseSensitive = false,
	) {}

	edit(path: string, text: string | null) {
		if (text === null) this.files.delete(path);
		else this.files.set(path, text);
		this.pending.add(path);
	}

	async sync(resolutions?: Map<string, Resolution>): Promise<SyncResult> {
		const result = await syncFolder({
			api: this.dropbox,
			root: this.root,
			cursor: this.cursor,
			pending: this.pending,
			include: (p) => p.endsWith('.org'),
			resolutions,
			sent: this.sent,
			caseSensitive: this.caseSensitive,
			store: {
				local: async (p) => this.files.get(p) ?? null,
				paths: async () => [...this.files.keys()],
				bases: async () => new Map(this.bases),
			},
		});
		for (const w of result.writes)
			if (w.source === null) this.files.delete(w.path);
			else this.files.set(w.path, w.source);
		for (const [p, b] of result.bases)
			if (b) this.bases.set(p, b);
			else this.bases.delete(p);
		this.cursor = result.cursor;
		this.pending = new Set(result.pending);
		return result;
	}
}

const remote = (d: FakeRemote, path: string) => d.files.get(`/notes/${path}`.toLowerCase())?.text;

describe('syncFolder', () => {
	it('downloads a folder on first sync, ignoring files outside it and non-org files', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/a.org', '* A\n');
		dbx.put('/Notes/daily/2026-10-21.org', '* Today\n');
		dbx.put('/Notes/picture.png', 'binary');
		dbx.put('/Other/b.org', '* B\n');
		const dev = new Device(dbx);
		const r = await dev.sync();
		expect([...dev.files.keys()].sort()).toEqual(['a.org', 'daily/2026-10-21.org']);
		expect(r.pulled).toBe(2);
		expect(dev.cursor).not.toBeNull();
	});

	it('uploads local edits and new files, then sees nothing new', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/a.org', '* A\n');
		const dev = new Device(dbx);
		await dev.sync();
		dev.edit('a.org', '* A\nmore\n');
		dev.edit('new.org', '* New\n');
		const r = await dev.sync();
		expect(r.pushed).toBe(2);
		expect(remote(dbx, 'a.org')).toBe('* A\nmore\n');
		expect(remote(dbx, 'new.org')).toBe('* New\n');
		expect(dev.pending.size).toBe(0);
		// Our own uploads come back through the cursor but aren't downloaded again.
		const again = await dev.sync();
		expect(again.pulled + again.pushed + again.writes.length).toBe(0);
	});

	it('carries edits from one device to another', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/a.org', '* A\n');
		const phone = new Device(dbx);
		const laptop = new Device(dbx);
		await phone.sync();
		await laptop.sync();
		laptop.edit('a.org', '* DONE A\n');
		await laptop.sync();
		const r = await phone.sync();
		expect(r.writes).toEqual([{ path: 'a.org', source: '* DONE A\n' }]);
		expect(phone.files.get('a.org')).toBe('* DONE A\n');
	});

	it('merges edits to different lines made on two devices', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/list.org', '* TODO one\n* TODO two\n* TODO three\n');
		const phone = new Device(dbx);
		const laptop = new Device(dbx);
		await phone.sync();
		await laptop.sync();
		laptop.edit('list.org', '* DONE one\n* TODO two\n* TODO three\n');
		await laptop.sync();
		phone.edit('list.org', '* TODO one\n* TODO two\n* DONE three\n');
		const r = await phone.sync();
		expect(r.conflicts).toEqual([]);
		const merged = '* DONE one\n* TODO two\n* DONE three\n';
		expect(phone.files.get('list.org')).toBe(merged);
		expect(remote(dbx, 'list.org')).toBe(merged);
		await laptop.sync();
		expect(laptop.files.get('list.org')).toBe(merged);
	});

	it('reports overlapping edits as conflicts until the chosen text is applied', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/a.org', '* Title\n');
		const phone = new Device(dbx);
		const laptop = new Device(dbx);
		await phone.sync();
		await laptop.sync();
		laptop.edit('a.org', '* Laptop title\n');
		await laptop.sync();
		phone.edit('a.org', '* Phone title\n');
		const r = await phone.sync();
		expect(r.conflicts).toHaveLength(1);
		expect(r.conflicts[0]).toMatchObject({
			path: 'a.org',
			base: '* Title\n',
			ours: '* Phone title\n',
			theirs: '* Laptop title\n',
		});
		// Nothing is uploaded or overwritten while the conflict is open…
		expect(remote(dbx, 'a.org')).toBe('* Laptop title\n');
		expect(phone.files.get('a.org')).toBe('* Phone title\n');
		// …and the next sync (an automatic one, say) still reports it.
		expect((await phone.sync()).conflicts).toHaveLength(1);
		expect(remote(dbx, 'a.org')).toBe('* Laptop title\n');

		const resolved = await phone.sync(
			new Map([
				['a.org', { text: '* Both titles\n', ours: '* Phone title\n', theirs: '* Laptop title\n' }],
			]),
		);
		expect(resolved.conflicts).toEqual([]);
		expect(phone.files.get('a.org')).toBe('* Both titles\n');
		expect(remote(dbx, 'a.org')).toBe('* Both titles\n');
		await laptop.sync();
		expect(laptop.files.get('a.org')).toBe('* Both titles\n');
	});

	it('deletes locally what was deleted in Dropbox, unless it was edited here', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/a.org', '* A\n');
		dbx.put('/Notes/b.org', '* B\n');
		const dev = new Device(dbx);
		await dev.sync();
		dbx.remove('/Notes/a.org');
		dbx.remove('/Notes/b.org');
		dev.edit('b.org', '* B edited\n');
		await dev.sync();
		expect(dev.files.has('a.org')).toBe(false);
		expect(remote(dbx, 'b.org')).toBe('* B edited\n');
	});

	it('deletes in Dropbox what was deleted here', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/a.org', '* A\n');
		const dev = new Device(dbx);
		await dev.sync();
		dev.edit('a.org', null);
		await dev.sync();
		expect(remote(dbx, 'a.org')).toBeUndefined();
		expect(dev.bases.size).toBe(0);
	});

	it('keeps a remote edit over a local delete', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/a.org', '* A\n');
		const dev = new Device(dbx);
		await dev.sync();
		dbx.put('/Notes/a.org', '* A edited elsewhere\n');
		dev.edit('a.org', null);
		await dev.sync();
		expect(dev.files.get('a.org')).toBe('* A edited elsewhere\n');
		expect(remote(dbx, 'a.org')).toBe('* A edited elsewhere\n');
	});

	it('drops everything under a deleted folder', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/daily/a.org', '* A\n');
		dbx.put('/Notes/daily/b.org', '* B\n');
		dbx.put('/Notes/c.org', '* C\n');
		const dev = new Device(dbx);
		await dev.sync();
		dbx.files.delete('/notes/daily/a.org');
		dbx.files.delete('/notes/daily/b.org');
		dbx.log.push({ tag: 'deleted', path: '/Notes/daily', pathLower: '/notes/daily' });
		await dev.sync();
		expect([...dev.files.keys()]).toEqual(['c.org']);
	});

	it('merges a change that lands in Dropbox while uploading', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/a.org', 'one\ntwo\nthree\n');
		const dev = new Device(dbx);
		await dev.sync();
		dev.edit('a.org', 'ONE\ntwo\nthree\n');
		dbx.beforeUpload = () => {
			dbx.beforeUpload = null;
			dbx.put('/Notes/a.org', 'one\ntwo\nTHREE\n');
		};
		const r = await dev.sync();
		expect(r.conflicts).toEqual([]);
		expect(dev.pending.size).toBe(0);
		expect(remote(dbx, 'a.org')).toBe('ONE\ntwo\nTHREE\n');
		expect(dev.files.get('a.org')).toBe('ONE\ntwo\nTHREE\n');
		// Dropbox's change comes back through the cursor; the base already has it.
		expect((await dev.sync()).writes).toEqual([]);
	});

	it('merges with a base that is behind Dropbox (e.g. an edit made during a sync)', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/a.org', 'one\ntwo\n');
		const dev = new Device(dbx);
		await dev.sync();
		dev.bases.set('a.org', { rev: 'old', source: 'one\ntwo\n' });
		dbx.put('/Notes/a.org', 'one\ntwo\nthree\n');
		dev.cursor = String(dbx.log.length);
		dev.edit('a.org', 'ONE\ntwo\n');
		await dev.sync();
		expect(remote(dbx, 'a.org')).toBe('ONE\ntwo\nthree\n');
	});

	it('keeps the local spelling of a path when Dropbox reports another case', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/Inbox.org', '* In\n');
		const dev = new Device(dbx);
		await dev.sync();
		dbx.files.set('/notes/inbox.org', { path: '/notes/inbox.org', rev: 'rx', text: '* In 2\n' });
		dbx.log.push({
			tag: 'file',
			path: '/notes/inbox.org',
			pathLower: '/notes/inbox.org',
			rev: 'rx',
		});
		await dev.sync();
		expect([...dev.files.keys()]).toEqual(['Inbox.org']);
		expect(dev.files.get('Inbox.org')).toBe('* In 2\n');
	});

	it('starts over with a full listing when the cursor has expired', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/a.org', '* A\n');
		const dev = new Device(dbx);
		await dev.sync();
		dbx.files.delete('/notes/a.org');
		dbx.put('/Notes/b.org', '* B\n');
		dev.cursor = 'stale';
		await dev.sync();
		expect([...dev.files.keys()]).toEqual(['b.org']);
	});

	it('syncs the whole app folder when the root is empty', async () => {
		const dbx = new FakeRemote();
		dbx.put('/a.org', '* A\n');
		const dev = new Device(dbx, '');
		dbx.listAll = async (start) => {
			const entries = [...dbx.files.values()].map((f) => ({
				tag: 'file' as const,
				path: f.path,
				pathLower: f.path.toLowerCase(),
				rev: f.rev,
			}));
			return 'cursor' in start
				? { entries: dbx.log.slice(Number(start.cursor)), cursor: String(dbx.log.length) }
				: { entries, cursor: String(dbx.log.length) };
		};
		await dev.sync();
		expect(dev.files.get('a.org')).toBe('* A\n');
		dev.edit('b.org', '* B\n');
		await dev.sync();
		expect(dbx.files.get('/b.org')?.text).toBe('* B\n');
	});

	it('keeps a file deleted and made again between two syncs', async () => {
		const dbx = new FakeRemote();
		dbx.put('/Notes/a.org', 'one\n');
		dbx.put('/Notes/daily/b.org', 'one\n');
		const dev = new Device(dbx);
		await dev.sync();
		dbx.remove('/Notes/a.org');
		dbx.put('/Notes/a.org', 'two\n');
		dbx.remove('/Notes/daily');
		dbx.files.delete('/notes/daily/b.org');
		dbx.put('/Notes/daily/c.org', 'three\n');
		await dev.sync();
		expect([...dev.files]).toEqual([
			['a.org', 'two\n'],
			['daily/c.org', 'three\n'],
		]);
		// Made, then deleted: not there.
		dbx.put('/Notes/a.org', 'three\n');
		dbx.remove('/Notes/a.org');
		await dev.sync();
		expect(dev.files.has('a.org')).toBe(false);
	});

	it('follows an OneDrive file that is replaced, renamed or moved out of the folder', async () => {
		const g = new FakeGraph();
		for (const name of ['a', 'b', 'c', 'd']) g.put(`/Notes/${name}.org`, `* ${name}\n`);
		g.ensureFolder('/Archive');
		const drive = new GraphDrive('d1', async () => 'tok', g.fetch);
		const dev = new Device(drive);
		await dev.sync();
		const move = (path: string, patch: { name?: string; parent?: string }) => {
			const n = g.find(path)!;
			g.nodes.set(n.id, { ...n, ...patch, eTag: `"moved-${n.id}"` });
			g.changes.push(g.item(n.id));
		};
		move('/Notes/a.org', { name: 'renamed.org' });
		move('/Notes/b.org', { parent: g.find('/Archive')!.id });
		await drive.delete('/Notes/c.org', null);
		const deletion = g.changes.pop()!;
		g.put('/Notes/c.org', '* new c\n');
		// Graph lists items in no particular order: here the old one's deletion comes last.
		g.changes.push(deletion);
		await dev.sync();
		expect(Object.fromEntries(dev.files)).toEqual({
			'renamed.org': '* a\n',
			'c.org': '* new c\n',
			'd.org': '* d\n',
		});
	});

	it('lists a OneDrive folder in full once for a cursor that doesn’t know its files', async () => {
		const g = new FakeGraph();
		g.put('/Notes/a.org', '* a\n');
		const dev = new Device(new GraphDrive('d1', async () => 'tok', g.fetch));
		await dev.sync();
		const old = JSON.parse(dev.cursor!) as Record<string, unknown>;
		delete old['files'];
		dev.cursor = JSON.stringify(old);
		const n = g.find('/Notes/a.org')!;
		g.nodes.set(n.id, { ...n, name: 'b.org', eTag: '"x"' });
		g.changes.push(g.item(n.id));
		await dev.sync();
		expect([...dev.files.keys()]).toEqual(['b.org']);
		expect(JSON.parse(dev.cursor!)).toHaveProperty('files');
	});

	describe('conflict choices', () => {
		const start = '* Title\nbody\nbody\nbody\n* Tasks\n';
		async function clash() {
			const dbx = new FakeRemote();
			dbx.put('/Notes/a.org', start);
			const phone = new Device(dbx);
			const laptop = new Device(dbx);
			await phone.sync();
			await laptop.sync();
			laptop.edit('a.org', `${start.replace('Title', 'Laptop title')}** TODO from laptop\n`);
			await laptop.sync();
			phone.edit('a.org', `#+title: Phone\n${start.replace('Title', 'Phone title')}`);
			const conflict = (await phone.sync()).conflicts[0]!;
			const choose = (side: 'ours' | 'theirs') =>
				new Map([
					[
						'a.org',
						{
							text: takeChoices(
								conflict.hunks,
								conflict.hunks.filter((h) => h.conflict).map(() => side),
							),
							ours: conflict.ours,
							theirs: conflict.theirs,
						},
					],
				]);
			return { dbx, phone, laptop, choose };
		}

		it('take one side where both changed, and keep the rest of both', async () => {
			for (const side of ['ours', 'theirs'] as const) {
				const { dbx, phone, choose } = await clash();
				expect((await phone.sync(choose(side))).conflicts).toEqual([]);
				const text = remote(dbx, 'a.org')!;
				expect(text).toContain('** TODO from laptop');
				if (side === 'ours') expect(text).toContain('#+title: Phone\n* Phone title\n');
				else expect(text).toContain('* Laptop title\n');
				expect(phone.files.get('a.org')).toBe(text);
			}
		});

		it('merge with changes made since the choice, on either side', async () => {
			const { dbx, phone, laptop, choose } = await clash();
			const choice = choose('ours');
			laptop.edit('a.org', `${laptop.files.get('a.org')}** TODO added later\n`);
			await laptop.sync();
			phone.edit('a.org', phone.files.get('a.org')!.replace('Phone\n', 'My phone\n'));
			expect((await phone.sync(choice)).conflicts).toEqual([]);
			const text = remote(dbx, 'a.org')!;
			expect(text).toContain('* Phone title');
			expect(text).toContain('#+title: My phone');
			expect(text).toContain('** TODO from laptop\n** TODO added later');
		});

		it('are asked for again when the same lines have changed since', async () => {
			const { dbx, phone, laptop, choose } = await clash();
			const choice = choose('ours');
			laptop.edit('a.org', laptop.files.get('a.org')!.replace('Laptop title', 'Newer title'));
			await laptop.sync();
			const again = await phone.sync(choice);
			expect(again.conflicts).toHaveLength(1);
			expect(again.conflicts[0]!.theirs).toContain('* Newer title');
			expect(remote(dbx, 'a.org')).toContain('* Newer title');
			expect(phone.pending.has('a.org')).toBe(true);
		});
	});

	describe('failures', () => {
		it('one file the service refuses doesn’t hold up the others', async () => {
			const dbx = new FakeRemote();
			dbx.put('/Notes/a.org', 'A1\n');
			dbx.put('/Notes/b.org', 'B1\n');
			const dev = new Device(dbx);
			await dev.sync();
			dbx.beforeUpload = (path) => {
				if (path.includes('bad:')) throw new RemoteError(400, 'Invalid name');
			};
			dev.edit('bad:name.org', 'x\n');
			for (let i = 0; i < 8; i += 1) dev.edit(`n${i}.org`, 'x\n');
			dev.edit('a.org', 'A2\n');
			dbx.put('/Notes/b.org', 'B2\n');
			const r = await dev.sync();
			expect(r.failed).toEqual([{ path: 'bad:name.org', message: 'The server: Invalid name' }]);
			expect(r.stopped).toBeUndefined();
			expect(r.pushed).toBe(9);
			expect([...dev.pending]).toEqual(['bad:name.org']);
			expect(dev.files.get('b.org')).toBe('B2\n');
			// What went up is known to have: the next edit doesn't clash with it.
			dev.edit('a.org', 'A3\n');
			expect((await dev.sync()).conflicts).toEqual([]);
			expect(remote(dbx, 'a.org')).toBe('A3\n');
		});

		it('a file that can’t be downloaded is fetched next time', async () => {
			const dbx = new FakeRemote();
			dbx.put('/Notes/a.org', 'A1\n');
			const dev = new Device(dbx);
			await dev.sync();
			dbx.put('/Notes/a.org', 'A2\n');
			dbx.put('/Notes/b.org', 'B\n');
			dbx.beforeDownload = (path) => {
				if (path.includes('a.org')) throw new RemoteError(500, 'Oops');
			};
			expect((await dev.sync()).failed).toHaveLength(1);
			expect(dev.files.get('b.org')).toBe('B\n');
			dbx.beforeDownload = null;
			dbx.downloads = 0;
			expect((await dev.sync()).failed).toEqual([]);
			expect(dev.files.get('a.org')).toBe('A2\n');
			expect(dbx.downloads).toBe(1);
		});

		it('stops at once when asked to slow down, keeping what it has', async () => {
			const dbx = new FakeRemote();
			for (let i = 0; i < 60; i += 1) dbx.put(`/Notes/${i}.org`, `${i}\n`);
			dbx.beforeDownload = () => {
				if (dbx.downloads === 40) throw new RemoteError(429, 'Too many requests', 'Dropbox', 5000);
			};
			const dev = new Device(dbx);
			const r = await dev.sync();
			expect(r.stopped?.error).toMatchObject({ status: 429, retryAfter: 5000 });
			expect(dev.files.size).toBe(40);
			expect(dev.cursor).toBeNull();
			dbx.beforeDownload = null;
			dbx.downloads = 0;
			const next = await dev.sync();
			expect(next.stopped).toBeUndefined();
			expect(dbx.downloads).toBe(20);
			expect(dev.files.size).toBe(60);
		});

		it('recognises its own upload whose answer was lost', async () => {
			const dbx = new FakeRemote();
			dbx.put('/Notes/a.org', 'one\n');
			const dev = new Device(dbx);
			await dev.sync();
			dev.edit('a.org', 'two\n');
			dbx.beforeUpload = (path) => {
				dbx.beforeUpload = null;
				dbx.put(path, 'two\n');
				throw new TypeError('Failed to fetch');
			};
			expect((await dev.sync()).stopped).toBeDefined();
			dev.edit('a.org', 'three\n');
			expect((await dev.sync()).conflicts).toEqual([]);
			expect(remote(dbx, 'a.org')).toBe('three\n');
		});

		it('says so when a file can’t settle, and keeps it for next time', async () => {
			const dbx = new FakeRemote();
			dbx.put('/Notes/a.org', 'one\ntwo\n');
			const dev = new Device(dbx);
			await dev.sync();
			dev.edit('a.org', 'ONE\ntwo\n');
			dbx.beforeUpload = (path) => {
				throw new RemoteConflict(path);
			};
			const r = await dev.sync();
			expect(r.failed).toEqual([{ path: 'a.org', message: 'a.org keeps changing elsewhere.' }]);
			expect([...dev.pending]).toEqual(['a.org']);
		});

		it('sends nothing more once the vault is closed', async () => {
			const dbx = new FakeRemote();
			const abort = new AbortController();
			dbx.beforeUpload = () => abort.abort();
			const files = new Map(Array.from({ length: 9 }, (_, i) => [`${i}.org`, 'x\n']));
			const r = await syncFolder({
				api: dbx,
				root: '/Notes',
				cursor: null,
				pending: files.keys(),
				include: () => true,
				signal: abort.signal,
				store: {
					local: async (p) => files.get(p) ?? null,
					paths: async () => [...files.keys()],
					bases: async () => new Map(),
				},
			});
			expect(r.stopped).toBeDefined();
			expect(dbx.uploads).toBeLessThanOrEqual(4);
		});
	});

	describe('encodings', () => {
		/** A service that stores bytes. */
		class Bytes extends FakeRemote {
			bytes = new Map<string, Uint8Array>();
			putBytes(path: string, bytes: Uint8Array) {
				this.bytes.set(path, bytes);
				this.put(path, '');
			}
			override async download(path: string) {
				const { rev } = await super.download(path);
				return { ...decodeText(this.bytes.get(path)!), rev };
			}
			override async upload(path: string, text: string, rev: string | null, bom = false) {
				const r = await super.upload(path, text, rev);
				this.bytes.set(path, encodeText(text, bom));
				return r;
			}
		}
		const latin1 = new Uint8Array([0x2a, 0x20, 0x63, 0x61, 0x66, 0xe9, 0x0a]);

		it('keep a byte order mark, out of sight', async () => {
			const dbx = new Bytes();
			dbx.putBytes('/Notes/a.org', encodeText(':PROPERTIES:\n:ID: x\n:END:\n', true));
			const dev = new Device(dbx);
			await dev.sync();
			expect(dev.files.get('a.org')).toBe(':PROPERTIES:\n:ID: x\n:END:\n');
			for (const text of ['one\n', 'two\n']) {
				dev.edit('a.org', text);
				await dev.sync();
				expect(dbx.bytes.get('/Notes/a.org')).toEqual(encodeText(text, true));
			}
		});

		it('never rewrite a file that isn’t UTF-8', async () => {
			const dbx = new Bytes();
			dbx.putBytes('/Notes/a.org', latin1);
			const dev = new Device(dbx);
			await dev.sync();
			dev.edit('a.org', `${dev.files.get('a.org')}more\n`);
			const r = await dev.sync();
			expect(r.failed[0]!.message).toContain('isn’t UTF-8');
			expect(dbx.bytes.get('/Notes/a.org')).toEqual(latin1);
			// Nor one downloaded before its encoding was noted.
			dev.bases.set('a.org', { ...dev.bases.get('a.org')!, encoding: undefined });
			expect((await dev.sync()).failed).toHaveLength(1);
			expect(dbx.bytes.get('/Notes/a.org')).toEqual(latin1);
			// Nor merge an edit into one.
			dbx.putBytes('/Notes/a.org', new Uint8Array([...latin1, 0xe9]));
			expect((await dev.sync()).failed).toHaveLength(1);
			expect(dbx.bytes.get('/Notes/a.org')).toHaveLength(8);
		});
	});

	describe('over WebDAV', () => {
		type Alter = (res: Response, method: string) => Response | Promise<Response>;
		const client = (server: FakeDav, alter: Alter = (r) => r) =>
			new WebDav({ url: 'https://c.test/dav/', username: 'a', password: 'b', proxy: null }, (async (
				u: string,
				i: RequestInit,
			) => alter(await server.fetch(u, i), i.method ?? 'GET')) as unknown as typeof fetch);

		it('uploads and settles when compression alters the ETags', async () => {
			const altered: ((tag: string) => string)[] = [
				(t) => `W/${t}`,
				(t) => t.replace(/"$/, '-gzip"'),
			];
			for (const alter of altered) {
				const server = new FakeDav('/dav', { nextcloud: true });
				server.put('/Notes/a.org', 'A1\n');
				const api = client(server, (r, method) => {
					if (method === 'PROPFIND' || !r.headers.has('ETag')) return r;
					const headers = new Headers(r.headers);
					headers.set('ETag', alter(headers.get('ETag')!));
					return new Response(r.body, { status: r.status, headers });
				});
				const dev = new Device(api, '/Notes', true);
				await dev.sync();
				dev.edit('a.org', 'A2\n');
				expect((await dev.sync()).pushed).toBe(1);
				expect(server.text('/Notes/a.org')).toBe('A2\n');
				server.requests = [];
				await dev.sync();
				expect(server.requests.some((q) => q.method === 'GET')).toBe(false);
			}
		});

		it('never takes a page, or half a listing, for an emptied folder', async () => {
			const server = new FakeDav('/dav', { nextcloud: true });
			server.put('/Notes/a.org', 'A\n');
			server.put('/Notes/daily/b.org', 'B\n');
			let alter: Alter = (r) => r;
			const dev = new Device(
				client(server, (r, m) => alter(r, m)),
				'/Notes',
				true,
			);
			await dev.sync();
			const pages: Alter[] = [
				() => new Response('<html>Sign in</html>', { status: 200 }),
				() => new Response('<html>Maintenance</html>', { status: 207 }),
				async (r) => new Response((await r.text()).slice(0, -80), { status: 207 }),
				() => new Response('<d:multistatus xmlns:d="DAV:"></d:multistatus>', { status: 207 }),
			];
			server.put('/Notes/daily/b.org', 'B2\n');
			for (alter of pages) {
				await expect(dev.sync()).rejects.toThrow('folder listing');
				expect([...dev.files.keys()].sort()).toEqual(['a.org', 'daily/b.org']);
			}
		});

		it('explains a server without ETags', async () => {
			const server = new FakeDav('/dav');
			server.put('/Notes/a.org', 'A\n');
			const api = client(server, async (r) => {
				const xml = (await r.text()).replace(/<d:getetag>.*?<\/d:getetag>/g, '');
				return new Response(xml, { status: r.status });
			});
			await expect(new Device(api, '/Notes', true).sync()).rejects.toThrow('ETags');
		});
	});
});
