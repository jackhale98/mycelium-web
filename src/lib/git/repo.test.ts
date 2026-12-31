/// Integration tests against a real git server (`git http-backend` over HTTP).

import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'isomorphic-git/http/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startGitServer, type GitServer } from '../../../tests/support/git-server';
import { decodeText, encodeText } from '$lib/vault/files';
import { takeChoices, type Resolution } from './merge';
import { GitRepo, type FileConflict, type PullResult, type RepoConfig } from './repo';

let root: string;
let server: GitServer;
let base: string;

function config(): RepoConfig {
	return {
		url: `${base}/notes.git`,
		provider: 'other',
		branch: null,
		corsProxy: null,
		author: { name: 'Tester', email: 'tester@example.com' },
	};
}

const open = (name: string) =>
	new GitRepo({ promises: fs.promises }, http, join(root, name), config(), () => null);

/** What the conflict resolver sends back when one side is chosen for every file. */
const choose = (result: { status: string }, side: 'ours' | 'theirs'): Map<string, Resolution> => {
	expect(result.status).toBe('conflict');
	const { conflicts } = result as PullResult & { conflicts: FileConflict[] };
	return new Map(
		conflicts.map(({ path, hunks, ours, theirs, binary, gone }) => [
			path,
			{
				...(binary || gone
					? { pick: side }
					: {
							text: takeChoices(
								hunks,
								hunks.filter((h) => h.conflict).map(() => side),
							),
						}),
				ours,
				theirs,
			},
		]),
	);
};

beforeAll(async () => {
	root = fs.mkdtempSync(join(tmpdir(), 'mycelium-git-'));
	server = await startGitServer('notes', {
		'a.org': '#+title: A\n* TODO one\n* TODO two\n* TODO three\n',
		'daily/2024-01-01.org': '#+title: 2024-01-01\r\n',
	});
	base = server.url;
});

afterAll(() => {
	server?.close();
	fs.rmSync(root, { recursive: true, force: true });
});

describe('GitRepo', () => {
	it('clones an empty repository, then makes and pushes the first commit', async () => {
		server.empty('blank');
		const repo = new GitRepo(
			{ promises: fs.promises },
			http,
			join(root, 'blank'),
			{ ...config(), url: `${base}/blank.git` },
			() => null,
		);
		await repo.clone();
		expect(await repo.branch()).toBe('main');
		expect((await repo.files(() => true)).size).toBe(0);
		expect(await repo.aheadBehind()).toEqual({ ahead: 0, behind: 0 });
		expect(await repo.pull()).toEqual({ status: 'up-to-date' });
		await repo.commit([{ path: 'first.org', content: '#+title: First\n' }], 'First note');
		expect(await repo.push()).toEqual({ status: 'pushed', commits: 1 });
		expect(server.git('blank.git', 'log', '-1', '--format=%s', 'main')).toBe('First note');
	});

	it('clones a private repository with a token, defaulting to its master branch', async () => {
		const secret = await startGitServer(
			'private',
			{ 'p.org': '#+title: P\n' },
			{
				branch: 'master',
				auth: 'x-access-token:ghp_token',
			},
		);
		try {
			const make = (token: string | null) =>
				new GitRepo(
					{ promises: fs.promises },
					http,
					join(root, `private-${token ?? 'none'}`),
					{ ...config(), provider: 'github', url: `${secret.url}/private.git` },
					() => (token ? { token } : null),
				);
			await expect(make(null).clone()).rejects.toThrow();
			await expect(make('wrong').clone()).rejects.toThrow();
			const repo = make('ghp_token');
			await repo.clone();
			expect(await repo.branch()).toBe('master');
			expect([...(await repo.files(() => true)).keys()]).toEqual(['p.org']);
			await repo.commit([{ path: 'p.org', content: '#+title: P2\n' }], 'Edit');
			expect(await repo.push()).toEqual({ status: 'pushed', commits: 1 });
			expect(secret.git('private.git', 'log', '-1', '--format=%s', 'master')).toBe('Edit');
		} finally {
			secret.close();
		}
	});

	it('clones Bitbucket with a repository access token (x-token-auth after a retry)', async () => {
		const server = await startGitServer(
			'scoped',
			{ 's.org': '#+title: S\n' },
			{ auth: 'x-token-auth:ATCTT-repo-token' },
		);
		try {
			const repo = new GitRepo(
				{ promises: fs.promises },
				http,
				join(root, 'scoped'),
				{ ...config(), provider: 'bitbucket', url: `${server.url}/scoped.git` },
				() => ({ token: 'ATCTT-repo-token' }),
			);
			await repo.clone();
			expect([...(await repo.files(() => true)).keys()]).toEqual(['s.org']);
			await repo.commit([{ path: 's.org', content: '#+title: S2\n' }], 'Edit');
			expect(await repo.push()).toEqual({ status: 'pushed', commits: 1 });
		} finally {
			server.close();
		}
	});

	it('explains a branch that does not exist', async () => {
		const repo = new GitRepo(
			{ promises: fs.promises },
			http,
			join(root, 'nobranch'),
			{ ...config(), branch: 'master' },
			() => null,
		);
		await expect(repo.clone()).rejects.toThrow(
			"The branch “master” isn't in this repository. It has: main.",
		);
	});

	it('clones, lists org files and reads them byte for byte', async () => {
		const repo = open('clone-a');
		await repo.clone();
		expect(await repo.branch()).toBe('main');
		const files = await repo.files((p) => p.endsWith('.org'));
		expect([...files.keys()].sort()).toEqual(['a.org', 'daily/2024-01-01.org']);
		expect(await repo.readBlob(files.get('daily/2024-01-01.org')!)).toBe('#+title: 2024-01-01\r\n');
	});

	it('commits locally and pushes on sync', async () => {
		const repo = open('clone-a');
		await repo.commit(
			[{ path: 'a.org', content: '#+title: A\n* DONE one\n* TODO two\n* TODO three\n' }],
			'Complete one',
		);
		expect(await repo.unpushed()).toBe(1);
		expect(await repo.sync()).toEqual({ status: 'pushed', commits: 1 });
		expect(await repo.unpushed()).toBe(0);
		expect(await repo.sync()).toEqual({ status: 'up-to-date' });
	});

	it('fast-forwards when only the remote changed', async () => {
		const other = open('clone-b');
		await other.clone();
		await other.commit([{ path: 'new.org', content: '#+title: New\n' }], 'Add new');
		await other.sync();
		const repo = open('clone-a');
		const result = await repo.sync();
		expect(result).toEqual({ status: 'pulled', changed: ['new.org'] });
		expect(await repo.readFile('new.org')).toBe('#+title: New\n');
	});

	it('merges edits to different lines of the same file', async () => {
		const a = open('clone-a');
		const b = open('clone-b');
		await b.sync();
		await a.commit(
			[{ path: 'a.org', content: '#+title: A\n* DONE one\n* NEXT two\n* TODO three\n' }],
			'a edits two',
		);
		await b.commit(
			[{ path: 'a.org', content: '#+title: A\n* DONE one\n* TODO two\n* DONE three\n' }],
			'b edits three',
		);
		expect((await b.sync()).status).toBe('pushed');
		const result = await a.sync();
		expect(result).toEqual({ status: 'merged', changed: ['a.org'] });
		expect(await a.readFile('a.org')).toBe('#+title: A\n* DONE one\n* NEXT two\n* DONE three\n');
		expect((await a.log(1))[0]!.parents).toHaveLength(2);
	});

	it('returns conflicts and completes the merge with resolutions', async () => {
		const a = open('clone-a');
		const b = open('clone-b');
		await b.sync();
		await a.commit(
			[{ path: 'a.org', content: '#+title: A (ours)\n* DONE one\n* NEXT two\n* DONE three\n' }],
			'ours',
		);
		await b.commit(
			[{ path: 'a.org', content: '#+title: A (theirs)\n* DONE one\n* NEXT two\n* DONE three\n' }],
			'theirs',
		);
		await b.sync();
		const result = await a.sync();
		expect(result.status).toBe('conflict');
		if (result.status !== 'conflict') return;
		expect(result.conflicts.map((c) => c.path)).toEqual(['a.org']);
		expect(result.conflicts[0]!.hunks[0]).toEqual({
			conflict: {
				ours: '#+title: A (ours)\n',
				base: '#+title: A\n',
				theirs: '#+title: A (theirs)\n',
			},
		});
		// Nothing is written while conflicts are open.
		expect(await a.readFile('a.org')).toContain('A (ours)');
		const resolved = choose(result, 'theirs');
		expect((await a.sync(resolved)).status).toBe('merged');
		expect(await a.readFile('a.org')).toContain('A (theirs)');
		await b.sync();
		expect(await b.readFile('a.org')).toContain('A (theirs)');
	});

	it('autosaves to the working tree without committing', async () => {
		const a = open('clone-a');
		const head = await a.head();
		await a.write([{ path: 'draft.org', content: '#+title: Draft\n' }]);
		expect(await a.head()).toBe(head);
		expect(await a.readWorking('draft.org')).toBe('#+title: Draft\n');
		await a.discard('draft.org');
		expect(await a.readWorking('draft.org')).toBeNull();
	});

	it('refuses to pull over uncommitted edits to a file the remote changed', async () => {
		const a = open('clone-a');
		const b = open('clone-b');
		await a.sync();
		await b.sync();
		await b.commit([{ path: 'new.org', content: '#+title: New (remote)\n' }], 'remote edit');
		await b.sync();
		await a.write([{ path: 'new.org', content: '#+title: New (local, uncommitted)\n' }]);
		const result = await a.pull(new Set(['new.org']));
		expect(result).toEqual({ status: 'blocked', paths: ['new.org'] });
		expect(await a.readWorking('new.org')).toBe('#+title: New (local, uncommitted)\n');
		await a.discard('new.org');
		expect((await a.pull()).status).toBe('pulled');
		expect(await a.readWorking('new.org')).toBe('#+title: New (remote)\n');
	});

	it('reports ahead and behind, and pushes explicitly', async () => {
		const a = open('clone-a');
		const b = open('clone-b');
		await b.sync();
		await a.commit([{ path: 'x.org', content: 'x\n' }], 'x');
		expect(await a.aheadBehind()).toEqual({ ahead: 1, behind: 0 });
		expect(await a.push()).toEqual({ status: 'pushed', commits: 1 });
		expect(await b.fetch()).toEqual({ ahead: 0, behind: 1 });
	});

	it('creates and switches branches', async () => {
		const a = open('clone-a');
		await a.createBranch('experiment');
		expect(await a.branch()).toBe('experiment');
		await a.commit([{ path: 'exp.org', content: 'exp\n' }], 'experiment');
		await a.switchBranch('main');
		expect(await a.readWorking('exp.org')).toBeNull();
		await a.switchBranch('experiment');
		expect(await a.readWorking('exp.org')).toBe('exp\n');
		await a.switchBranch('main');
	});

	it('finishes a pull that was cut short, and keeps edits nobody listed', async () => {
		const dir = join(root, 'cut-short');
		const repo = new GitRepo(
			{ promises: fs.promises },
			http,
			dir,
			{ ...config(), url: null, branch: 'main' },
			() => null,
		);
		const text = async (path: string) =>
			repo.readBlob((await repo.files((p) => p === path)).get(path)!);
		await repo.init(
			['a', 'b', 'c'].map((n) => ({ path: `${n}.org`, content: `${n} old\n` })),
			'One',
		);
		const old = await repo.readWorkingBytes('a.org');
		// As a pull does: the branch moves on first, then the files follow. Here they don't.
		const index = fs.readFileSync(join(dir, '.git/index'));
		await repo.commit([{ path: 'a.org', content: 'a pulled\n' }], 'Pulled');
		fs.writeFileSync(join(dir, '.git/index'), index);
		fs.writeFileSync(join(dir, 'a.org'), old!);

		// A commit of something else leaves what was pulled alone.
		await repo.commit([{ path: 'b.org', content: 'b new\n' }], 'Mine');
		expect(await text('a.org')).toBe('a pulled\n');
		expect(await text('b.org')).toBe('b new\n');

		fs.writeFileSync(join(dir, 'c.org'), 'c typed\n');
		fs.writeFileSync(join(dir, 'new.org'), 'new\n');
		expect(await repo.settle(new Set())).toEqual({
			restored: ['a.org'],
			edited: ['c.org', 'new.org'],
		});
		expect(await repo.readWorking('a.org')).toBe('a pulled\n');
		expect(await repo.readWorking('c.org')).toBe('c typed\n');
		expect(await repo.settle(new Set(['c.org', 'new.org']))).toEqual({ restored: [], edited: [] });
	});

	it('exposes history and branches', async () => {
		const a = open('clone-a');
		const history = await a.log(10, 'new.org');
		expect(history.at(-1)!.message).toBe('Add new');
		expect(await a.branches()).toEqual(['experiment', 'main']);
	});

	describe('merging', () => {
		/** Two clones of a repository of `files`. */
		async function pair(name: string, files: Record<string, string | Uint8Array>) {
			server.empty(name);
			const make = (n: string) =>
				new GitRepo(
					{ promises: fs.promises },
					http,
					join(root, `${name}-${n}`),
					{ ...config(), url: `${base}/${name}.git` },
					() => null,
				);
			const a = make('a');
			await a.clone();
			await put(a, files);
			await a.push();
			const b = make('b');
			await b.clone();
			return { a, b, again: () => make('c') };
		}
		async function put(repo: GitRepo, files: Record<string, string | Uint8Array | null>) {
			for (const [path, content] of Object.entries(files))
				if (content === null) await repo.write([{ path, content }]);
				else
					await repo.writeBytes(path, typeof content === 'string' ? encodeText(content) : content);
			await repo.commitPaths(Object.keys(files), 'Edit');
		}
		const body = 'body\nbody\nbody\n';

		it('keeps every other change of both sides when one side of a conflict is chosen', async () => {
			// Two files of one name in two folders, each with its own choice.
			const { a, b } = await pair('sides', {
				'work/todo.org': `* Title\n${body}* End\n`,
				'home/todo.org': `* Title\n${body}* End\n`,
			});
			await put(b, {
				'work/todo.org': `* Theirs work\n${body}* End\n** From b\n`,
				'home/todo.org': `* Theirs home\n${body}* End\n`,
			});
			await b.push();
			await put(a, {
				'work/todo.org': `#+title: From a\n* Ours work\n${body}* End\n`,
				'home/todo.org': `* Ours home\n${body}* End\n`,
			});
			const result = await a.pull();
			const choices = choose(result, 'ours');
			choices.set('home/todo.org', choose(result, 'theirs').get('home/todo.org')!);
			expect((await a.pull(new Set(), choices)).status).toBe('merged');
			expect(await a.readWorking('work/todo.org')).toBe(
				`#+title: From a\n* Ours work\n${body}* End\n** From b\n`,
			);
			expect(await a.readWorking('home/todo.org')).toBe(`* Theirs home\n${body}* End\n`);
			// It's an ordinary merge commit: the other side can take it as it is.
			expect((await a.log(1))[0]!.parents).toHaveLength(2);
			await a.push();
			expect((await b.pull()).status).toBe('pulled');
			expect(await b.readWorking('work/todo.org')).toBe(await a.readWorking('work/todo.org'));
		});

		it('merges commits pushed after the choice was made, or asks again', async () => {
			const { a, b } = await pair('late', { 'a.org': `* Title\n${body}* End\n` });
			await put(b, { 'a.org': `* Theirs\n${body}* End\n` });
			await b.push();
			await put(a, { 'a.org': `* Ours\n${body}* End\n` });
			const choice = choose(await a.pull(), 'ours');
			await put(b, { 'a.org': `* Theirs, newer\n${body}* End\n` });
			await b.push();
			const again = await a.pull(new Set(), choice);
			expect(again).toMatchObject({
				status: 'conflict',
				conflicts: [{ hunks: [{ conflict: { theirs: '* Theirs, newer\n' } }, {}] }],
			});
			const next = choose(again, 'ours');
			await put(b, { 'a.org': `* Theirs, newer\n${body}* End\n** Later\n` });
			await b.push();
			expect((await a.pull(new Set(), next)).status).toBe('merged');
			expect(await a.readWorking('a.org')).toBe(`* Ours\n${body}* End\n** Later\n`);
		});

		it('never mixes two versions of a picture: one is kept whole', async () => {
			const png = (x: number, y: number) =>
				Uint8Array.from([0x89, 0x50, 0xff, x, 10, 1, 2, 0xfe, 10, 3, 4, 10, 0xc3, y, 10]);
			const { a, b } = await pair('picture', { 'img/i.png': png(1, 1), 'a.org': '* A\n' });
			await put(b, { 'img/i.png': png(2, 1) });
			await b.push();
			await put(a, { 'img/i.png': png(1, 2) });
			const result = await a.pull();
			expect(result).toMatchObject({ conflicts: [{ path: 'img/i.png', binary: true }] });
			expect((await a.pull(new Set(), choose(result, 'theirs'))).status).toBe('merged');
			expect(Uint8Array.from((await a.readWorkingBytes('img/i.png'))!)).toEqual(png(2, 1));
		});

		it('adds, deletes and moves files on both sides', async () => {
			const { a, b } = await pair('moves', {
				'keep.org': 'k\n',
				'old/x.org': 'x\n',
				'old/y.org': 'y\n',
				'gone/z.org': 'z\n',
			});
			await put(b, { 'old/x.org': null, 'new/x.org': 'x\n', 'keep.org': 'k2\n' });
			await b.push();
			await put(a, { 'gone/z.org': null, 'old/y.org': 'y2\n', 'deep/er/n.org': 'n\n' });
			expect((await a.pull()).status).toBe('merged');
			const files = await a.files(() => true);
			expect([...files.keys()].sort()).toEqual([
				'deep/er/n.org',
				'keep.org',
				'new/x.org',
				'old/y.org',
			]);
			for (const path of files.keys())
				expect(await a.readWorking(path)).toBe(await a.readBlob(files.get(path)!));
			expect(await a.readWorking('old/x.org')).toBeNull();
			// Real git agrees it's sound.
			await a.push();
			server.git('moves.git', 'fsck', '--strict');
			await put(b, { 'keep.org': null });
			await put(a, { 'keep.org': 'k3\n' });
			await a.push();
			// Deleted here, changed there: it's asked about, and either answer works.
			const asked = await b.pull();
			expect(asked).toMatchObject({
				status: 'conflict',
				conflicts: [
					{ path: 'keep.org', gone: 'ours', base: 'k2\n', kept: 'k3\n', ours: '', hunks: [] },
				],
			});
			expect((await b.pull(new Set(), choose(asked, 'theirs'))).status).toBe('merged');
			expect(await b.readWorking('keep.org')).toBe('k3\n');
			await b.push();
			await a.pull();
			// And the other way about, choosing the deletion.
			await put(a, { 'keep.org': null });
			await a.push();
			await put(b, { 'keep.org': 'k4\n', 'deep/er/n.org': 'n2\n' });
			const again = await b.pull();
			expect(again).toMatchObject({ conflicts: [{ gone: 'theirs', kept: 'k4\n', theirs: '' }] });
			expect(await b.readWorking('keep.org')).toBe('k4\n');
			expect((await b.pull(new Set(), choose(again, 'theirs'))).status).toBe('merged');
			expect(await b.readWorking('keep.org')).toBeNull();
			expect((await b.files(() => true)).has('keep.org')).toBe(false);
			await b.push();
			server.git('moves.git', 'fsck', '--strict');
		});
	});

	describe('encodings', () => {
		const latin1 = Uint8Array.from([0x2a, 0x20, 0x63, 0x61, 0x66, 0xe9, 0x0a]);

		it('shows a file that isn’t UTF-8, and refuses to rewrite it', async () => {
			const repo = open('latin');
			await repo.clone();
			await repo.writeBytes('l.org', latin1);
			await repo.commitPaths(['l.org'], 'Latin-1');
			const text = (await repo.readWorking('l.org'))!;
			expect(text).toBe('* caf\uFFFD\n');
			await expect(repo.write([{ path: 'l.org', content: `${text}more\n` }])).rejects.toThrow(
				'isn’t UTF-8',
			);
			await repo.writeBytes('l.org', encodeText('x'));
			await repo.discard('l.org');
			expect(Uint8Array.from((await repo.readWorkingBytes('l.org'))!)).toEqual(latin1);
		});

		it('keeps a byte order mark, out of sight', async () => {
			const repo = open('bom');
			await repo.clone();
			await repo.writeBytes('b.org', encodeText(':PROPERTIES:\n', true));
			expect(await repo.readWorking('b.org')).toBe(':PROPERTIES:\n');
			await repo.write([{ path: 'b.org', content: '* Edited\n' }]);
			expect(decodeText((await repo.readWorkingBytes('b.org'))!)).toEqual({
				text: '* Edited\n',
				bom: true,
			});
		});
	});
});
